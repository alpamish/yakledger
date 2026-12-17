-- Enforce tenant ownership at the database boundary for wallet ledger rows.
-- A globally valid wallet UUID is not sufficient: the transaction's company
-- must be the same company that owns the referenced wallet.

ALTER TABLE wallets.wallet
    ADD CONSTRAINT wallet_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE wallets.wallet_transaction
    ADD CONSTRAINT wallet_transaction_company_wallet_fkey
    FOREIGN KEY (company_id, wallet_id)
    REFERENCES wallets.wallet (company_id, id);

CREATE INDEX idx_wallet_tx_company_wallet
    ON wallets.wallet_transaction (company_id, wallet_id, occurred_at, id);
