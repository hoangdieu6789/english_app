-- CLS-002 A2: class seats and the class grading pool. Every time is passed in ($now).

-- name: SeatClassForGrant :one
-- The class a grant is for, with its teacher (locked: grants of one class are serialised).
SELECT c.id, c.name, c.teacher_id, u.email AS teacher_email, u.role AS teacher_role, u.disabled_at AS teacher_disabled_at
FROM classes c JOIN users u ON u.id = c.teacher_id
WHERE c.id = $1
FOR UPDATE OF c;

-- name: SeatTrialUsed :one
SELECT EXISTS (SELECT 1 FROM class_seat_grants WHERE teacher_id = $1 AND source = 'trial')::bool;

-- name: SeatFoundingTeachers :one
-- Teachers with a founding grant (the offer is for the first 10).
SELECT count(DISTINCT teacher_id)::int FROM class_seat_grants WHERE source = 'founding' AND canceled_at IS NULL;

-- name: SeatFirstFounding :one
SELECT min(created_at)::timestamptz AS first_at FROM class_seat_grants
WHERE teacher_id = $1 AND source = 'founding' AND canceled_at IS NULL;

-- name: SeatInsert :one
INSERT INTO class_seat_grants (class_id, teacher_id, seats, source, months, starts_at, ends_at, amount_vnd, payment_ref, reason, created_by, created_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, sqlc.narg(amount_vnd), sqlc.narg(payment_ref), sqlc.narg(reason), sqlc.narg(created_by), sqlc.arg(created_at))
RETURNING *;

-- name: SeatLock :one
SELECT * FROM class_seat_grants WHERE id = $1 FOR UPDATE;

-- name: SeatCancel :one
UPDATE class_seat_grants SET canceled_at = sqlc.arg(now)::timestamptz, canceled_by = sqlc.narg(canceled_by)
WHERE id = $1 AND canceled_at IS NULL
RETURNING *;

-- name: SeatActiveForClass :one
-- Active seats of a class now (0 = none) and when the first of them ends.
SELECT COALESCE(sum(seats), 0)::int AS seats, min(ends_at)::timestamptz AS ends_at
FROM class_seat_grants
WHERE class_id = $1 AND canceled_at IS NULL AND starts_at <= sqlc.arg(now)::timestamptz AND sqlc.arg(now)::timestamptz < ends_at;

-- name: SeatMemberRank :one
-- Seats go to current members in join order: the learner's place in that order (1-based; 0 =
-- not a current member).
SELECT count(*)::int FROM class_members m, class_members me
WHERE me.class_id = $1 AND me.user_id = $2 AND me.left_at IS NULL
  AND m.class_id = me.class_id AND m.left_at IS NULL AND (m.joined_at, m.id) <= (me.joined_at, me.id);

-- name: SeatTeacherPremium :many
-- Active seat grants of a teacher (classes that still exist), for "Premium while >= 5
-- seats": the service walks them by end date to find when the total drops below 5.
SELECT g.seats, g.starts_at, g.ends_at
FROM class_seat_grants g JOIN users u ON u.id = g.teacher_id
WHERE g.teacher_id = $1 AND g.class_id IS NOT NULL AND g.canceled_at IS NULL
  AND g.starts_at <= sqlc.arg(now)::timestamptz AND sqlc.arg(now)::timestamptz < g.ends_at
  AND u.role IN ('teacher', 'owner') AND u.disabled_at IS NULL
ORDER BY g.ends_at, g.id;

-- name: PoolReserve :one
-- The atomic check-and-increment of the class pool (as ReserveUsage). No row = empty.
INSERT INTO class_pool_usage AS p (class_id, metric, period_start, used, updated_at)
SELECT sqlc.arg(class_id), sqlc.arg(metric), sqlc.arg(period_start), 1, now()
WHERE sqlc.arg(max_units)::int > 0
ON CONFLICT (class_id, metric, period_start)
DO UPDATE SET used = p.used + 1, updated_at = now()
WHERE p.used < sqlc.arg(max_units)::int
RETURNING used;

-- name: PoolRelease :exec
UPDATE class_pool_usage SET used = used - 1, updated_at = now()
WHERE class_id = $1 AND metric = $2 AND period_start = $3 AND used > 0;

-- name: PoolDailyReserve :one
INSERT INTO class_pool_daily AS d (user_id, metric, day, used, updated_at)
SELECT sqlc.arg(user_id), sqlc.arg(metric), sqlc.arg(day), 1, now()
WHERE sqlc.arg(max_units)::int > 0
ON CONFLICT (user_id, metric, day)
DO UPDATE SET used = d.used + 1, updated_at = now()
WHERE d.used < sqlc.arg(max_units)::int
RETURNING used;

-- name: PoolDailyRelease :exec
UPDATE class_pool_daily SET used = used - 1, updated_at = now() WHERE user_id = $1 AND metric = $2 AND day = $3 AND used > 0;

-- name: PoolUsage :many
SELECT metric, used FROM class_pool_usage WHERE class_id = $1 AND period_start = $2;

-- name: PoolDeleteOld :execrows
DELETE FROM class_pool_usage WHERE period_start < $1;

-- name: PoolDailyDeleteOld :execrows
DELETE FROM class_pool_daily WHERE day < $1;

-- name: InsertHomeworkUsageEvent :exec
-- The event names the assignment only while it exists and the learner is still a current
-- member of its class (a learner who left mid-answer, or a deleted assignment: NULL).
INSERT INTO usage_events (user_id, metric, provider, unit, units, covered_by, assignment_id)
VALUES ($1, $2, $3, $4, $5, sqlc.narg(covered_by), (
  SELECT a.id FROM class_assignments a
  JOIN class_members m ON m.class_id = a.class_id AND m.user_id = $1 AND m.left_at IS NULL
  WHERE a.id = sqlc.narg(assignment_id)::uuid));

-- name: SeatTeacherPool :many
-- The teacher's own classes with their seats and this month's pool use.
SELECT c.id, c.name, c.archived_at,
  (SELECT count(*) FROM class_members m WHERE m.class_id = c.id AND m.left_at IS NULL)::int AS member_count,
  s.seats::int AS seats, s.ends_at::timestamptz AS seats_end,
  COALESCE((SELECT used FROM class_pool_usage p WHERE p.class_id = c.id AND p.metric = 'class_grading' AND p.period_start = sqlc.arg(period_start)), 0)::int AS grading_used,
  COALESCE((SELECT used FROM class_pool_usage p WHERE p.class_id = c.id AND p.metric = 'class_speech' AND p.period_start = sqlc.arg(period_start)), 0)::int AS speech_used
FROM classes c
CROSS JOIN LATERAL (
  SELECT COALESCE(sum(g.seats), 0) AS seats, min(g.ends_at) AS ends_at FROM class_seat_grants g
  WHERE g.class_id = c.id AND g.canceled_at IS NULL AND g.starts_at <= sqlc.arg(now)::timestamptz AND sqlc.arg(now)::timestamptz < g.ends_at
) s
WHERE c.teacher_id = sqlc.arg(teacher_id)
ORDER BY (c.archived_at IS NOT NULL), c.created_at DESC, c.id;

-- name: AdminListSeatGrants :many
SELECT g.*, u.email AS teacher_email, c.name AS class_name
FROM class_seat_grants g
JOIN users u ON u.id = g.teacher_id
LEFT JOIN classes c ON c.id = g.class_id
WHERE (sqlc.narg(q)::text IS NULL OR u.email ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\'
       OR c.name ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\')
ORDER BY g.created_at DESC, g.id
LIMIT sqlc.arg(page_size) OFFSET sqlc.arg(page_offset);

-- name: AdminCountSeatGrants :one
SELECT count(*) FROM class_seat_grants g
JOIN users u ON u.id = g.teacher_id
LEFT JOIN classes c ON c.id = g.class_id
WHERE (sqlc.narg(q)::text IS NULL OR u.email ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\'
       OR c.name ILIKE '%' || sqlc.narg(q)::text || '%' ESCAPE '\');

-- name: AdminPools :many
-- Classes with active seats or pool use this month (no learner data).
SELECT c.id, c.name, u.email AS teacher_email,
  (SELECT count(*) FROM class_members m WHERE m.class_id = c.id AND m.left_at IS NULL)::int AS member_count,
  COALESCE((SELECT sum(g.seats) FROM class_seat_grants g WHERE g.class_id = c.id AND g.canceled_at IS NULL
    AND g.starts_at <= sqlc.arg(now)::timestamptz AND sqlc.arg(now)::timestamptz < g.ends_at), 0)::int AS seats,
  COALESCE((SELECT used FROM class_pool_usage p WHERE p.class_id = c.id AND p.metric = 'class_grading' AND p.period_start = sqlc.arg(period_start)), 0)::int AS grading_used,
  COALESCE((SELECT used FROM class_pool_usage p WHERE p.class_id = c.id AND p.metric = 'class_speech' AND p.period_start = sqlc.arg(period_start)), 0)::int AS speech_used
FROM classes c JOIN users u ON u.id = c.teacher_id
WHERE EXISTS (SELECT 1 FROM class_seat_grants g WHERE g.class_id = c.id AND g.canceled_at IS NULL
    AND g.starts_at <= sqlc.arg(now)::timestamptz AND sqlc.arg(now)::timestamptz < g.ends_at)
   OR EXISTS (SELECT 1 FROM class_pool_usage p WHERE p.class_id = c.id AND p.period_start = sqlc.arg(period_start))
ORDER BY c.created_at DESC
LIMIT 200;
