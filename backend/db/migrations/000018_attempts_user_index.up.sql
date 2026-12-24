-- Most attempt queries (history, progress, review) filter by user_id and sort by created_at;
-- the only indexes on user_id so far are partial (question sets, pending grading).
CREATE INDEX IF NOT EXISTS idx_pronunciation_attempts_user_created
  ON pronunciation_attempts(user_id, created_at DESC);
