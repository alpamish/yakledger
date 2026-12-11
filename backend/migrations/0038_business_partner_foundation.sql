-- Phase B1: shared Business Partner identity foundation.
--
-- Each existing contractor/supplier profile receives its own identity row.
-- No automatic matching or merging is performed. Legacy profile UUIDs and all
-- child foreign keys remain unchanged.

ALTER TABLE core.app_user
    ADD CONSTRAINT uq_app_user_company_id UNIQUE (company_id, id);

CREATE TABLE core.business_partner (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id) ON DELETE RESTRICT,
    code            TEXT,
    party_type      TEXT NOT NULL DEFAULT 'UNCLASSIFIED'
                    CHECK (party_type IN ('PERSON','COMPANY','UNCLASSIFIED')),
    display_name    TEXT NOT NULL CHECK (btrim(display_name) <> ''),
    legal_name      TEXT,
    tax_id          TEXT,
    national_id     TEXT,
    status          TEXT NOT NULL DEFAULT 'ACTIVE'
                    CHECK (status IN ('ACTIVE','ARCHIVED')),
    created_by      UUID,
    updated_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    CONSTRAINT uq_business_partner_company_id UNIQUE (company_id, id),
    CONSTRAINT uq_business_partner_company_code UNIQUE (company_id, code),
    CONSTRAINT fk_business_partner_created_by
        FOREIGN KEY (company_id, created_by)
        REFERENCES core.app_user(company_id, id) ON DELETE RESTRICT,
    CONSTRAINT fk_business_partner_updated_by
        FOREIGN KEY (company_id, updated_by)
        REFERENCES core.app_user(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_business_partner_company_name
    ON core.business_partner (company_id, lower(display_name));
CREATE INDEX idx_business_partner_company_tax
    ON core.business_partner (company_id, tax_id)
    WHERE tax_id IS NOT NULL;

CREATE TABLE core.business_partner_role (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id) ON DELETE RESTRICT,
    business_partner_id UUID NOT NULL,
    role_code           TEXT NOT NULL
                        CHECK (role_code IN ('CONTRACTOR','SUPPLIER')),
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN (
                            'ACTIVE','INACTIVE','SUSPENDED','BLACKLISTED','BLOCKED','ARCHIVED'
                        )),
    created_by          UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    CONSTRAINT fk_business_partner_role_partner
        FOREIGN KEY (company_id, business_partner_id)
        REFERENCES core.business_partner(company_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT uq_business_partner_role
        UNIQUE (company_id, business_partner_id, role_code),
    CONSTRAINT fk_business_partner_role_created_by
        FOREIGN KEY (company_id, created_by)
        REFERENCES core.app_user(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_business_partner_role_lookup
    ON core.business_partner_role (company_id, role_code, status, business_partner_id);

CREATE TABLE core.business_partner_source_link (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id) ON DELETE RESTRICT,
    business_partner_id UUID NOT NULL,
    source_system       TEXT NOT NULL CHECK (btrim(source_system) <> ''),
    source_type         TEXT NOT NULL CHECK (btrim(source_type) <> ''),
    source_id           TEXT NOT NULL CHECK (btrim(source_id) <> ''),
    link_status         TEXT NOT NULL DEFAULT 'LINKED'
                        CHECK (link_status IN ('LINKED','PENDING_REVIEW','REJECTED')),
    linked_by           UUID,
    linked_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_business_partner_source_partner
        FOREIGN KEY (company_id, business_partner_id)
        REFERENCES core.business_partner(company_id, id)
        ON DELETE RESTRICT,
    CONSTRAINT uq_business_partner_source
        UNIQUE (company_id, source_system, source_type, source_id),
    CONSTRAINT fk_business_partner_source_linked_by
        FOREIGN KEY (company_id, linked_by)
        REFERENCES core.app_user(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_business_partner_source_partner
    ON core.business_partner_source_link (company_id, business_partner_id);

-- Keep the existing role-profile primary keys stable. The additional
-- composite unique keys enable same-company foreign keys for future children.
ALTER TABLE contractors.contractor
    ADD COLUMN business_partner_id UUID;

ALTER TABLE contractors.contractor
    ADD CONSTRAINT uq_contractor_company_id UNIQUE (company_id, id);

ALTER TABLE procurement.supplier
    ADD COLUMN business_partner_id UUID;

ALTER TABLE procurement.supplier
    ADD CONSTRAINT uq_supplier_company_id UNIQUE (company_id, id);

-- Backfill one new Business Partner per existing contractor row.
-- UNCLASSIFIED is deliberate: legacy fields are not sufficient to infer
-- whether the party is a person or a company.
WITH source_rows AS MATERIALIZED (
    SELECT
        c.id AS source_id,
        c.company_id,
        gen_random_uuid() AS partner_id,
        COALESCE(NULLIF(btrim(c.name), ''), NULLIF(btrim(c.code), ''), 'Legacy contractor ' || c.id::TEXT) AS display_name,
        c.legal_name,
        c.tax_id,
        c.national_id
    FROM contractors.contractor c
    WHERE c.business_partner_id IS NULL
),
inserted AS (
    INSERT INTO core.business_partner (
        id, company_id, party_type, display_name, legal_name, tax_id, national_id, status
    )
    SELECT
        partner_id, company_id, 'UNCLASSIFIED', display_name,
        legal_name, tax_id, national_id, 'ACTIVE'
    FROM source_rows
    RETURNING id, company_id
)
UPDATE contractors.contractor c
SET business_partner_id = s.partner_id
FROM source_rows s
JOIN inserted i
  ON i.id = s.partner_id
 AND i.company_id = s.company_id
WHERE c.id = s.source_id
  AND c.company_id = s.company_id;

-- Backfill one new Business Partner per existing supplier row. No matching
-- by name, phone, address or tax ID is attempted.
WITH source_rows AS MATERIALIZED (
    SELECT
        s.id AS source_id,
        s.company_id,
        gen_random_uuid() AS partner_id,
        COALESCE(NULLIF(btrim(s.name), ''), NULLIF(btrim(s.code), ''), 'Legacy supplier ' || s.id::TEXT) AS display_name,
        NULL::TEXT AS legal_name,
        s.tax_id
    FROM procurement.supplier s
    WHERE s.business_partner_id IS NULL
),
inserted AS (
    INSERT INTO core.business_partner (
        id, company_id, party_type, display_name, legal_name, tax_id, status
    )
    SELECT
        partner_id, company_id, 'UNCLASSIFIED', display_name,
        legal_name, tax_id, 'ACTIVE'
    FROM source_rows
    RETURNING id, company_id
)
UPDATE procurement.supplier s
SET business_partner_id = src.partner_id
FROM source_rows src
JOIN inserted i
  ON i.id = src.partner_id
 AND i.company_id = src.company_id
WHERE s.id = src.source_id
  AND s.company_id = src.company_id;

-- Preserve role-specific state independently from the shared identity state.
INSERT INTO core.business_partner_role (
    company_id, business_partner_id, role_code, status, created_at, updated_at
)
SELECT company_id, business_partner_id, 'CONTRACTOR', status, created_at, updated_at
FROM contractors.contractor;

INSERT INTO core.business_partner_role (
    company_id, business_partner_id, role_code, status, created_at, updated_at
)
SELECT company_id, business_partner_id, 'SUPPLIER', status, created_at, updated_at
FROM procurement.supplier;

-- Retain an exact source link to every pre-existing Rust role profile.
INSERT INTO core.business_partner_source_link (
    company_id, business_partner_id, source_system, source_type, source_id, link_status
)
SELECT company_id, business_partner_id, 'YAKLEDGER_RUST', 'CONTRACTOR', id::TEXT, 'LINKED'
FROM contractors.contractor;

INSERT INTO core.business_partner_source_link (
    company_id, business_partner_id, source_system, source_type, source_id, link_status
)
SELECT company_id, business_partner_id, 'YAKLEDGER_RUST', 'SUPPLIER', id::TEXT, 'LINKED'
FROM procurement.supplier;

-- Enforce one profile per role for a partner. A partner may still have both
-- one contractor profile and one supplier profile.
ALTER TABLE contractors.contractor
    ALTER COLUMN business_partner_id SET NOT NULL;

ALTER TABLE contractors.contractor
    ADD CONSTRAINT uq_contractor_company_partner
    UNIQUE (company_id, business_partner_id);

ALTER TABLE contractors.contractor
    ADD CONSTRAINT fk_contractor_business_partner
    FOREIGN KEY (company_id, business_partner_id)
    REFERENCES core.business_partner(company_id, id)
    ON DELETE RESTRICT;

ALTER TABLE procurement.supplier
    ALTER COLUMN business_partner_id SET NOT NULL;

ALTER TABLE procurement.supplier
    ADD CONSTRAINT uq_supplier_company_partner
    UNIQUE (company_id, business_partner_id);

ALTER TABLE procurement.supplier
    ADD CONSTRAINT fk_supplier_business_partner
    FOREIGN KEY (company_id, business_partner_id)
    REFERENCES core.business_partner(company_id, id)
    ON DELETE RESTRICT;

-- Fail the migration if any existing role profile is not fully linked.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM contractors.contractor
        WHERE business_partner_id IS NULL
    ) THEN
        RAISE EXCEPTION 'B1 migration left an unlinked contractor profile';
    END IF;

    IF EXISTS (
        SELECT 1 FROM procurement.supplier
        WHERE business_partner_id IS NULL
    ) THEN
        RAISE EXCEPTION 'B1 migration left an unlinked supplier profile';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM contractors.contractor c
        WHERE NOT EXISTS (
            SELECT 1 FROM core.business_partner_role r
            WHERE r.company_id = c.company_id
              AND r.business_partner_id = c.business_partner_id
              AND r.role_code = 'CONTRACTOR'
        )
        OR NOT EXISTS (
            SELECT 1 FROM core.business_partner_source_link l
            WHERE l.company_id = c.company_id
              AND l.business_partner_id = c.business_partner_id
              AND l.source_system = 'YAKLEDGER_RUST'
              AND l.source_type = 'CONTRACTOR'
              AND l.source_id = c.id::TEXT
              AND l.link_status = 'LINKED'
        )
    ) THEN
        RAISE EXCEPTION 'B1 migration left a contractor without role/source traceability';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM procurement.supplier s
        WHERE NOT EXISTS (
            SELECT 1 FROM core.business_partner_role r
            WHERE r.company_id = s.company_id
              AND r.business_partner_id = s.business_partner_id
              AND r.role_code = 'SUPPLIER'
        )
        OR NOT EXISTS (
            SELECT 1 FROM core.business_partner_source_link l
            WHERE l.company_id = s.company_id
              AND l.business_partner_id = s.business_partner_id
              AND l.source_system = 'YAKLEDGER_RUST'
              AND l.source_type = 'SUPPLIER'
              AND l.source_id = s.id::TEXT
              AND l.link_status = 'LINKED'
        )
    ) THEN
        RAISE EXCEPTION 'B1 migration left a supplier without role/source traceability';
    END IF;
END;
$$;

COMMENT ON TABLE core.business_partner IS
    'Canonical company-scoped identity for an individual or company; legacy rows remain UNCLASSIFIED until reviewed.';
COMMENT ON TABLE core.business_partner_role IS
    'Independent role assignments; one partner may be both contractor and supplier.';
COMMENT ON TABLE core.business_partner_source_link IS
    'Traceable links from canonical partners to legacy/current source records; no automatic identity merging.';
COMMENT ON COLUMN contractors.contractor.business_partner_id IS
    'Canonical shared identity link; contractor UUID and all existing child references remain unchanged.';
COMMENT ON COLUMN procurement.supplier.business_partner_id IS
    'Canonical shared identity link; supplier UUID and all existing child references remain unchanged.';
