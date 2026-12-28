-- Undoes 000025 (unused invite links stop working).
BEGIN;
DROP TABLE IF EXISTS invites;
COMMIT;
