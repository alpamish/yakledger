-- A source document can point to at most one reversal journal. These
-- partial unique indexes protect idempotency even if a status is corrupted.
CREATE UNIQUE INDEX IF NOT EXISTS uq_employee_loan_reversal_journal
    ON payroll.employee_loan(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_payment_reversal_journal
    ON payroll.payroll_payment(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
