-- SUB-001 P4: teachers, classes, join codes, summary-only class progress.
-- Row-level rule: every teacher query takes the class id AND teacher_id (the signed-in
-- teacher) and filters by both, so another teacher's class id simply finds nothing (404).
-- Member data only comes from rows with left_at IS NULL (current members).

-- name: ClassCreate :one
INSERT INTO classes (teacher_id, name, join_code, join_code_expires_at, join_code_set_at)
VALUES ($1, $2, sqlc.narg(join_code), sqlc.narg(join_code_expires_at),
  CASE WHEN sqlc.narg(join_code)::text IS NULL THEN NULL ELSE now() END)
RETURNING *;

-- name: ClassCountActiveByTeacher :one
SELECT count(*)::int FROM classes WHERE teacher_id = $1 AND archived_at IS NULL;

-- name: ClassListByTeacher :many
SELECT c.*,
  (SELECT count(*) FROM class_members m WHERE m.class_id = c.id AND m.left_at IS NULL)::int AS member_count
FROM classes c
WHERE c.teacher_id = $1
ORDER BY (c.archived_at IS NOT NULL), c.created_at DESC, c.id;

-- name: ClassGetForTeacher :one
SELECT c.*,
  (SELECT count(*) FROM class_members m WHERE m.class_id = c.id AND m.left_at IS NULL)::int AS member_count
FROM classes c
WHERE c.id = $1 AND c.teacher_id = $2;

-- name: ClassLockForTeacher :one
SELECT * FROM classes WHERE id = $1 AND teacher_id = $2 FOR UPDATE;

-- name: ClassUpdate :one
UPDATE classes SET name = $3, archived_at = sqlc.narg(archived_at), updated_at = now()
WHERE id = $1 AND teacher_id = $2
RETURNING *;

-- name: ClassSetCode :one
UPDATE classes SET join_code = sqlc.narg(join_code), join_code_expires_at = sqlc.narg(join_code_expires_at),
  join_code_set_at = CASE WHEN sqlc.narg(join_code)::text IS NULL THEN NULL ELSE now() END, updated_at = now()
WHERE id = $1 AND teacher_id = $2
RETURNING *;

-- name: ClassDelete :execrows
DELETE FROM classes WHERE id = $1 AND teacher_id = $2;

-- name: ClassMembersForTeacher :many
SELECT m.user_id, u.email, m.joined_at
FROM classes c
JOIN class_members m ON m.class_id = c.id AND m.left_at IS NULL
JOIN users u ON u.id = m.user_id
WHERE c.id = $1 AND c.teacher_id = $2
ORDER BY m.joined_at, m.id;

-- name: ClassRemoveMember :one
UPDATE class_members m SET left_at = now(), left_reason = 'removed'
FROM classes c
WHERE c.id = m.class_id AND c.id = $1 AND c.teacher_id = $2 AND m.user_id = $3 AND m.left_at IS NULL
RETURNING m.id, m.joined_at;

-- name: ClassProgressSummary :many
-- Summary per current member, counted only from the moment they joined (joining is the
-- consent; older practice stays private). Only aggregates leave the database: no audio_url,
-- no reference/recognized text, no per-attempt rows. One LATERAL aggregate per member on
-- idx_pronunciation_attempts_user_created (user_id, created_at DESC).
SELECT m.user_id, u.email, m.joined_at,
  s.attempts_7d::int AS attempts_7d,
  s.attempts_30d::int AS attempts_30d,
  s.attempts_total::int AS attempts_total,
  s.score_30d::real AS score_30d,
  s.fluency_30d::real AS fluency_30d,
  s.band_30d::real AS band_30d,
  s.banded_30d::int AS banded_30d,
  s.last_active_at::timestamptz AS last_active_at
FROM classes c
JOIN class_members m ON m.class_id = c.id AND m.left_at IS NULL
JOIN users u ON u.id = m.user_id
CROSS JOIN LATERAL (
  SELECT
    count(*) FILTER (WHERE a.created_at > now() - interval '7 days') AS attempts_7d,
    count(*) FILTER (WHERE a.created_at > now() - interval '30 days') AS attempts_30d,
    count(*) AS attempts_total,
    COALESCE(avg(a.overall_score) FILTER (WHERE a.created_at > now() - interval '30 days'), 0) AS score_30d,
    COALESCE(avg(a.fluency_score) FILTER (WHERE a.created_at > now() - interval '30 days'), 0) AS fluency_30d,
    COALESCE(avg(a.rubric_score) FILTER (
      WHERE a.created_at > now() - interval '30 days' AND a.task_type <> 'shadowing'
        AND a.rubric_version LIKE '2.%' AND a.rubric_score > 0), 0) AS band_30d,
    count(*) FILTER (
      WHERE a.created_at > now() - interval '30 days' AND a.task_type <> 'shadowing'
        AND a.rubric_version LIKE '2.%' AND a.rubric_score > 0) AS banded_30d,
    max(a.created_at) AS last_active_at
  FROM pronunciation_attempts a
  WHERE a.user_id = m.user_id AND a.created_at >= m.joined_at
) s
WHERE c.id = $1 AND c.teacher_id = $2
ORDER BY m.joined_at, m.id;

-- name: ClassMemberActiveDays :many
-- Local days with practice per current member since they joined (for the streak), newest first.
SELECT DISTINCT m.user_id, (a.created_at AT TIME ZONE sqlc.arg(tz)::text)::date AS day
FROM classes c
JOIN class_members m ON m.class_id = c.id AND m.left_at IS NULL
JOIN pronunciation_attempts a ON a.user_id = m.user_id AND a.created_at >= m.joined_at
  AND a.created_at > now() - interval '400 days'
WHERE c.id = sqlc.arg(class_id) AND c.teacher_id = sqlc.arg(teacher_id)
ORDER BY m.user_id, day DESC;

-- name: ClassJoinAttemptClaim :one
-- One join-code attempt of a learner (fixed 15-minute window), claimed atomically before the
-- code is looked up. Returns the attempts in the window including this one.
INSERT INTO class_join_attempts (user_id, window_start, attempts) VALUES ($1, now(), 1)
ON CONFLICT (user_id) DO UPDATE SET
  attempts = CASE WHEN class_join_attempts.window_start <= now() - interval '15 minutes' THEN 1 ELSE class_join_attempts.attempts + 1 END,
  window_start = CASE WHEN class_join_attempts.window_start <= now() - interval '15 minutes' THEN now() ELSE class_join_attempts.window_start END
RETURNING attempts, window_start;

-- name: ClassJoinAttemptRefund :exec
-- A successful preview/join gives its attempt back (only wrong codes use up the limit).
UPDATE class_join_attempts SET attempts = greatest(attempts - 1, 0) WHERE user_id = $1;

-- name: ClassFindByCode :one
-- A class that can be joined with this code now (code set, not expired, class not archived).
SELECT c.id, c.name, c.teacher_id, u.email AS teacher_email, u.role AS teacher_role,
  u.disabled_at AS teacher_disabled_at, c.join_code_expires_at, c.join_code_set_at
FROM classes c JOIN users u ON u.id = c.teacher_id
WHERE c.join_code = $1 AND c.join_code_expires_at > now() AND c.archived_at IS NULL;

-- name: ClassLockByCode :one
-- ClassFindByCode for the join itself: locks the class row, so a rotation, an archive or the
-- member cap cannot race the join.
SELECT c.id, c.name, c.teacher_id, u.email AS teacher_email, u.role AS teacher_role,
  u.disabled_at AS teacher_disabled_at, c.join_code_expires_at, c.join_code_set_at
FROM classes c JOIN users u ON u.id = c.teacher_id
WHERE c.join_code = $1 AND c.join_code_expires_at > now() AND c.archived_at IS NULL
FOR UPDATE OF c;

-- name: ClassRemovedSince :one
-- The teacher removed this learner after $since (the current code's time): that code must not
-- let them back in.
SELECT EXISTS (SELECT 1 FROM class_members WHERE class_id = $1 AND user_id = $2
  AND left_reason = 'removed' AND left_at > sqlc.arg(since)::timestamptz)::bool;

-- name: ClassCountCurrentMembers :one
SELECT count(*)::int FROM class_members WHERE class_id = $1 AND left_at IS NULL;

-- name: ClassMemberInsert :one
INSERT INTO class_members (class_id, user_id, consent_version) VALUES ($1, $2, $3)
ON CONFLICT (class_id, user_id) WHERE left_at IS NULL DO NOTHING
RETURNING id, joined_at;

-- name: ClassMemberReconsent :one
-- A current member joins again after the consent text changed: the newer version is stored.
UPDATE class_members SET consent_version = $3, consented_at = now()
WHERE class_id = $1 AND user_id = $2 AND left_at IS NULL AND consent_version <> $3
RETURNING joined_at;

-- name: ClassCurrentMembership :one
SELECT id, joined_at FROM class_members WHERE class_id = $1 AND user_id = $2 AND left_at IS NULL;

-- name: ClassListForLearner :many
SELECT c.id, c.name, u.email AS teacher_email, m.joined_at, c.archived_at
FROM class_members m
JOIN classes c ON c.id = m.class_id
JOIN users u ON u.id = c.teacher_id
WHERE m.user_id = $1 AND m.left_at IS NULL
ORDER BY m.joined_at DESC, m.id;

-- name: ClassLeave :one
UPDATE class_members SET left_at = now(), left_reason = 'left'
WHERE class_id = $1 AND user_id = $2 AND left_at IS NULL
RETURNING id, joined_at;

-- name: AdminListClasses :many
-- Admin overview: no join codes, no member data beyond the count.
SELECT c.id, c.name, c.teacher_id, u.email AS teacher_email, c.archived_at, c.created_at,
  (c.join_code IS NOT NULL AND c.join_code_expires_at > now())::boolean AS code_active,
  (SELECT count(*) FROM class_members m WHERE m.class_id = c.id AND m.left_at IS NULL)::int AS member_count
FROM classes c JOIN users u ON u.id = c.teacher_id
WHERE (sqlc.narg(q)::text IS NULL OR c.name ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\'
       OR u.email ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\')
ORDER BY c.created_at DESC, c.id
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset);

-- name: AdminCountClasses :one
SELECT count(*) FROM classes c JOIN users u ON u.id = c.teacher_id
WHERE (sqlc.narg(q)::text IS NULL OR c.name ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\'
       OR u.email ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\');
