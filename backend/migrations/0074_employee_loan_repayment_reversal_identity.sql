CREATE UNIQUE INDEX uq_employee_loan_repayment_reversal_journal
    ON payroll.employee_loan_repayment(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;
