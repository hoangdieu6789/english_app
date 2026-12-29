-- Undoes 000030 (seat grants and pool counters are dropped; usage events lose the
-- assignment column).
BEGIN;
DROP INDEX IF EXISTS idx_usage_events_assignment;
ALTER TABLE usage_events DROP COLUMN IF EXISTS assignment_id;
DROP TABLE IF EXISTS class_pool_daily;
DROP TABLE IF EXISTS class_pool_usage;
DROP TABLE IF EXISTS class_seat_grants;
COMMIT;
