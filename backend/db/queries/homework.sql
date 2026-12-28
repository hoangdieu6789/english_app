-- CLS-002 A1: class assignments. Teacher queries take the class id AND teacher_id (another
-- teacher's class finds nothing: 404). Learner queries join a CURRENT membership (left_at IS
-- NULL): a learner who left or was removed finds nothing.

-- name: HwCountOpen :one
SELECT count(*)::int FROM class_assignments WHERE class_id = $1 AND closed_at IS NULL;

-- name: HwCountCreatedSince :one
SELECT count(*)::int FROM class_assignments WHERE class_id = $1 AND created_at > sqlc.arg(since)::timestamptz;

-- name: HwInsert :one
INSERT INTO class_assignments (class_id, created_by, kind, title, note, question_set_id, due_at)
VALUES ($1, $2, $3, $4, $5, sqlc.narg(question_set_id), $6)
RETURNING *;

-- name: HwInsertItem :exec
INSERT INTO class_assignment_items (assignment_id, position, task_type, prompt, points, vocab_word_id)
VALUES ($1, $2, $3, $4, $5, sqlc.narg(vocab_word_id));

-- name: HwListForTeacher :many
SELECT a.*, (SELECT count(*) FROM class_assignment_items i WHERE i.assignment_id = a.id)::int AS item_count
FROM class_assignments a JOIN classes c ON c.id = a.class_id
WHERE a.class_id = $1 AND c.teacher_id = $2
ORDER BY (a.closed_at IS NOT NULL), a.created_at DESC, a.id;

-- name: HwGetForTeacher :one
SELECT a.* FROM class_assignments a JOIN classes c ON c.id = a.class_id
WHERE a.id = $1 AND a.class_id = $2 AND c.teacher_id = $3;

-- name: HwLockForTeacher :one
SELECT a.* FROM class_assignments a JOIN classes c ON c.id = a.class_id
WHERE a.id = $1 AND a.class_id = $2 AND c.teacher_id = $3
FOR UPDATE OF a;

-- name: HwItems :many
SELECT * FROM class_assignment_items WHERE assignment_id = $1 ORDER BY position;

-- name: HwUpdate :exec
UPDATE class_assignments SET title = $3, note = $4, due_at = $5, closed_at = sqlc.narg(closed_at), updated_at = now()
WHERE id = $1 AND class_id = $2;

-- name: HwDelete :execrows
DELETE FROM class_assignments WHERE id = $1 AND class_id = $2;

-- name: HwCountResults :one
-- Graded tries stored for the assignment (any learner, current or not).
SELECT count(*)::int FROM class_assignment_results WHERE assignment_id = $1 AND last_at IS NOT NULL;

-- name: HwUsedSets :many
SELECT DISTINCT question_set_id::uuid AS question_set_id FROM class_assignments
WHERE class_id = $1 AND question_set_id IS NOT NULL;

-- name: HwClassMembers :many
-- Current members of an own class with the consent version they agreed to.
SELECT m.user_id, u.email, m.joined_at, m.consent_version
FROM classes c
JOIN class_members m ON m.class_id = c.id AND m.left_at IS NULL
JOIN users u ON u.id = m.user_id
WHERE c.id = $1 AND c.teacher_id = $2
ORDER BY m.joined_at, m.id;

-- name: HwClassResults :many
-- Result rows of current members for every assignment of an own class (bands, scores and
-- times only). The service drops members without consent v3.
SELECT r.assignment_id, r.position, r.user_id, r.tries, COALESCE(r.band, 0)::float8 AS band, r.criteria, r.score, r.graded_by, r.first_at, r.last_at
FROM class_assignment_results r
JOIN class_assignments a ON a.id = r.assignment_id
JOIN classes c ON c.id = a.class_id
JOIN class_members m ON m.class_id = a.class_id AND m.user_id = r.user_id AND m.left_at IS NULL
WHERE a.class_id = $1 AND c.teacher_id = $2
ORDER BY r.assignment_id, r.user_id, r.position;

-- name: HwListForLearner :many
-- Assignments of every class the learner is a current member of, with their own progress.
SELECT a.id, a.class_id, a.kind, a.title, a.due_at, a.closed_at, a.created_at, c.name AS class_name,
  c.archived_at AS class_archived_at, m.consent_version,
  (SELECT count(*) FROM class_assignment_items i WHERE i.assignment_id = a.id)::int AS item_count,
  (SELECT count(*) FROM class_assignment_results r WHERE r.assignment_id = a.id AND r.user_id = m.user_id AND r.last_at IS NOT NULL)::int AS done_count,
  (SELECT max(r.last_at) FROM class_assignment_results r WHERE r.assignment_id = a.id AND r.user_id = m.user_id)::timestamptz AS last_at
FROM class_members m
JOIN classes c ON c.id = m.class_id
JOIN class_assignments a ON a.class_id = m.class_id
WHERE m.user_id = $1 AND m.left_at IS NULL
ORDER BY a.due_at, a.created_at, a.id;

-- name: HwGetForLearner :one
SELECT a.*, c.name AS class_name, c.archived_at AS class_archived_at, u.email AS teacher_email, m.consent_version
FROM class_assignments a
JOIN classes c ON c.id = a.class_id
JOIN users u ON u.id = c.teacher_id
JOIN class_members m ON m.class_id = a.class_id AND m.user_id = sqlc.arg(user_id) AND m.left_at IS NULL
WHERE a.id = sqlc.arg(id);

-- name: HwMyResults :many
SELECT position, tries, COALESCE(band, 0)::float8 AS band, criteria, score, graded_by, first_at, last_at
FROM class_assignment_results WHERE assignment_id = $1 AND user_id = $2 ORDER BY position;

-- name: HwTicket :one
-- What a homework answer needs to be checked: the assignment, its class, the learner's current
-- membership and the item (NULL columns when there is no item at that position).
SELECT a.id, a.class_id, a.kind, a.question_set_id, a.due_at, a.closed_at, c.archived_at AS class_archived_at, c.teacher_id,
  m.consent_version, i.task_type AS task_type, i.prompt AS prompt, i.points AS points, i.vocab_word_id AS vocab_word_id
FROM class_assignments a
JOIN classes c ON c.id = a.class_id
JOIN class_members m ON m.class_id = a.class_id AND m.user_id = sqlc.arg(user_id) AND m.left_at IS NULL
LEFT JOIN class_assignment_items i ON i.assignment_id = a.id AND i.position = sqlc.arg(position)
WHERE a.id = sqlc.arg(id);

-- name: HwClaimTry :one
-- One graded try of a learner on an item, claimed atomically before any provider call: of N
-- parallel answers only max_tries get a row back.
INSERT INTO class_assignment_results AS r (assignment_id, position, user_id, tries)
VALUES ($1, $2, $3, 1)
ON CONFLICT (assignment_id, position, user_id) DO UPDATE SET tries = r.tries + 1
WHERE r.tries < sqlc.arg(max_tries)::int
RETURNING tries;

-- name: HwReleaseTry :exec
UPDATE class_assignment_results SET tries = tries - 1
WHERE assignment_id = $1 AND position = $2 AND user_id = $3 AND tries > 0;

-- name: HwDropEmptyResult :exec
DELETE FROM class_assignment_results
WHERE assignment_id = $1 AND position = $2 AND user_id = $3 AND tries = 0 AND last_at IS NULL;

-- name: HwRecordResult :execrows
-- The latest graded try counts.
UPDATE class_assignment_results SET attempt_id = sqlc.narg(attempt_id), band = sqlc.narg(band)::numeric, criteria = sqlc.narg(criteria),
  score = sqlc.narg(score), graded_by = $4, first_at = COALESCE(first_at, now()), last_at = now()
WHERE assignment_id = $1 AND position = $2 AND user_id = $3;

-- name: HwLinkAttempt :exec
INSERT INTO class_assignment_attempts (attempt_id, assignment_id, position, user_id, graded_by)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (attempt_id) DO NOTHING;

-- name: HwRefreshFromAttempt :execrows
-- After the AI graded an attempt (in the background): copy ONLY the bands into the result
-- row(s) that point at it (overall band + the 4 criteria; no text leaves the attempt).
UPDATE class_assignment_results r SET
  band = CASE WHEN a.rubric_score IS NULL THEN NULL ELSE round(a.rubric_score::numeric * 2) / 2 END,
  criteria = jsonb_strip_nulls(jsonb_build_object(
    'fc',  (SELECT (c->>'band')::numeric FROM jsonb_array_elements(COALESCE(a.rubric->'criteria', '[]'::jsonb)) c WHERE c->>'id' = 'fluency_coherence' AND (c->>'band')::numeric > 0 LIMIT 1),
    'lr',  (SELECT (c->>'band')::numeric FROM jsonb_array_elements(COALESCE(a.rubric->'criteria', '[]'::jsonb)) c WHERE c->>'id' = 'lexical_resource' AND (c->>'band')::numeric > 0 LIMIT 1),
    'gra', (SELECT (c->>'band')::numeric FROM jsonb_array_elements(COALESCE(a.rubric->'criteria', '[]'::jsonb)) c WHERE c->>'id' = 'grammatical_range_accuracy' AND (c->>'band')::numeric > 0 LIMIT 1),
    'p',   CASE WHEN (a.rubric->'pronunciation'->>'band')::numeric > 0 THEN (a.rubric->'pronunciation'->>'band')::numeric END))
FROM pronunciation_attempts a
WHERE a.id = $1 AND r.attempt_id = a.id;

-- name: HwDeleteMemberResults :execrows
-- A learner left or was removed: their homework results in that class go at once.
DELETE FROM class_assignment_results r USING class_assignments a
WHERE a.id = r.assignment_id AND a.class_id = $1 AND r.user_id = $2;

-- name: HwDeleteOldClosedResults :execrows
-- Retention: results of closed assignments 180 days after the due date.
DELETE FROM class_assignment_results r USING class_assignments a
WHERE a.id = r.assignment_id AND a.closed_at IS NOT NULL AND a.due_at < sqlc.arg(before)::timestamptz;

-- name: HwLockAttempt :one
SELECT id FROM pronunciation_attempts WHERE id = $1 FOR UPDATE;

-- name: HwMembership :one
SELECT id, consent_version FROM class_members WHERE class_id = $1 AND user_id = $2 AND left_at IS NULL;

-- name: HwReconsent :execrows
UPDATE class_members SET consent_version = $3, consented_at = now()
WHERE class_id = $1 AND user_id = $2 AND left_at IS NULL AND consent_version <> $3;

-- name: HwVocabWordIDs :many
SELECT id, word FROM vocab_words WHERE word = ANY(sqlc.arg(words)::text[]);

-- name: HwEnsureVocabWord :one
-- A word of the app list (internal/vocab) that the start-up seed has not written yet.
INSERT INTO vocab_words (word, source, rank, band) VALUES ($1, $2, $3, $4)
ON CONFLICT (word) DO UPDATE SET word = EXCLUDED.word
RETURNING id;

-- name: HwQuestionSets :many
-- The shared bank for teachers (no learner progress).
SELECT id, kind, topic, prompt, points, questions, source FROM ielts_question_sets
WHERE kind = $1 AND (sqlc.narg(q)::text IS NULL OR topic ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\'
  OR prompt ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\')
ORDER BY source = 'generated', topic
LIMIT 200;

-- name: HwAdminCounts :many
-- Admin class list: assignments per class (no content).
SELECT class_id, count(*)::int AS assignments FROM class_assignments
WHERE class_id = ANY(sqlc.arg(class_ids)::uuid[]) GROUP BY class_id;
