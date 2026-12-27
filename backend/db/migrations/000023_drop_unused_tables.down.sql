-- Recreates the tables exactly as 000001_init_schema created them (empty).
BEGIN;
CREATE TABLE sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  date TIMESTAMPTZ NOT NULL DEFAULT now(),
  listening_minutes INT NOT NULL DEFAULT 0,
  speaking_minutes INT NOT NULL DEFAULT 0,
  exercises_completed INT NOT NULL DEFAULT 0
);

CREATE TABLE vocab_gaps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  word TEXT NOT NULL,
  gap_type TEXT NOT NULL,
  occurrence_count INT NOT NULL DEFAULT 1,
  last_score REAL,
  status TEXT NOT NULL DEFAULT 'new',
  next_review_date TIMESTAMPTZ,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, word)
);

CREATE TABLE progress_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  week_of TIMESTAMPTZ NOT NULL,
  avg_accuracy REAL NOT NULL,
  avg_fluency REAL NOT NULL,
  vocab_mastered INT NOT NULL,
  streak INT NOT NULL
);
COMMIT;
