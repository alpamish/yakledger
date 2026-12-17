-- Enforce company ownership for wallet GL-account and journal references.
-- The globally unique UUID foreign keys alone do not prove tenant ownership.

ALTER TABLE accounting.account
    ADD CONSTRAINT account_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE accounting.journal_entry
    ADD CONSTRAINT journal_entry_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE wallets.wallet
    ADD CONSTRAINT wallet_company_account_fkey
    FOREIGN KEY (company_id, account_id)
    REFERENCES accounting.account (company_id, id);

ALTER TABLE wallets.wallet_transaction
    ADD CONSTRAINT wallet_transaction_company_journal_fkey
    FOREIGN KEY (company_id, journal_id)
    REFERENCES accounting.journal_entry (company_id, id);
