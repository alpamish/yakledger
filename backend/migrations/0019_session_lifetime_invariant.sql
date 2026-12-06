-- An access credential must never outlive its corresponding refresh
-- credential. Existing rows are already backfilled to satisfy this invariant.
ALTER TABLE core.session
    ADD CONSTRAINT chk_session_access_before_refresh
    CHECK (access_expires_at <= expires_at);
