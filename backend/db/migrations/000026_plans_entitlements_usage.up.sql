-- SUB-001 P2 ("start charging"): plans and limits as data, subscription blocks, usage
-- counters in Postgres (replace the in-memory AI quota and TTS limit: CODE-29), usage events
-- for cost estimates, product events, mock-test sessions and manual (VietQR) orders.
-- Seed values are the plan's "Default answers used for the build" (business review
-- 2026-12-28); they are rows, so changing a price or a limit is not a code change.
-- No existing account gets a row: no subscription = Free. The founding grant is the one-off
-- command `api grant-founding` (cmd/api/founding.go), never this migration.
BEGIN;

CREATE TABLE plans (
  code       TEXT PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,30}$'),
  name_vi    TEXT NOT NULL,
  name_en    TEXT NOT NULL,
  rank       INT  NOT NULL,                 -- best plan wins when blocks overlap (free 0)
  sold       BOOLEAN NOT NULL DEFAULT false, -- trial is never sold
  grace_days INT  NOT NULL DEFAULT 0 CHECK (grace_days BETWEEN 0 AND 30),
  active     BOOLEAN NOT NULL DEFAULT true
);

-- A plan sold for several periods. founding = the founding-learner price (eligibility is in
-- code: a founding grant, bought within 30 days of it; renewals keep it for 12 months).
CREATE TABLE plan_prices (
  id         TEXT PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9_]{1,40}$'),
  plan_code  TEXT NOT NULL REFERENCES plans(code),
  months     INT  NOT NULL CHECK (months BETWEEN 1 AND 24),
  price_vnd  BIGINT NOT NULL CHECK (price_vnd >= 0),
  founding   BOOLEAN NOT NULL DEFAULT false,
  sort       INT  NOT NULL DEFAULT 0,
  active     BOOLEAN NOT NULL DEFAULT true
);

-- One row per plan × metric × period. A metric may have several periods (Premium mock tests:
-- 20 per month and 3 per day); every one must have room. 'total' = during the subscription
-- block (the trial's 3 mock tests in total). max_units -1 = unlimited, 0 = none.
CREATE TABLE plan_limits (
  plan_code  TEXT NOT NULL REFERENCES plans(code),
  metric     TEXT NOT NULL CHECK (metric IN ('speech_scoring', 'ielts_grading', 'mock_tests',
                                             'ai_feedback', 'ai_lessons', 'tts_clips')),
  period     TEXT NOT NULL CHECK (period IN ('day', 'month', 'total')),
  max_units  INT  NOT NULL CHECK (max_units >= -1),
  PRIMARY KEY (plan_code, metric, period)
);

-- Manual orders now (VietQR transfer matched by the owner), payOS later (P3 adds provider
-- columns). user_id has no cascade on purpose: orders are accounting records (10 years).
CREATE TABLE payment_orders (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code         TEXT NOT NULL UNIQUE CHECK (code ~ '^SPK[A-Z0-9]{6}$'), -- the transfer memo
  user_id      UUID NOT NULL REFERENCES users(id),
  price_id     TEXT NOT NULL REFERENCES plan_prices(id),
  plan_code    TEXT NOT NULL REFERENCES plans(code),
  months       INT  NOT NULL CHECK (months > 0),
  amount_vnd   BIGINT NOT NULL CHECK (amount_vnd >= 0), -- copied at creation, never re-read
  provider     TEXT NOT NULL DEFAULT 'manual' CHECK (provider IN ('manual', 'payos')),
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'paid', 'expired', 'canceled', 'refunded', 'mismatch')),
  payment_ref  TEXT NULL CHECK (char_length(payment_ref) <= 120),
  paid_at      TIMESTAMPTZ NULL,
  paid_by      UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  expires_at   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'paid') = (paid_at IS NOT NULL) OR status = 'refunded')
);
CREATE INDEX idx_orders_user ON payment_orders(user_id, created_at DESC);
CREATE INDEX idx_orders_status ON payment_orders(status, created_at DESC);

-- One row per period block (trial, grant, manual payment). Effective plan = the best plan
-- whose block covers now (plus the plan's grace days), else free. Buying again while active
-- appends a block that starts at the current end. A downgrade never deletes data.
CREATE TABLE subscriptions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_code   TEXT NOT NULL REFERENCES plans(code),
  source      TEXT NOT NULL CHECK (source IN ('trial', 'grant', 'manual_payment', 'payment', 'invite', 'org')),
  campaign    TEXT NULL CHECK (campaign ~ '^[a-z0-9:_-]{1,40}$'), -- 'founding'
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  order_id    UUID NULL UNIQUE REFERENCES payment_orders(id), -- one block per paid order
  amount_vnd  BIGINT NULL CHECK (amount_vnd >= 0),
  payment_ref TEXT NULL CHECK (char_length(payment_ref) <= 120),
  reason      TEXT NULL CHECK (char_length(reason) <= 500),
  created_by  UUID NULL REFERENCES users(id) ON DELETE SET NULL, -- NULL = system / CLI
  canceled_at TIMESTAMPTZ NULL,           -- refund / admin revoke: immediate, no grace
  canceled_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_subscriptions_user ON subscriptions(user_id, ends_at DESC);
CREATE INDEX idx_subscriptions_ends ON subscriptions(ends_at) WHERE canceled_at IS NULL;
-- One reverse trial per account.
CREATE UNIQUE INDEX uq_subscriptions_trial ON subscriptions(user_id) WHERE source = 'trial';

-- Counters: one row per user × metric × period × period start. The check and the increment
-- are one statement (ReserveUsage: INSERT ... ON CONFLICT DO UPDATE ... WHERE used < limit),
-- so parallel requests and several API replicas can never pass the limit.
CREATE TABLE usage_counters (
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- ai_total: the AI_DAILY_LIMIT_PER_USER kill switch (every AI metric of a day together).
  metric       TEXT NOT NULL CHECK (metric IN ('speech_scoring', 'ielts_grading', 'mock_tests',
                                             'ai_feedback', 'ai_lessons', 'tts_clips', 'ai_total')),
  period       TEXT NOT NULL CHECK (period IN ('day', 'month', 'total')),
  period_start DATE NOT NULL,          -- UTC day, first day of the UTC month, or block start
  used         INT  NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, metric, period, period_start)
);

-- Provider units of every metered call that went through (cost estimates; prices in config).
CREATE TABLE usage_events (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  metric     TEXT NOT NULL,
  provider   TEXT NOT NULL,   -- azure_speech, azure_tts, llm
  unit       TEXT NOT NULL CHECK (unit IN ('seconds', 'chars', 'calls')),
  units      NUMERIC(12, 2) NOT NULL CHECK (units >= 0),
  covered_by TEXT NULL,       -- 'mock_test': an answer inside a mock test (not counted)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_usage_events_created ON usage_events(created_at);
CREATE INDEX idx_usage_events_user ON usage_events(user_id, created_at DESC);

-- Product events (funnel, paywall hits). A fixed list of names.
CREATE TABLE app_events (
  id         BIGSERIAL PRIMARY KEY,
  user_id    UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  name       TEXT NOT NULL CHECK (name IN ('paywall_shown', 'upgrade_clicked', 'order_created',
                                          'trial_started', 'renew_banner_clicked', 'quota_exceeded',
                                          'checkout_viewed')),
  props      JSONB NOT NULL DEFAULT '{}',
  -- client = sent by the app (POST /api/events, rate limited); server = written by the API.
  source     TEXT NOT NULL DEFAULT 'server' CHECK (source IN ('server', 'client')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_app_events_name ON app_events(name, created_at DESC);
-- POST /api/events rate limit (per user per minute) and retention (90 days).
CREATE INDEX idx_app_events_user ON app_events(user_id, source, created_at DESC);
CREATE INDEX idx_app_events_created ON app_events(created_at);

-- A mock test reserves one mock_tests unit when it starts; its answers and follow-ups then
-- do not count against speech_scoring / ielts_grading / ai_feedback (up to max_uses calls,
-- for a few hours).
CREATE TABLE mock_test_sessions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  uses       INT  NOT NULL DEFAULT 0 CHECK (uses >= 0),
  max_uses   INT  NOT NULL CHECK (max_uses > 0),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_mock_sessions_user ON mock_test_sessions(user_id, created_at DESC);
CREATE INDEX idx_mock_sessions_expires ON mock_test_sessions(expires_at);

-- Small settings of the billing code, e.g. founding_cutoff: the sign-up time limit of the
-- founding grant, stored by its first run (api grant-founding).
CREATE TABLE billing_settings (
  key        TEXT PRIMARY KEY CHECK (key ~ '^[a-z_]{1,40}$'),
  value      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed: Free, the 7-day reverse trial (never sold) and Premium with 3 days of grace.
INSERT INTO plans (code, name_vi, name_en, rank, sold, grace_days) VALUES
  ('free',    'Miễn phí',      'Free',          0, false, 0),
  ('trial',   'Dùng thử',      'Trial',         1, false, 0),
  ('premium', 'Premium',       'Premium',       2, true,  3);

INSERT INTO plan_prices (id, plan_code, months, price_vnd, founding, sort) VALUES
  ('premium_1m',  'premium', 1, 149000, false, 1),
  ('premium_3m',  'premium', 3, 379000, false, 2),
  ('premium_6m',  'premium', 6, 649000, false, 3),
  ('founding_1m', 'premium', 1,  99000, true,  4),
  ('founding_3m', 'premium', 3, 249000, true,  5);

INSERT INTO plan_limits (plan_code, metric, period, max_units) VALUES
  ('free', 'speech_scoring', 'day', 15),
  ('free', 'ielts_grading',  'day', 2),
  ('free', 'mock_tests',     'month', 1),
  ('free', 'ai_feedback',    'day', 3),
  ('free', 'ai_lessons',     'month', 1),
  ('free', 'tts_clips',      'day', 30),
  ('trial', 'speech_scoring', 'day', 80),
  ('trial', 'ielts_grading',  'day', 25),
  ('trial', 'mock_tests',     'total', 3),
  ('trial', 'ai_feedback',    'day', 30),
  ('trial', 'ai_lessons',     'total', 2),
  ('trial', 'tts_clips',      'day', 300),
  ('premium', 'speech_scoring', 'day', 80),
  ('premium', 'ielts_grading',  'day', 25),
  ('premium', 'mock_tests',     'month', 20),
  ('premium', 'mock_tests',     'day', 3),
  ('premium', 'ai_feedback',    'day', 30),
  ('premium', 'ai_lessons',     'month', 10),
  ('premium', 'tts_clips',      'day', 300);

COMMIT;
