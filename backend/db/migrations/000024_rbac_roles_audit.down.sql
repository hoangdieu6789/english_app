-- Undoes 000024: the foreign keys go back to no ON DELETE action, the audit log and the role,
-- status and last-seen columns are dropped (their data is lost).
BEGIN;

ALTER TABLE practice_sentences DROP CONSTRAINT practice_sentences_user_id_fkey,
  ADD CONSTRAINT practice_sentences_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE pronunciation_attempts DROP CONSTRAINT pronunciation_attempts_user_id_fkey,
  ADD CONSTRAINT pronunciation_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE refresh_tokens DROP CONSTRAINT refresh_tokens_user_id_fkey,
  ADD CONSTRAINT refresh_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id);

DROP TABLE IF EXISTS audit_log;
DROP FUNCTION IF EXISTS audit_log_append_only();

DROP INDEX IF EXISTS users_one_owner;
DROP INDEX IF EXISTS idx_users_created_at;
DROP INDEX IF EXISTS idx_users_role;
ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_terms_pair,
  DROP COLUMN IF EXISTS terms_version,
  DROP COLUMN IF EXISTS terms_accepted_at,
  DROP COLUMN IF EXISTS signup_source,
  DROP COLUMN IF EXISTS last_seen_at,
  DROP COLUMN IF EXISTS disabled_at,
  DROP COLUMN IF EXISTS role;

COMMIT;
