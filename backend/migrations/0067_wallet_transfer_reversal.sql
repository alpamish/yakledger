-- Ensure an atomic wallet-transfer reversal cannot create duplicate
-- compensation legs for either wallet.
CREATE UNIQUE INDEX uq_wallet_transfer_reversal_leg
    ON wallets.wallet_transaction (company_id, source_id, wallet_id)
    WHERE source_type = 'WALLET_TRANSFER_REVERSAL'
      AND transaction_type = 'REVERSAL';
