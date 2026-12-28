# SUB-001 Subscriptions, roles (RBAC), plan limits and payments

P2 status (2026-12-28): built on branch `feat/sub-p2-plans`, not merged; see [SUB-001-P2-notes.md](SUB-001-P2-notes.md).

P3 status (2026-12-28): payOS polling-first + webhook, reconcile job, renewal reminder e-mails built on branch `feat/sub-p3-payos` without real credentials, not merged; see [SUB-001-P3-notes.md](SUB-001-P3-notes.md).

P4 status (2026-12-28): teachers (owner-marked), classes, join codes with consent, summary-only class progress built on branch `feat/sub-p4-classes` (organisations/seats not built), not merged; see [SUB-001-P4-notes.md](SUB-001-P4-notes.md).

Status: plan only (branch `plan/subscription-rbac`). No code yet. Decisions needed: see
[Questions for David](#questions-for-david). **Business review applied 2026-12-28** (see next
section). The build uses the [default answers](#default-answers-used-for-the-build) until David
confirms or changes them. Text changed by the review is marked **[BR]**; replaced text is kept
~~struck through~~.

## Business review (2026-12-28)

Reviewer view: growth/product for an edtech subscription business in Southeast Asia. Prices,
provider costs and laws were checked on 2026-12-27/28 (sources [38]–[60]). Cost figures are
**estimates** until `usage_events` gives real numbers; treat them as an order of magnitude.

### Verdict in 6 lines

1. **Model is right: B2C freemium first**, not paid-only and not centres first. Keep teachers
   (P4) as a later *channel* (individual IELTS tutors), not a product line.
2. **99,000₫/month is too cheap for an IELTS AI-scoring product** at paid-API costs. Recommend
   **149,000₫ / 1 month, 379,000₫ / 3 months (the hero "exam sprint"), 649,000₫ / 6 months**; no
   12-month plan at launch. Founding learners keep 99,000₫ / 249,000₫.
3. **The value metric is the AI band report** (4 IELTS criteria, LLM-graded) and **mock tests**,
   not raw scoring minutes. Keep cheap, habit-forming features (shadowing score, listening,
   dictation, My words, games, mouth shapes, sound pairs) generous on Free; gate the expensive
   LLM grading and mock tests.
4. **Biggest hidden blocker: the current AI stack cannot be sold.** The Claude bridge uses
   David's personal subscription (forbidden for serving other users [46][47]); Gemini free tier
   and some OpenRouter `:free` providers train on/keep prompts [43][45] and cap volume (50
   req/day [44]); Azure F0 is 1 concurrent call and 5 audio hours/month [38]. Paid users need
   paid APIs → this is the real cost base and a **gate before the first paid order**.
5. **Start charging before payOS and before the public server:** P2 + a manual VietQR page +
   admin "grant with payment ref". payOS can then be added **polling-first** (outbound calls
   only [58]), so the webhook/public server is not on the critical path.
6. **No auto-renew = renewal is the business.** Track renewal rate per expiring cohort; send
   reminders at T-7/T-3/T-1/T0/grace; tie plan length to the learner's exam date.

### P1 impact (builder is on P1 now)

P1 scope is **unchanged in substance**; three small **additive** items (if 000024/000025 are
already written, put them in 000026 instead — nothing breaks either way):

| # | Add | Why |
|---|---|---|
| P1-a | `invites.label TEXT NULL` (e.g. `founding`, `tutor:lan`, `referral`) copied to `users.signup_source TEXT NULL` on register | Cohort/channel attribution for conversion and retention later; impossible to backfill. |
| P1-b | `users.terms_accepted_at TIMESTAMPTZ NULL`, `users.terms_version TEXT NULL`; invite sign-up page has a consent checkbox (terms + privacy + "I am 16+ or have a parent's consent") | PDPL consent record (Law 91/2025 [27]); needed before any paid order. |
| P1-c | Admin Users list: columns `activated` (≥1 scored attempt) and `attempts 7d`, read-only from existing `pronunciation_attempts` | The 100-learner pilot needs activation/engagement visibility from day 1. |

No P1 item is removed. Nobody but David gets `admin` (default Q10).

### 1. Business model — who pays in Vietnam

| Segment | Who pays | Willingness | Fit now |
|---|---|---|---|
| University students / young workers (IELTS 5.5–7.0 for graduation, scholarships, jobs) | Themselves, small amounts, bank-app QR | Medium; price-sensitive; pay in exam season | **Core — target first** |
| High-school students (IELTS for university admission) | Parents | High for centres (6–25 M₫/course [55]), low for "an app" unless there is a report | Later: parent-readable progress report |
| Individual IELTS tutors (gia sư) with 10–30 students | Tutor or students | Want homework + speaking practice between lessons | **P4 channel**: free Premium for the tutor, founding price for their students |
| IELTS centres | Centre (needs VAT invoice, contract, sales visits) | High per deal, slow | **No** until HKD/company + a salesperson exist |

- **Freemium beats paid-only** for a brand nobody knows yet: Vietnamese buyers are wary of small
  unknown sellers; the free tier and an automatic trial are the trust builder. Paid-only would
  cap the funnel at the 100 invited learners.
- **Anchor:** the IELTS test fee is 4,664,000₫ [56]; a 1:1 online tutor costs ~260–300k₫ per
  session locally [54] or $11–58 per 50 min on Preply [52][53]. "Less than one tutor lesson per
  month" is the price story.

### 2. Pricing (VND) — recommendation

Market (VN, Dec 2026): Speak 249,000₫/month, 1.299–2.299 M₫/year [48]; Corodomo Plus
179,000₫/month [51]; Mate&Me 79,000₫/149,000₫ per month [23]; ELSA Premium 1 year list
2,745,000₫, promo 699–799k₫ [49]; Prep AI practice pack 1,500,000₫/year, 3-month IELTS Pro on
App Store 599,000₫ [50]; Super Duolingo 99,000₫/month [20]; BandCheck $3.99/month [52].

| Plan | Price | Per day | Notes |
|---|---|---|---|
| Free | 0₫ | — | Forever; limits below |
| Premium 1 month | **149,000₫** | ~5.0k₫ | Entry, "thử 1 tháng" |
| Premium 3 months | **379,000₫** | ~4.2k₫ | **Hero plan** ("Gói luyện thi 3 tháng", save 15%) — IELTS prep runs 2–4 months before a test date |
| Premium 6 months | **649,000₫** | ~3.6k₫ | Save 27%; for slow learners/two attempts |
| 12 months | not sold at launch | — | Locks a fixed price for a year while Gemini Flash list price doubles on 2027-01-01 [42]; add later at ~990,000₫ when costs are measured |
| Founding (current invited learners, buy within 30 days of launch) | **99,000₫ / 1 month, 249,000₫ / 3 months**, price kept on renewals for 12 months | | Rewards early users; keeps the "under 100k" anchor for them only |

- Endings in 9 (149k, 379k, 649k) are the local norm. Always show "≈ 4.200₫/ngày" on the 3-month
  card.
- **No separate student discount:** the price is already student-level and student-ID checks are
  manual work. Use founding price, referral (+7 days for both people) and tutor codes instead.
- **Trial vs refund: both, cheap versions.** A 7-day **reverse trial** (Premium starts
  automatically on the first sign-up, then drops to Free; no payment data needed since there is
  no auto-renew) gives the "aha" (first full band report and a mock test). Plus a **7-day refund
  on the first order only**, by request, manual bank transfer back. Refunds will be rare;
  the promise removes the "is this a scam?" doubt.

### 3. Free vs Premium and unit economics

**Cost assumptions** (USD→VND 26,100 [57]): Azure pronunciation assessment billed as speech to
text, $1/audio hour [39][40], **plus** the prosody add-on, which Azure lists as an extra
per-hour feature [38] — assume **$1.6/h total (~11.6₫/s)** until the invoice shows the real
figure. Gemini Flash paid tier from 2027-01-01: $1.50 input / $7.50 output per 1M tokens [42].
Azure neural TTS $15 per 1M characters [41]. The rubric prompt is ~25 KB (~6k tokens).

| Unit | As built today (paid APIs) | After cost work* |
|---|---|---|
| Shadowing / word attempt (~6 s audio, no LLM) | ~70₫ | ~70₫ (~45₫ if prosody is off for drills) |
| IELTS answer, full band (~30 s audio + 1 LLM grading) | ~900₫ | ~550₫ |
| Mock test (4 P1 + P2 talk + 3 P3 + 2 follow-ups ≈ 375 s audio, ~14 LLM calls) | ~12,000₫ | ~7,000₫ |
| AI feedback call (coach sample, improve, notebook, vocab, follow-up) | ~300₫ | ~200₫ |
| AI listening lesson (LLM + ~1,500 TTS chars) | ~1,500₫ | ~1,500₫ |
| TTS cache miss (~100 chars) | ~40₫ | ~40₫ |

\* Cost work (P2, small): cache the static rubric prompt (Gemini implicit/explicit caching),
thinking level low, cap output tokens, compact JSON; prosody only where the band needs it.

| Persona / month | Usage | Cost (tuned) | Cost (as built) | Margin at 149k | Margin at 99k |
|---|---|---|---|---|---|
| Free, active (8 days) | 80 drills, 16 full reports, 20 pronunciation-only IELTS answers, 1 mock, 10 feedback, 100 TTS misses | ~34k₫ | ~46k₫ | — (CAC) | — |
| Premium, typical (10 days) | 200 drills, 40 full reports, 2 mocks, 15 feedback, 150 TTS, 1 lesson | **~61k₫** | ~86k₫ | **~59%** (42% as built) | 38% (13%) |
| Premium, heavy (20 days) | 400 drills, 100 full reports, 6 mocks, 40 feedback, 300 TTS, 3 lessons | ~150k₫ | ~218k₫ | ~0% (−46%) | −52% |

payOS fee: 0₫ for the first 600 orders, then ~350₫/order [8] (<0.3% of 149k) — negligible.
**Conclusion:** 99k only works with tight limits and the cost work; 149k + the cost work +
Premium fair-use caps gives a blended gross margin around 40–60%. Heavy users are bounded by the
daily caps below plus a per-user monthly cost alert (est. AI cost > 200k₫ → admin alert).

**Paywall placement (recommended):**

| Feature | Free | Premium |
|---|---|---|
| Shadowing with pronunciation score, word drills, sound pairs, mouth shapes | `speech_scoring` 15/day | 80/day |
| IELTS Part 1–3 answer: Pronunciation + Fluency band (computed in code, no LLM) | inside `speech_scoring` | inside `speech_scoring` |
| **Full 4-criteria AI band report** (LLM: FC, LR, GRA + feedback) — new metric `ielts_grading` | **2/day**; over the limit the answer still shows Pronunciation/Fluency and a locked LR/GRA card ("Mở khoá với Premium") | 25/day |
| **Mock test** (3 parts, band report) — new metric `mock_tests` | **1/month** | 20/month, max 3/day |
| AI feedback: sample answer, improve, notebook, vocab, live-examiner follow-ups (`ai_feedback`) | 3/day | 30/day |
| AI listening lessons (`ai_lessons`) | 1/month | 10/month |
| New TTS clips (`tts_clips`, cache misses; browser voice after the limit) | 30/day | 300/day |
| Listening library, dictation, My words (SRS), games, progress, history | unlimited (no AI cost) | unlimited |
| Own data (history, notebook, lessons) | never paywalled | — |

The paywall triggers where intent is highest: after a learner sees a partial band on an IELTS
answer, and when they try a second mock test in a month. Trial (`plans.code='trial'`, not sold)
= Premium limits except `mock_tests` 3 in total for the 7 days.

### 4. Payments

- **payOS first** (as planned), **but polling-first**: create the link, then the order page and a
  10-min job call `GET /v2/payment-requests/{id}` [58]. Outbound HTTPS only → works from the home
  cluster; the webhook becomes an optimisation once the public server is live.
- **Before payOS (start of revenue):** a "Chuyển khoản" page showing a VietQR Quick Link image
  with the exact amount and a memo `SPK<6-char code>` [59] + admin grant with `amountVnd`,
  `paymentRef`. David matches the bank notification by memo (≤100 learners: minutes per week).
- VietQR is scannable from every bank app and from MoMo/ZaloPay, so no wallet contract is needed
  now. VNPay/MoMo only with an HKD **and** evidence that renewals are lost for lack of auto-pay.
- **Renewal strategy (no auto-renew):** e-mail + in-app banner at T-7, T-3, T-1, T0, grace day 3;
  renew in the last 7 days or in grace → **+3 bonus days** (no price discount, so learners do not
  learn to wait for deals). Ask the **target exam date** at onboarding and suggest the plan that
  covers it ("Còn 52 ngày đến ngày thi → gói 3 tháng"). Win-back at +14 days: one free mock
  credit. Zalo is the channel people actually read; Zalo OA/ZNS needs a verified business →
  later. For the pilot, a Zalo group run by David.

### 5. Launch sequencing (revenue view)

P1 → P2 is right. Changes:

1. **Charging gate (no code, before the first paid order):** paid LLM tier (Gemini paid project
   or OpenRouter paid with ZDR routing), Azure S0, Claude bridge removed from the production
   chain, terms/privacy/refund pages (vi/en), accountant call (Q3).
2. **P2 = "start charging" release:** metering + entitlements + paywall dialog + reverse trial +
   founding grant + manual VietQR page + grant with payment fields + `app_events` + admin KPI
   overview. Charge here.
3. **P3 payOS polling-first**, reminders e-mail, billing pages; webhook when the server is public.
4. **P4 teachers** only after ≥1 tutor with ≥10 students asks **and** ≥20 paying learners.

### 6. Risks (added to section 14)

- **Free-tier farming:** e-mail verification before open sign-up; one trial per normalised
  e-mail (lowercase, strip `+tag`, strip dots for gmail.com); disposable-domain blocklist;
  per-IP sign-up limit (exists).
- **Account sharing** (common in VN): Premium max 3 active sessions; admin shows session count;
  daily caps bound the cost anyway.
- **Refunds/chargebacks:** bank transfers have no card chargeback; the risks are wrong memo/amount
  and bank "tra soát" requests → `mismatch` status, keep masked payer data, written refund policy.
- **Tax/legal:** individual selling must still declare (≤1 billion ₫/year: no VAT/PIT [24]);
  e-commerce notice for a selling website [31]; accounting records kept ≥10 years [60].
- **Claims:** call it "band ước tính (AI)", never an official IELTS score; no band-outcome
  guarantee; footer "IELTS is a registered trademark of its owners; SpeakUp is not affiliated".
- **Minors and voice data:** learners may be under 18; consent checkbox with parent clause;
  voice recordings may count as sensitive (biometric) data — ask; keep `AUDIO_RETENTION_DAYS`
  at 90 and say so in the privacy policy; list the foreign AI processors.
- **Cost shock:** Gemini Flash list price doubles on 2027-01-01 [42] → no 12-month plan, global
  spend guard (section 11), per-user cost alert.

### 7. Metrics and what the admin console must show

| Metric | Definition | Source |
|---|---|---|
| Activation | % of new users with ≥1 full band report (or ≥5 scored attempts) within 72 h | attempts |
| D1 / D7 / D30 retention | % of a sign-up week cohort with ≥1 scored attempt or lesson on day N (±0) | attempts, lessons |
| Active days / week | median per active user | attempts |
| Paywall hit rate | users with `quota_exceeded`/`plan_required` per week | `app_events` |
| Funnel | paywall shown → upgrade clicked → order created → paid | `app_events`, orders |
| Trial → paid | % of trials that pay within 14 days of trial end | subscriptions |
| Free → paid | paying users / activated users, per cohort | subscriptions |
| **Renewal rate** | % of blocks ending in a month that are followed by a paid block within 14 days | subscriptions |
| Revenue, ARPPU, ARPU | cash in per month; recognised revenue spread over the block's months | orders/subscriptions |
| AI cost per active user (Free / Premium) | Σ estimated provider cost ÷ active users | `usage_events` × price table |
| Gross margin per plan | recognised revenue − AI cost − payOS fees | above |
| Top 10 costly users, refunds, mismatches | — | `usage_events`, orders |

Admin screens: **Overview** (the table above, last 30 days + cohorts), Users (P1-c columns +
plan + est. cost this month), Usage & cost (P2), Orders (P2 manual / P3 payOS). New P2 table
`app_events(user_id, name, props JSONB, created_at)` with a fixed list of names:
`paywall_shown`, `upgrade_clicked`, `order_created`, `trial_started`, `renew_banner_clicked`.
Provider prices live in config (`COST_AZURE_SPEECH_PER_HOUR_USD`, …) so the estimate can be
corrected.

### 8. Default answers

See [Default answers used for the build](#default-answers-used-for-the-build) (after the
questions).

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
| Payment | payOS first (individual, VietQR, free 600 tx). SePay as fallback. VNPay/MoMo only after a household business (HKD) exists and auto-renew is wanted. Stripe is not possible. **[BR]** Manual VietQR + admin grant in P2 (revenue starts there); payOS **polling-first**, webhook when the server is public. |
| Billing model | Prepaid periods with e-mail reminders, not auto-renew. **[BR]** Reminders T-7/T-3/T-1/T0/grace, +3 bonus days for early renewal, plan length tied to exam date. |
| Price **[BR]** | ~~99k/249k/799k~~ → **149,000₫ / 1 m, 379,000₫ / 3 m, 649,000₫ / 6 m**; founding 99k / 249k; no 12 m at launch. |
| Value metric **[BR]** | Full AI band reports (`ielts_grading`) and `mock_tests` are the paywall; cheap practice stays generous on Free. |
| AI providers **[BR]** | Paid tiers only for paying users (Azure S0, paid Gemini/OpenRouter with ZDR); Claude subscription bridge never serves other users. |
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
-- [BR] P1-a/P1-b (additive; may go in 000026 if 000024 is already written):
--   ADD COLUMN signup_source     TEXT NULL,          -- copied from invites.label
--   ADD COLUMN terms_accepted_at TIMESTAMPTZ NULL,   -- consent record (PDPL)
--   ADD COLUMN terms_version     TEXT NULL;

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
  label       TEXT NULL,                  -- [BR] P1-a: cohort/channel, e.g. 'founding', 'tutor:lan'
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
-- [BR] P2 additions from the business review:
--   plans rows: 'free', 'premium', 'trial' (trial is never sold; 7-day reverse trial).
--   plan_limits metrics add 'ielts_grading' (LLM criteria of an IELTS answer) and 'mock_tests'.
--   subscriptions: ADD amount_vnd BIGINT NULL, payment_ref TEXT NULL; source also allows
--     'manual_payment' (VietQR transfer matched by David before payOS exists).
--   CREATE TABLE app_events (id BIGSERIAL PK, user_id UUID NULL REFERENCES users ON DELETE SET NULL,
--     name TEXT NOT NULL, props JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ DEFAULT now());
--     names: paywall_shown, upgrade_clicked, order_created, trial_started, renew_banner_clicked.
--   users: ADD target_exam_date DATE NULL (onboarding; drives plan suggestion and reminders).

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

~~Original proposal (superseded by the business review):~~

| Metric | ~~Free~~ | ~~Premium~~ |
|---|---|---|
| `speech_scoring` | ~~10 / day~~ | ~~150 / day (fair use)~~ |
| `ai_feedback` | ~~5 / day~~ | ~~60 / day~~ |
| `ai_lessons` | ~~2 / month~~ | ~~30 / month~~ |
| `tts_clips` | ~~100 / day~~ | ~~500 / day~~ |
| Full mock test (IELTS 3 parts) | ~~1 / week~~ | ~~unlimited (fair use)~~ |

**[BR] Limits used for the build** (cost per unit and margins: business review §3):

| Metric | Free | Trial (7 days) | Premium (fair use) |
|---|---|---|---|
| `speech_scoring` (Azure; drills and IELTS answers) | 15 / day | 80 / day | 80 / day |
| `ielts_grading` (new: LLM criteria of an IELTS answer) | 2 / day | 25 / day | 25 / day |
| `mock_tests` (new: reserved when a mock test starts) | 1 / month | 3 in total | 20 / month, 3 / day |
| `ai_feedback` (incl. live-examiner follow-ups) | 3 / day | 30 / day | 30 / day |
| `ai_lessons` | 1 / month | 2 in total | 10 / month |
| `tts_clips` (cache misses) | 30 / day | 300 / day | 300 / day |

- Over `ielts_grading` the attempt is still saved and shows the Pronunciation/Fluency band; the
  LLM criteria go to `not_assessed` with reason `plan_limit` (the existing partial-result path)
  and the UI shows a locked card + upgrade CTA, not an error.
- `mock_tests` needs a small start call (`POST /api/ielts/mock-tests` → id) so the unit is
  reserved once per test, not per answer.
- Per-user alert: estimated AI cost this month > 200,000₫ → admin notification (no auto-block).
- Prompt cost work in P2: cache the static rubric prompt, low thinking, capped output tokens.

## 5. Pricing (market reference)

| Product | Price | Source |
|---|---|---|
| Super Duolingo (VN App Store) | 99,000₫/month; 475,000₫/year | [20] |
| ELSA Premium 1 year (VN) | 2,745,000₫ list, 1,749,000₫ promo | [21] |
| Speak (US) | $17.99/month, $83.99/year, 7-day trial | [22] |
| Mate&Me (VN, AI IELTS) | Free 12 AI uses/month; 79,000₫ and 149,000₫/month; 7-day refund | [23] |
| **[BR]** Speak (VN App Store) | 249,000₫/month; 1,299,000–2,299,000₫/year | [48] |
| **[BR]** ELSA Premium 1 year / 3 months (VN, promo) | 699,000–799,000₫ / 668,000₫ | [49] |
| **[BR]** Prep (VN, IELTS courses + AI rooms) | AI practice pack 1,500,000₫/year; IELTS Pro 3 months 599,000₫ (App Store) | [50] |
| **[BR]** Corodomo Plus | 179,000₫/month | [51] |
| **[BR]** 1:1 tutor | ~260,000–300,000₫/session (local online); Preply IELTS avg $17/h, $11–58 per 50 min | [52][53][54] |
| **[BR]** IELTS centre course / test fee | 6–25 M₫ per course; test 4,664,000₫ | [55][56] |

~~**Proposal:** Free forever + Premium **99,000₫/month, 249,000₫/3 months, 799,000₫/year**
(≈33% off monthly). 7-day trial for new accounts *or* 7-day refund (pick one, question 5).
Founding learners: 3 months Premium free (question 6).~~

**[BR] Proposal:** Free forever + Premium **149,000₫ / 1 month, 379,000₫ / 3 months (hero),
649,000₫ / 6 months**; no 12-month plan at launch. 7-day **reverse trial** for new accounts
**and** 7-day refund on the first order. Founding learners: **30 days Premium free** at P2 launch
and a founding price (99,000₫ / 1 month, 249,000₫ / 3 months, kept on renewals for 12 months) if
they buy within those 30 days. Reasoning and margins: business review §2–§3.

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

**[BR] Changes:**

- **Manual first (P2):** a "Chuyển khoản" page with a VietQR Quick Link image (bank, account,
  exact amount, memo `SPK<code>`) [59]; David matches the transfer and uses admin grant with
  `amountVnd` + `paymentRef` (source `manual_payment`, audited). This is the first revenue.
- **payOS polling-first (P3):** `GetOrder` (`GET /v2/payment-requests/{id}` [58]) is the primary
  path — the checkout page polls our API, which asks payOS while the order is pending; the
  10-min reconcile job covers closed tabs. Outbound only, so the home cluster works. The webhook
  is added when the public server is live and only makes it faster.
- **Reminders:** ~~7 and 1 days before the end~~ → T-7, T-3, T-1, T0 and grace day 3 (e-mail +
  in-app banner); renewing in the last 7 days or in grace adds 3 bonus days; win-back mail at +14
  days with one free mock-test credit; suggested plan length from `target_exam_date`.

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
Cloudflare Tunnel for `/api/billing/webhooks/*` only). **[BR]** ~~P3 needs the public server~~ —
with polling-first payOS (above) P3 needs only outbound HTTPS; the webhook waits for the server.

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
  - **[BR]** Default retention for orders: 10 years (accounting documents used for bookkeeping,
    Decree 174/2016 art. 13 [60]); audio recordings 90 days (`AUDIO_RETENTION_DAYS=90`).
  - **[BR]** AI processors for paying users must be on paid/no-training terms: Gemini free quota
    is used to improve Google products and may be read by human reviewers [43]; some OpenRouter
    `:free` providers keep or train on prompts [45]; the Claude subscription bridge may not serve
    other users [46][47]. Production chain for paid launch: Azure S0 + paid Gemini (or OpenRouter
    paid with ZDR) only.
  - **[BR]** Age: consent text "I am 16 or older, or my parent/guardian agrees"; ask the lawyer
    about children's data and whether voice counts as sensitive data under Law 91/2025.
  - **[BR]** Marketing: "AI band estimate", never "IELTS score"; no band-outcome promise;
    trademark notice in the footer.

## 8. Admin console (frontend `/admin`, hidden unless role ≥ admin)

| Screen | Content | Phase |
|---|---|---|
| **[BR]** Overview | Sign-ups, activation, D1/D7/D30 cohorts, WAU, paywall hits, funnel, trial→paid, renewal rate, revenue, AI cost per active user, gross margin (business review §7). | P2 (cohort/activation part from attempts can come in P1 if cheap) |
| Users | Search by e-mail; columns role, plan, ends, AI used today, last seen, created. **[BR]** + `activated`, `attempts 7d`, `signup_source` (P1); est. AI cost this month (P2). | P1 (plan cols P2) |
| User detail | Profile; role (owner only); disable/enable; revoke sessions; grant Premium N days; reset a counter; recent attempts count; audit of this user. | P1/P2 |
| Invites | Create (e-mail, role, optional Premium days), copy link, revoke, used/expired. | P1 |
| Audit log | Filter by actor, target, action, date. | P1 |
| Plans & limits | Table plan × metric; prices per period; save with reason. | P2 |
| Usage & cost | Per metric per day (chart), top 10 users, provider units → estimated cost. | P2 |
| Orders | List, filters (pending/paid/mismatch), detail with webhook events, mark paid, refund. | P3 (**[BR]** manual-payment grants listed from P2) |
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
- Owner bootstrap: the one-off command `api set-owner <email>` (built in P1; not an
  `OWNER_EMAIL` env var applied at every start): it makes an existing account the owner
  (audited, idempotent). David runs it once, e.g.
  `kubectl -n english-app exec deploy/english-api -- ./api set-owner you@example.com`.
  See SUB-001-P1-notes.md.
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

~~Order: P1 → P2 can ship to the home cluster now. P3 waits for the public server and David's
business decision. P4 waits for a real teacher.~~

**[BR] Order and scope changes:**

| Step | Change |
|---|---|
| P1 | Unchanged + additive P1-a (`invites.label` → `users.signup_source`), P1-b (consent fields + checkbox), P1-c (admin `activated`, `attempts 7d` columns). |
| Charging gate (no code) | Azure S0; paid LLM tier (paid Gemini project or OpenRouter paid + ZDR); Claude bridge out of the production chain; terms/privacy/refund pages vi/en; accountant call (Q3). |
| P2 = first revenue | + `ielts_grading` and `mock_tests` metrics (partial result over the limit); `trial` plan + 7-day reverse trial; founding grant (30 days) + founding prices; manual VietQR page + grant with `amountVnd`/`paymentRef`; `app_events`; admin Overview KPIs; per-user cost alert; prompt cost work. Size: +3–4 days. |
| P3 | payOS **polling-first** (no public server needed), webhook later; reminder e-mails T-7/T-3/T-1/T0/grace; early-renew bonus; billing pages. |
| P4 | Only after ≥1 tutor with ≥10 students asks **and** ≥20 paying learners. |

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
| **[BR]** Selling on the free AI stack (Claude subscription bridge, Gemini free tier, OpenRouter `:free`, Azure F0) | Charging gate: paid tiers only; ToS [46][47], data use [43][45], volume caps [38][44]. |
| **[BR]** Price below AI cost for heavy users | 149k+ pricing, Premium daily caps, per-user cost alert, prompt cost work. |
| **[BR]** Gemini Flash list price doubles 2027-01-01 [42] | No 12-month plan at launch; prices in `plan_prices` can change for new orders only. |
| **[BR]** Churn at period end (no auto-renew) | Reminder ladder, early-renew bonus, exam-date-based plan suggestion; track renewal rate. |
| **[BR]** Trial farming / multi-accounts | One trial per normalised e-mail (lowercase, strip `+tag`, gmail dots); e-mail verification; disposable-domain blocklist. |
| **[BR]** Premium account sharing | Max 3 active sessions on Premium; session count in admin; daily caps. |
| **[BR]** Misleading score claims / trademark | "AI band estimate", no outcome guarantee, trademark notice. |
| **[BR]** Minors' and voice data | Consent with parent clause; 90-day audio retention; ask lawyer (Law 91/2025). |

## 15. Costs

- payOS: 600 free transactions, then from 350₫ per transaction.[8] At ~10 payments/month the free
  pack lasts years.
- SePay (if used): free 50 transactions/month.[11]
- Paddle (only if foreign cards): 5% + 50¢ per checkout.[3]
- Infra: the public server (planned); DB growth is small (counters ~ users × metrics × days).
- AI: ~~unknown per learner today — P2 measures it. The plan limits are the cost control.~~
  **[BR]** estimated (business review §3, paid APIs, after prompt cost work): active Free learner
  ~34k₫/month, typical Premium ~61k₫/month, heavy Premium ~150k₫/month (capped). P2's
  `usage_events` replaces these estimates with real numbers after 2–4 weeks.
- **[BR]** Provider minimums for a paid launch: Azure S0 (pay-as-you-go), Gemini paid project or
  OpenRouter credits; set budget alerts in each console.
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

**[BR]** Each question has a safe default below; the build uses it until David answers.

## Default answers used for the build

Set by the business review on 2026-12-28. David confirms or changes them; every value lives in
data (`plans`, `plan_prices`, `plan_limits`) or config, so a change is not a code change.

| # | Question | Default used for the build | Why it is safe |
|---|---|---|---|
| 1 | Price | Premium **149,000₫ / 1 month, 379,000₫ / 3 months, 649,000₫ / 6 months**; no 12-month plan. Founding learners: 99,000₫ / 249,000₫ if bought within 30 days of launch, kept on renewals for 12 months. | Positive margin for typical users at paid-API cost; prices are rows in `plan_prices`. |
| 2 | Provider | **Manual VietQR + admin grant first (P2)**, then **payOS only**, polling-first (P3). No foreign cards, no Paddle/Polar. | No contract, no business licence, no public server needed. |
| 3 | Business form | Sell as an **individual** during the invite-only pilot; **accountant call before the first paid order**; register an HKD before open sign-up or when revenue passes ~300 M₫/year (well before the 1 billion ₫ threshold [24]). Do the e-commerce notice before open sign-up. | Legal steps do not block code; money is not taken before the accountant check. |
| 4 | Bank account | A **separate account in David's name used only for SpeakUp**, at a bank that payOS supports with extra free transactions (MSB or KienlongBank [8]); configured by env. | Clean bookkeeping; easy switch to an HKD account later. |
| 5 | Trial or refund | **Both:** 7-day reverse trial on first sign-up (plan `trial`, mock tests 3 in total) **and** 7-day refund on the first order, by request (manual transfer, owner action, audited). | Trial costs ~20–40k₫ per active trial user (bounded by trial caps); refunds rare; builds trust. |
| 6 | Founding learners | **30 days Premium free** for every current learner at P2 launch (`source='grant'`, invite label `founding`) + founding prices. | Gives a conversion signal after 30 days instead of 90; AI cost bounded (~61k₫ per active user). |
| 7 | Premium-only features | **None are fully hidden**; Premium = higher limits. Gated by limits: full AI band report (`ielts_grading`), mock tests, AI feedback/follow-ups, AI lessons. Own data/history never paywalled. | Simple to explain; learners see the value before the wall. |
| 8 | Free limits | `speech_scoring` 15/day, `ielts_grading` 2/day, `mock_tests` 1/month, `ai_feedback` 3/day, `ai_lessons` 1/month, `tts_clips` 30/day. Premium: 80, 25, 20/month (3/day), 30, 10/month, 300. | Free active learner ~34k₫/month; heavy Premium capped ~150k₫. |
| 9 | Teachers | **Deferred (P4).** Only users the owner marks `teacher` can create classes; teachers see aggregates, **not recordings**. First teachers: 1–2 tutors David knows, free Premium. | No new scope before revenue is proven. |
| 10 | Admins | **Only David (owner).** No other `admin`. | Smallest attack surface. |
| 11 | Public server | **Not a blocker:** manual VietQR in P2; payOS polling-first in P3; webhook when the server is live. | Revenue does not wait on infra. |
| 12 | Sign-up | **Invite-only** (allowlist + invites, incl. learner referral invites later) until e-mail verification ships **and** ~30 paying learners show the economics; then open sign-up. | Free-tier farming impossible while invite-only. |
| 13 | Data | **Yes:** keep orders 10 years (Decree 174/2016 [60]) with e-mail removed and user pseudonymised; delete learning data and audio on account deletion; audio retention 90 days. | Meets accounting and data-protection duties. |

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

Added by the business review (read 2026-12-28):

- [38] https://azure.microsoft.com/en-us/pricing/details/speech/ — Azure Speech pricing (F0 5 h/month, prosody add-on, TTS)
- [39] https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-pronunciation-assessment — Pronunciation assessment billed as speech to text
- [40] https://learn.microsoft.com/en-us/answers/questions/5608069/pricing-and-usage-of-pronunciation-assessment-feat — Pronunciation assessment cost per hour (Q&A)
- [41] https://ttsnavi.com/blog/azure-tts-pricing-explained-2026/ — Azure neural TTS $15 per 1M characters (2026-12-22)
- [42] https://ai.google.dev/gemini-api/docs/pricing — Gemini API pricing (Flash price change 2027-01-01)
- [43] https://ai.google.dev/gemini-api/terms — Gemini API terms: unpaid services data use, human review
- [44] https://openrouter.ai/pricing — OpenRouter free plan: 50 requests/day
- [45] https://openrouter.ai/docs/guides/privacy/provider-logging — OpenRouter provider logging/training policies
- [46] https://www.anthropic.com/legal/consumer-terms — Anthropic Consumer Terms (no automated access, no sharing the account)
- [47] https://www.theregister.com/software/2026/02/20/anthropic-clarifies-ban-on-third-party-tool-access-to-claude/5014546 — Subscription OAuth not allowed in other products
- [48] https://yofluent.com/vi/app-hoc-tieng-anh — VN App Store prices incl. Speak (2026-12-21)
- [49] https://vn.elsaspeak.com/bao-gia-hoc-phi-elsa-speak/ — ELSA VN prices 2026
- [50] https://app-duo.com/en/apps/prep — Prep pricing (VN)
- [51] https://app-duo.com/en/collections/ielts-self-study — Corodomo Plus 179,000₫/month, ELSA promo
- [52] https://bandcheck.app/vi/luyen-ielts-speaking-ai-gia-re/ — Cheap IELTS speaking AI options, Preply rates (2026-11-18)
- [53] https://preply.com/en/online/tutors-ielts — Preply IELTS tutors, average $17/h
- [54] https://langmaster.edu.vn/hoc-ielts-o-dau-re-va-tot-ha-noi — Local online 1:1 IELTS 260–300k₫/session
- [55] https://www.thegioididong.com/hoi-dap/hoc-phi-ielts-bao-nhieu-1604873 — IELTS centre fees 2026
- [56] https://ielts.org/test-centres/idp-ielts-vietnam-washington-english-center-bach-mai — IELTS test fee 4,664,000₫
- [57] https://baovanhoa.vn/ti-gia-usd-hom-nay-27-12-2026-dong-usd-khep-lai-tuan-giam-gia.html — USD/VND 26,100 (Vietcombank sell, 2026-12-27)
- [58] https://payos.vn/docs/api/ — payOS API: get payment link info (`GET /v2/payment-requests/{id}`)
- [59] https://github.com/vietqr/vietqr-node/blob/HEAD/README.en.md — VietQR Quick Link (amount, memo)
- [60] https://luatvietnam.vn/ke-toan/nghi-dinh-174-2016-nd-cp-chinh-phu-111573-d1.html — Decree 174/2016: accounting records ≥10 years

Sources were read between 2026-12-27 and 2026-12-28. Prices and laws change; check again before
launch.
