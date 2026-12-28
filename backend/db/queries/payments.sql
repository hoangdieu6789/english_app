-- SUB-001 P3: payOS orders (polling-first), provider transactions, webhook events and the
-- renewal e-mail log. Times are passed in ($now) for the fake-clock tests.

-- name: CreateProviderOrder :one
INSERT INTO payment_orders (code, user_id, price_id, plan_code, months, amount_vnd, expires_at, created_at,
  provider, provider_order_code)
VALUES ($1, $2, $3, $4, $5, $6, $7, sqlc.arg(created_at), sqlc.arg(provider), sqlc.arg(provider_order_code))
RETURNING *;

-- name: GetOrder :one
SELECT * FROM payment_orders WHERE id = $1;

-- name: UserEmail :one
SELECT email FROM users WHERE id = $1;

-- name: GetUserOrder :one
-- The learner's own order (another learner's id answers no row: 404, no IDOR).
SELECT * FROM payment_orders WHERE id = $1 AND user_id = $2;

-- name: LockOrderByProviderCode :one
-- Any orderCode ever issued for the order (current or replaced) finds it.
SELECT o.* FROM payment_orders o
JOIN order_provider_codes c ON c.order_id = o.id
WHERE c.provider = sqlc.arg(provider) AND c.provider_order_code = sqlc.arg(provider_order_code)
FOR UPDATE OF o;

-- name: InsertOrderProviderCode :exec
INSERT INTO order_provider_codes (provider_order_code, order_id, provider, created_at)
VALUES (sqlc.arg(provider_order_code), sqlc.arg(order_id), sqlc.arg(provider), sqlc.arg(now)::timestamptz);

-- name: MarkProviderCodeReplaced :exec
UPDATE order_provider_codes SET replaced_at = sqlc.arg(now)::timestamptz
WHERE provider_order_code = sqlc.arg(provider_order_code) AND replaced_at IS NULL;

-- name: ClaimLinkCreation :one
-- One payOS create call per order at a time. Taken when the order has no link and nobody holds
-- the claim, the last attempt failed, or the claim is older than the call timeout ($stale). A
-- takeover of an earlier attempt (failed or stale) switches to the NEW orderCode ($new_code):
-- the old one may exist at payOS. Losers get no row.
UPDATE payment_orders SET link_state = 'creating', link_claimed_at = sqlc.arg(now)::timestamptz,
  provider_order_code = CASE WHEN link_claimed_at IS NULL THEN provider_order_code ELSE sqlc.arg(new_code)::bigint END
WHERE id = sqlc.arg(id) AND status = 'pending' AND provider = 'payos' AND checkout_url IS NULL
  AND (link_claimed_at IS NULL OR link_state = 'failed' OR link_claimed_at < sqlc.arg(stale)::timestamptz)
RETURNING *;

-- name: SetOrderLink :one
-- The payment link payOS made for orderCode. Only stored while that code is still the order's
-- (a takeover after a stale claim moved on to a new code: the old link stays mapped through
-- order_provider_codes).
UPDATE payment_orders SET provider_ref = sqlc.narg(provider_ref), checkout_url = sqlc.narg(checkout_url),
  qr_code = sqlc.narg(qr_code), pay_to = sqlc.narg(pay_to), provider_status = sqlc.narg(provider_status), provider_error = NULL,
  link_state = 'ready'
WHERE id = sqlc.arg(id) AND provider_order_code = sqlc.arg(provider_order_code) AND checkout_url IS NULL
RETURNING *;

-- name: SetLinkFailed :exec
UPDATE payment_orders SET link_state = 'failed', provider_error = sqlc.narg(provider_error)
WHERE id = sqlc.arg(id) AND provider_order_code = sqlc.arg(provider_order_code) AND checkout_url IS NULL;

-- name: SetOrderProviderError :exec
UPDATE payment_orders SET provider_error = sqlc.narg(provider_error) WHERE id = $1;

-- name: ClaimProviderCheck :one
-- The poll throttle: the caller that moves provider_checked_at asks the provider; everybody
-- else (parallel polls, other replicas, the job) gets no row and reads the stored state.
UPDATE payment_orders SET provider_checked_at = sqlc.arg(now)::timestamptz, provider_checks = provider_checks + 1
WHERE id = $1 AND provider = 'payos' AND status = 'pending'
  AND (provider_checked_at IS NULL OR provider_checked_at <= sqlc.arg(before)::timestamptz)
RETURNING *;

-- name: SetOrderProviderStatus :exec
UPDATE payment_orders SET provider_status = sqlc.narg(provider_status), provider_error = NULL WHERE id = $1;

-- name: CloseProviderOrder :one
-- payOS says the link is cancelled or expired: the pending order closes (no grant).
UPDATE payment_orders SET status = sqlc.arg(status), closed_at = sqlc.arg(now)::timestamptz,
  provider_status = sqlc.narg(provider_status), provider_error = NULL
WHERE id = $1 AND status = 'pending'
RETURNING *;

-- name: SetOrderMismatch :one
-- Money arrived with another amount than the order's: no grant, the owner resolves it.
UPDATE payment_orders SET status = 'mismatch', provider_status = sqlc.narg(provider_status)
WHERE id = $1 AND status = 'pending'
RETURNING *;

-- name: InsertPaymentTransaction :one
-- No row = the reference was already recorded (replay / a second poll).
INSERT INTO payment_transactions (provider, reference, order_id, provider_order_code, amount_vnd, transaction_at,
  counter_account_name, counter_account_last4, counter_bank, source)
VALUES (sqlc.arg(provider), sqlc.arg(reference), sqlc.narg(order_id), sqlc.narg(provider_order_code), sqlc.arg(amount_vnd),
  sqlc.narg(transaction_at), sqlc.narg(counter_account_name), sqlc.narg(counter_account_last4), sqlc.narg(counter_bank), sqlc.arg(source))
ON CONFLICT (provider, reference) DO NOTHING
RETURNING id;

-- name: ListOrderTransactions :many
SELECT * FROM payment_transactions WHERE order_id = $1 ORDER BY created_at, id;

-- name: GetTransactionByRef :one
-- Who a bank reference was recorded for (one transfer belongs to one order).
SELECT order_id, provider_order_code, amount_vnd FROM payment_transactions
WHERE provider = sqlc.arg(provider) AND reference = sqlc.arg(reference);

-- name: ListPaidCodesToWatch :many
-- Polling-only mode must still see money that arrives AFTER a grant or a mismatch (a second
-- transfer or a top-up on the link, or money on a replaced one): every code of a paid or
-- mismatch payOS order of the window is asked again until the order's link expiry +
-- $grace_secs, with one last check after that (a code whose last check is at or after expiry +
-- grace is done), not checked since $before.
SELECT c.provider_order_code, c.order_id, c.created_at FROM order_provider_codes c
JOIN payment_orders o ON o.id = c.order_id
WHERE o.status IN ('paid', 'mismatch') AND o.provider = 'payos' AND o.created_at > sqlc.arg(since)::timestamptz
  AND (c.checked_at IS NULL OR c.checked_at < o.expires_at + sqlc.arg(grace_secs)::int * interval '1 second')
  AND (c.checked_at IS NULL OR c.checked_at <= sqlc.arg(before)::timestamptz)
ORDER BY c.checked_at NULLS FIRST, c.created_at
LIMIT 200;

-- name: InsertWebhookEvent :one
INSERT INTO payment_webhook_events (provider, provider_order_code, reference, amount_vnd, payload, signature_ok, remote_ip, received_at)
VALUES (sqlc.arg(provider), sqlc.narg(provider_order_code), sqlc.narg(reference), sqlc.narg(amount_vnd), sqlc.arg(payload),
  sqlc.arg(signature_ok), sqlc.narg(remote_ip), sqlc.arg(received_at))
RETURNING id;

-- name: FinishWebhookEvent :exec
UPDATE payment_webhook_events SET outcome = sqlc.arg(outcome), error = sqlc.narg(error), processed_at = sqlc.arg(now)::timestamptz
WHERE id = $1;

-- name: ListWebhookEventsByCode :many
SELECT * FROM payment_webhook_events WHERE provider = 'payos' AND provider_order_code = $1
ORDER BY received_at DESC, id DESC LIMIT 50;

-- name: DeleteOldBadWebhookEvents :execrows
DELETE FROM payment_webhook_events WHERE NOT signature_ok AND received_at < $1;

-- name: CountRecentBadWebhooks :one
SELECT count(*) FROM payment_webhook_events WHERE NOT signature_ok AND received_at > sqlc.arg(since)::timestamptz;

-- name: ListPayOSOrdersToCheck :many
-- The reconcile job: pending payOS orders made after $since that were not checked since
-- $before (a learner's page may be polling them already); never-checked ones first.
SELECT * FROM payment_orders
WHERE status = 'pending' AND provider = 'payos' AND created_at > sqlc.arg(since)::timestamptz
  AND (provider_checked_at IS NULL OR provider_checked_at <= sqlc.arg(before)::timestamptz)
ORDER BY provider_checked_at NULLS FIRST, created_at
LIMIT 200;

-- name: ListReplacedCodesToCheck :many
-- Replaced orderCodes of the last $since window (payOS may hold a link for them) whose last
-- known status is not final, not checked since $before.
SELECT c.provider_order_code, c.order_id, c.created_at FROM order_provider_codes c
WHERE c.replaced_at IS NOT NULL AND c.created_at > sqlc.arg(since)::timestamptz
  AND (c.last_status IS NULL OR c.last_status NOT IN ('PAID', 'CANCELLED', 'EXPIRED', 'FAILED', 'NOT_FOUND'))
  AND (c.checked_at IS NULL OR c.checked_at <= sqlc.arg(before)::timestamptz)
ORDER BY c.checked_at NULLS FIRST, c.created_at
LIMIT 200;

-- name: SetCodeChecked :exec
UPDATE order_provider_codes SET checked_at = sqlc.arg(now)::timestamptz, last_status = sqlc.narg(last_status)
WHERE provider_order_code = sqlc.arg(provider_order_code);

-- name: ListOrderCodes :many
SELECT * FROM order_provider_codes WHERE order_id = $1 ORDER BY created_at, provider_order_code;

-- name: InsertAdminAlert :execrows
-- One alert per (kind, bank reference): replays and repeated polls add nothing.
INSERT INTO admin_alerts (kind, order_id, provider_order_code, amount_vnd, reference, detail, created_at)
VALUES (sqlc.arg(kind), sqlc.narg(order_id), sqlc.narg(provider_order_code), sqlc.narg(amount_vnd), sqlc.narg(reference),
  sqlc.arg(detail), sqlc.arg(now)::timestamptz)
ON CONFLICT (kind, reference) WHERE reference IS NOT NULL DO NOTHING;

-- name: UpsertProviderOutageAlert :one
-- payOS status calls fail: ONE open alert per outage (uq_admin_alerts_outage). A new failure
-- counts on the open row (occurrences, last_seen_at, the last error in detail) instead of
-- adding a row per order.
INSERT INTO admin_alerts (kind, detail, created_at, last_seen_at)
VALUES ('provider_unavailable', sqlc.arg(detail), sqlc.arg(now)::timestamptz, sqlc.arg(now)::timestamptz)
ON CONFLICT (kind) WHERE kind = 'provider_unavailable' AND resolved_at IS NULL
DO UPDATE SET occurrences = admin_alerts.occurrences + 1, last_seen_at = EXCLUDED.last_seen_at,
  detail = admin_alerts.detail || EXCLUDED.detail
RETURNING id, occurrences;

-- name: ResolveProviderOutageAlert :many
-- End of a reconcile run: the open outage alert closes by itself (resolved_by NULL) only once
-- no status call failed for the quiet period (last failure before quiet_before) AND payOS has
-- answered since that last failure (answered_at). Flapping keeps it open (its count grows).
UPDATE admin_alerts SET resolved_at = sqlc.arg(now)::timestamptz,
  detail = detail || jsonb_build_object('autoResolved', true)
WHERE kind = 'provider_unavailable' AND resolved_at IS NULL
  AND COALESCE(last_seen_at, created_at) < sqlc.arg(quiet_before)::timestamptz
  AND COALESCE(last_seen_at, created_at) < sqlc.arg(answered_at)::timestamptz
RETURNING id, occurrences, created_at;

-- name: BumpOrderFailRuns :one
-- A reconcile run's status check for this order failed (once per run).
UPDATE payment_orders SET provider_fail_runs = provider_fail_runs + 1 WHERE id = $1
RETURNING provider_fail_runs;

-- name: ResetOrderFailRuns :exec
-- payOS answered for this order.
UPDATE payment_orders SET provider_fail_runs = 0 WHERE id = $1 AND provider_fail_runs > 0;

-- name: ListOpenAdminAlerts :many
-- The open outage alert first (at most one row, on top of the 200 other rows), then the alerts
-- about one of OUR orders (mismatch, late payment, possible double payment, duplicate
-- reference, expired unknown, refused answer, failing checks) newest first, then verified money
-- for an unknown orderCode (a burst of those never pushes an order's money out). The limit is
-- high and the total is counted (CountOpenAdminAlerts) so nothing hides silently.
SELECT a.*, o.code AS order_code, u.email AS email FROM admin_alerts a
LEFT JOIN payment_orders o ON o.id = a.order_id
LEFT JOIN users u ON u.id = o.user_id
WHERE a.resolved_at IS NULL
ORDER BY (a.kind = 'provider_unavailable') DESC, (a.kind = 'unknown_order') ASC, a.created_at DESC, a.id DESC
LIMIT 200 + (SELECT count(*) FROM admin_alerts x WHERE x.kind = 'provider_unavailable' AND x.resolved_at IS NULL);

-- name: CountOpenAdminAlerts :one
SELECT count(*) FROM admin_alerts WHERE resolved_at IS NULL;

-- name: OrderPaidByHand :one
-- The order's plan block came from the owner's mark paid (the granting payment is the manual
-- one: payment_orders.payment_ref, amount = the order amount).
SELECT EXISTS (SELECT 1 FROM subscriptions WHERE order_id = $1 AND source = 'manual_payment')::bool;

-- name: GetOrderCode :one
SELECT code FROM payment_orders WHERE id = $1;

-- name: ResolveAdminAlert :one
UPDATE admin_alerts SET resolved_at = sqlc.arg(now)::timestamptz, resolved_by = sqlc.arg(resolved_by)
WHERE id = sqlc.arg(id) AND resolved_at IS NULL
RETURNING *;

-- name: HasPlanAfter :one
-- The learner has a plan block still running at $now (e.g. renewed during grace).
SELECT EXISTS (SELECT 1 FROM subscriptions WHERE user_id = $1 AND canceled_at IS NULL
  AND ends_at > sqlc.arg(now)::timestamptz)::bool;

-- name: SetRemindersOptOut :execrows
UPDATE users SET reminders_opt_out_at = sqlc.arg(now)::timestamptz WHERE id = $1 AND reminders_opt_out_at IS NULL;

-- name: ListStalePayOSOrders :many
-- Pending payOS orders older than the reconcile window: one last check, then expired.
SELECT * FROM payment_orders
WHERE status = 'pending' AND provider = 'payos' AND created_at <= sqlc.arg(since)::timestamptz
ORDER BY created_at
LIMIT 200;

-- name: ListReminderCandidates :many
-- The last Premium block of each run that ends between $from and $to (no later block of the
-- plan touches its end), with the learner's address and language. Disabled accounts: none.
SELECT s.id, s.user_id, s.ends_at, p.grace_days, u.email, u.lang
FROM subscriptions s
JOIN plans p ON p.code = s.plan_code
JOIN users u ON u.id = s.user_id
WHERE s.plan_code = 'premium' AND s.canceled_at IS NULL AND u.disabled_at IS NULL AND u.reminders_opt_out_at IS NULL
  AND s.ends_at > sqlc.arg(from_time)::timestamptz AND s.ends_at <= sqlc.arg(to_time)::timestamptz
  AND NOT EXISTS (SELECT 1 FROM subscriptions n
    WHERE n.user_id = s.user_id AND n.plan_code = s.plan_code AND n.canceled_at IS NULL AND n.id <> s.id
      AND n.starts_at <= s.ends_at AND n.ends_at > s.ends_at)
ORDER BY s.ends_at
LIMIT 500;

-- name: ClaimReminder :one
-- Takes the (block, kind) reminder: a new row, a failed one with attempts left, or one stuck in
-- 'sending' for over an hour ($stale; the process died mid-send). No row = sent already, being
-- sent, or out of attempts.
INSERT INTO renewal_reminders AS r (subscription_id, kind, user_id, ends_at, status, attempts, created_at, claimed_at)
VALUES ($1, $2, $3, $4, 'sending', 1, sqlc.arg(now)::timestamptz, sqlc.arg(now)::timestamptz)
ON CONFLICT (subscription_id, kind) DO UPDATE SET status = 'sending', attempts = r.attempts + 1, error = NULL,
  claimed_at = EXCLUDED.claimed_at
WHERE r.attempts < 3 AND (r.status = 'failed' OR (r.status = 'sending' AND r.claimed_at < sqlc.arg(stale)::timestamptz))
RETURNING attempts;

-- name: FinishReminder :exec
UPDATE renewal_reminders SET status = sqlc.arg(status), error = sqlc.narg(error),
  sent_at = CASE WHEN sqlc.arg(status)::text = 'sent' THEN sqlc.arg(now)::timestamptz ELSE NULL END
WHERE subscription_id = $1 AND kind = $2;
