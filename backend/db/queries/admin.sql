-- name: GetUserAccess :one
-- RequirePermission: the role and status of the signed-in user, read on every admin request.
SELECT role, disabled_at FROM users WHERE id = $1;

-- name: TouchUserLastSeen :exec
UPDATE users SET last_seen_at = now() WHERE id = $1;

-- name: CreateUserWithRole :one
-- Sign-up with an invite: the invite's role and label (signup_source), and the consent record.
INSERT INTO users (email, password_hash, role, signup_source, terms_accepted_at, terms_version)
VALUES ($1, $2, $3, sqlc.narg(signup_source), now(), sqlc.arg(terms_version))
RETURNING *;

-- name: AdminListUsers :many
-- q is matched as a substring of the e-mail; the caller escapes % _ and \ (ESCAPE '\').
-- [BR] P1-c: activation and engagement in the same query (no N+1): the page of users is cut
-- first, then one LATERAL aggregate per row over pronunciation_attempts, served by
-- idx_pronunciation_attempts_user_created (user_id, created_at DESC). "Activated" = at least
-- one row in pronunciation_attempts: a row is written only after Azure returned scores
-- (overall_score is NOT NULL; failed scoring writes nothing), so every row is a scored answer.
SELECT u.id, u.email, u.role, u.disabled_at, u.last_seen_at, u.created_at, u.signup_source,
  s.attempts::bigint AS attempts,
  s.attempts_7d::bigint AS attempts_7d,
  s.first_attempt_at::timestamptz AS first_attempt_at
FROM (
  SELECT u.id, u.email, u.role, u.disabled_at, u.last_seen_at, u.created_at, u.signup_source
  FROM users u
  WHERE (sqlc.narg(q)::text IS NULL OR u.email ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\')
    AND (sqlc.narg(role)::text IS NULL OR u.role = sqlc.narg(role)::text)
    AND (sqlc.narg(disabled)::boolean IS NULL OR (u.disabled_at IS NOT NULL) = sqlc.narg(disabled)::boolean)
  ORDER BY u.created_at DESC, u.id
  LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset)
) u
CROSS JOIN LATERAL (
  SELECT count(*) AS attempts,
    count(*) FILTER (WHERE a.created_at > now() - interval '7 days') AS attempts_7d,
    min(a.created_at) AS first_attempt_at
  FROM pronunciation_attempts a
  WHERE a.user_id = u.id
) s
ORDER BY u.created_at DESC, u.id;

-- name: AdminCountUsers :one
SELECT count(*) FROM users u
WHERE (sqlc.narg(q)::text IS NULL OR u.email ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\')
  AND (sqlc.narg(role)::text IS NULL OR u.role = sqlc.narg(role)::text)
  AND (sqlc.narg(disabled)::boolean IS NULL OR (u.disabled_at IS NOT NULL) = sqlc.narg(disabled)::boolean);

-- name: AdminLockUser :one
-- Role and status changes lock the target row, so two admins cannot race the rules.
SELECT id, email, role, disabled_at FROM users WHERE id = $1 FOR UPDATE;

-- name: AdminLockActor :one
-- Every admin write re-reads the acting admin inside its transaction (FOR SHARE: a demotion
-- or disable of the actor waits for, or is seen by, the action), and re-checks the permission
-- with that role, so an admin demoted while a request is in flight cannot finish it.
SELECT id, email, role, disabled_at FROM users WHERE id = $1 FOR SHARE;

-- name: AdminLockUserByEmail :one
-- The owner bootstrap command (api set-owner) finds the account by e-mail.
SELECT id, email, role, disabled_at FROM users WHERE lower(email) = lower($1) FOR UPDATE;

-- name: AdminListOwners :many
SELECT id, email FROM users WHERE role = 'owner' ORDER BY created_at;

-- name: AdminSetUserRole :exec
UPDATE users SET role = $2 WHERE id = $1;

-- name: AdminSetUserDisabled :exec
UPDATE users
SET disabled_at = CASE WHEN sqlc.arg(disabled)::boolean THEN now() ELSE NULL END
WHERE id = $1;

-- name: AdminUserStats :one
-- Usage of one learner from the existing tables (no new counters in P1).
SELECT
  (SELECT count(*) FROM pronunciation_attempts a WHERE a.user_id = $1)::bigint AS attempts_total,
  (SELECT count(*) FROM pronunciation_attempts a WHERE a.user_id = $1 AND a.created_at > now() - interval '7 days')::bigint AS attempts_7d,
  (SELECT max(a.created_at) FROM pronunciation_attempts a WHERE a.user_id = $1)::timestamptz AS last_attempt_at,
  (SELECT min(a.created_at) FROM pronunciation_attempts a WHERE a.user_id = $1)::timestamptz AS first_attempt_at,
  (SELECT count(*) FROM lessons l WHERE l.owner_id = $1)::bigint AS lessons,
  (SELECT count(*) FROM review_words r WHERE r.user_id = $1)::bigint AS review_words,
  (SELECT count(*) FROM game_plays g WHERE g.user_id = $1)::bigint AS game_plays,
  (SELECT count(*) FROM refresh_tokens t WHERE t.user_id = $1 AND t.revoked_at IS NULL AND t.expires_at > now())::bigint AS live_sessions;

-- name: AdminOverviewStats :one
SELECT
  (SELECT count(*) FROM users)::bigint AS users_total,
  (SELECT count(*) FROM users WHERE role IN ('owner', 'admin'))::bigint AS admins,
  (SELECT count(*) FROM users WHERE disabled_at IS NOT NULL)::bigint AS disabled,
  (SELECT count(*) FROM users WHERE created_at > now() - interval '7 days')::bigint AS new_7d,
  (SELECT count(*) FROM users WHERE last_seen_at > now() - interval '7 days')::bigint AS active_7d,
  (SELECT count(*) FROM pronunciation_attempts WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::bigint AS attempts_today,
  (SELECT count(*) FROM pronunciation_attempts WHERE created_at > now() - interval '7 days')::bigint AS attempts_7d,
  (SELECT count(*) FROM lessons WHERE owner_id IS NOT NULL AND created_at > now() - interval '7 days')::bigint AS lessons_7d;

-- name: InsertAudit :one
-- The only write to audit_log (append-only: no UPDATE or DELETE query exists).
INSERT INTO audit_log (actor_id, action, target_type, target_id, detail, ip)
VALUES (sqlc.narg(actor_id), $1, $2, $3, $4, sqlc.narg(ip))
RETURNING id;

-- name: ListAudit :many
-- The page of audit rows is cut first (filters, ORDER, LIMIT/OFFSET on audit_log alone), then
-- only those rows are joined to users for the e-mails. A user target is matched on the users
-- primary key (target_id cast inside CASE, so other target types are never cast).
SELECT l.id, l.actor_id, au.email AS actor_email, l.action, l.target_type, l.target_id,
  tu.email AS target_email, l.detail, l.created_at
FROM (
  SELECT a.id, a.actor_id, a.action, a.target_type, a.target_id, a.detail, a.created_at
  FROM audit_log a
  WHERE (sqlc.narg(actor_id)::uuid IS NULL OR a.actor_id = sqlc.narg(actor_id)::uuid)
    AND (sqlc.narg(target_type)::text IS NULL OR a.target_type = sqlc.narg(target_type)::text)
    AND (sqlc.narg(target_id)::text IS NULL OR a.target_id = sqlc.narg(target_id)::text)
    AND (sqlc.narg(action)::text IS NULL OR a.action = sqlc.narg(action)::text)
  ORDER BY a.created_at DESC, a.id DESC
  LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset)
) l
LEFT JOIN users au ON au.id = l.actor_id
LEFT JOIN users tu ON tu.id = CASE
  WHEN l.target_type = 'user' AND l.target_id ~ '^[0-9a-f-]{36}$' THEN l.target_id::uuid END
ORDER BY l.created_at DESC, l.id DESC;

-- name: CountAudit :one
SELECT count(*) FROM audit_log l
WHERE (sqlc.narg(actor_id)::uuid IS NULL OR l.actor_id = sqlc.narg(actor_id)::uuid)
  AND (sqlc.narg(target_type)::text IS NULL OR l.target_type = sqlc.narg(target_type)::text)
  AND (sqlc.narg(target_id)::text IS NULL OR l.target_id = sqlc.narg(target_id)::text)
  AND (sqlc.narg(action)::text IS NULL OR l.action = sqlc.narg(action)::text);

-- name: CreateInvite :one
INSERT INTO invites (token_hash, email, role, max_uses, note, created_by, expires_at, label)
VALUES ($1, sqlc.narg(email), $2, $3, $4, $5, $6, sqlc.narg(label))
RETURNING *;

-- name: ListInvites :many
SELECT i.id, i.email, i.role, i.max_uses, i.uses, i.note, i.label, i.created_by, cu.email AS created_by_email,
  i.expires_at, i.revoked_at, i.created_at
FROM invites i
LEFT JOIN users cu ON cu.id = i.created_by
ORDER BY i.created_at DESC
LIMIT 200;

-- name: GetInviteForUpdate :one
-- Revoking locks the invite first: an admin invite may only be revoked by the owner.
SELECT * FROM invites WHERE id = $1 FOR UPDATE;

-- name: RevokeInvite :one
-- No row when the invite is unknown or already revoked.
UPDATE invites SET revoked_at = now()
WHERE id = $1 AND revoked_at IS NULL
RETURNING id, email, role;

-- name: GetInviteByHash :one
SELECT * FROM invites WHERE token_hash = $1;

-- name: RedeemInvite :one
-- Uses one invite, in one statement: of two parallel sign-ups on the last use only one gets
-- the row. No row when unknown, revoked, expired, used up or bound to another e-mail.
UPDATE invites SET uses = uses + 1
WHERE token_hash = sqlc.arg(token_hash) AND revoked_at IS NULL AND expires_at > now()
  AND uses < max_uses AND (email IS NULL OR email = sqlc.arg(email)::text)
RETURNING *;
