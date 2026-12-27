-- Bind every wallet-ledger compensation row to exactly one original transaction.
-- This makes single-transaction reversals idempotent and lets the database
-- prevent duplicate compensation even when multiple API workers race.
ALTER TABLE wallets.wallet_transaction
    ADD COLUMN reversal_of_transaction_id UUID;

CREATE UNIQUE INDEX uq_wallet_transaction_company_id_id
    ON wallets.wallet_transaction(company_id, id);

ALTER TABLE wallets.wallet_transaction
    ADD CONSTRAINT wallet_transaction_reversal_identity_check
    CHECK (
        reversal_of_transaction_id IS NULL
        OR (
            reversal_of_transaction_id <> id
            AND transaction_type = 'REVERSAL'
        )
    );

ALTER TABLE wallets.wallet_transaction
    ADD CONSTRAINT wallet_transaction_reversal_of_tenant_fkey
    FOREIGN KEY (company_id, reversal_of_transaction_id)
    REFERENCES wallets.wallet_transaction(company_id, id);

-- Recover historical source-linked reversal identities through the reversal
-- journal's reversal_of_id relation and the matching wallet leg.
UPDATE wallets.wallet_transaction reversal
   SET reversal_of_transaction_id = original.id
  FROM accounting.journal_entry reversal_journal,
       wallets.wallet_transaction original
 WHERE reversal.transaction_type = 'REVERSAL'
   AND reversal.source_type IN (
       'WALLET_REVERSAL',
       'PAYMENT_REVERSAL',
       'WALLET_TRANSFER_REVERSAL',
       'CONTRACTOR_ADVANCE_REVERSAL',
       'EMPLOYEE_ADVANCE_REVERSAL',
       'EMPLOYEE_LOAN_REVERSAL',
       'EMPLOYEE_LOAN_REPAYMENT_REVERSAL',
       'PAYROLL_PAYMENT_REVERSAL'
   )
   AND reversal.journal_id = reversal_journal.id
   AND reversal_journal.company_id = reversal.company_id
   AND original.company_id = reversal.company_id
   AND original.wallet_id = reversal.wallet_id
   AND original.source_id = reversal.source_id
   AND original.journal_id = reversal_journal.reversal_of_id
   AND original.transaction_type <> 'REVERSAL';

CREATE UNIQUE INDEX uq_wallet_transaction_reversal_of
    ON wallets.wallet_transaction(company_id, reversal_of_transaction_id)
    WHERE reversal_of_transaction_id IS NOT NULL;
