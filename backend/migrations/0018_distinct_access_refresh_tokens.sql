-- Separate the short-lived access credential from the long-lived refresh
-- credential. Existing sessions retain their current credential for both
-- roles until they rotate; access_expires_at still bounds that legacy token.
ALTER TABLE core.session
    ADD COLUMN access_token_hash BYTEA;

UPDATE core.session
   SET access_token_hash = token_hash
 WHERE access_token_hash IS NULL;

ALTER TABLE core.session
    ALTER COLUMN access_token_hash SET NOT NULL;

CREATE UNIQUE INDEX uq_session_access_token_hash
    ON core.session(access_token_hash);
