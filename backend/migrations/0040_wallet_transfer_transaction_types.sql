-- Reassert the wallet transfer transaction types after the wallet lifecycle migrations.
--
-- The original transfer migration introduced these values, but clean CI
-- databases still exposed the earlier CHECK constraint when the transfer
-- integration test ran. Replacing the named constraint in a new forward-only
-- migration makes the accepted ledger vocabulary explicit for every fresh
-- installation and upgrade path.

ALTER TABLE wallets.wallet_transaction
    DROP CONSTRAINT IF EXISTS wallet_transaction_transaction_type_check;

ALTER TABLE wallets.wallet_transaction
    ADD CONSTRAINT wallet_transaction_transaction_type_check
    CHECK (transaction_type IN (
        'FUNDING','PAYMENT','ADVANCE','PAYROLL_PAYMENT',
        'REIMBURSEMENT','REVERSAL','ADJUSTMENT',
        'TRANSFER_IN','TRANSFER_OUT'
    ));
