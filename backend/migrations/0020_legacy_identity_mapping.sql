-- Explicit one-to-one bridge between legacy Prisma user IDs and canonical Rust identities.
-- No email-based auto-linking is permitted.
ALTER TABLE core.app_user
    ADD CONSTRAINT uq_app_user_id_company UNIQUE (id, company_id);

CREATE TABLE core.legacy_identity_map (
    legacy_user_id TEXT PRIMARY KEY
        CHECK (length(btrim(legacy_user_id)) BETWEEN 1 AND 128),
    rust_user_id UUID NOT NULL UNIQUE,
    company_id UUID NOT NULL,
    mapped_by UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_legacy_identity_rust_user_company
        FOREIGN KEY (rust_user_id, company_id)
        REFERENCES core.app_user (id, company_id)
        ON DELETE CASCADE,
    CONSTRAINT fk_legacy_identity_mapped_by_company
        FOREIGN KEY (mapped_by, company_id)
        REFERENCES core.app_user (id, company_id)
        ON DELETE RESTRICT
);

CREATE INDEX idx_legacy_identity_company
    ON core.legacy_identity_map (company_id, created_at DESC);

COMMENT ON TABLE core.legacy_identity_map IS
    'Explicit one-to-one mapping from legacy Prisma user IDs to canonical Rust identities. Never populate by email matching.';
