-- YakhshiLedger 2.0 — Phase 6: allow wallet transfers in the wallet ledger.
--
-- `wallet_transaction.transaction_type` previously allowed only funding,
-- payment, advance, payroll, reimbursement, reversal and adjustment rows.
-- Inter-wallet transfers record a mirrored pair (out of the source wallet,
-- into the destination wallet), so the CHECK constraint must also accept
-- TRANSFER_OUT and TRANSFER_IN.

ALTER TABLE wallets.wallet_transaction
    DROP CONSTRAINT IF EXISTS wallet_transaction_transaction_type_check;

ALTER TABLE wallets.wallet_transaction
    ADD CONSTRAINT wallet_transaction_transaction_type_check
    CHECK (transaction_type IN (
        'FUNDING','PAYMENT','ADVANCE','PAYROLL_PAYMENT',
        'REIMBURSEMENT','REVERSAL','ADJUSTMENT',
        'TRANSFER_IN','TRANSFER_OUT'
    ));
