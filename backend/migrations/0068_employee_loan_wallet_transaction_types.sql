-- Employee loan disbursements and repayments are source-linked wallet
-- ledger entries. Keep both transaction types in the accepted wallet ledger
-- vocabulary so the Rust payroll routes and reversals can persist their rows.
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
