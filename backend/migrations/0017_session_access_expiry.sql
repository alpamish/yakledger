-- Enforce the access-cookie lifetime on the server independently from
-- the longer refresh-session lifetime.
--
-- Existing sessions are conservatively limited to 15 minutes from creation.
-- Users with an older active session must sign in again after this migration.
ALTER TABLE core.session
    ADD COLUMN access_expires_at TIMESTAMPTZ;

UPDATE core.session
   SET access_expires_at = LEAST(expires_at, created_at + INTERVAL '15 minutes')
 WHERE access_expires_at IS NULL;

ALTER TABLE core.session
    ALTER COLUMN access_expires_at SET NOT NULL;

CREATE INDEX idx_session_access_expires
    ON core.session(access_expires_at)
    WHERE revoked_at IS NULL;
