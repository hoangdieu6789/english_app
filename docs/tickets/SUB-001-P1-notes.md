# SUB-001 P1 notes: roles, admin console, audit log, invites

Build notes for phase P1 of `SUB-001-subscription-rbac-plan.md` (that plan is owned by the
business reviewer; this file holds what was built and why, without editing the plan).
P2 (plans, counters), P3 (payOS) and P4 (teachers, classes) are not built.

## Schema

`000024_rbac_roles_audit`
- `users.role TEXT NOT NULL DEFAULT 'learner'`, CHECK `owner|admin|teacher|learner`. Every
  existing account becomes a learner. `teacher` is accepted by the DB only so P4 does not need
  a CHECK change; the API cannot set it.
- `users.disabled_at TIMESTAMPTZ NULL` (status: active / disabled), `users.last_seen_at` (set
  on sign-in and refresh).
- Indexes: `idx_users_role` (partial, `role <> 'learner'`), `idx_users_created_at`.
- `audit_log` (BIGSERIAL id, `actor_id` NULL = system/CLI, `action`, `target_type`,
  `target_id`, `detail JSONB`, `ip`, `created_at`). Append-only: the code only INSERTs and
  SELECTs. Actor rows survive account deletion (`ON DELETE SET NULL`).
- `ON DELETE CASCADE` on the last three user foreign keys without one (practice_sentences,
  pronunciation_attempts, refresh_tokens), so deleting an account later is one statement.

`000025_invites`
- `invites`: `token_hash` (SHA-256 hex, UNIQUE; the token itself is never stored), optional
  `email`, `role` (`admin|learner`), `max_uses` 1..500, `uses`, `note` ≤ 200, `created_by`
  (SET NULL), `expires_at`, `revoked_at`.
- Redeeming is one `UPDATE ... WHERE uses < max_uses AND revoked_at IS NULL AND expires_at >
  now() AND (email IS NULL OR email = $2) RETURNING`, so of N parallel sign-ups on the last use
  only one wins (tested with 8 sign-ups on a 3-use invite).

Both migrations: up → down 2 → up gives a byte-identical `pg_dump -s`.

## Permission matrix (backend/internal/rbac)

| permission            | owner | admin | teacher | learner |
|-----------------------|:-----:|:-----:|:-------:|:-------:|
| admin.users.read      |  yes  |  yes  |    -    |    -    |
| admin.users.write     |  yes  |  yes  |    -    |    -    |
| admin.roles.write     |  yes  |   -   |    -    |    -    |
| admin.audit.read      |  yes  |  yes  |    -    |    -    |
| admin.invites.write   |  yes  |  yes  |    -    |    -    |

Unknown roles have no permissions (deny by default). On top of the matrix, AdminService rules:
- nobody acts on their own account;
- an actor only changes accounts ranked strictly below them (owner 3 > admin 2 > teacher =
  learner 1), so the owner can't be changed through the API and admins can't touch admins;
- the API sets only `learner` and `admin`; the owner is made only by the CLI;
- an admin invite needs the owner (`admin.roles.write`), a bound e-mail and `max_uses = 1`;
- every change, its session revoke and its audit row are one transaction;
- a role change and a disable revoke all of the user's refresh tokens.

The role is not in the JWT. `RequirePermission` reads `role, disabled_at` from the DB on every
admin request (one indexed PK lookup), so a demotion or a disable locks the admin API on the
very next request. Learner routes are unchanged (JWT only): an access token issued before a
disable works for at most its 15-minute TTL, then refresh is refused (`account_disabled`).

## Routes added (all in testdata/routes.golden with a new `perm=` column)

| route | guard |
|---|---|
| GET  /api/admin/stats | auth + admin.users.read |
| GET  /api/admin/users | auth + admin.users.read |
| GET  /api/admin/users/:id | auth + admin.users.read |
| PUT  /api/admin/users/:id/role | auth + admin.roles.write |
| POST /api/admin/users/:id/disable | auth + admin.users.write |
| POST /api/admin/users/:id/enable | auth + admin.users.write |
| POST /api/admin/users/:id/revoke-sessions | auth + admin.users.write |
| GET  /api/admin/audit | auth + admin.audit.read |
| GET  /api/admin/invites | auth + admin.invites.write |
| POST /api/admin/invites | auth + admin.invites.write |
| DELETE /api/admin/invites/:id | auth + admin.invites.write |
| GET  /api/auth/invite/:token | public + auth rate limit |

Changed: `POST /api/auth/register` takes optional `inviteToken` (a valid invite skips
`SIGNUP_ALLOWED_EMAILS`; the role comes from the invite, a `role` in the body is ignored);
login answers 403 `account_disabled` (only after a correct password, so it does not reveal
which accounts exist); refresh answers 401 `account_disabled`; `GET /api/auth/me` gains
`role` (all other fields identical, pinned by `TestDTOAuth`). Error bodies keep `message` and
add `code`. `TestRouteTable` fails if an `/api/admin` route lacks RequireAuth or a permission.

## Owner bootstrap: `api set-owner <email>` (not an env var)

```
kubectl -n english-app exec deploy/english-api -- ./api set-owner you@example.com
docker compose exec api ./api set-owner you@example.com
```

Why not `OWNER_EMAIL` at startup: an env var applied on every start would make whoever
registers that e-mail first the owner (on an open sign-up the address could be taken before
the real owner signs up), stays in config forever, and silently re-applies after an owner is
changed. The command needs shell access to the API container, runs once, and:
- needs an existing account (sign up first), refuses a disabled one;
- is idempotent (already owner: "nothing changed", no audit row);
- refuses when another account is already owner and never demotes anyone;
- writes `owner.bootstrap` to the audit log with no actor (`via: cli`).
Changing the owner later is a DB operation on purpose (rare, high stakes).

## Security tests (all pass, `-race`, real Postgres)

- `TestAdminRoutesRealGuard`: all 11 admin routes × learner, teacher, admin, owner, disabled
  admin, disabled owner, bogus role, deleted user, no token, on the real router.
- `TestRequirePermissionDeniesWithoutLookup`: no access lookup wired → 403.
- `TestDBAdminPrivilegeEscalation`: learner 403 on every admin route (any id, even their own);
  admin can't promote, set own role, disable/revoke the owner or another admin, disable self,
  invite an admin; owner can't demote/disable self or another owner, can't make an owner or a
  teacher; demotion revokes sessions, writes one audit row and locks the same token at once;
  no-op role change writes nothing; promotion works at once.
- `TestDBAdminIDOR`: bad UUIDs 400, unknown ids 404, bad filters 400, detail has no hash,
  `%` search is literal, `role` in the sign-up body ignored.
- `TestDBDisabledUser`: disable revokes tokens + audit; refresh and login refused; wrong
  password on a disabled account still says only "wrong password"; a still-live refresh token
  of a disabled account is refused and not rotated; enable restores login; revoke-sessions
  audited; a disabled admin gets 403 `account_disabled` on the admin API.
- `TestDBInviteMisuse`: closed sign-up; wrong e-mail; used up; 8 parallel sign-ups on 3 uses
  → exactly 3; expired; revoked (and double revoke 404); unknown/garbage tokens; bad
  days/uses/e-mail/role; admin invite needs e-mail and gives admin; no token in the audit log
  or in the invite list; audit list shows create + redeem.
- Unit: `TestPermissionMatrix`, `TestAssignableAndRank`, `TestMayAct`, `TestSetOwnerBootstrap`,
  `TestSetRoleNeedsRolesWrite`, `TestDisabledAccountCannotSignInOrRefresh`,
  `TestInviteSignupWithoutStore`; frontend `scripts/roles.test.mjs`.

## Frontend

`/admin` (overview, Users / Invites / Audit log tabs) and `/admin/users/[id]`. The link is in
the account menu for owner/admin only; other roles get a "for admins only" state (the API is
the real boundary). Invite link shown once with copy; `/register?invite=` shows who the invite
is for (masked) and sends the token. vi + en.

## Deferred / known

- Changing the owner (transfer) has no UI or command; do it in SQL with an audit row.
- Usage stats are the existing tables only (no AI cost per user: that is P2 metering).
- No audit-log retention job yet (the table is small; add one with P2 cleanup).
- `i18n-plural.test.mjs` "Vietnamese has only 'other'" fails on this machine's Node ICU, on
  the base commit too (not caused by P1).
