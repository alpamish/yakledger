-- Keep wallet subledger transaction types aligned with the employee-loan
-- workflows, which persist their own source-document rows in this table.
-- This is forward-only because earlier migrations may already be applied.

ALTER TABLE wallets.wallet_transaction
    DROP CONSTRAINT IF EXISTS wallet_transaction_transaction_type_check;

ALTER TABLE wallets.wallet_transaction
    ADD CONSTRAINT wallet_transaction_transaction_type_check
    CHECK (transaction_type IN (
        'FUNDING','PAYMENT','ADVANCE','PAYROLL_PAYMENT',
        'REIMBURSEMENT','REVERSAL','ADJUSTMENT',
        'TRANSFER_IN','TRANSFER_OUT',
        'EMPLOYEE_LOAN','EMPLOYEE_LOAN_REPAYMENT'
    ));
