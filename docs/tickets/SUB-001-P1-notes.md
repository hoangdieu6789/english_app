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
- Indexes: `idx_users_role` (partial, `role <> 'learner'`), `idx_users_created_at`, and the
  unique `users_one_owner` (`users(role) WHERE role = 'owner'`): at most one owner, enforced
  by the database.
- `audit_log` (BIGSERIAL id, `actor_id` NULL = system/CLI, `action`, `target_type`,
  `target_id`, `detail JSONB`, `ip`, `created_at`). Append-only, enforced by the trigger
  `audit_log_append_only`: UPDATE, DELETE and TRUNCATE raise `insufficient_privilege`; the only
  allowed change is the FK's `ON DELETE SET NULL` on `actor_id` (an UPDATE that changes nothing
  but `actor_id` → NULL), so rows survive account deletion. A retention job would need a
  migration that drops the trigger on purpose. Invite rows store user ids and masked e-mails
  (`d***@x.com`), never a full address.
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

### Business review additions (P1-a/b/c, edited into 000024/000025: never deployed)

- **P1-a** `invites.label TEXT NULL` (CHECK `^[a-z0-9:_-]{1,40}$`; the API trims and
  lower-cases, so ` Tutor:Lan ` → `tutor:lan`, and rejects anything else with 400) is copied to
  `users.signup_source TEXT NULL` in the same INSERT as the invited account. NULL = signed up
  without an invite, an invite without a label, or an account older than P1. Shown in the invite
  list (chip), the admin user list (Source) and detail; the label is in the `invite.create` and
  `invite.redeem` audit rows.
- **P1-b** `users.terms_accepted_at TIMESTAMPTZ NULL` + `users.terms_version TEXT NULL`
  (CHECK both-or-neither). `POST /auth/register` needs `"acceptTerms": true` → otherwise 400
  `terms_required` with a vi/en message; checked before the invite is used, so a refused sign-up
  spends no invite use. Both sign-up paths store `now()` and `TermsVersion = "2026-12-draft"`
  in the account's INSERT. The one box covers terms + privacy notice + "16 or older, or a
  parent/guardian agrees". **Existing accounts stay NULL**: they must be asked to accept later
  (before P2 charging; e.g. a one-time box after sign-in that sets the two fields). Bump
  `TermsVersion` (backend `service.TermsVersion` + frontend `lib/terms.ts`) when the text changes.
  **/terms and /privacy are DRAFT placeholders** ("the official text is coming", noindex):
  **David must supply the real terms and privacy text** before any paid order.
- **P1-c** admin user list gains `activated` / `activatedAt` and `attempts7d`.
  *Activated* = the account has at least one row in `pronunciation_attempts`. Every row there is
  a scored answer: `PronunciationService` writes it only after Azure returned scores
  (`overall_score`/`fluency_score` are NOT NULL; a failed Azure call writes nothing), whatever
  the later LLM grading status. `activatedAt` = the first row's `created_at`. *Attempts 7d* =
  rows with `created_at > now() - 7 days`. One statement: the page of users (filters, ORDER,
  LIMIT/OFFSET) is cut first, then one `CROSS JOIN LATERAL` aggregate per row; no new index —
  the existing `idx_pronunciation_attempts_user_created (user_id, created_at DESC)` gives an
  index-only scan per user (checked with EXPLAIN). The user detail shows activation, source and
  the consent record.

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
- an admin invite needs the owner (`admin.roles.write`) to create *and to revoke*, a bound
  e-mail and `max_uses = 1`;
- every write re-reads the acting admin's row `FOR SHARE` inside its transaction and re-checks
  the permission with that role (`lockActor`): an admin demoted or disabled while a request is
  in flight gets 403, and a concurrent demotion waits for the action;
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
| DELETE /api/admin/invites/:id | auth + admin.invites.write (admin invite: owner) |
| POST /api/auth/invite/check `{token}` | public + auth rate limit |

## Invite tokens never reach a log (security review, critical)

The first build had `GET /api/auth/invite/:token`: the token was in the request URI, so the
echo access log, the 5xx error log (`URL.Path`) and the ingress logs all kept it. Now:
- the check is `POST /api/auth/invite/check {"token"}` (the GET route is gone);
- invite links are `/register#invite=<token>`: browsers never send the fragment, so neither the
  Next.js server, the ingress nor the API ever see it in a URL. The register page reads
  `location.hash` (on load and on `hashchange`), removes it with `history.replaceState`, and
  sends the token only in POST bodies (`/auth/invite/check`, `/auth/register`);
- defence in depth: `middleware.AccessLog` replaces `echomw.Logger()` (same JSON line, URI via
  `Redact`, no `${error}`), and the error handler redacts the path and the whole line. `Redact`
  turns every `/api/auth/invite/*` segment, `token|invite|code|password` query values and any
  64+ hex run into `[redacted]`;
- tests: `TestRedact`, `TestLogsNeverContainTokens` (tokens in path, query, body and a 500
  cause) and `TestDBInviteTokenNeverLogged` (the whole invite flow on the real router with the
  real access logger and error handler; the browser check also found no token in the Next.js
  dev-server log).
- Known, not changed here: the existing reset-password e-mail link still uses
  `/reset-password?token=` (pre-P1). The API side is covered by `Redact`; the frontend/ingress
  side would need the same fragment change — worth a follow-up.

Changed: `POST /api/auth/register` takes optional `inviteToken` (a valid invite skips
`SIGNUP_ALLOWED_EMAILS`; the role comes from the invite, a `role` in the body is ignored) and
requires `acceptTerms: true` (P1-b);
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
- refuses when another account is already owner and never demotes anyone; two runs at the
  same moment cannot both win: `users_one_owner` makes the second UPDATE fail, reported as
  "another account is already the owner (made owner at the same moment by another run …)";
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
- P1-a/b/c: `TestDBInviteLabelAndConsent` (bad labels 400, normalisation, label in list and
  audit; invite and plain sign-up without consent → 400 `terms_required`, no account, no
  invite use, vi message; with consent → time + version stored, `signup_source` = label or
  NULL; old rows stay NULL; list/detail fields), `TestDBAdminActivation` (activated / total /
  7-day counts incl. the 7-day edge, activatedAt = first attempt, no per-row subplan),
  `TestSignupNeedsConsent`, `TestNormalizeInviteLabel`.
- Security review: `TestRedact`, `TestLogsNeverContainTokens`, `TestDBInviteTokenNeverLogged`
  (above); `TestDBAuditLogAppendOnly` (UPDATE of any column, a sneaky "actor_id NULL + other
  change", DELETE and TRUNCATE refused; deleting the actor's account still works and keeps the
  row); `TestDBDemotedAdminInFlight` (stale admin/owner Actor after a demotion or a disable:
  disable, revoke sessions, create/revoke invite, set role all refused, nothing changed);
  `TestDBSetOwnerRace` (deterministic: B blocks on the owner index while A is uncommitted, then
  gets ErrOwnerExists; fails without the index) and `TestDBSetOwnerParallel`;
  `TestDBInviteMisuse` now also: an admin cannot revoke the owner's admin invite, invite audit
  rows have no full e-mail, the create answer has `createdByEmail` (`TestDBCreatedInviteHasCreator`);
  frontend `scripts/invite-link.test.mjs`.

## Frontend

`/admin` (overview, Users / Invites / Audit log tabs) and `/admin/users/[id]`. The link is in
the account menu for owner/admin only; other roles get a "for admins only" state (the API is
the real boundary). Invite link shown once with copy; `/register#invite=<token>` shows who the
invite is for (masked) and sends the token in POST bodies only. Sign-up (plain and invite) has
the required consent box (our message + focus when unticked); its label is plain text and the
links to /terms and /privacy sit next to it, outside the label (new tab, `aria-describedby`).
vi + en.

## Deferred / known

- Disabled users keep AI routes until their access token expires (≤ 15 min) — accepted for P1;
  P2 adds a DB check on metered routes.
- Changing the owner (transfer) has no UI or command; do it in SQL with an audit row.
- Usage stats are the existing tables only (no AI cost per user: that is P2 metering).
- No audit-log retention job yet (the table is small; add one with P2 cleanup).
- Real terms + privacy text (David), and asking existing accounts to accept (P1-b).
- The Vietnamese plural test failure (400/401 last round) was the machine, not the app:
  Homebrew upgraded node to 26.15.1 (linked to icu4c 79.1 / CLDR 49) on 2026-12-28; CLDR 49
  gives Vietnamese a `one` category (`Intl.PluralRules('vi').select(1) === 'one'`), Node 26.12.1
  (ICU 78.3 / CLDR 48) still says `other`. The formatter follows Intl and no vi message uses a
  plural block, so the UI is unaffected. The test now follows Intl and a new test enforces "no
  plural blocks in vi messages"; all frontend tests pass on both Node builds (405/405 now).
