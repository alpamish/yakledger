-- Phase 1C.2: make every retention release independently traceable,
-- idempotent, and reversible. Existing rows remain valid; legacy releases have
-- no request key and are treated as non-replayed historical records.
ALTER TABLE contractors.retention_release
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
    ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reversal_journal_id UUID
        REFERENCES accounting.journal_entry(id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_retention_release_idempotency
    ON contractors.retention_release (company_id, claim_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_retention_release_unreversed
    ON contractors.retention_release (company_id, claim_id, release_date, id)
    WHERE reversed_at IS NULL;
