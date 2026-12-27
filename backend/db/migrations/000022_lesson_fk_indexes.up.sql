-- Indexes for the foreign keys to lessons and for lessons.created_by (CODE-23). Deleting a
-- lesson runs the ON DELETE rules of dictation_attempts, lesson_progress (CASCADE) and
-- notebook_entries (SET NULL); without an index on lesson_id each of them scans its whole
-- table. lesson_progress's primary key (user_id, lesson_id) cannot serve a lookup by lesson.
-- lessons.created_by is used by the lesson ownership rule (ListLessons, DeleteLesson) and by
-- ON DELETE SET NULL when a user is deleted. Partial where the column is nullable.
CREATE INDEX IF NOT EXISTS idx_dictation_attempts_lesson ON dictation_attempts(lesson_id);
CREATE INDEX IF NOT EXISTS idx_lesson_progress_lesson ON lesson_progress(lesson_id);
CREATE INDEX IF NOT EXISTS idx_notebook_entries_lesson ON notebook_entries(lesson_id) WHERE lesson_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lessons_created_by ON lessons(created_by) WHERE created_by IS NOT NULL;
