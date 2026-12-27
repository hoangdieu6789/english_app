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
SELECT * FROM payment_orders WHERE provider = sqlc.arg(provider) AND provider_order_code = sqlc.arg(provider_order_code) FOR UPDATE;

-- name: SetOrderLink :one
-- The payment link payOS made for the order.
UPDATE payment_orders SET provider_ref = sqlc.narg(provider_ref), checkout_url = sqlc.narg(checkout_url),
  qr_code = sqlc.narg(qr_code), pay_to = sqlc.narg(pay_to), provider_status = sqlc.narg(provider_status), provider_error = NULL
WHERE id = $1
RETURNING *;

-- name: SetOrderProviderError :exec
UPDATE payment_orders SET provider_error = sqlc.narg(provider_error) WHERE id = $1;

-- name: RenewProviderOrderCode :one
-- A link that could not be made (provider down, timeout) is retried with a new orderCode: the
-- old one may exist at payOS without us knowing its checkout URL.
UPDATE payment_orders SET provider_order_code = sqlc.arg(provider_order_code)
WHERE id = $1 AND status = 'pending' AND checkout_url IS NULL
RETURNING *;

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

-- name: ListPayOSOrdersToCheck :many
-- The reconcile job: pending payOS orders made after $since that were not checked since
-- $before (a learner's page may be polling them already).
SELECT * FROM payment_orders
WHERE status = 'pending' AND provider = 'payos' AND created_at > sqlc.arg(since)::timestamptz
  AND (provider_checked_at IS NULL OR provider_checked_at <= sqlc.arg(before)::timestamptz)
ORDER BY created_at
LIMIT 200;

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
WHERE s.plan_code = 'premium' AND s.canceled_at IS NULL AND u.disabled_at IS NULL
  AND s.ends_at > sqlc.arg(from_time)::timestamptz AND s.ends_at <= sqlc.arg(to_time)::timestamptz
  AND NOT EXISTS (SELECT 1 FROM subscriptions n
    WHERE n.user_id = s.user_id AND n.plan_code = s.plan_code AND n.canceled_at IS NULL AND n.id <> s.id
      AND n.starts_at <= s.ends_at AND n.ends_at > s.ends_at)
ORDER BY s.ends_at
LIMIT 500;

-- name: ClaimReminder :one
-- Takes the (block, kind) reminder: a new row, or a failed one with attempts left. No row =
-- sent already, being sent, or out of attempts.
INSERT INTO renewal_reminders AS r (subscription_id, kind, user_id, ends_at, status, attempts, created_at)
VALUES ($1, $2, $3, $4, 'sending', 1, sqlc.arg(now)::timestamptz)
ON CONFLICT (subscription_id, kind) DO UPDATE SET status = 'sending', attempts = r.attempts + 1, error = NULL
WHERE r.status = 'failed' AND r.attempts < 3
RETURNING attempts;

-- name: FinishReminder :exec
UPDATE renewal_reminders SET status = sqlc.arg(status), error = sqlc.narg(error),
  sent_at = CASE WHEN sqlc.arg(status)::text = 'sent' THEN sqlc.arg(now)::timestamptz ELSE NULL END
WHERE subscription_id = $1 AND kind = $2;
