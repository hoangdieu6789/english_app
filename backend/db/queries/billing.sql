-- SUB-001 P2: plans, subscriptions, usage counters, usage/product events, mock-test
-- sessions and manual orders. Every time is passed in ($now) so tests can use a fake clock.

-- name: ListPlans :many
SELECT * FROM plans ORDER BY rank, code;

-- name: ListPlanPrices :many
SELECT * FROM plan_prices ORDER BY sort, id;

-- name: GetPlanPrice :one
SELECT * FROM plan_prices WHERE id = $1;

-- name: ListPlanLimits :many
SELECT * FROM plan_limits ORDER BY plan_code, metric, period;

-- name: ListPlanLimitsFor :many
SELECT * FROM plan_limits WHERE plan_code = $1 ORDER BY metric, period;

-- name: UpsertPlanLimit :exec
INSERT INTO plan_limits (plan_code, metric, period, max_units) VALUES ($1, $2, $3, $4)
ON CONFLICT (plan_code, metric, period) DO UPDATE SET max_units = EXCLUDED.max_units;

-- name: DeletePlanLimit :exec
DELETE FROM plan_limits WHERE plan_code = $1 AND metric = $2 AND period = $3;

-- name: UpdatePlanPrice :execrows
UPDATE plan_prices SET price_vnd = $2, active = $3 WHERE id = $1;

-- name: ListUserSubscriptions :many
-- Every block of a user that is not canceled, oldest first (the plan resolver walks them).
SELECT s.*, p.rank, p.grace_days
FROM subscriptions s JOIN plans p ON p.code = s.plan_code
WHERE s.user_id = $1 AND s.canceled_at IS NULL
ORDER BY s.starts_at, s.created_at;

-- name: ListUserSubscriptionsAll :many
-- Admin user detail: every block, newest first, canceled ones too.
SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY starts_at DESC, created_at DESC LIMIT 50;

-- name: InsertSubscription :one
INSERT INTO subscriptions (user_id, plan_code, source, campaign, starts_at, ends_at, order_id,
  amount_vnd, payment_ref, reason, created_by, created_at)
VALUES ($1, $2, $3, sqlc.narg(campaign), $4, $5, sqlc.narg(order_id), sqlc.narg(amount_vnd),
  sqlc.narg(payment_ref), sqlc.narg(reason), sqlc.narg(created_by), sqlc.arg(created_at))
RETURNING *;

-- name: InsertTrialSubscription :one
-- The reverse trial: at most one per account (uq_subscriptions_trial); no row = had one.
INSERT INTO subscriptions (user_id, plan_code, source, starts_at, ends_at, created_at)
VALUES ($1, 'trial', 'trial', $2, $3, $2)
ON CONFLICT (user_id) WHERE source = 'trial' DO NOTHING
RETURNING *;

-- name: LatestPlanEnd :one
-- The end of the user's latest block of a plan (a new block is appended after it).
SELECT max(ends_at)::timestamptz AS ends_at FROM subscriptions
WHERE user_id = $1 AND plan_code = $2 AND canceled_at IS NULL;

-- name: FoundingGrantAt :one
-- When the user got the founding grant (NULL = never).
SELECT min(created_at)::timestamptz AS granted_at FROM subscriptions
WHERE user_id = $1 AND campaign = 'founding' AND canceled_at IS NULL;

-- name: LockUserForBilling :one
-- Serialises the plan writes of one user (grant, mark paid, new order) inside a transaction,
-- and reads what the payment rules check (disabled, terms consent).
SELECT id, role, disabled_at, terms_accepted_at FROM users WHERE id = $1 FOR UPDATE;

-- name: UserDisabledAt :one
-- Read inside the Reserve transaction: a disabled account gets no AI calls, even with an
-- access token that has not expired yet.
SELECT disabled_at FROM users WHERE id = $1;

-- name: UserTermsAcceptedAt :one
SELECT terms_accepted_at FROM users WHERE id = $1;

-- name: AcceptTerms :execrows
UPDATE users SET terms_accepted_at = sqlc.arg(now)::timestamptz, terms_version = sqlc.arg(version)::text
WHERE id = $1 AND disabled_at IS NULL;

-- name: RevokeSubscription :one
-- Owner revoke: effective at once (the resolver skips canceled blocks; no grace).
UPDATE subscriptions SET canceled_at = sqlc.arg(now)::timestamptz, canceled_by = sqlc.narg(canceled_by)
WHERE id = $1 AND canceled_at IS NULL
RETURNING *;

-- name: GetSubscription :one
SELECT * FROM subscriptions WHERE id = $1;

-- name: GetBillingSetting :one
SELECT value FROM billing_settings WHERE key = $1;

-- name: SetBillingSettingOnce :one
-- Stores a setting the first time only; returns the stored value either way.
WITH ins AS (
  INSERT INTO billing_settings (key, value) VALUES ($1, $2)
  ON CONFLICT (key) DO NOTHING RETURNING value
)
SELECT value FROM ins UNION ALL SELECT value FROM billing_settings WHERE key = $1 LIMIT 1;

-- name: CountFoundingGrants :one
SELECT count(*) FROM subscriptions WHERE campaign = 'founding';

-- name: LockUserEvents :exec
-- POST /api/events: serialises one learner's event inserts (transaction-scoped), so the
-- count-and-insert below holds under parallel requests.
SELECT pg_advisory_xact_lock(hashtextextended('app_events:' || sqlc.arg(user_id)::uuid::text, 0));

-- name: InsertClientEvent :execrows
-- An app event, only while the learner sent fewer than max client events since `since`
-- (server-side events do not count). 0 rows = rate limited.
INSERT INTO app_events (user_id, name, props, source)
SELECT sqlc.arg(user_id)::uuid, sqlc.arg(name), sqlc.arg(props), 'client'
WHERE (SELECT count(*) FROM app_events
       WHERE user_id = sqlc.arg(user_id)::uuid AND source = 'client' AND created_at > sqlc.arg(since)::timestamptz) < sqlc.arg(max_events)::int;

-- name: DeleteOldAppEvents :execrows
DELETE FROM app_events WHERE created_at < $1;

-- name: DeleteOldMockSessions :execrows
DELETE FROM mock_test_sessions WHERE expires_at < $1;

-- name: ReserveUsage :one
-- The atomic check-and-increment: one statement, so of N parallel requests at limit-1 only
-- one gets a row. No row = the limit is reached.
INSERT INTO usage_counters AS uc (user_id, metric, period, period_start, used, updated_at)
SELECT sqlc.arg(user_id), sqlc.arg(metric), sqlc.arg(period), sqlc.arg(period_start), 1, now()
WHERE sqlc.arg(max_units)::int > 0
ON CONFLICT (user_id, metric, period, period_start)
DO UPDATE SET used = uc.used + 1, updated_at = now()
WHERE uc.used < sqlc.arg(max_units)::int
RETURNING used;

-- name: ReleaseUsage :exec
-- Gives back a unit whose call failed (failed calls don't count).
UPDATE usage_counters SET used = used - 1, updated_at = now()
WHERE user_id = $1 AND metric = $2 AND period = $3 AND period_start = $4 AND used > 0;

-- name: ListUsageSince :many
SELECT metric, period, period_start, used FROM usage_counters
WHERE user_id = $1 AND period_start >= $2;

-- name: ResetUsage :execrows
DELETE FROM usage_counters WHERE user_id = $1 AND metric = $2 AND period = $3 AND period_start = $4;

-- name: DeleteOldUsageCounters :execrows
DELETE FROM usage_counters WHERE period <> 'total' AND period_start < $1;

-- name: DeleteOldUsageEvents :execrows
DELETE FROM usage_events WHERE created_at < $1;

-- name: InsertUsageEvent :exec
INSERT INTO usage_events (user_id, metric, provider, unit, units, covered_by)
VALUES ($1, $2, $3, $4, $5, sqlc.narg(covered_by));

-- name: InsertAppEvent :exec
INSERT INTO app_events (user_id, name, props) VALUES (sqlc.narg(user_id), $1, $2);

-- name: CreateMockSession :one
INSERT INTO mock_test_sessions (user_id, max_uses, expires_at) VALUES ($1, $2, $3) RETURNING *;

-- name: UseMockSession :one
-- One answer or follow-up of a running mock test; no row = unknown, not the user's, expired
-- or used up (the call is then metered normally).
UPDATE mock_test_sessions ms SET uses = ms.uses + 1
WHERE ms.id = $1 AND ms.user_id = $2 AND ms.uses < ms.max_uses AND ms.expires_at > sqlc.arg(now)::timestamptz
  AND EXISTS (SELECT 1 FROM users u WHERE u.id = ms.user_id AND u.disabled_at IS NULL)
RETURNING ms.id;

-- name: ReleaseMockSession :exec
UPDATE mock_test_sessions SET uses = uses - 1 WHERE id = $1 AND user_id = $2 AND uses > 0;

-- name: CreateOrder :one
INSERT INTO payment_orders (code, user_id, price_id, plan_code, months, amount_vnd, expires_at, created_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, sqlc.arg(created_at))
RETURNING *;

-- name: FindPendingOrder :one
-- A learner who asks again for the same price gets the same open order (same memo), from the
-- payment mode in use now (manual VietQR or payOS).
SELECT * FROM payment_orders
WHERE user_id = $1 AND price_id = $2 AND status = 'pending' AND expires_at > sqlc.arg(now)::timestamptz
  AND provider = sqlc.arg(provider)
ORDER BY created_at DESC LIMIT 1;

-- name: CountOpenOrders :one
SELECT count(*) FROM payment_orders
WHERE user_id = $1 AND status = 'pending' AND expires_at > sqlc.arg(now)::timestamptz;

-- name: ListUserOrders :many
SELECT * FROM payment_orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20;

-- name: LockOrder :one
SELECT * FROM payment_orders WHERE id = $1 FOR UPDATE;

-- name: MarkOrderPaid :one
UPDATE payment_orders SET status = 'paid', paid_at = sqlc.arg(now)::timestamptz,
  paid_by = sqlc.narg(paid_by), payment_ref = sqlc.narg(payment_ref)
WHERE id = $1
RETURNING *;

-- name: CancelOrder :one
UPDATE payment_orders SET status = 'canceled' WHERE id = $1 AND status = 'pending' RETURNING *;

-- name: AdminListOrders :many
SELECT o.*, u.email FROM payment_orders o JOIN users u ON u.id = o.user_id
WHERE (sqlc.narg(status)::text IS NULL OR o.status = sqlc.narg(status)::text)
  AND (sqlc.narg(q)::text IS NULL OR o.code = upper(sqlc.narg(q)::text)
       OR u.email ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\')
ORDER BY o.created_at DESC
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset);

-- name: AdminCountOrders :one
SELECT count(*) FROM payment_orders o JOIN users u ON u.id = o.user_id
WHERE (sqlc.narg(status)::text IS NULL OR o.status = sqlc.narg(status)::text)
  AND (sqlc.narg(q)::text IS NULL OR o.code = upper(sqlc.narg(q)::text)
       OR u.email ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\');

-- name: ListFoundingCandidates :many
-- The founding grant (api grant-founding): every enabled account created before the cutoff
-- (stored by the first run) without one yet.
SELECT u.id, u.email FROM users u
WHERE u.disabled_at IS NULL AND u.created_at < sqlc.arg(created_before)::timestamptz
  AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.campaign = 'founding')
ORDER BY u.created_at;

-- name: UsageDaily :many
-- Usage & cost: calls and provider units per UTC day and metric since $1.
SELECT (date_trunc('day', created_at AT TIME ZONE 'UTC'))::date AS day, metric, unit,
  count(*)::bigint AS calls, sum(units)::float8 AS units,
  count(*) FILTER (WHERE covered_by IS NOT NULL)::bigint AS covered
FROM usage_events WHERE created_at >= $1
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

-- name: UsageByUser :many
-- Provider units per user, metric and unit since $1 (the service prices them and keeps the
-- top 10).
SELECT e.user_id, u.email, e.metric, e.unit, count(*)::bigint AS calls, sum(e.units)::float8 AS units
FROM usage_events e LEFT JOIN users u ON u.id = e.user_id
WHERE e.created_at >= $1 AND e.user_id IS NOT NULL
GROUP BY e.user_id, u.email, e.metric, e.unit;

-- name: OverviewKPIs :one
-- Admin overview, all computed here from the tables (window = last 30 days from $now).
-- Activation: a user who signed up 3+ days ago and, within 72 h of sign-up, has a full band
-- report (IELTS attempt with a stored band) or 5 scored attempts. D1/D7/D30: of users who
-- signed up 1/7/30+ days ago (within the last 120 days), the share with a scored attempt on
-- day N after sign-up (exactly that day, ±0).
WITH w AS (SELECT sqlc.arg(now)::timestamptz AS now)
SELECT
  (SELECT count(*) FROM users, w WHERE created_at > w.now - interval '30 days')::bigint AS signups_30d,
  (SELECT count(*) FROM users, w WHERE created_at > w.now - interval '7 days')::bigint AS signups_7d,
  (SELECT count(*) FROM users u, w WHERE u.created_at > w.now - interval '33 days' AND u.created_at <= w.now - interval '3 days')::bigint AS activation_base,
  (SELECT count(*) FROM users u, w WHERE u.created_at > w.now - interval '33 days' AND u.created_at <= w.now - interval '3 days'
     AND (EXISTS (SELECT 1 FROM pronunciation_attempts a WHERE a.user_id = u.id AND a.task_type <> 'shadowing'
                   AND a.rubric_score IS NOT NULL AND a.created_at < u.created_at + interval '72 hours')
          OR (SELECT count(*) FROM pronunciation_attempts a WHERE a.user_id = u.id
                AND a.created_at < u.created_at + interval '72 hours') >= 5))::bigint AS activated,
  (SELECT count(*) FROM users u, w WHERE u.created_at > w.now - interval '120 days' AND u.created_at <= w.now - interval '2 days')::bigint AS d1_base,
  (SELECT count(*) FROM users u, w WHERE u.created_at > w.now - interval '120 days' AND u.created_at <= w.now - interval '2 days'
     AND EXISTS (SELECT 1 FROM pronunciation_attempts a WHERE a.user_id = u.id
       AND a.created_at >= u.created_at + interval '1 day' AND a.created_at < u.created_at + interval '2 days'))::bigint AS d1_retained,
  (SELECT count(*) FROM users u, w WHERE u.created_at > w.now - interval '120 days' AND u.created_at <= w.now - interval '8 days')::bigint AS d7_base,
  (SELECT count(*) FROM users u, w WHERE u.created_at > w.now - interval '120 days' AND u.created_at <= w.now - interval '8 days'
     AND EXISTS (SELECT 1 FROM pronunciation_attempts a WHERE a.user_id = u.id
       AND a.created_at >= u.created_at + interval '7 days' AND a.created_at < u.created_at + interval '8 days'))::bigint AS d7_retained,
  (SELECT count(*) FROM users u, w WHERE u.created_at > w.now - interval '120 days' AND u.created_at <= w.now - interval '31 days')::bigint AS d30_base,
  (SELECT count(*) FROM users u, w WHERE u.created_at > w.now - interval '120 days' AND u.created_at <= w.now - interval '31 days'
     AND EXISTS (SELECT 1 FROM pronunciation_attempts a WHERE a.user_id = u.id
       AND a.created_at >= u.created_at + interval '30 days' AND a.created_at < u.created_at + interval '31 days'))::bigint AS d30_retained,
  (SELECT count(DISTINCT a.user_id) FROM pronunciation_attempts a, w WHERE a.created_at > w.now - interval '30 days')::bigint AS active_30d,
  (SELECT count(DISTINCT a.user_id) FROM pronunciation_attempts a, w WHERE a.created_at > w.now - interval '7 days')::bigint AS active_7d,
  -- Trials that ended 14+ days ago (within 120 days) and the ones followed by a paid block
  -- created between the trial start and 14 days after its end.
  (SELECT count(*) FROM subscriptions t, w WHERE t.source = 'trial' AND t.ends_at <= w.now - interval '14 days'
     AND t.ends_at > w.now - interval '120 days')::bigint AS trials_ended,
  (SELECT count(*) FROM subscriptions t, w WHERE t.source = 'trial' AND t.ends_at <= w.now - interval '14 days'
     AND t.ends_at > w.now - interval '120 days'
     AND EXISTS (SELECT 1 FROM subscriptions p WHERE p.user_id = t.user_id AND p.source IN ('manual_payment', 'payment')
       AND p.canceled_at IS NULL AND p.created_at >= t.starts_at AND p.created_at < t.ends_at + interval '14 days'))::bigint AS trials_converted,
  (SELECT coalesce(sum(amount_vnd), 0) FROM subscriptions s, w WHERE s.source IN ('manual_payment', 'payment')
     AND s.canceled_at IS NULL AND s.created_at > w.now - interval '30 days')::bigint AS revenue_30d_vnd,
  (SELECT count(DISTINCT user_id) FROM subscriptions s, w WHERE s.source IN ('manual_payment', 'payment')
     AND s.canceled_at IS NULL AND s.created_at > w.now - interval '30 days')::bigint AS payers_30d,
  (SELECT count(DISTINCT s.user_id) FROM subscriptions s JOIN plans p ON p.code = s.plan_code, w
     WHERE s.plan_code = 'premium' AND s.canceled_at IS NULL AND s.starts_at <= w.now
       AND w.now < s.ends_at + make_interval(days => p.grace_days))::bigint AS premium_now,
  (SELECT count(DISTINCT s.user_id) FROM subscriptions s, w
     WHERE s.plan_code = 'trial' AND s.canceled_at IS NULL AND s.starts_at <= w.now AND w.now < s.ends_at)::bigint AS trial_now,
  -- Paid blocks that ended in the last 60 days (14+ days ago) and those renewed by another
  -- paid block starting within 14 days of the end.
  (SELECT count(*) FROM subscriptions s, w WHERE s.source IN ('manual_payment', 'payment') AND s.canceled_at IS NULL
     AND s.ends_at <= w.now - interval '14 days' AND s.ends_at > w.now - interval '74 days')::bigint AS renewals_due,
  (SELECT count(*) FROM subscriptions s, w WHERE s.source IN ('manual_payment', 'payment') AND s.canceled_at IS NULL
     AND s.ends_at <= w.now - interval '14 days' AND s.ends_at > w.now - interval '74 days'
     AND EXISTS (SELECT 1 FROM subscriptions n WHERE n.user_id = s.user_id AND n.id <> s.id
       AND n.source IN ('manual_payment', 'payment') AND n.canceled_at IS NULL
       AND n.starts_at >= s.ends_at - interval '7 days' AND n.starts_at < s.ends_at + interval '14 days'))::bigint AS renewed,
  (SELECT count(DISTINCT user_id) FROM app_events, w WHERE name = 'quota_exceeded' AND created_at > w.now - interval '7 days')::bigint AS paywall_users_7d,
  -- Funnel: distinct users (a learner who sees the paywall five times is one).
  (SELECT count(DISTINCT user_id) FROM app_events, w WHERE name = 'paywall_shown' AND created_at > w.now - interval '30 days')::bigint AS paywall_shown_30d,
  (SELECT count(DISTINCT user_id) FROM app_events, w WHERE name = 'upgrade_clicked' AND created_at > w.now - interval '30 days')::bigint AS upgrade_clicked_30d,
  (SELECT count(DISTINCT user_id) FROM payment_orders, w WHERE created_at > w.now - interval '30 days')::bigint AS orders_created_30d,
  (SELECT count(DISTINCT user_id) FROM payment_orders, w WHERE status = 'paid' AND paid_at > w.now - interval '30 days')::bigint AS orders_paid_30d,
  (SELECT count(*) FROM payment_orders, w WHERE status = 'pending' AND expires_at > w.now)::bigint AS orders_pending;
