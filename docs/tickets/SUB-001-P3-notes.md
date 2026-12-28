# SUB-001 P3 build notes: payOS (polling-first, webhook-ready), reconcile, renewal reminders

Branch `feat/sub-p3-payos` (from `feat/sub-p2-plans` bddc7d5). Plan: `SUB-001-subscription-rbac-plan.md`
([BR] business review, §6 Payments in Vietnam, §8 admin Orders, default answers). Built with **no
real payOS credentials**: everything runs against an in-memory fake provider and an `httptest`
payOS server. Nothing pushed, merged or deployed.

## Commits

| Commit | What |
|---|---|
| 70a4be8 | Migration 000027 + `db/queries/payments.sql` + sqlc v1.31.1 (`FindPendingOrder` now per provider) |
| fd68a6a | payOS provider (signatures, create / status / cancel, webhook parse) + fake provider; polling-first order checks; webhook; reconcile job; admin order detail + check now; renewal reminder e-mails; config, wiring |
| ead0760 | Tests (signature vectors, client, webhook, polling, concurrency, reconcile, reminders, API); route golden; env.example, README |
| 50d29e5 | 503 `provider_unavailable` (vi/en) when payOS is down at checkout |
| 630ec6e | Frontend: /upgrade → order page, `/upgrade/orders/[id]` polling page, admin Orders payOS state, vi/en |
| 395130d | Fixes from the browser check |
| (this) | These notes, plan status line |

## How it works

**payOS on** = `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY` all set. All empty = payOS
off and the P2 manual VietQR transfer (`BANK_*`) is the way to pay, unchanged. Some set = off, with a
log line. `GET /api/billing/plans` now has `paymentMode`: `payos` | `manual` | `""`.

1. **Order.** `POST /api/billing/orders` (P2 route) in payOS mode makes an order with
   `provider='payos'`, a random 12-digit `provider_order_code` (payOS `orderCode`, unique) and a
   **15-minute** expiry (plan §6), then, after the commit (no network call under the user lock),
   calls payOS `POST /v2/payment-requests` with `amount`, `description` = our `SPKxxxxxx` code
   (9 chars: fits payOS's 25-char limit and the 9-char limit for non-linked accounts), `items`,
   `returnUrl`/`cancelUrl` = `FRONTEND_ORIGIN/upgrade/orders/:id` (`?cancel=1`), `expiredAt`,
   and the request `signature`. The answer (`checkoutUrl`, `qrCode`, `paymentLinkId`, and the
   account to pay: `bin`, `accountNumber`, `accountName`) is stored on the order. The same price
   again returns the same open order (no second link). If payOS fails: 503
   `provider_unavailable`, the order stays pending without a link, and the next try uses a
   **new** orderCode (the old one may exist at payOS after a timeout) and cancels the old one.
2. **Order page polls.** `/upgrade/orders/:id` polls `GET /api/billing/orders/:id` every 3 s
   (server hint `pollAfterMs`, clamped 2–15 s, also in a background tab). While the order is a
   pending payOS order younger than 24 h, the API asks payOS `GET /v2/payment-requests/{orderCode}`
   **at most every `PAYOS_POLL_SECONDS` (default 5) per order**: an `UPDATE … WHERE
   provider_checked_at < now-5s RETURNING` claim, so 10 tabs or several API replicas make one call.
   The return/cancel URL changes nothing by itself: only the API state counts.
3. **Apply the answer** (one transaction, order row `FOR UPDATE`): every reported bank
   transaction is inserted into `payment_transactions` (unique `(provider, reference)`), then
   - `PAID` and the money received = the order amount → **paid**: the same `payOrder` path as P2
     mark-paid (append a Premium block, `subscriptions.order_id UNIQUE`, `order.paid` audit row)
     with `actor_id NULL` (system), `source='payment'`, `via` poll / reconcile / webhook / check_now;
   - money with another amount (UNDERPAID, overpaid) → **mismatch** + `order.mismatch` audit; the
     owner resolves it (grant with amount + reference, as in P2);
   - `CANCELLED` / `FAILED` → canceled, `EXPIRED` → expired (+ audit, `closed_at`);
   - money for an order that is already closed / paid → `order.late_payment` audit (money to
     give back or grant by hand), the order is not reopened;
   - anything else: the status is stored. A provider error leaves the order **pending** and
     stores `provider_error` (shown to admins).
4. **Reconcile job** (every 10 min, only while payOS is on): pending payOS orders younger than 24 h
   not checked in the last minute get a status check; older ones get one last check and are then
   expired (and their payOS link canceled). Covers closed tabs and lost webhooks.
5. **Webhook** `POST /api/billing/payos/webhook` (public; 404 while payOS is off; 64 KB; own
   per-IP limit 120/min). Every call is stored in `payment_webhook_events` (payload with the
   payer account number masked to the last 4, `signature_ok`, outcome, `processed_at`, remote IP).
   Bad signature → 401 (stored); not a payOS body → 400; verified → 200 with an outcome: `paid`,
   `duplicate` (same bank reference again: payOS retries), `already_paid`, `mismatch`,
   `late_payment`, `unknown_order` (e.g. payOS's "confirm webhook" test call), `not_success`;
   DB error → 500 so payOS retries (idempotent). Same transaction rules as polling, so the
   webhook and a poll reporting the same transfer grant once.
6. **Admin → Orders** (renamed from "Bank transfer orders"): provider chip, payOS status, last
   check + count, orderCode, last provider error; **Check now** (owner, `admin.billing.write`,
   audited `order.check`, 1 s throttle) and **Transactions and webhooks** (lazy
   `GET /api/admin/orders/:id`: provider transactions, webhook calls with signature OK/bad,
   outcome, masked payload). Owner mark-paid / cancel stay (cancel also cancels the payOS link).
7. **Renewal reminders** (hourly job, always on): a Premium run gets an e-mail 7, 3 and 1 days
   before its end, on the last day and on the last day of grace (business review "T-7, T-3, T-1,
   T0, grace day 3"; windows are 24 h wide). Claimed in `renewal_reminders` (PK subscription +
   kind) **before** sending: once per (block, kind) across replicas; a failed send is retried by
   the next run, max 3 tries. A run that was renewed (block stacked on the end) gets no more
   reminders for the old end. Disabled accounts get nothing. vi / en by `users.lang` (date in
   Vietnam time, renew link `FRONTEND_ORIGIN/upgrade`). Sent with the **existing mailer**
   (`SMTPMailer` used by password reset; subject now RFC 2047 encoded for Vietnamese). With
   `SMTP_HOST` empty nothing is sent or recorded: one log line "N due, SMTP_HOST not set".

## payOS details (official docs)

- Webhook / response signature: HMAC-SHA256 with the checksum key over the `data` object as
  `key=value` pairs sorted by key, joined with `&`; null / "null" / "undefined" → "", arrays and
  objects as JSON with sorted keys. Compared in constant time.
  https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature
- Create link signature: `amount=…&cancelUrl=…&description=…&orderCode=…&returnUrl=…`.
  Headers `x-client-id`, `x-api-key`. Description ≤ 25 chars (≤ 9 for non-linked accounts).
  https://payos.vn/docs/api/ (create, get `GET /v2/payment-requests/{id}`, cancel
  `POST /v2/payment-requests/{id}/cancel`)
- Statuses (PENDING, PROCESSING, PAID, UNDERPAID, CANCELLED, EXPIRED, FAILED) and the response
  fields follow the official Go SDK: https://github.com/payOSHQ/payos-lib-golang
- Answers of the API are also signed; an answer whose signature does not match is **not trusted**
  (treated as provider unavailable).
- Doc vector: the docs' PHP example (checksum key `1a54716c…7675`, orderCode 123) gives
  `412e915d2871504ed31be63c8f62a149a4410d34c4c42affc9006ef9917eaa03`, which our code reproduces
  (test). The OpenAPI sample on the same page shows `8d8640d8…` for the same data: it does not
  match that key (signed with another key), so it is only used as a negative case.
- **Unverified without an account**: the exact live behaviour (e.g. whether payOS signs every API
  answer, the `UNDERPAID` flow, the confirm-webhook test call body). Check with the sandbox /
  first real payment (see "What David must do").

## Schema (000027; down drops all of it, up/down/up gives the same `pg_dump`)

- `payment_orders` + `provider_order_code` (BIGINT UNIQUE, 1..2^53-1), `provider_ref`
  (paymentLinkId), `provider_status`, `checkout_url`, `qr_code`, `pay_to` (JSONB), `provider_checked_at`,
  `provider_checks`, `provider_error`, `closed_at`; CHECK payos ⇒ orderCode; partial index for the
  reconcile job.
- `payment_transactions` (UNIQUE provider + reference; payer last 4 only; source poll / webhook /
  check).
- `payment_webhook_events` (raw payload JSONB masked, `signature_ok`, outcome, error, remote IP,
  `received_at`, `processed_at`); bad-signature rows deleted after 30 days (daily job).
- `renewal_reminders` (PK subscription + kind; status sending / sent / failed; attempts).

## Routes (golden updated)

| Route | Auth |
|---|---|
| `GET /api/billing/orders/:id` | learner, own order only (another learner's id → 404) |
| `POST /api/billing/payos/webhook` | **public**, signature, 64 KB, 120/min/IP, 404 when payOS off |
| `GET /api/admin/orders/:id` | `admin.billing.read` |
| `POST /api/admin/orders/:id/check` | `admin.billing.write` (owner) |

The plan's §3 said `/api/billing/webhooks/payos`; the task asked for `/api/billing/payos/webhook`,
which is what is built. Register exactly this URL in payOS.

## Config

`PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY` (all or none), `PAYOS_BASE_URL` (tests),
`PAYOS_POLL_SECONDS` (2–60, default 5), `PAYOS_FAKE=1` (local only: refused unless
`FRONTEND_ORIGIN` is `http://localhost…`/`127.0.0.1`; an in-memory payOS that marks links paid
after 20 s; loud warning in the log). Documented in `backend/env.example` and README.

## Tests

Backend `CI_REQUIRE_DB=1 go test -race ./...` against a throwaway Postgres 16 (colima,
127.0.0.1:55440). New tests:

- `payos_test.go`: docs signature vector + tamper / wrong key / empty / OpenAPI sample negative;
  value rules (null, "undefined", booleans, numbers, nested JSON sorted, no HTML escaping);
  create-link signature; client against `httptest` (headers, body, signature, answer signature
  check, 502 → unavailable, code 231 → rejected, 401, long description, server down); webhook
  parse (masking, docs body, wrong key, changed amount, code 01, invalid bodies); reminder kind
  windows; vi/en mail text.
- `payment_db_test.go`: link made on order + reuse; provider down at checkout → pending, retry
  with new orderCode + old canceled; polling grants once (throttle, IDOR); **10 parallel polls →
  one block, one audit** (with and without the throttle); underpaid / overpaid → mismatch,
  EXPIRED / CANCELLED → closed, provider down → stays pending then paid; webhook bad signature /
  invalid / paid / **replay ×3** / second transfer → late payment / amount mismatch / unknown order /
  not success / payOS off; webhook + poll racing on the same transfer → one grant, one
  transaction; reconcile (closed tab paid, 1-minute skip, provider down, 24 h → expired + link
  canceled); reminders (once, 4 concurrent runs, failure + retry, renewal stops the old end,
  grace, disabled account, SMTP off = nothing recorded).
- `billing_payos_db_test.go` (API): DTO keys, poll → paid, IDOR 404, 401, 503
  `provider_unavailable` in Vietnamese; webhook status codes (401 / 400 / 413 / 200 paid /
  200 duplicate / 404 when off); admin list provider fields, check now owner-only + audit,
  detail transactions + webhooks, manual order → 409.
- `cmd/api/payments_test.go`: provider choice from config (off / on / partial / fake only on
  localhost, lookalike host refused).
- Route golden + admin-guard test updated (24 admin routes).

Frontend: `scripts/billing-payos.test.mjs` (order view, poll interval clamp/stop, payOS-only
https checkout links, order path).

Results: see "Checks" below.

## Browser check (mock, http://localhost:3251)

Mock `~/.hermes/cache/scratch/sub3-ui/billing-mock.js` (P2 mock + `qa.payos`, `qa.payAfter`,
`qa.orderEnd`, order poll, admin detail / check). 390 and 1280, vi and en:
/upgrade in payOS mode (no bank box; "secure payment through payOS"; "continue paying order"
link for an open payOS order); choosing a price opens `/upgrade/orders/:id` with the payOS QR,
account / amount / memo with copy buttons, "Open the payOS payment page", "Waiting for
payment…"; after 3 polls it turns into "Payment received, Premium until …"; expired, mismatch,
`?cancel=1` note and 404 states; manual VietQR unchanged with payOS off; admin Orders payOS rows,
error line, check now (paid / provider error), transactions and webhooks panel. No horizontal
overflow, one visible h1, no text under 14 px.
Found and fixed: the order title was a second h1; "Transactions and webhooks" used a missing
button class; the admin detail crashed on a malformed answer (now defensive).

## What David must do to switch payOS on

1. Create a payOS account (https://payos.vn, individual with CCCD is enough), link the bank
   account that should receive the money (name must match), and create a **payment channel**.
2. Copy the channel's **Client ID, API Key, Checksum Key** into the API env:
   `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, `PAYOS_CHECKSUM_KEY` (secret store, never in git). Make sure
   `FRONTEND_ORIGIN` is the real site (return/cancel URLs and reminder links use it) and SMTP_* is
   set if reminder e-mails should go out.
3. Restart the API: the log says `payments: payOS on`. /upgrade switches to payOS by itself;
   manual VietQR is used only while payOS is off.
4. Make one real small payment end to end (1-month price, or temporarily lower a price in Admin →
   Plans) and check Admin → Orders: status PAID, transaction, Premium granted, audit row.
5. When the API is public: set the webhook URL in the payOS channel to
   `https://<api host>/api/billing/payos/webhook` and use payOS "confirm webhook" (it answers
   200 `unknown_order`). Polling keeps working without it.

## What's left / known gaps

- No refund flow through payOS (payOS has no refund API for transfers): refund by bank, then
  revoke the block (P2) — as before.
- Win-back mail (+14 days with a free mock credit) and the early-renew 3-day bonus from the
  business review are not built.
- Reconciliation CSV / daily report (plan §8) not built.
- Manual orders still expire "on read" only (P2 gap); payOS orders are closed by polling /
  reconcile.
- Reminder sending is sequential and hourly; fine for hundreds of learners, revisit for more.
- `pay_to` QR is drawn with the VietQR Quick Link image (img.vietqr.io, already allowed by the
  CSP); payOS's own `qrCode` payload is stored and returned but not rendered locally.
- Live payOS behaviour is unverified until the first real/sandbox payment (see above).

## Checks

All run on 2026-12-28 at the final commit:

- Backend: `gofmt -l` clean; `go vet ./...` OK; `sqlc diff` (v1.31.1) clean;
  `CI_REQUIRE_DB=1 go test -race -count=1 ./...` 14/14 packages ok; `govulncheck@latest` (v1.11.0):
  no vulnerabilities.
- Migrations: up → down 1 → up on the throwaway DB, `pg_dump -s` identical; the 26 dump has no
  P3 table or column.
- Frontend: `tsc --noEmit` clean, `npm run lint` clean, `npm run check-ui` OK, `npm test`
  418/418, `next build` OK (`/upgrade/orders/[id]` dynamic).
- Container left running: `speakup-sub3-pg` (postgres:16-alpine, 127.0.0.1:55440, throwaway;
  reachable from the Mac on both localhost and 127.0.0.1). Remove with
  `colima ssh -- docker rm -f speakup-sub3-pg`.
