# SUB-001 P2 build notes: plans, entitlements, metering, manual payments

Branch `feat/sub-p2-plans` (from `feat/sub-p1-rbac` 12a2cc2). Plan: `SUB-001-subscription-rbac-plan.md`
(business review applied, "Default answers used for the build"). Nothing pushed, merged or deployed.

## Commits

| Commit | What |
|---|---|
| 3cb6a5b | Migration 000026 + `db/queries/billing.sql` + sqlc (v1.31.1) |
| 9a66f2d | Entitlement + billing services, meter middleware (replaces in-memory AI quota and TTS limit, CODE-29), reverse trial, grants, manual orders, admin APIs, `grant-founding` CLI, route golden |
| a46d8f3 | gofmt |
| 2af04d0 | Backend tests (DB and unit) |
| 0ba5415 | Frontend: /upgrade, paywall dialog, locked criteria, Settings meter, renewal banner, admin tabs, user plan card |
| 7638399 | Fixes from the browser review; env.example and README |

## Schema (000026, down migration drops all of it)

- `plans` (free / trial / premium; rank, sold, grace_days: premium 3) and `plan_prices`
  (premium_1m 149,000₫, premium_3m 379,000₫, premium_6m 649,000₫, founding_1m 99,000₫,
  founding_3m 249,000₫). No 12-month plan.
- `plan_limits` (plan × metric × period day / month / total → max_units, -1 = unlimited). Seeded:

  | metric | Free | Trial (7 days) | Premium |
  |---|---|---|---|
  | speech_scoring | 15/day | 80/day | 80/day |
  | ielts_grading (full LLM band report) | 2/day | 25/day | 25/day |
  | mock_tests | 1/month | 3 total | 3/day and 20/month |
  | ai_feedback | 3/day | 30/day | 30/day |
  | ai_lessons | 1/month | 2 total | 10/month |
  | tts_clips (new Azure clips) | 30/day | 300/day | 300/day |

- `subscriptions`: blocks (user, plan, source trial / grant / manual_payment / payment / invite / org,
  campaign, starts_at, ends_at, amount, payment_ref, reason, order_id, created_by). A new
  Premium block starts where the last one ends (stacking). Rows are never deleted.
- `usage_counters` (user, metric, period, period_start, used): the atomic counters.
- `usage_events`: one row per successful call with provider units (seconds / chars / calls)
  for the cost estimate; `covered` = paid by a mock test.
- `app_events`: product events (paywall_shown, upgrade_clicked, renew_banner_clicked,
  checkout_viewed, quota_exceeded, trial_started, order_created, order_paid…).
- `mock_test_sessions`: id, user, expires (3 h), max uses (30), used.
- `payment_orders`: code `SPKxxxxxx` (the transfer reference), price, amount, status
  pending / paid / expired / canceled / refunded / mismatch, payment_ref, expires (3 days).

Checked: up → down 1 → up gives the same `pg_dump` (scratch `sub2-migrate.sh`); `sqlc generate`
with v1.31.1 gives no diff.

## Metering design

- **Effective plan** = the best block covering now (Premium > Trial > Free), or a Premium block
  ended less than 3 days ago (grace, Premium limits). Trial has no grace. Downgrade deletes nothing.
- **Reserve** = one SQL statement per limit: `INSERT … ON CONFLICT DO UPDATE SET used = used + 1
  WHERE used < max RETURNING used`. No row back = over the limit. A metric with two limits
  (premium mock tests: day + month) runs both in one transaction; when the second refuses the
  first is rolled back. Day = UTC day (07:00 Vietnam), month = UTC month, total = the plan block.
- **Release**: if the upstream call fails (handler error, status ≥ 500 / 502 etc.), the unit is
  given back (`used = greatest(used - 1, 0)`), as before ("failed calls don't count").
- **Fail closed**: if the counters can't be read → 503 `metering_unavailable`. AI calls cost money.
- **Over the limit** → 429 `{code: "quota_exceeded", message (vi/en, existing style), metric,
  period, limit, plan, resetsAt, upgrade: true}` and a `quota_exceeded` app event.
- **ielts_grading** is taken in the handler only for answers with an LLM step. Over the limit the
  answer is still scored: Pronunciation band + fluency; the 3 LLM criteria are `not_assessed`
  with reason `plan_limit`; no overall band; the report shows a locked card with an upgrade link.
  A failed LLM grading gives the unit back (`OnGraded(false)`).
- **tts_clips** is taken only on a TTS cache miss; 429 keeps the old text so the app keeps falling
  back to the browser voice (the paywall dialog does not open for TTS).
- **Mock tests**: `POST /api/ielts/mock-tests` takes one `mock_tests` unit and returns a session.
  Answers and follow-ups sent with `X-Mock-Test-Id` use the session (max 30 uses, 3 h) instead of
  the other limits (`MeterOrMock`). Over the mock limit the test goes back to the intro and the
  paywall opens.
- **Env**: `AI_DAILY_LIMIT_PER_USER` (default 0) and `TTS_DAILY_MISS_LIMIT` (default 300) are
  kept as emergency caps on top of the per-day plan limits (documented in README / env.example).
- Clean-up: counters older than 90 days, usage events older than 180 days, daily.

## Reverse trial, grace, founding learners

- Every new sign-up gets 7 days of Trial (Premium limits, 3 mock tests in total) right after the
  account is made (both sign-up paths; once per account; a failure only logs).
- Founding grant: `./api grant-founding` (dry run lists who would get it) and
  `./api grant-founding --yes [--days 30]` gives every enabled account without one 30 days of
  Premium (campaign `founding`), audited per user, idempotent. **Not run.** It also opens the
  founding prices for that learner for 30 days.

## Routes

Learner (RequireAuth):

| Route | |
|---|---|
| `GET /api/me/entitlements` | plan, dates, grace, usage per limit, renewal banner |
| `GET /api/billing/plans` | active prices (founding ones only when eligible), limits, payments on/off, bank, my orders |
| `GET /api/billing/orders`, `POST /api/billing/orders {priceId}` | order + VietQR data (BIN, account, name, amount, content = code, img.vietqr.io quick-link URL); reuses an open order for the same price; max 3 open; 503 `payments_off` when BANK_* is empty |
| `POST /api/events {name, props}` | whitelisted product events, props ≤ 1 KB |
| `POST /api/ielts/mock-tests` | starts a mock test (metered `mock_tests`) |

Admin (RequireAuth + Perm, all in the route golden and the guard test):

| Route | Permission | Owner | Admin |
|---|---|---|---|
| `GET /api/admin/overview` | admin.billing.read | ✓ | ✓ |
| `GET /api/admin/usage?days=` | admin.billing.read | ✓ | ✓ |
| `GET /api/admin/plans` | admin.users.read | ✓ | ✓ |
| `PUT /api/admin/plans` (limits, prices, reason) | admin.plans.write | ✓ | – |
| `GET /api/admin/orders?status=&q=&page=` | admin.billing.read | ✓ | ✓ |
| `POST /api/admin/orders/:id/mark-paid {paymentRef, reason}` | admin.billing.write | ✓ | – |
| `POST /api/admin/orders/:id/cancel` | admin.billing.write | ✓ | – |
| `GET /api/admin/users/:id/billing` | admin.users.read | ✓ | ✓ |
| `POST /api/admin/users/:id/grant {plan, days, reason, amountVnd?, paymentRef?}` | admin.users.grant | ✓ | ✓ |
| `POST /api/admin/users/:id/usage/reset {metric}` | admin.users.write | ✓ | ✓ |

Grant / reset follow the P1 rule (not yourself, not an equal or higher role). Every write is one
transaction with its audit row (`subscription.grant`, `usage.reset`, `plans.update`,
`order.paid`, `order.cancel`). Mark paid locks the order row: a second call answers
`alreadyPaid: true` and adds nothing. Overview KPIs (sign-ups, activation 72 h, D1/D7/D30,
active, trial→paid, renewal, revenue from paid orders and paid grants, paywall funnel, AI cost
per active user, users above 200,000₫ AI cost this month) are SQL.

## Frontend

- `/upgrade`: current plan, prices (3-month = hero; founding prices when eligible), Free vs
  Premium table, bank transfer box with the VietQR Quick Link image
  (`https://img.vietqr.io/image/<BIN>-<ACC>-compact2.png?amount=&addInfo=&accountName=`), copy
  buttons, order list; "not available yet" when payments are off. CSP: `img-src` gains
  `https://img.vietqr.io` only. No new dependency.
- Paywall: `lib/http.ts` fires a `speakup:quota` event for every 429 `quota_exceeded`; a native
  `<dialog>` (focus trapped, Escape closes) in the app shell shows it. Not for TTS.
- IELTS report: locked criteria card (reason `plan_limit`) with the upgrade link.
- Settings → Plan and usage: one meter per limit (`role="meter"`), plan and end / grace date.
- Renewal banner in the shell: T-7…T-1, last day, grace, trial ends soon / last day; "hide until
  tomorrow". E-mail reminders: later (no mail infrastructure yet; P3).
- Admin: tabs Overview, Users, Orders, Plans & limits, Usage & cost, Invites, Audit log; user
  page gets a plan card (grant days with reason / amount / transaction id, reset per metric,
  plan blocks). Owner-only actions are shown read-only for admins.
- vi + en for everything (`messages/*/billing.ts`).

## Tests and checks (all run on 2026-12-28)

- `GOWORK=off go vet ./...`: clean. `gofmt -l .`: clean.
- `CI_REQUIRE_DB=1 TEST_DATABASE_URL=… go test -race ./...`: all packages ok. New:
  - 50 parallel reserves at limit-1 → exactly 1 ok, 49 quota; fresh counter → exactly 15 of 50.
  - Release refunds, never below 0; a second service instance sees the same count.
  - UTC day / month rollover on a fake clock (23:59:59 → 00:00).
  - Trial (once per account, 3 mock tests total, last-day banner, no grace) → Premium grant →
    T-8 none / T-7 / last day / grace day 1 (Premium limits) → Free after 3 days, rows kept.
  - Premium mock day + month limits roll back each other.
  - Emergency cap; mock session (only its own user, max uses, release, expiry).
  - Grant stacking, manual payment source, guards (self, other admin, owner, reason, days,
    plan, unknown user), audit counts; reset guards.
  - Orders: reuse, VietQR URL, founding needs a grant, unknown price, 4 parallel mark-paid →
    1 block / 1 audit / 3 alreadyPaid, cancel rules, payments off, revenue in overview.
  - Founding eligibility window; usage cost report.
  - API on the real router: sign-up → trial entitlements DTO (exact keys), plans DTO,
    payments_off, events whitelist, real 429 body (vi) before the handler, mock start 201 then
    429; admin privilege matrix for every new route, mark paid idempotent over HTTP.
  - Grading lock (partial result, no LLM call) and `OnGraded(false)` on LLM failure.
  - Meter middleware: body, release on 5xx/error, fail closed, mock header, messages vi/en.
  - TTS: limit via the meter, failed miss not counted, cached clips free.
- Route golden regenerated (`meter=` column replaces `aiQuota=`; admin routes 11 → 21).
- `govulncheck@latest`: no vulnerabilities found.
- Frontend: `tsc` clean, `eslint` clean, `check-ui` OK, `npm test` 408/408 (new
  `scripts/billing.test.mjs`: meter, rows, banner, prices, paywall rule, orders), `next build` OK.
- Browser (dev server + mock, `~/.hermes/cache/scratch/subp2-ui/billing-mock.js` on top of the P1
  mock): /upgrade at 1280 en and 390 vi (free, trial with founding prices, VietQR image loads
  under the CSP), trial banner on home 390 vi, Settings meter 390 vi, paywall dialog 390 vi
  (focus on "Later", event sent), locked criteria on /history/a1 390 vi, admin Overview /
  Orders / Plans at 1280 en, user plan card 390 vi. No horizontal overflow at 390.

## Review fixes (round 2, 2026-12-28)

Merged `feat/sub-p1-rbac` twice (c10f65b, then a4773a2): single-owner index, append-only
audit trigger (actor clear only via the FK), invite token in POST/fragment, actor re-check
FOR SHARE. DB tests create at most one owner and never update audit rows.

- **Disabled accounts (CRIT 1).** `Reserve` reads `users.disabled_at` inside its transaction →
  `ErrAccountDisabled` → 403 `account_disabled` (middleware `ReserveErrorResponse`), also for
  the in-handler TTS and IELTS-grading reserves, `POST /ielts/mock-tests`, `UseMock` (the
  session query joins users), `CreateOrder` (user row FOR UPDATE), `POST /events`,
  `POST /me/accept-terms`. Live test on the real router: every metered route of the golden
  answers 403 for a disabled learner with a valid token, even with a running mock-test id;
  no counter moves.
- **Terms before paying (CRIT 2).** `CreateOrder` refuses with 403 `terms_required` while
  `users.terms_accepted_at` is NULL. `POST /api/me/accept-terms {version}` (must equal
  `TermsVersion`) stores time + version and writes a `terms.accept` audit row with the learner
  as actor. `/billing/plans` returns `termsAccepted`/`termsVersion`; /upgrade shows the consent
  box (links outside the label, as at sign-up) only when needed and accepts before the order.
- **(a) Refunds.** Only a typed provider failure (`service.ErrUpstream`, wrapped by Azure
  scoring/TTS and the LLM completers) on a request that is not canceled gives the unit back
  (`service.IsUpstreamFailure`). Kept: Azure "no speech" 422 (billed), a client gone after the
  provider answered, save errors after the call, plain 4xx. The save step runs on
  `context.WithoutCancel`.
- **(b) Mock tests.** One session covers 14 calls (9 answers + 2 follow-ups + 3 retries) for
  3 h, and only IELTS answers (`taskType` part1/part2/part3/full_test) and `/ielts/followup`;
  a shadowing drill with the header is metered normally. The frontend sends the header only
  on those paths (`mockTestHeader`) and clears the id when the report shows (after the last
  upload) and on unmount.
- **(c)** A grant with `amountVnd > 0` needs `admin.billing.write` (owner); the admin UI shows
  the amount/reference fields to the owner only.
- **(d) Mark paid** needs `paymentRef` and `amountVnd == order.amount_vnd`, else 409 `mismatch`
  with a committed `order.mismatch` audit row. Canceled/expired orders → 409 `order_closed`;
  the owner records the transfer as a grant with the amount (hint in Admin → Orders).
- **(e) Revoke** `POST /api/admin/users/:id/subscriptions/:sid/revoke {reason}` (owner):
  `canceled_at` now, no grace, audited `subscription.revoke`; button on the user page.
- **(f) Orders** are created in one transaction with the user row FOR UPDATE: 20 parallel
  requests → one pending order per price, never more than `MaxOpenOrders`.
- **(g) Events:** allowed names only, flat props (≤ 10 keys, string ≤ 100 / number / bool,
  ≤ 1 KB), 60 per learner per minute (429 `rate_limited`); funnel KPIs count distinct users;
  the locked-criteria card sends `paywall_shown` once per browser session. Product events are
  kept 90 days, deleted by the hourly clean-up (now hourly, was daily), which also deletes
  mock-test sessions expired for a day.
- **(h) Kill switch:** `AI_DAILY_LIMIT_PER_USER` is one `ai_total` counter per learner per UTC
  day across all AI metrics (not TTS), checked in the same transaction; over it → 429 with
  `upgrade: false`. `TTS_DAILY_MISS_LIMIT` still caps the TTS plan limit.
- **(i) grant-founding:** refused once a founding grant exists unless `--again`; the first real
  run stores `--created-before` (default now) in `billing_settings.founding_cutoff` and every
  later run uses the stored cutoff.
- **(j) BANK_*** validated at start-up (BIN 6 digits, account 4–19 digits, name A–Z/space/dot
  capitals ≤ 50, `BANK_NAME` ≤ 60); invalid → payments off and a log line with the reason.
  `BANK_NAME` is shown on /upgrade and in the VietQR data.
- **(k)** Paywall and trial copy take their numbers from the live plan limits
  (`planCopyParams`).
- **Nits:** banner dismiss key uses the local date; a grading lock caused by a usage-store
  error says "couldn't check your plan — try again in a moment" (`usage_unavailable`);
  `usage_counters.metric` has a CHECK (incl. `ai_total`).

Checks after the second P1 merge: migrations 24→26 down/up and 26 down/up on the throwaway DB;
`sqlc diff` clean; `go vet` clean; `go test -race -count=1 ./...` with `CI_REQUIRE_DB=1` all
green; govulncheck: no vulnerabilities; frontend tsc, eslint, check-ui OK, `npm test`
414/414, `next build` OK. Browser (mock): consent box on /upgrade (390 vi, 1280 en; focus and
`aria-invalid` on a missing tick; accept-terms then order), paywall copy with live numbers,
trial note, Admin → Orders amount field / 409 mismatch / closed-order hint, user page revoke
(owner) and no money fields for an admin. New tests: `internal/service/billing_review_db_test.go`,
`internal/handler/billing_review_db_test.go`, meter/TTS/founding unit tests,
`scripts/billing.test.mjs` (header scope, local date, live-limit copy).

## Re-review suggestions (round 3, 2026-12-28)

- **S1 refunds on AI routes.** Coach (`/coach/sample`, improve) and examiner (`/ielts/followup`)
  errors are now `<feature error>: <ErrUpstream>: <cause>` (`unavailable()`), so the meter sees
  the typed provider failure; an unusable (unparseable) reply counts as a failed call too.
  `/review/vocab` wraps the enricher's cause (`ErrVocabUnenriched: ErrUpstream: …`); a save
  error after the call keeps the unit. "No AI provider configured" and a mock-test start that
  fails after the meter took the unit are `ErrNotDelivered` and refunded too
  (`service.IsRefundable`). A covered follow-up whose provider fails gives the session use back.
  DB tests with a failing fake LLM / enricher on the real router: `/coach/sample`,
  `/ielts/followup`, `/review/vocab` → 503 and `ai_feedback` stays 0 (also with no provider);
  mock follow-up → session uses 0; mock start failure → `mock_tests` unit back.
- **S2 /upgrade on phones.** A price tapped without the consent tick scrolls the consent box
  to the middle (`scrollIntoView({block: "center"})`), then focuses the checkbox without a
  second scroll. Checked at 390×844 vi: box 329–566 px, error line visible, tab bar from 773 px.
- **S3 kill switch and mock tests.** With `AI_DAILY_LIMIT_PER_USER` set, each covered call takes
  an `ai_total` unit in the same transaction as the session use (no plan metric); over the cap
  → 429 without an upgrade hint and the session use is not taken; a refund gives both back.
- **Nits.** Client events: advisory lock per learner + count-and-insert in one transaction
  (`LockUserEvents` + `InsertClientEvent`), and only `source = 'client'` rows count (new
  `app_events.source` column in 000026; server events such as `quota_exceeded` are free).
  `BANK_NAME` length is counted in characters.

Checks: `sqlc diff` clean, `go vet` clean, 000026 down/up, `go test -race -count=1 ./...` with
`CI_REQUIRE_DB=1` green, govulncheck clean; frontend tsc, eslint, check-ui OK, `npm test`
414/414, `next build` OK.

## Left for later / known gaps

- payOS webhook (P3), e-mail reminders (P3), teachers / org plans (P4).
- Order expiry is computed on read (`expired`); no job flips the status.
- `ai_lessons` trial limit is 2 in total (the defaults table gave none for trial).
- Answers retried after the mock-test report shows are metered normally (the id is cleared).
- Disabled-account checks live in the metering/ordering paths; non-metered routes still rely
  on P1's token rules.

## Decisions for David

1. Founding grant: run `./api grant-founding --yes` at launch? 30 days for everyone enabled?
2. Bank account for BANK_BIN / BANK_ACCOUNT_NO / BANK_ACCOUNT_NAME.
3. Admins may grant Premium days and reset counters; only the owner edits plans/prices and
   marks orders paid. OK?
4. Metering fails closed (503 when Postgres can't count). OK, or fail open for paid users?
5. Kill switches kept: `AI_DAILY_LIMIT_PER_USER` (total AI calls/day, 0 = off) and `TTS_DAILY_MISS_LIMIT` 300.
6. Trial `ai_lessons` = 2 total; Premium mock tests 3/day + 20/month.
7. Terms version `2026-12-draft` is what existing users accept before paying; bump it when the legal text is final.
8. Closed (canceled/expired) orders cannot be marked paid: the owner records a late transfer as a grant with the amount. OK?
