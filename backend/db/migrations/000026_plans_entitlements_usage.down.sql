-- Undoes 000026: plans, subscriptions, counters, usage/product events, mock-test sessions
-- and orders are dropped (their data is lost: export orders first, they are accounting
-- records). Everyone is back on the env-based limits.
BEGIN;

DROP TABLE IF EXISTS billing_settings;
DROP TABLE IF EXISTS mock_test_sessions;
DROP TABLE IF EXISTS app_events;
DROP TABLE IF EXISTS usage_events;
DROP TABLE IF EXISTS usage_counters;
DROP TABLE IF EXISTS subscriptions;
DROP TABLE IF EXISTS payment_orders;
DROP TABLE IF EXISTS plan_limits;
DROP TABLE IF EXISTS plan_prices;
DROP TABLE IF EXISTS plans;

COMMIT;
