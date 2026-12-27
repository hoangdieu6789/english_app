-- name: CreateUser :one
-- Sign-up without an invite; the consent record is part of the same row (P1-b).
INSERT INTO users (email, password_hash, terms_accepted_at, terms_version)
VALUES ($1, $2, now(), sqlc.arg(terms_version))
RETURNING *;

-- name: GetUserByEmail :one
-- The service passes a normalised (lower-case) e-mail; lower() also finds older rows.
SELECT * FROM users
WHERE lower(email) = lower($1);

-- name: GetUserByID :one
SELECT * FROM users
WHERE id = $1;

-- name: CreateRefreshToken :one
INSERT INTO refresh_tokens (user_id, token_hash, expires_at, remember)
VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: GetRefreshTokenByHash :one
SELECT * FROM refresh_tokens
WHERE token_hash = $1;

-- name: RevokeRefreshToken :exec
-- Only a live token: logout with an already rotated token must not reset revoked_at (that would
-- keep a stolen token inside the reuse-detection grace window).
UPDATE refresh_tokens
SET revoked_at = now()
WHERE id = $1 AND revoked_at IS NULL;

-- name: RotateRefreshToken :one
-- Revokes a valid refresh token and returns it, in one statement: of two parallel refreshes
-- with the same token only one gets the row (the other waits for the row lock, then finds
-- revoked_at set). No row when the token is unknown, expired or already revoked.
UPDATE refresh_tokens
SET revoked_at = now(), rotated = true
WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
RETURNING *;

-- name: RevokeRefreshFamilyOnReuse :execrows
-- Reuse detection: when the presented token was already rotated more than grace_seconds ago,
-- every live refresh token of its user is revoked. The grace period lets a parallel refresh
-- from a second tab fail without signing the learner out everywhere.
UPDATE refresh_tokens
SET revoked_at = now()
WHERE revoked_at IS NULL
  AND user_id = (
    SELECT r.user_id FROM refresh_tokens r
    WHERE r.token_hash = sqlc.arg(token_hash) AND r.rotated
      AND r.revoked_at < now() - make_interval(secs => sqlc.arg(grace_seconds)::float8)
    LIMIT 1);

-- name: RevokeAllUserRefreshTokens :exec
UPDATE refresh_tokens
SET revoked_at = now()
WHERE user_id = $1 AND revoked_at IS NULL;

-- name: UpdateUserPassword :exec
UPDATE users SET password_hash = $2 WHERE id = $1;

-- Learner settings (PUT /goals, /settings/*).

-- name: UpdateUserGoals :exec
UPDATE users SET self_band = $2, target_band = $3 WHERE id = $1;

-- name: UpdateUserLang :exec
UPDATE users SET lang = $2 WHERE id = $1;

-- name: UpdateUserDailyGoal :exec
UPDATE users SET daily_goal = $2 WHERE id = $1;

-- name: UpdateUserSampleVoice :exec
UPDATE users SET sample_voice = $2 WHERE id = $1;

-- name: CreatePasswordResetToken :exec
INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
VALUES ($1, $2, $3);

-- name: CountRecentPasswordResets :one
-- Reset links requested for a user in the last hour (rate limit).
SELECT count(*) FROM password_reset_tokens
WHERE user_id = $1 AND created_at > now() - interval '1 hour';

-- name: UsePasswordResetToken :one
-- Marks a valid token used and returns its user; no row when unknown, expired or used.
UPDATE password_reset_tokens
SET used_at = now()
WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
RETURNING user_id;

-- name: DeleteStaleRefreshTokens :execrows
-- Hourly clean-up (service.TokenCleanup): refresh tokens that expired, or were revoked by logout/reset,
-- more than keep_seconds ago. ROTATED tokens stay until they expire: presenting one must keep
-- tripping reuse detection (revoke all) for the token's whole life, not only for keep_seconds.
-- A deleted token is simply unknown and refused like any wrong token.
DELETE FROM refresh_tokens
WHERE expires_at < now() - make_interval(secs => sqlc.arg(keep_seconds)::float8)
   OR (revoked_at < now() - make_interval(secs => sqlc.arg(keep_seconds)::float8) AND NOT rotated);

-- name: DeleteStalePasswordResetTokens :execrows
-- Reset links used or expired more than keep_seconds ago (the hourly request limit only
-- counts the last hour).
DELETE FROM password_reset_tokens
WHERE used_at < now() - make_interval(secs => sqlc.arg(keep_seconds)::float8)
   OR expires_at < now() - make_interval(secs => sqlc.arg(keep_seconds)::float8);
