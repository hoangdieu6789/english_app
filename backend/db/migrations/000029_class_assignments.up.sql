-- CLS-002 A1: class assignments ("Bài tập"). A teacher gives a class homework from existing
-- content: one IELTS Part 1 topic, one Part 2 cue card with its Part 3 questions, or a list of
-- 5-30 words of the app word list. The items are a frozen copy (later changes to the question
-- bank never change homework). Learners do it in the normal practice screens; one result row per
-- learner and item keeps the latest graded try (AI band + the 4 criteria bands for IELTS, the
-- word score for words; never text or audio). The teacher sees results only of current members
-- who agreed to consent v3 (the service filters; leaving or being removed deletes the rows).
--
-- pronunciation_attempts is NOT altered: running API pods of the previous release read it
-- with SELECT * (a new column would break them during a rolling deploy). Attempts are linked
-- to their assignment item in class_assignment_attempts instead.
BEGIN;

CREATE TABLE class_assignments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id        UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  created_by      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CONSTRAINT class_assignments_kind_check CHECK (kind IN ('ielts_part1', 'ielts_part23', 'word_list')),
  -- Same character rules as class names (checked in the service).
  title           TEXT NOT NULL CONSTRAINT class_assignments_title_check CHECK (char_length(btrim(title)) BETWEEN 1 AND 80),
  note            TEXT NOT NULL DEFAULT '' CONSTRAINT class_assignments_note_check CHECK (char_length(note) <= 500),
  question_set_id UUID NULL REFERENCES ielts_question_sets(id) ON DELETE RESTRICT,
  due_at          TIMESTAMPTZ NOT NULL,
  -- Closed by the teacher: learners still see it (and their results) but cannot answer.
  closed_at       TIMESTAMPTZ NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT class_assignments_set_kind CHECK ((kind = 'word_list') = (question_set_id IS NULL))
);
CREATE INDEX idx_class_assignments_class ON class_assignments(class_id, created_at DESC);
CREATE INDEX idx_class_assignments_created_by ON class_assignments(created_by);
CREATE INDEX idx_class_assignments_set ON class_assignments(question_set_id) WHERE question_set_id IS NOT NULL;

CREATE TABLE class_assignment_items (
  assignment_id UUID NOT NULL REFERENCES class_assignments(id) ON DELETE CASCADE,
  position      INT  NOT NULL CONSTRAINT class_assignment_items_position_check CHECK (position BETWEEN 0 AND 39),
  task_type     TEXT NOT NULL CONSTRAINT class_assignment_items_task_check CHECK (task_type IN ('part1', 'part2', 'part3', 'word')),
  prompt        TEXT NOT NULL CONSTRAINT class_assignment_items_prompt_check CHECK (char_length(prompt) BETWEEN 1 AND 1000),
  -- Part 2: the cue card's "You should say" points (empty otherwise).
  points        TEXT[] NOT NULL DEFAULT '{}',
  vocab_word_id UUID NULL REFERENCES vocab_words(id) ON DELETE SET NULL,
  PRIMARY KEY (assignment_id, position)
);
CREATE INDEX idx_class_assignment_items_vocab ON class_assignment_items(vocab_word_id) WHERE vocab_word_id IS NOT NULL;

-- One row per learner and item. tries = graded tries claimed since the learner (re)joined
-- (a call refused before any provider call or refunded gives its try back; its own counter,
-- deleted with the row on leave, so a re-join starts at 0; the cap of 2 per item is enforced
-- by class_assignment_tries, which outlives a leave). The row is "done" once last_at is set (a graded try was
-- stored). graded_by: who paid the AI grading of the latest try (class_pool, own_plan),
-- locked (over the learner's plan), locked_pool / locked_daily (the learner holds a seat but
-- the class pool is empty / the learner reached the pool's daily cap, and the own plan is
-- over too), grading_failed (the AI grading failed and its unit was given back).
CREATE TABLE class_assignment_results (
  assignment_id UUID NOT NULL,
  position      INT  NOT NULL,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempt_id    UUID NULL REFERENCES pronunciation_attempts(id) ON DELETE SET NULL,
  tries         INT  NOT NULL DEFAULT 0 CONSTRAINT class_assignment_results_tries_check CHECK (tries BETWEEN 0 AND 2),
  band          NUMERIC(2,1) NULL CONSTRAINT class_assignment_results_band_check CHECK (band BETWEEN 0 AND 9),
  criteria      JSONB NULL,     -- {"fc","lr","gra","p"}: bands only, never text
  score         REAL NULL CONSTRAINT class_assignment_results_score_check CHECK (score BETWEEN 0 AND 100),
  graded_by     TEXT NULL CONSTRAINT class_assignment_results_graded_by_check CHECK (graded_by IN ('class_pool', 'own_plan', 'locked', 'locked_pool', 'locked_daily', 'grading_failed')),
  first_at      TIMESTAMPTZ NULL,
  last_at       TIMESTAMPTZ NULL,
  PRIMARY KEY (assignment_id, position, user_id),
  FOREIGN KEY (assignment_id, position) REFERENCES class_assignment_items(assignment_id, position) ON DELETE CASCADE
);
CREATE INDEX idx_class_assignment_results_user ON class_assignment_results(user_id);
CREATE INDEX idx_class_assignment_results_attempt ON class_assignment_results(attempt_id) WHERE attempt_id IS NOT NULL;

-- Graded tries claimed per item: ONLY the cap of 2 tries per item (never copied into the
-- results, never shown to the teacher). Kept when the learner leaves or is removed, so leaving
-- and joining again does not reset the cap. A row names nobody and has no time: user_key is
-- HMAC-SHA256(server key derived from JWT_ACCESS_SECRET, user id + assignment id), so a kept
-- row cannot be tied to a learner (or to their rows of other assignments) without the server
-- key. A row whose count goes back to 0 (refused / refunded try) is deleted. Deleted with the
-- assignment (items) or by the retention clean-up; no FK to users (a deleted account's rows are
-- anonymous counts and go with the assignment).
CREATE TABLE class_assignment_tries (
  assignment_id UUID  NOT NULL,
  position      INT   NOT NULL,
  user_key      BYTEA NOT NULL CONSTRAINT class_assignment_tries_key_check CHECK (octet_length(user_key) = 32),
  tries         INT   NOT NULL DEFAULT 0 CONSTRAINT class_assignment_tries_tries_check CHECK (tries BETWEEN 0 AND 2),
  PRIMARY KEY (assignment_id, position, user_key),
  FOREIGN KEY (assignment_id, position) REFERENCES class_assignment_items(assignment_id, position) ON DELETE CASCADE
);

-- Every homework attempt and the item it answered (the learner's own history keeps the attempt
-- when the assignment is deleted: only this link goes).
CREATE TABLE class_assignment_attempts (
  attempt_id    UUID PRIMARY KEY REFERENCES pronunciation_attempts(id) ON DELETE CASCADE,
  assignment_id UUID NOT NULL REFERENCES class_assignments(id) ON DELETE CASCADE,
  position      INT  NOT NULL,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  graded_by     TEXT NOT NULL CONSTRAINT class_assignment_attempts_graded_by_check CHECK (graded_by IN ('class_pool', 'own_plan', 'locked', 'locked_pool', 'locked_daily', 'grading_failed')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_class_assignment_attempts_assignment ON class_assignment_attempts(assignment_id, position);
CREATE INDEX idx_class_assignment_attempts_user ON class_assignment_attempts(user_id);

COMMIT;
