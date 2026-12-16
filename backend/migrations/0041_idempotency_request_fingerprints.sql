-- Persist request identities for wallet operations and payments.
-- Existing records remain NULL and are treated as unverifiable legacy retries.
ALTER TABLE wallets.wallet_transaction
    ADD COLUMN request_fingerprint TEXT;

ALTER TABLE payments.payment
    ADD COLUMN request_fingerprint TEXT;

COMMENT ON COLUMN wallets.wallet_transaction.request_fingerprint IS
    'BLAKE3 fingerprint of the typed wallet-operation request; NULL for legacy or non-idempotent rows.';

COMMENT ON COLUMN payments.payment.request_fingerprint IS
    'BLAKE3 fingerprint of the normalized payment request, including its allocation targets; NULL for legacy or non-idempotent rows.';
