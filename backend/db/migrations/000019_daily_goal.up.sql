-- Daily goal (dashboard ring): how many recorded answers the learner wants to do each day.
-- An answer is a scored attempt (shadowing sentence or IELTS speaking), one row in
-- pronunciation_attempts. The streak does not use it (a day counts with one attempt).
BEGIN;
ALTER TABLE users ADD COLUMN daily_goal INT NOT NULL DEFAULT 10
  CONSTRAINT users_daily_goal_check CHECK (daily_goal BETWEEN 5 AND 50);
COMMIT;
