-- Preserve the reversing journal and audit reason on the payroll-run source.
ALTER TABLE payroll.payroll_run
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

CREATE UNIQUE INDEX uq_payroll_run_reversal_journal
    ON payroll.payroll_run(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
