-- CLS-002 A2: class seats and the class grading pool. The owner (or an admin, for free
-- grants) gives a teacher's class seats after a manual VietQR transfer (like the P2 manual
-- grants): 49,000 VND per seat per month (min 5 seats), 129,000 per seat for 3 months, the
-- founding price 35,000 per seat per month (12 months at most), or the 30-day tutor trial with
-- 10 seats (once per teacher). Each active seat adds 40 class_grading (full AI report of a
-- homework answer) + 150 class_speech (pronunciation scores) per UTC month to the class pool;
-- homework answers of learners holding a seat take pool units first.
BEGIN;

CREATE TABLE class_seat_grants (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL after the class was deleted: the row stays (money and trial history).
  class_id    UUID NULL REFERENCES classes(id) ON DELETE SET NULL,
  teacher_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seats       INT  NOT NULL CONSTRAINT class_seat_grants_seats_check CHECK (seats BETWEEN 1 AND 200),
  source      TEXT NOT NULL CONSTRAINT class_seat_grants_source_check CHECK (source IN ('trial', 'founding', 'manual_payment', 'grant')),
  months      INT  NOT NULL CONSTRAINT class_seat_grants_months_check CHECK (months BETWEEN 0 AND 12), -- 0: the 30-day trial
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  amount_vnd  BIGINT NULL CONSTRAINT class_seat_grants_amount_check CHECK (amount_vnd >= 0),
  payment_ref TEXT NULL CONSTRAINT class_seat_grants_ref_check CHECK (char_length(payment_ref) <= 120),
  reason      TEXT NULL CONSTRAINT class_seat_grants_reason_check CHECK (char_length(reason) <= 500),
  created_by  UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  canceled_at TIMESTAMPTZ NULL,
  canceled_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT class_seat_grants_dates CHECK (ends_at > starts_at)
);
-- The tutor trial: once per teacher, whatever happens to the class.
CREATE UNIQUE INDEX uq_class_seat_grants_trial ON class_seat_grants(teacher_id) WHERE source = 'trial';
CREATE INDEX idx_class_seat_grants_class ON class_seat_grants(class_id, ends_at) WHERE class_id IS NOT NULL;
CREATE INDEX idx_class_seat_grants_teacher ON class_seat_grants(teacher_id, ends_at);
CREATE INDEX idx_class_seat_grants_created ON class_seat_grants(created_at DESC);
CREATE INDEX idx_class_seat_grants_created_by ON class_seat_grants(created_by) WHERE created_by IS NOT NULL;
CREATE INDEX idx_class_seat_grants_canceled_by ON class_seat_grants(canceled_by) WHERE canceled_by IS NOT NULL;

-- The class pool: one atomic counter per class, metric and UTC month (same check-and-increment
-- as usage_counters). The limit is the class's active seats x the per-seat units, read when
-- the unit is taken.
CREATE TABLE class_pool_usage (
  class_id     UUID NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  metric       TEXT NOT NULL CONSTRAINT class_pool_usage_metric_check CHECK (metric IN ('class_grading', 'class_speech')),
  period_start DATE NOT NULL,
  used         INT  NOT NULL DEFAULT 0 CONSTRAINT class_pool_usage_used_check CHECK (used >= 0),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, metric, period_start)
);

-- Safety caps: pool units per learner per UTC day, across all classes (class_grading: graded
-- answers; class_speech: pronunciation scores).
CREATE TABLE class_pool_daily (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metric     TEXT NOT NULL CONSTRAINT class_pool_daily_metric_check CHECK (metric IN ('class_grading', 'class_speech')),
  day        DATE NOT NULL,
  used       INT  NOT NULL DEFAULT 0 CONSTRAINT class_pool_daily_used_check CHECK (used >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, metric, day)
);

-- Cost per assignment / seat: provider units of homework answers name their assignment
-- (covered_by = 'class_pool' when the class pool paid). No FK: a cost log outlives assignments.
ALTER TABLE usage_events ADD COLUMN assignment_id UUID NULL;
CREATE INDEX idx_usage_events_assignment ON usage_events(assignment_id) WHERE assignment_id IS NOT NULL;

COMMIT;
