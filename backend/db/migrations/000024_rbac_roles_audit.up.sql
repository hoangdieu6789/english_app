-- SUB-001 P1: one global role per user, account status, an append-only audit log, and
-- ON DELETE CASCADE on the last three foreign keys to users (account deletion later).
-- Every existing account becomes a learner; nothing else about it changes. The owner is set
-- once with the one-off command `api set-owner <email>` (cmd/api/setowner.go), never here.
BEGIN;

ALTER TABLE users
  ADD COLUMN role TEXT NOT NULL DEFAULT 'learner'
    CONSTRAINT users_role_check CHECK (role IN ('owner', 'admin', 'teacher', 'learner')),
  ADD COLUMN disabled_at TIMESTAMPTZ NULL,
  ADD COLUMN last_seen_at TIMESTAMPTZ NULL, -- set on sign-in and refresh, for the admin list
  -- [BR] P1-a: the label of the invite the account signed up with ('founding', 'tutor:lan');
  -- NULL = signed up without an invite (and every account older than this migration).
  ADD COLUMN signup_source TEXT NULL,
  -- [BR] P1-b: consent record (PDPL): when the person accepted the terms + privacy notice and
  -- confirmed being 16+ or having a parent's/guardian's consent, and which text version.
  -- NULL for accounts older than this migration: they are asked again later.
  ADD COLUMN terms_accepted_at TIMESTAMPTZ NULL,
  ADD COLUMN terms_version TEXT NULL,
  ADD CONSTRAINT users_terms_pair CHECK ((terms_accepted_at IS NULL) = (terms_version IS NULL));

-- The admin user list filters by role (few owners/admins) and sorts by creation.
CREATE INDEX idx_users_role ON users(role) WHERE role <> 'learner';
CREATE INDEX idx_users_created_at ON users(created_at DESC);
-- At most one owner: two `api set-owner` runs at the same moment cannot both win (the second
-- gets a unique violation, reported as "another account is already the owner").
CREATE UNIQUE INDEX users_one_owner ON users(role) WHERE role = 'owner';

-- Append-only: the app has only INSERT and SELECT queries for this table.
CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    UUID REFERENCES users(id) ON DELETE SET NULL, -- NULL = system / CLI
  action      TEXT NOT NULL,          -- 'user.role.set', 'user.disable', 'invite.create', ...
  target_type TEXT NOT NULL,          -- 'user', 'invite'
  target_id   TEXT NOT NULL,
  detail      JSONB NOT NULL DEFAULT '{}', -- before/after, reason; never secrets or tokens
  ip          INET,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_target ON audit_log(target_type, target_id, created_at DESC);
CREATE INDEX idx_audit_actor ON audit_log(actor_id, created_at DESC);
CREATE INDEX idx_audit_created ON audit_log(created_at DESC);

-- Append-only, enforced by the database: no UPDATE, DELETE or TRUNCATE, whatever the app does.
-- The one exception is the actor's account being deleted (ON DELETE SET NULL on actor_id):
-- an UPDATE that only turns actor_id from a value into NULL, AND comes from the foreign key's
-- own action (trigger depth > 1). A direct `UPDATE audit_log SET actor_id = NULL` from the app
-- runs at depth 1 and is refused, so "who did it" can't be erased.
-- Retention, if ever needed, is a migration that drops this trigger on purpose.
CREATE FUNCTION audit_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.actor_id IS NOT NULL AND NEW.actor_id IS NULL AND pg_trigger_depth() > 1
       AND (to_jsonb(NEW) - 'actor_id') = (to_jsonb(OLD) - 'actor_id') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();

-- The three foreign keys to users from the first migrations without ON DELETE.
ALTER TABLE refresh_tokens DROP CONSTRAINT refresh_tokens_user_id_fkey,
  ADD CONSTRAINT refresh_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE pronunciation_attempts DROP CONSTRAINT pronunciation_attempts_user_id_fkey,
  ADD CONSTRAINT pronunciation_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE practice_sentences DROP CONSTRAINT practice_sentences_user_id_fkey,
  ADD CONSTRAINT practice_sentences_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

COMMIT;
