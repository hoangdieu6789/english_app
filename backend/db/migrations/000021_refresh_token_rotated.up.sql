-- Refresh-token reuse detection (CODE-03): rotated = the token was revoked because it was
-- exchanged for a new one (POST /api/auth/refresh). Presenting a rotated token again means a
-- copy of it is in someone else's hands, so all of that user's sessions are revoked. Tokens
-- revoked by logout or a password reset keep rotated = false and are simply refused.
BEGIN;
ALTER TABLE refresh_tokens ADD COLUMN rotated BOOLEAN NOT NULL DEFAULT false;
COMMIT;
