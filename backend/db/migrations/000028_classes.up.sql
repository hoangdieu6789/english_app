-- SUB-001 P4: teachers and classes. A user with role 'teacher' (set by the owner) creates
-- classes; a learner joins with a short join code after reading the consent text (the
-- teacher sees a SUMMARY of their practice: streak, attempt counts, average scores, band
-- estimates, last active; never audio, transcripts or single attempts). Membership rows are
-- kept when a learner leaves or is removed (left_at), so joins and leaves stay auditable;
-- only rows with left_at IS NULL give the teacher access.
-- Organisations / seats (plan §9) are not built: a class belongs to one teacher.
BEGIN;

CREATE TABLE classes (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL CONSTRAINT classes_name_check CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  -- Random 8-character code (A-Z 2-9 without look-alikes), NULL = joining is off. Stored in
  -- clear text on purpose: the teacher copies it again later; it is a shareable class code,
  -- not a secret credential (expiry + rotation + per-user attempt limit guard it).
  join_code            TEXT NULL CONSTRAINT classes_join_code_check CHECK (join_code ~ '^[A-HJ-NP-Z2-9]{8}$'),
  join_code_expires_at TIMESTAMPTZ NULL,
  -- When the current code was made: a learner the teacher removed AFTER this time cannot come
  -- back with the same code (a new code lets them in again).
  join_code_set_at     TIMESTAMPTZ NULL,
  archived_at          TIMESTAMPTZ NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT classes_code_expiry CHECK ((join_code IS NULL) = (join_code_expires_at IS NULL)),
  CONSTRAINT classes_code_set CHECK ((join_code IS NULL) = (join_code_set_at IS NULL))
);
CREATE UNIQUE INDEX classes_join_code_key ON classes(join_code) WHERE join_code IS NOT NULL;
CREATE INDEX idx_classes_teacher ON classes(teacher_id, created_at DESC);
CREATE INDEX idx_classes_created ON classes(created_at DESC);

CREATE TABLE class_members (
  id              BIGSERIAL PRIMARY KEY,
  class_id        UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),   -- joining after the consent text = consent
  consent_version TEXT NOT NULL,                        -- which consent text the learner saw
  consented_at    TIMESTAMPTZ NOT NULL DEFAULT now(),   -- when; joining again with a newer text updates both
  left_at         TIMESTAMPTZ NULL,
  left_reason     TEXT NULL CONSTRAINT class_members_left_reason_check CHECK (left_reason IN ('left', 'removed')),
  CONSTRAINT class_members_left CHECK ((left_at IS NULL) = (left_reason IS NULL)),
  CONSTRAINT class_members_left_after CHECK (left_at IS NULL OR left_at >= joined_at)
);
-- At most one current membership per learner and class (a learner can join again later).
CREATE UNIQUE INDEX class_members_current ON class_members(class_id, user_id) WHERE left_at IS NULL;
-- Plain indexes on both foreign keys (current and past rows): the ON DELETE CASCADE of a class
-- or a user, and the learner's class list.
CREATE INDEX idx_class_members_class ON class_members(class_id);
CREATE INDEX idx_class_members_user ON class_members(user_id);

-- Join-code attempts per learner (preview + join), fixed 15-minute window. Claimed before the
-- code is looked up (one atomic upsert), refunded on success, so parallel guesses cannot pass
-- the limit and a learner who types the right code is never locked out by it. In Postgres, not
-- in memory: survives restarts and is shared by API replicas.
CREATE TABLE class_join_attempts (
  user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts     INT NOT NULL DEFAULT 0 CHECK (attempts >= 0)
);

COMMIT;
