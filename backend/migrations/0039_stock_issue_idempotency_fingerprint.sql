-- Persist the canonical request identity for stock-issue idempotency.
-- NULL is retained for historical movements created before payload-aware retries.
ALTER TABLE inventory.stock_move
    ADD COLUMN request_fingerprint TEXT;

COMMENT ON COLUMN inventory.stock_move.request_fingerprint IS
    'BLAKE3 fingerprint of the typed stock-issue request; NULL for non-idempotent and legacy movements.';
