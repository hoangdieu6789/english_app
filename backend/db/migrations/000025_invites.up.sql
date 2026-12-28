-- SUB-001 P1: invites. An admin creates an invite (optionally bound to one e-mail, with an
-- expiry and a use limit) and shares the link; signing up with a valid invite skips the
-- SIGNUP_ALLOWED_EMAILS allowlist. Only the SHA-256 of the token is stored (like reset links).
BEGIN;

CREATE TABLE invites (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  TEXT NOT NULL UNIQUE,
  email       TEXT NULL,               -- lower(trim()); NULL = anyone with the link
  role        TEXT NOT NULL DEFAULT 'learner'
    CONSTRAINT invites_role_check CHECK (role IN ('admin', 'learner')), -- teacher comes in P4
  max_uses    INT NOT NULL DEFAULT 1 CONSTRAINT invites_max_uses_check CHECK (max_uses BETWEEN 1 AND 500),
  uses        INT NOT NULL DEFAULT 0,
  note        TEXT NOT NULL DEFAULT '' CONSTRAINT invites_note_check CHECK (char_length(note) <= 200),
  -- [BR] P1-a: cohort / channel ('founding', 'tutor:lan', 'referral'), copied to
  -- users.signup_source at sign-up. Same rule as the API: lower-case, digits, : _ -, ≤ 40.
  label       TEXT NULL CONSTRAINT invites_label_check CHECK (label ~ '^[a-z0-9:_-]{1,40}$'),
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT invites_uses_check CHECK (uses >= 0 AND uses <= max_uses),
  -- An admin invite gives admin rights: it must name the person and work once.
  CONSTRAINT invites_admin_bound CHECK (role <> 'admin' OR (email IS NOT NULL AND max_uses = 1))
);
CREATE INDEX idx_invites_created ON invites(created_at DESC);

COMMIT;
