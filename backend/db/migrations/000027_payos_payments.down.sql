DROP TABLE IF EXISTS renewal_reminders;
ALTER TABLE users DROP COLUMN IF EXISTS reminders_opt_out_at;
DROP TABLE IF EXISTS admin_alerts;
DROP TABLE IF EXISTS payment_webhook_events;
DROP TABLE IF EXISTS payment_transactions;
DROP TABLE IF EXISTS order_provider_codes;
DROP INDEX IF EXISTS idx_orders_payos_pending;
ALTER TABLE payment_orders
  DROP CONSTRAINT IF EXISTS payment_orders_payos_code,
  DROP COLUMN IF EXISTS provider_fail_runs,
  DROP COLUMN IF EXISTS link_claimed_at,
  DROP COLUMN IF EXISTS link_state,
  DROP COLUMN IF EXISTS closed_at,
  DROP COLUMN IF EXISTS provider_error,
  DROP COLUMN IF EXISTS provider_checks,
  DROP COLUMN IF EXISTS provider_checked_at,
  DROP COLUMN IF EXISTS pay_to,
  DROP COLUMN IF EXISTS qr_code,
  DROP COLUMN IF EXISTS checkout_url,
  DROP COLUMN IF EXISTS provider_status,
  DROP COLUMN IF EXISTS provider_ref,
  DROP COLUMN IF EXISTS provider_order_code;
