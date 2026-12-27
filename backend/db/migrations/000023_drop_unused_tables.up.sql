-- CODE-22: drop three tables from the first schema that nothing ever used. No sqlc query,
-- Go code, view or foreign key refers to sessions, vocab_gaps or progress_snapshots (the
-- word review lives in review_words, progress is computed from the attempt tables). They
-- were always empty in the app; the down migration recreates them exactly as 000001.
BEGIN;
DROP TABLE IF EXISTS progress_snapshots;
DROP TABLE IF EXISTS vocab_gaps;
DROP TABLE IF EXISTS sessions;
COMMIT;
