DROP TABLE IF EXISTS renewal_reminders;
DROP TABLE IF EXISTS payment_webhook_events;
DROP TABLE IF EXISTS payment_transactions;
DROP INDEX IF EXISTS idx_orders_payos_pending;
ALTER TABLE payment_orders
  DROP CONSTRAINT IF EXISTS payment_orders_payos_code,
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
