-- Persist reversal identity for contractor claims and the reason for each
-- retention-release reversal.
ALTER TABLE contractors.claim
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

ALTER TABLE contractors.retention_release
    ADD COLUMN reversal_reason TEXT;

CREATE UNIQUE INDEX uq_contractor_claim_reversal_journal
    ON contractors.claim(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;

CREATE UNIQUE INDEX uq_retention_release_reversal_journal
    ON contractors.retention_release(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
