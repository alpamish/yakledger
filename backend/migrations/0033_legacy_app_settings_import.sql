-- Idempotent receipts for explicit legacy singleton imports.
-- A source key is bound to one immutable content hash per tenant.
CREATE TABLE core.legacy_import_receipt (
    company_id          UUID NOT NULL REFERENCES core.company(id) ON DELETE CASCADE,
    source_key          TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 120),
    source_hash         CHAR(64) NOT NULL,
    source_updated_at   TIMESTAMPTZ,
    source_last_sync_at TIMESTAMPTZ,
    imported_by         UUID REFERENCES core.app_user(id),
    imported_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    result              JSONB NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (company_id, source_key)
);

CREATE INDEX idx_legacy_import_receipt_imported_at
    ON core.legacy_import_receipt (company_id, imported_at DESC);
