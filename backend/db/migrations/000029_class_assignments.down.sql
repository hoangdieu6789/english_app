-- Undoes 000029 (assignments, their items, results and attempt links are dropped; the
-- learners' attempts stay).
BEGIN;
DROP TABLE IF EXISTS class_assignment_attempts;
DROP TABLE IF EXISTS class_assignment_results;
DROP TABLE IF EXISTS class_assignment_items;
DROP TABLE IF EXISTS class_assignments;
COMMIT;
