-- Preserve the reversal journal and reason on the contractor-advance source
-- document itself, not only in the audit stream.
ALTER TABLE contractors.contractor_advance
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

CREATE UNIQUE INDEX uq_contractor_advance_reversal_journal
    ON contractors.contractor_advance(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
