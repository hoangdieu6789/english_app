# SUB-001 Subscriptions, roles (RBAC), plan limits and payments

Status: plan only (branch `plan/subscription-rbac`). No code yet. Decisions needed: see
[Questions for David](#questions-for-david).

## Summary

Today every account is the same: a learner with one in-memory daily AI limit. Nobody is an
admin. This plan adds, in four phases:

1. **P1 Roles + admin console + audit log + invites.** One role per user (`owner`, `admin`,
   `learner`; `teacher` comes in P4). Permissions live in Go code. Admin routes check the role
   in the DB on every request, so a change works at once.
2. **P2 Plans + limits + usage counters in Postgres.** Free vs Premium are *plans*
   (entitlements), not roles. Counters move from memory to the DB. This fixes CODE-29 (the
   count resets on restart and breaks with more than one replica).
3. **P3 Payments.** payOS (VietQR bank transfer, open to individuals with a CCCD). Prepaid
   periods (1, 3, 12 months), no auto-charge. Signed webhooks, idempotent, with a
   reconciliation job. Needs the public server (webhooks must reach the API).
4. **P4 Organisations and classes for teachers.** Teacher → class → students, join by code,
   read-only access to their students' progress.

Main recommendations, one line each:

| Area | Recommendation |
|---|---|
| RBAC | Hand-rolled: `users.role` column + a role→permission map in Go. No Casbin. |
| Role checks | No role in the JWT. Admin/teacher routes read the role from the DB per request. |
| Free vs Premium | Entitlements (plan → limits table), never roles. |
| Metering | Postgres counters per user, metric and day/month; one atomic `UPDATE … WHERE used < limit`. |
| Payment | payOS first (individual, VietQR, free 600 tx). SePay as fallback. VNPay/MoMo only after a household business (HKD) exists and auto-renew is wanted. Stripe is not possible. |
| Billing model | Prepaid periods with e-mail reminders, not auto-renew. |
| Teachers | Later (P4). App-level ownership checks, not Postgres RLS. |

## Current state

### Who can do what

- **One kind of user.** `users` has no role column
  (`backend/db/migrations/000001_init_schema.up.sql:3-10`; `domain.User`
  `backend/internal/domain/user.go:9-21`). There is no admin notion anywhere in the backend
  (grep "admin" finds nothing in non-test Go code).
- **Access token = user id only.** Claims are `sub`, `email`, `exp`
  (`backend/internal/service/auth_service.go:317-325`). `RequireAuth` reads only `sub` and puts
  the id in the context (`backend/internal/middleware/jwt_auth.go:39-48`, `:62-90`).
- **Token lifetimes:** access 15 min, refresh 30 days (`backend/pkg/config/config.go:132-133`).
  Refresh rotation already loads the user from the DB (`auth_service.go:236`) — a good place
  to check "disabled" later. `RevokeAllForUser` exists (`auth_service.go:153`).
- **Sign-up gate:** env allowlist `SIGNUP_ALLOWED_EMAILS` (`config.go:71-73`, `:171`;
  `backend/internal/service/signup.go:17-41`; checked in `Register`, `auth_service.go:164`).
  No e-mail verification on sign-up.
- **Row ownership is per user and in SQL.** Most tables have `user_id`. Lessons have
  `owner_id NULL = shared library` (`backend/db/migrations/000017_listening_notebook.up.sql:9`);
  reads use `owner_id IS NULL OR owner_id = $user` (`backend/db/queries/listening.sql:22-24`,
  `:36-37`); delete rule in `CanDeleteLesson` (`backend/internal/service/lesson_service.go:102-108`).
  Nobody can curate the shared library from the app today.
- **Routes:** 49 routes (`backend/internal/handler/testdata/routes.golden:1-49`). All `/api`
  routes need auth except the 6 sign-in routes and `POST /api/client-errors`
  (`backend/internal/handler/routes.go:14-17`). The golden file has columns `auth`, `aiQuota`,
  `authRateLimit`, `bodyLimit32M` — a good place to add a `perm` column.

### Where limits live

| Limit | Where | Scope | Storage |
|---|---|---|---|
| AI requests/day (`AI_DAILY_LIMIT_PER_USER`, default 0 = none) | `middleware/quota.go:15-103`, wired `cmd/api/main.go:73-75`, route list = 11 routes with `aiQuota=true` | per user, UTC day | **memory** (map; `quota.go:23-25`) |
| Azure TTS cache misses/day (`TTS_DAILY_MISS_LIMIT`, default 300) | `handler/listening_handler.go:33-36`, `:300`; `main.go:252-254` | per user, UTC day | **memory** |
| Auth requests/min (`AUTH_RATE_LIMIT_PER_MINUTE`, 20) | `middleware/rate_limit.go:17-39` | per IP | memory |
| Client error reports/min | `routes.go:64` | per IP | memory |

CODE-29: the in-memory counts reset on every restart (each deploy gives everyone a fresh
quota) and each replica counts alone (`quota.go:16-18` says "one API replica is enough";
`docs/optimize-plan.md:87` defers CODE-29). Release on failure already exists
(`quota.go:97-100`) — keep that behaviour.

Over the limit the API answers 429 with a localised message
(`backend/internal/i18n/i18n.go:94`, `:119`, `:145`). The frontend treats 429 as retryable
(`frontend/lib/query-state.ts:37-40`). There is no machine-readable error code in the body.

### Frontend

- One HTTP client: `apiFetch` refreshes once on 401 and else goes to `/login`
  (`frontend/lib/http.ts:35-57`); every error is `ApiError{status,message}` (`http.ts:59-68`).
- Session: `SessionUser` has id, email, bands, lang, daily goal, voice — no role, no plan
  (`frontend/lib/session-store.ts:3-11`). It comes from `GET /api/auth/me`
  (`frontend/lib/auth-api.ts:20-25`; backend DTO `backend/internal/handler/dto.go:44-51`).
- App shell reads `meQuery` and sends errors to `/login`
  (`frontend/components/app-shell.tsx:240`, `:253`). Settings has an Account section
  (`frontend/app/settings/page.tsx:82`). No plan, usage or admin pages.

### Gaps that matter for this work

- Old FKs to `users` have no `ON DELETE CASCADE` (e.g. `refresh_tokens`,
  `pronunciation_attempts`, `000001_init_schema.up.sql:14`, `:35`; noted in
  `docs/optimize-plan.md` E9). Account deletion (a data-protection right) needs this fixed.
- No e-mail verification: one person can make many free accounts once sign-up is open.
- Cookies are `SameSite=Lax` (`backend/internal/handler/auth_handler.go:169`, `:183`). Fine for
  JSON POST admin actions; keep admin writes non-GET.

## Goals

- Owner/admin can manage users, plans, usage and payments from the app, with an audit log.
- Free and Premium plans with per-feature limits that protect AI costs.
- Limits that survive restarts and work with several replicas (fixes CODE-29).
- Learners in Vietnam can pay in VND with a QR bank transfer; payment turns on Premium
  automatically within seconds.
- Later: teachers see the progress of students who joined their class.

## Non-goals (for now)

- Auto-renewing card subscriptions (needs VNPay/MoMo contracts and a registered business).
- App Store / Play billing (web app only).
- Per-seat school invoicing, coupons engine, affiliate system.
- Fine-grained ABAC/policy engine; Postgres row-level security.
- International VAT handling (only if we add a merchant of record later).

## 1. RBAC approach

### Options

| Option | What | Pros | Cons |
|---|---|---|---|
| **A. `users.role` + Go permission map** | One global role per user. `map[Role][]Permission` in code, tested. | Tiny. Readable. Diff-reviewed. No new dependency. | New roles need a deploy (fine: 4 roles). |
| B. `roles`, `permissions`, `role_permissions` tables | Classic RBAC in DB, admin edits roles. | Change without deploy. | More tables, UI and tests for a need we do not have. |
| C. Casbin (+ Echo middleware) | Policy engine with RBAC/ABAC models.[33][34] | Powerful; ready Echo middleware. | New DSL and adapter; overkill for 4 roles; ownership rules still need app code. |

RBAC answers "what can a role do" but not "only their own data" — that needs ownership
checks (ABAC/ReBAC style).[33] We already do ownership in SQL `WHERE user_id = $1`; keep it.

**Recommendation: A.** Deny by default and check on every request on the server, as OWASP
advises.[32] Add a `perm=` column to `routes.golden` so a route without a permission check
fails the route-table test.

### JWT claims vs DB lookup

A role inside a JWT stays true until the token expires; a demoted user keeps the old role.
Short tokens, revoking refresh tokens on demotion, a permission version, or a live check fix
this.[35]

| Option | Effect of a role change | Cost |
|---|---|---|
| Role in JWT | up to 15 min late | none per request |
| Role in JWT + `perm_version` check in DB | at once | 1 DB read per request anyway |
| **No role in JWT; DB read only on admin/teacher routes** | at once | 1 PK read on those routes only (~100 users: trivial) |

**Recommendation:** keep the JWT as it is (`sub` only). A new middleware
`RequirePermission(p)` loads `role, disabled_at` by id and checks the map. Learner routes
stay JWT-only. Paid AI routes already need a DB call for the usage counter (P2); that same
query also rejects disabled users. On demote/disable: revoke all refresh tokens. No cache at
first; add a 30 s in-process cache only if the DB read shows up in latency.

### Roles and permissions

Roles are global. Teacher/student inside a class are *memberships* (P4), not global roles.

| Permission | owner | admin | teacher (P4) | learner |
|---|:-:|:-:|:-:|:-:|
| Use the app (own data) | ✓ | ✓ | ✓ | ✓ |
| `admin.users.read` (list, detail, usage) | ✓ | ✓ | | |
| `admin.users.write` (disable, revoke sessions, reset usage) | ✓ | ✓ | | |
| `admin.users.grant` (give Premium days) | ✓ | ✓ | | |
| `admin.roles.write` (set learner/teacher/admin) | ✓ | | | |
| `admin.plans.write` (edit plan limits/prices) | ✓ | | | |
| `admin.billing.read` (orders, payments) | ✓ | ✓ | | |
| `admin.billing.write` (mark paid by hand, refund) | ✓ | | | |
| `admin.audit.read` | ✓ | ✓ | | |
| `admin.invites.write` | ✓ | ✓ | | |
| `library.write` (shared lessons, question sets) | ✓ | ✓ | | |
| `classes.manage` (own classes) | ✓ | | ✓ | |
| `classes.read_students` (only students in own classes) | ✓ | | ✓ | |

Rules: nobody changes their own role; only an owner makes an admin; the last owner cannot be
demoted or disabled; `role` is never read from a request body except in the owner-only
endpoint.

Free vs Premium is **not** in this table. A learner on Premium has the same permissions and
higher limits.

## 2. Data model (DDL sketch)

The latest migration is `000023_drop_unused_tables`. New ones:

| # | Name | Phase |
|---|---|---|
| 000024 | `rbac_roles_audit` (role, disabled_at, audit_log, FK cascades) | P1 |
| 000025 | `invites` | P1 |
| 000026 | `plans_entitlements_usage` | P2 |
| 000027 | `billing` (orders, payment events) | P3 |
| 000028 | `orgs_classes` | P4 |

```sql
-- 000024 (P1)
ALTER TABLE users
  ADD COLUMN role TEXT NOT NULL DEFAULT 'learner'
    CONSTRAINT users_role_check CHECK (role IN ('owner','admin','teacher','learner')),
  ADD COLUMN disabled_at TIMESTAMPTZ NULL,
  ADD COLUMN last_seen_at TIMESTAMPTZ NULL;   -- updated on refresh, for the admin list

CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    UUID REFERENCES users(id) ON DELETE SET NULL,  -- NULL = system/webhook
  action      TEXT NOT NULL,          -- 'user.role.set', 'subscription.grant', 'order.paid' ...
  target_type TEXT NOT NULL,          -- 'user','order','plan','class'
  target_id   TEXT NOT NULL,
  detail      JSONB NOT NULL DEFAULT '{}',  -- before/after, reason; no secrets, no full bank data
  ip          INET,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_target ON audit_log(target_type, target_id, created_at DESC);
CREATE INDEX idx_audit_actor  ON audit_log(actor_id, created_at DESC);
-- Append-only: sqlc has only INSERT/SELECT for audit_log.
-- Also here: ON DELETE CASCADE for the old FKs to users (needed for account deletion).

-- 000025 (P1)
CREATE TABLE invites (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       TEXT NOT NULL,              -- lower(trim())
  role        TEXT NOT NULL DEFAULT 'learner' CHECK (role IN ('admin','teacher','learner')),
  grant_plan  TEXT NULL,                  -- e.g. 'premium' (P2)
  grant_days  INT  NULL,
  token_hash  TEXT NOT NULL UNIQUE,       -- SHA-256, like reset tokens
  invited_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 000026 (P2)
CREATE TABLE plans (
  code        TEXT PRIMARY KEY,           -- 'free', 'premium'
  name_vi     TEXT NOT NULL,
  name_en     TEXT NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE plan_prices (                -- a plan can be sold for several periods
  id          TEXT PRIMARY KEY,           -- 'premium_1m', 'premium_3m', 'premium_12m'
  plan_code   TEXT NOT NULL REFERENCES plans(code),
  months      INT  NOT NULL CHECK (months > 0),
  price_vnd   BIGINT NOT NULL CHECK (price_vnd >= 0),
  active      BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE plan_limits (
  plan_code   TEXT NOT NULL REFERENCES plans(code),
  metric      TEXT NOT NULL,              -- 'speech_scoring','ai_feedback','ai_lessons','tts_clips'
  period      TEXT NOT NULL CHECK (period IN ('day','month')),
  max_units   INT  NOT NULL,              -- -1 = unlimited (fair-use cap still applies)
  PRIMARY KEY (plan_code, metric)
);
CREATE TABLE subscriptions (              -- one row per paid/granted period block
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_code   TEXT NOT NULL REFERENCES plans(code),
  source      TEXT NOT NULL CHECK (source IN ('payment','grant','trial','invite','org')),
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  order_id    UUID NULL,                  -- FK added in 000027
  canceled_at TIMESTAMPTZ NULL,           -- refund / admin revoke
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_subscriptions_user ON subscriptions(user_id, ends_at DESC);
-- Effective plan = the best plan with starts_at <= now() < ends_at + grace and canceled_at IS NULL,
-- else 'free'. Buying again while active appends a block that starts at the current ends_at.

CREATE TABLE user_limit_overrides (       -- admin exceptions (a tester, a teacher)
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metric      TEXT NOT NULL,
  max_units   INT  NOT NULL,
  expires_at  TIMESTAMPTZ NULL,
  PRIMARY KEY (user_id, metric)
);
CREATE TABLE usage_counters (
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metric       TEXT NOT NULL,
  period_start DATE NOT NULL,             -- UTC day, or first day of the month
  used         INT  NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (user_id, metric, period_start)
);
CREATE TABLE usage_events (               -- cost analytics; trimmed after 180 days
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  metric      TEXT NOT NULL,
  provider    TEXT NOT NULL,              -- 'azure_speech','azure_tts','gemini','openrouter','claude'
  units       NUMERIC NOT NULL,           -- seconds of audio, characters, tokens
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 000027 (P3)
CREATE TABLE payment_orders (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_code   BIGINT NOT NULL UNIQUE,    -- payOS needs an integer order code
  user_id      UUID NOT NULL REFERENCES users(id),   -- keep for accounting; no cascade
  price_id     TEXT NOT NULL REFERENCES plan_prices(id),
  amount_vnd   BIGINT NOT NULL,           -- copied at creation; never re-read from plan_prices
  provider     TEXT NOT NULL,             -- 'payos'
  provider_ref TEXT NULL,                 -- paymentLinkId
  status       TEXT NOT NULL CHECK (status IN ('pending','paid','expired','canceled','refunded','mismatch')),
  paid_at      TIMESTAMPTZ NULL,
  expires_at   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_user ON payment_orders(user_id, created_at DESC);
CREATE INDEX idx_orders_pending ON payment_orders(created_at) WHERE status = 'pending';
CREATE TABLE payment_events (             -- every verified webhook, once
  id            BIGSERIAL PRIMARY KEY,
  provider      TEXT NOT NULL,
  provider_txn  TEXT NOT NULL,            -- payOS reference / SePay id
  order_code    BIGINT NULL,
  amount_vnd    BIGINT NOT NULL,
  payload       JSONB NOT NULL,           -- payer account fields masked before insert
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_txn)
);
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_order_fk
  FOREIGN KEY (order_id) REFERENCES payment_orders(id);

-- 000028 (P4)
CREATE TABLE organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  owner_id UUID NOT NULL REFERENCES users(id),
  seats INT NOT NULL DEFAULT 0,           -- Premium seats paid by the org (0 = none)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NULL REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL = a teacher's own class
  teacher_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  join_code TEXT NOT NULL UNIQUE,         -- short code, can be rotated
  archived_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE class_members (
  class_id UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),   -- joining = consent to share progress
  PRIMARY KEY (class_id, user_id)
);
CREATE INDEX idx_class_members_user ON class_members(user_id);
```

## 3. API changes

### Middleware order

```
RequireAuth (JWT → user id)
  → RequirePermission(p)          admin / teacher routes only (DB: role, disabled_at)
  → Entitlement(metric)           paid AI routes; replaces AIQuota (DB: plan, counter)
  → handler
```

`RouteMiddleware` (`routes.go:20-31`) gets `Perm(p) echo.MiddlewareFunc` and
`Meter(metric) echo.MiddlewareFunc`. The golden file gets `perm=` and `meter=` columns.

### New routes

| Route | Guard | Phase |
|---|---|---|
| `GET /api/me/entitlements` (plan, ends_at, limits, used today/month) | auth | P2 |
| `GET /api/admin/users?q=&role=&plan=&page=` | `admin.users.read` | P1 |
| `GET /api/admin/users/:id` (profile, plan, usage, sessions count, last seen) | `admin.users.read` | P1 |
| `PUT /api/admin/users/:id/role` | `admin.roles.write` | P1 |
| `POST /api/admin/users/:id/disable` · `/enable` · `/revoke-sessions` | `admin.users.write` | P1 |
| `GET /api/admin/audit?target=&actor=` | `admin.audit.read` | P1 |
| `GET/POST/DELETE /api/admin/invites` | `admin.invites.write` | P1 |
| `GET /api/auth/invite/:token` (check) + `register` accepts `inviteToken` | public, auth rate limit | P1 |
| `POST /api/admin/users/:id/grant` `{plan, days, reason}` | `admin.users.grant` | P2 |
| `POST /api/admin/users/:id/usage/reset` `{metric}` | `admin.users.write` | P2 |
| `GET/PUT /api/admin/plans` (limits, prices) | read: `admin.users.read`; write: `admin.plans.write` | P2 |
| `GET /api/admin/usage?from=&to=` (per metric/day, top users) | `admin.users.read` | P2 |
| `GET /api/plans` (public price list) | public | P3 |
| `POST /api/billing/orders` `{priceId}` → checkout URL + QR | auth + per-user rate limit | P3 |
| `GET /api/billing/orders/:id` (poll status) | auth, own order only | P3 |
| `GET /api/billing/history` | auth | P3 |
| `POST /api/billing/webhooks/payos` | **public**, signature check, own rate limit, 64 KB body | P3 |
| `GET /api/admin/orders` · `POST /api/admin/orders/:id/mark-paid` · `/refund` | billing read / write | P3 |
| `POST /api/classes` · `GET /api/classes` · `POST /api/classes/join` `{code}` | auth (+ `classes.manage` to create) | P4 |
| `GET /api/classes/:id/students` · `/students/:uid/progress` | `classes.read_students` + membership check | P4 |
| `DELETE /api/classes/:id/members/me` (leave) | auth | P4 |

### Existing routes

- All 11 `aiQuota=true` routes switch to `Meter(metric)`. Proposed mapping (check each handler
  in P2, some call two services):
  - `speech_scoring`: `POST /api/pronunciation/attempts`, `/pronunciation/word`,
    `/review/words/:id/attempt`, `/notebook/sentences/:id/speak`.
  - `ai_feedback`: `POST /api/coach/sample`, `/pronunciation/attempts/:id/improve`,
    `/ielts/followup`, `POST /api/notebook`, `/notebook/:id/sentences`, `/review/vocab`.
  - `ai_lessons` (per month): `POST /api/lessons/generate`.
  - `tts_clips`: `GET /api/tts` cache misses (keeps the handler-level `Reserve`, now DB-backed).
- `GET /api/auth/me` adds `role` and `plan {code, endsAt}`.
- Shared library writes (`owner_id NULL` lessons, question sets) get `library.write` when we add
  admin curation. Today no route writes them.
- `POST /api/auth/refresh` refuses disabled users and updates `last_seen_at`.

### Error contract

Add a `code` to error bodies (keep `message`):

- `429 {code:"quota_exceeded", metric, limit, resetsAt, upgrade:true}` — daily/monthly limit.
- `403 {code:"plan_required", feature}` — a Premium-only feature.
- `403 {code:"forbidden"}` — missing permission. `403 {code:"account_disabled"}`.

## 4. Entitlements and metering (P2, fixes CODE-29)

**Resolve the plan:** `effective_plan(user) = best active subscription (+3 days grace) else
'free'`; limit = `user_limit_overrides` if present, else `plan_limits`; then
`min(limit, global cap)` where the global cap is today's env `AI_DAILY_LIMIT_PER_USER` kept as
an emergency kill switch.

**Count atomically in Postgres** (one row per user, metric and period; the check and the
increment in one statement, so no race):[37]

```sql
-- name: ReserveUsage :one
INSERT INTO usage_counters (user_id, metric, period_start, used)
VALUES ($1, $2, $3, 1)
ON CONFLICT (user_id, metric, period_start)
DO UPDATE SET used = usage_counters.used + 1
WHERE usage_counters.used < $4          -- $4 = limit
RETURNING used;                          -- no row = over the limit
-- name: ReleaseUsage :exec  (handler failed, as quota.go:97-100 does today)
UPDATE usage_counters SET used = used - 1
WHERE user_id = $1 AND metric = $2 AND period_start = $3 AND used > 0;
```

- Works across restarts and replicas. One small write per AI call (~100 users: nothing).
- Day = UTC day, as today (07:00 Vietnam). Keep it; the copy already says so.
- `usage_events` records provider units (audio seconds, TTS characters, tokens) after each
  call. After 2–4 weeks we know the real cost per learner before we fix prices.
- A daily job deletes counters older than 90 days and events older than 180 days.

**Grace and downgrade:**

- Premium ends → 3 days grace with a banner, then Free limits.
- Downgrade never deletes data. Lessons, notebook, history stay. Only *new* AI calls follow
  Free limits. Premium-only features show the paywall.
- Refund or admin revoke → `canceled_at` set; the effect is immediate (no grace).

**Proposed limits (David decides; tune with `usage_events`):**

| Metric | Free | Premium |
|---|---|---|
| `speech_scoring` | 10 / day | 150 / day (fair use) |
| `ai_feedback` | 5 / day | 60 / day |
| `ai_lessons` | 2 / month | 30 / month |
| `tts_clips` | 100 / day | 500 / day |
| Full mock test (IELTS 3 parts) | 1 / week | unlimited (fair use) |

## 5. Pricing (market reference)

| Product | Price | Source |
|---|---|---|
| Super Duolingo (VN App Store) | 99,000₫/month; 475,000₫/year | [20] |
| ELSA Premium 1 year (VN) | 2,745,000₫ list, 1,749,000₫ promo | [21] |
| Speak (US) | $17.99/month, $83.99/year, 7-day trial | [22] |
| Mate&Me (VN, AI IELTS) | Free 12 AI uses/month; 79,000₫ and 149,000₫/month; 7-day refund | [23] |

**Proposal:** Free forever + Premium **99,000₫/month, 249,000₫/3 months, 799,000₫/year**
(≈33% off monthly). 7-day trial for new accounts *or* 7-day refund (pick one, question 5).
Founding learners: 3 months Premium free (question 6).

## 6. Payments in Vietnam

### Options

| Provider | Who can sign up | Fees | Recurring | Webhook | Fit |
|---|---|---|---|---|---|
| Stripe | Vietnam is not a supported country.[1] | — | — | — | **No** |
| **payOS** (VietQR) | Individuals with one CCCD, no business licence, no contract; bank account name must match.[9] | 600 free tx, then PRO packs from 350₫/tx, no % fee.[8] | No auto-charge (bank transfer per order) | HMAC-SHA256 `signature` with checksum key.[10] | **Best for P3** |
| SePay | Bank account owners; reads bank notifications | Free 50 tx/month; paid plans.[11] | No | POST per transaction; `id` is the dedup key; retries; API-key or HMAC auth.[12][13] | Fallback / reconciliation |
| VNPay gateway | HKD, company or organisation with legal papers.[15] | Contract | Yes, recurring/tokenization spec.[14] | IPN | Later, if auto-renew |
| MoMo | Partner account for companies and HKD.[17] | Contract | Yes, subscription API.[16] | IPN | Later, if auto-renew |
| ZaloPay | Has an individual/HKD seller product; gateway for businesses.[18] | Contract | — | IPN | Not now |
| Paddle (merchant of record) | Sellers anywhere except a sanctions list; no business verification for individuals.[2][4] | 5% + 50¢ per checkout.[3] | Yes | Yes | Only for foreign card buyers |
| Lemon Squeezy | No new sign-ups; shuts down 31 Mar 2027.[5] | — | — | — | **No** |
| Polar (MoR) | Pays out via Stripe Connect Express;[6] Vietnam is on a third-party copy of the list.[7] | — | Yes | Yes | Maybe later, foreign cards |

For a person without a licence: payOS works for Vietnamese buyers paying by bank transfer;
card gateways (VNPay, OnePay, MoMo) need a contract.[19]

Paddle math: 99,000₫ ≈ $3.81 (rate in [20]) → fee ≈ $0.69 ≈ 18%. Too much for a VND monthly
plan; fine for a later USD yearly plan.

**Recommendation:** payOS, prepaid periods, no auto-renew. E-mail reminders 7 and 1 days
before the end; a "Renew" button. Keep the provider behind a small Go interface
(`CreateCheckout`, `VerifyWebhook`, `GetOrder`) so SePay or VNPay can be added.

### Webhook flow

```
1. POST /api/billing/orders {priceId}
   → payment_orders row: status=pending, amount copied, order_code (random 12-digit, unique),
     expires_at = now + 15 min → payOS create link → return checkoutUrl + QR.
2. Learner pays in the bank app. The frontend polls GET /api/billing/orders/:id every 3 s.
   The return URL is only UX: it never changes state.
3. payOS → POST /api/billing/webhooks/payos
   a. Verify signature (HMAC-SHA256, sorted keys, checksum key; constant-time compare). Bad → 401.
   b. One transaction:
      INSERT payment_events ... ON CONFLICT (provider, provider_txn) DO NOTHING
        → nothing inserted = replay → 200, stop.
      SELECT order FOR UPDATE by order_code.
      amount != order.amount → status='mismatch', audit, alert David. 200.
      status != pending → audit 'late_payment' (e.g. expired), alert. 200.
      UPDATE order paid; INSERT subscription block (starts at max(now, current ends_at));
      INSERT audit_log('order.paid', actor NULL).
   c. Answer 200 quickly. Any 5xx → payOS retries; idempotency makes retries safe.
```

**Reconciliation:**

- Every 10 min: pending orders older than 10 min → ask payOS for the order status (catches a
  lost webhook). Expire after 24 h.
- Daily: report paid orders vs payOS list vs bank statement (CSV in admin). Alert on any
  `mismatch` or "money in, no order".
- Manual "mark paid" in admin (owner only, reason required, audit) for a learner who typed a
  wrong transfer memo.

**Refunds:** payOS takes bank transfers; refunds are a manual bank transfer by David. Admin
"Refund" sets `refunded`, cancels the block, writes audit. Policy text in the terms.

**Infra dependency:** webhooks must reach the API over public HTTPS. The home k3s cluster is not
public and the Oracle server is on hold → P3 needs the public server (or a tunnel such as
Cloudflare Tunnel for `/api/billing/webhooks/*` only).

## 7. Legal and tax (high level — ask an accountant)

- **Selling as an individual vs household business (HKD).** From 1 Jan 2026 the lump-sum tax
  for HKD ends; all HKD declare tax.[25] Households and individuals with yearly revenue up to
  1 billion VND pay no VAT and no PIT (Decree 141/2026, from 1 Jan 2026).[24] ~100 learners × a
  few hundred thousand VND is far below that. You still must register/declare: ask.
- HKD must use a payment account in the household's name, separate from the personal one,
  from 2026.[26] payOS needs the bank account name to match the verified name.[9]
- **E-commerce:** the new E-commerce Law 122/2025 takes effect 1 Jul 2026.[31] A website that
  sells may need a notice to the Ministry of Industry and Trade. Ask.
- **Personal data:** the Personal Data Protection Law 91/2025 applies from 1 Jan 2026.[27]
  Decree 356/2025 replaces Decree 13/2023.[28] Fines up to 3 billion VND; up to 5% of revenue
  for cross-border transfer breaches.[29] Small businesses and start-ups may skip the impact
  assessment and DPO duties for 5 years (check if this covers an individual/HKD).[30]
- **What this means for us:**
  - Store no card data (the bank/payOS hold it). Store order code, amount, time, status.
  - payOS webhooks carry the payer's account name and number;[10] mask the number (last 4)
    before saving `payload`; keep the name only if the accountant needs it.
  - Privacy policy + terms (vi/en) with: what we store, why, how long, the AI providers abroad
    (Azure, Gemini, OpenRouter, Claude: audio and text leave Vietnam), refund policy.
  - Consent checkbox at sign-up (data) and at checkout (terms).
  - Account deletion: delete or anonymise learning data; keep orders as accounting records
    (`user_id` kept, e-mail removed) for the period the accountant says.

## 8. Admin console (frontend `/admin`, hidden unless role ≥ admin)

| Screen | Content | Phase |
|---|---|---|
| Users | Search by e-mail; columns role, plan, ends, AI used today, last seen, created. | P1 (plan cols P2) |
| User detail | Profile; role (owner only); disable/enable; revoke sessions; grant Premium N days; reset a counter; recent attempts count; audit of this user. | P1/P2 |
| Invites | Create (e-mail, role, optional Premium days), copy link, revoke, used/expired. | P1 |
| Audit log | Filter by actor, target, action, date. | P1 |
| Plans & limits | Table plan × metric; prices per period; save with reason. | P2 |
| Usage & cost | Per metric per day (chart), top 10 users, provider units → estimated cost. | P2 |
| Orders | List, filters (pending/paid/mismatch), detail with webhook events, mark paid, refund. | P3 |
| Reconciliation | Daily report, download CSV. | P3 |

Use the existing design system (`docs/design-system.md`) and i18n messages; no new library.

## 9. Teachers, organisations, classes (P4)

- A teacher is `users.role = 'teacher'` (set by owner) or any user who owns a class — question 9.
- Teacher creates a class → gets a join code. A student joins with the code (that is the
  consent). The student can leave at any time.
- Teacher sees, read-only: list of students, streak, attempts per week, average scores, band
  estimate, weak sounds/words. Not the raw audio unless the student allows it (later).
- Ownership check in the service: `IsTeacherOfStudent(teacher, student)` via
  `classes JOIN class_members`. Every teacher query takes `teacher_id` and filters by it.
- **Not Postgres RLS:** RLS needs per-request DB settings or roles; the app uses one DB role
  and sqlc.[36] App checks + IDOR tests are simpler here.
- Org seats: an organisation with `seats > 0` gives its members a `subscriptions` block with
  `source='org'` (Premium) while they are members.
- Later: assignments (a question set for the class), class leaderboard.

## 10. Frontend changes

- `SessionUser` gets `role` and `plan {code, endsAt}`; new `entitlementsQuery`
  (`GET /api/me/entitlements`).
- `ApiError` gets `code` (+ `data`). A global handler: `quota_exceeded` or `plan_required` →
  `UpgradeDialog` (no generic error banner).
- New pages: `/plans` (Free vs Premium table, periods), `/billing` (current plan, end date,
  history, renew), `/checkout/[orderId]` (QR, amount, memo, live status, success screen),
  `/admin/*` (section 8), later `/classes`, `/classes/[id]`, `/join/[code]`.
- Usage meter: small "AI hôm nay: 7/10" in Settings → Account and on the dashboard.
- Nav: "Premium" badge/link for Free users; "Admin" item only for admin/owner.
- Copy (vi / en), short:

| Key | vi | en |
|---|---|---|
| `plan.free` | Miễn phí | Free |
| `plan.premium` | Premium | Premium |
| `paywall.quota.title` | Bạn đã dùng hết lượt hôm nay | You have used today's turns |
| `paywall.quota.body` | Nâng cấp Premium để luyện nói thêm. Lượt miễn phí có lại lúc 7 giờ sáng. | Upgrade to Premium to keep practising. Free turns come back at 07:00. |
| `paywall.cta` | Nâng cấp | Upgrade |
| `plans.perMonth` | {price}/tháng | {price}/month |
| `plans.save` | Tiết kiệm {pct}% | Save {pct}% |
| `checkout.scan` | Quét mã QR bằng ứng dụng ngân hàng | Scan the QR code with your bank app |
| `checkout.waiting` | Đang chờ thanh toán… | Waiting for payment… |
| `checkout.done` | Thanh toán thành công. Premium đến {date}. | Payment received. Premium until {date}. |
| `billing.renewSoon` | Premium hết hạn sau {n} ngày | Premium ends in {n} days |

## 11. Security

- **Privilege-escalation tests (P1):** learner → every `/api/admin/*` = 403; admin →
  `PUT role` = 403; owner cannot demote self or the last owner; `role` in register/settings
  bodies is ignored; disabled user: refresh 401, AI routes 403 at once.
- **Route-table guard:** `TestRouteTable` fails if a route under `/api/admin` has no `perm`, or
  if a paid-AI route has no `meter`.
- **IDOR tests (P3/P4):** order of user A not readable by B; teacher cannot read a student who
  is not in their class; leaving a class removes access at once.
- **Webhooks:** signature check before parsing into business logic; constant-time compare;
  reject wrong amount; idempotent on `(provider, provider_txn)`; body limit; per-IP rate limit;
  checksum key in a k8s Secret; tests for bad signature, replay, amount mismatch, late payment,
  unknown order.
- **Audit log** for every admin write, grant, role change, order state change. No secrets or
  full account numbers in `detail`.
- **Free-tier abuse:** add e-mail verification before opening sign-up (Free limits per account
  are worthless if accounts are free to create). Keep the invite/allowlist gate until then.
- **Global spend guard:** a daily total cap per provider (all users) that turns AI routes to 503
  with a friendly message, so one bug cannot burn the Azure budget.

## 12. Existing users

- Migration 000024: everyone gets `role='learner'`, nothing else changes.
- Owner bootstrap: env `OWNER_EMAIL`; at start, if no owner exists, that user becomes owner
  (audited, idempotent, never demotes anyone). David sets it once.
- P2: everyone is on Free; no rows needed (no subscription = Free). Optional: grant founding
  learners Premium for N months with one admin action (question 6).
- `SIGNUP_ALLOWED_EMAILS` keeps working; invites are an extra way in.

## 13. Rollout

| Phase | Scope | Size | Test plan |
|---|---|---|---|
| **P1** RBAC + admin + audit + invites | 000024–25; `RequirePermission`; owner bootstrap; admin users/audit/invites API + pages; refresh refuses disabled; FK cascades | M: ~6–8 days | Unit: permission map table test. Handler: escalation matrix (role × admin route). DB: last-owner rule, audit insert. Golden: `perm` column. Frontend: admin hidden for learner; check-ui + i18n check. |
| **P2** Entitlements + metering | 000026; `Meter` replaces `AIQuota`; TTS counter to DB; `usage_events`; `/me/entitlements`; grant/reset; plans admin; usage meter + paywall dialog (no payment yet: "contact David") | M: ~7–9 days | DB: concurrent `ReserveUsage` (50 goroutines, limit 10 → exactly 10); restart keeps counts; two API instances share counts (CODE-29); release on failure; grace and downgrade dates; golden `meter`. Frontend: 429 `quota_exceeded` → dialog. |
| **P3** Payments (payOS) | 000027; provider interface; orders, webhook, reconcile job, reminders e-mail; plans/billing/checkout pages; admin orders; terms + privacy pages | L: ~10–12 days + business/legal setup | Signature tests with payOS sample data; replay; amount mismatch; lost webhook → reconcile; expiry; renewal stacking; payOS sandbox end-to-end on the public server; manual mark-paid audit. |
| **P4** Orgs/classes | 000028; classes, join codes, teacher views, org seats | L: ~10–14 days | IDOR suite; leave class; seat grant/revoke; teacher sees only aggregates. |

Order: P1 → P2 can ship to the home cluster now. P3 waits for the public server and David's
business decision. P4 waits for a real teacher.

## 14. Risks

| Risk | Mitigation |
|---|---|
| Public server on hold blocks P3 webhooks | Tunnel only the webhook path, or ship P1–P2 first. |
| Free-account farming once sign-up opens | E-mail verification; invite gate; per-IP sign-up limit (exists). |
| Wrong prices vs real AI cost | Measure with `usage_events` for 2–4 weeks before P3. |
| Lost or duplicate webhook | Idempotency key + reconcile job + manual mark-paid. |
| Learner pays wrong amount / wrong memo | `mismatch` status, alert, manual resolve. |
| Tax/legal misstep | Accountant check before taking money (questions 3–4). |
| Role change not applied | Live DB check on admin routes; revoke sessions on demote. |
| Scope creep (teachers, coupons) | Phases; P4 only with a real teacher. |

## 15. Costs

- payOS: 600 free transactions, then from 350₫ per transaction.[8] At ~10 payments/month the free
  pack lasts years.
- SePay (if used): free 50 transactions/month.[11]
- Paddle (only if foreign cards): 5% + 50¢ per checkout.[3]
- Infra: the public server (planned); DB growth is small (counters ~ users × metrics × days).
- AI: unknown per learner today — P2 measures it. The plan limits are the cost control.
- Dev time: ~5–7 weeks for all four phases (P1+P2 ≈ 3 weeks).

## Questions for David

1. **Price:** OK with Premium 99,000₫/month, 249,000₫/3 months, 799,000₫/year? Or another level?
2. **Provider:** payOS (individual, QR transfer, no auto-renew) as the first and only provider?
   Do you need foreign card payments at all (then Paddle/Polar later)?
3. **Business form:** sell as an individual, or register a household business (HKD) first? Will
   you ask an accountant about declaring revenue and the e-commerce notice?
4. **Bank account:** which bank account receives money (payOS gives more free transactions with
   KienlongBank or MSB)?
5. **Trial or refund:** 7-day free trial for new accounts, or 7-day refund, or neither?
6. **Founding learners:** give current learners Premium free for some months? How many?
7. **Premium features:** which are Premium-only (not just higher limits)? Candidates: full mock
   test, AI listening lessons, answer coach, unlimited history.
8. **Free limits:** OK with the limits in section 4 as a start?
9. **Teachers:** who are the first teachers? Can any user create a class, or only users you mark
   as teacher? Should teachers hear students' recordings?
10. **Admins:** besides you, who else gets `admin`?
11. **Public server:** when can the Oracle server go live? P3 needs a public webhook URL.
12. **Sign-up:** open sign-up (with e-mail verification) or stay invite-only after payments?
13. **Data:** OK to keep orders after account deletion for accounting (e-mail removed)?

## Sources

- [1] https://stripe.com/global — Stripe global availability
- [2] https://www.paddle.com/help/start/intro-to-paddle/which-countries-are-supported-by-paddle — Paddle: which countries are supported
- [3] https://www.paddle.com/pricing — Paddle pricing
- [4] https://www.paddle.com/help/start/account-verification/what-is-account-verification — Paddle account verification
- [5] https://docs.lemonsqueezy.com/help/payments/currencies — Lemon Squeezy docs (shutdown notice)
- [6] https://polar.sh/docs/merchant-of-record/supported-countries — Polar supported countries
- [7] https://migratefromlemonsqueezy.com/polar-supported-countries — Polar payout countries list (third party)
- [8] https://payos.vn/bang-gia-payos-2026-goi-mien-phi-goi-pro-va-cach-tinh-phi-tung-giao-dich — payOS pricing 2026
- [9] https://payos.vn/cong-thanh-toan-cho-ca-nhan-khong-can-giay-phep-kinh-doanh-dang-ky-5-phut-bang-cccd — payOS for individuals (CCCD)
- [10] https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature — payOS webhook signature
- [11] https://sepay.vn/bang-gia.html — SePay pricing
- [12] https://developer.sepay.vn/en/sepay-webhooks/tich-hop-webhook — SePay webhook integration
- [13] https://developer.sepay.vn/en/sepay-webhooks/tao-webhook — SePay create webhook (auth options)
- [14] https://sandbox.vnpayment.vn/apis/files/VNPAYGW_RecurringPayment_Techspec2.1.0-VN.pdf — VNPAY recurring payment tech spec
- [15] https://vnpay.vn/dang-ky-vnpay-qr-cho-cua-hang-00izi3uzy80zq — VNPAY registration requirements
- [16] https://developers.momo.vn/v3/vi/docs/payment/api/wallet/subscription — MoMo subscription API
- [17] https://www.tinnhanhchungkhoan.vn/momo-cap-nhat-moi-nhat-ve-giai-phap-nhan-tien-danh-cho-ho-kinh-doanh-post387127.html — MoMo partner account for household business
- [18] https://mc.zalopay.vn/register_guide — ZaloPay merchant registration
- [19] https://www.pocketsflow.com/blog/vi/cong-thanh-toan-cho-ca-nhan — Payment gateways for individuals in VN (2026-12-09)
- [20] https://apppricelens.com/countries/vn/app-store-prices — Vietnam App Store prices (Duolingo)
- [21] https://vn.elsaspeak.com/bao-gia-hoc-phi-elsa-speak — ELSA Speak VN prices
- [22] https://whichlanguageapp.com/apps/speak — Speak pricing (checked Dec 2026)
- [23] https://mateand.me/pricing — Mate&Me pricing (VN)
- [24] https://xaydungchinhsach.chinhphu.vn/nghi-dinh-so-141-2026-nd-cp-quy-dinh-moi-ve-chinh-sach-thue-doi-voi-ho-kinh-doanh-doanh-nghiep-119260430091642895.htm — Decree 141/2026: 1 billion VND threshold
- [25] https://xaydungchinhsach.chinhphu.vn/nhung-viec-can-lam-khi-bo-thue-khoan-119251010134821734.htm — End of lump-sum tax 2026
- [26] https://vnpay.vn/tai-khoan-thanh-toan-ho-kinh-doanh-0xz1anvhceql — Household business payment account 2026
- [27] https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm — Law 91/2025/QH15 Personal Data Protection
- [28] https://www.vnetwork.vn/news/nghi-dinh-356-2025-nd-cp — Decree 356/2025 replaces Decree 13/2023
- [29] https://sav.gov.vn/vi/bai-viet/tai-lieu-gioi-thieu-luat-bao-ve-du-lieu-ca-nhan — PDPL introduction (fines, small business)
- [30] https://vbpl.vn/van-ban/chi-tiet/luat-bao-ve-du-lieu-ca-nhan-so-91-2025-qh15--179252 — PDPL text: 5-year small business option
- [31] https://congbao.chinhphu.vn/van-ban/luat-so-122-2025-qh15-468683/61714.htm — E-commerce Law 122/2025 (effective 2026-07-01)
- [32] https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html — OWASP Authorization Cheat Sheet
- [33] https://casbin.apache.org/docs/access-control-models — Casbin: RBAC vs ABAC vs ReBAC
- [34] https://echo.labstack.com/middleware/casbin-auth — Echo Casbin middleware
- [35] https://www.lochana.co/blog/jwt-permission-changes — JWT permission changes (2026-11-14)
- [36] https://www.postgresql.org/docs/current/ddl-rowsecurity.html — PostgreSQL row security policies
- [37] https://cname.dev.to/deloar_dev/per-plan-usage-limits-in-a-saas-enforced-on-the-server-without-race-conditions-13og — Per-plan usage limits with atomic counters

Sources were read between 2026-12-27 and 2026-12-28. Prices and laws change; check again before
launch.
