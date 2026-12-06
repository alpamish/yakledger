-- YakhshiLedger 2.0 — Phase 4: Contractor contracts, claims, retention,
-- advances, variations, and compliance documents.

CREATE SCHEMA IF NOT EXISTS contractors;

CREATE TABLE contractors.contractor (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    code                TEXT NOT NULL,
    name                TEXT NOT NULL,
    legal_name          TEXT,
    contact_person      TEXT,
    phone               TEXT,
    email               TEXT,
    national_id         TEXT,
    tax_id              TEXT,
    address             TEXT,
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE','SUSPENDED','BLACKLISTED','ARCHIVED')),
    payment_limit_minor BIGINT NOT NULL DEFAULT 0 CHECK (payment_limit_minor >= 0),
    notes               TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code)
);
CREATE INDEX idx_contractor_status ON contractors.contractor (company_id, status);

CREATE TABLE contractors.contract (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id              UUID NOT NULL REFERENCES core.company(id),
    contractor_id           UUID NOT NULL REFERENCES contractors.contractor(id),
    project_id              UUID NOT NULL REFERENCES projects.project(id),
    contract_no             TEXT NOT NULL,
    title                   TEXT NOT NULL,
    start_date              DATE NOT NULL,
    end_date                DATE,
    base_value_minor        BIGINT NOT NULL DEFAULT 0 CHECK (base_value_minor >= 0),
    value_minor             BIGINT NOT NULL DEFAULT 0 CHECK (value_minor >= 0),
    retention_percent       NUMERIC(7,4) NOT NULL DEFAULT 0
                            CHECK (retention_percent >= 0 AND retention_percent <= 100),
    advance_recovery_percent NUMERIC(7,4) NOT NULL DEFAULT 0
                            CHECK (advance_recovery_percent >= 0 AND advance_recovery_percent <= 100),
    currency                CHAR(3) NOT NULL DEFAULT 'AFN',
    status                  TEXT NOT NULL DEFAULT 'DRAFT'
                            CHECK (status IN ('DRAFT','ACTIVE','SUSPENDED','COMPLETED','CLOSED','CANCELLED')),
    notes                   TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    version                 INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, contract_no),
    CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX idx_contract_contractor ON contractors.contract (company_id, contractor_id, status);
CREATE INDEX idx_contract_project ON contractors.contract (company_id, project_id, status);

CREATE TABLE contractors.contract_variation (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    contract_id     UUID NOT NULL REFERENCES contractors.contract(id),
    variation_no    TEXT NOT NULL,
    description     TEXT NOT NULL,
    amount_minor    BIGINT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','APPROVED','REJECTED')),
    approved_by     UUID REFERENCES core.app_user(id),
    approved_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (contract_id, variation_no)
);
CREATE INDEX idx_contract_variation ON contractors.contract_variation (contract_id, status);

CREATE TABLE contractors.compliance_document (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    contractor_id   UUID NOT NULL REFERENCES contractors.contractor(id),
    doc_type        TEXT NOT NULL,
    reference       TEXT NOT NULL,
    issued_date     DATE,
    expiry_date     DATE,
    blocking        BOOLEAN NOT NULL DEFAULT true,
    status          TEXT NOT NULL DEFAULT 'VALID'
                    CHECK (status IN ('VALID','EXPIRED','REVOKED')),
    document_url    TEXT,
    notes           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (company_id, contractor_id, doc_type, reference)
);
CREATE INDEX idx_compliance_contractor ON contractors.compliance_document (company_id, contractor_id, status);

CREATE TABLE contractors.contractor_advance (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    contractor_id       UUID NOT NULL REFERENCES contractors.contractor(id),
    contract_id         UUID REFERENCES contractors.contract(id),
    project_id          UUID NOT NULL REFERENCES projects.project(id),
    cost_center_id      UUID REFERENCES projects.cost_center(id),
    advance_no          TEXT NOT NULL,
    advance_date        DATE NOT NULL,
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    recovered_minor     BIGINT NOT NULL DEFAULT 0
                        CHECK (recovered_minor >= 0 AND recovered_minor <= amount_minor),
    status              TEXT NOT NULL DEFAULT 'OPEN'
                        CHECK (status IN ('OPEN','PARTIALLY_RECOVERED','RECOVERED','REVERSED')),
    cash_account_id     UUID NOT NULL REFERENCES accounting.account(id),
    wallet_id           UUID REFERENCES wallets.wallet(id),
    journal_id          UUID REFERENCES accounting.journal_entry(id),
    reference           TEXT,
    idempotency_key     TEXT,
    created_by          UUID REFERENCES core.app_user(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    posted_at           TIMESTAMPTZ,
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, advance_no),
    UNIQUE (company_id, idempotency_key)
);
CREATE INDEX idx_advance_contractor ON contractors.contractor_advance (company_id, contractor_id, status);
CREATE INDEX idx_advance_project ON contractors.contractor_advance (company_id, project_id, advance_date);

CREATE TABLE contractors.claim (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id              UUID NOT NULL REFERENCES core.company(id),
    claim_no                TEXT NOT NULL,
    contract_id             UUID NOT NULL REFERENCES contractors.contract(id),
    contractor_id           UUID NOT NULL REFERENCES contractors.contractor(id),
    project_id              UUID NOT NULL REFERENCES projects.project(id),
    cost_center_id          UUID REFERENCES projects.cost_center(id),
    period_start            DATE NOT NULL,
    period_end              DATE NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'DRAFT'
                            CHECK (status IN ('DRAFT','SUBMITTED','VERIFIED','FINANCE_REVIEW','POSTED','REJECTED','REVERSED')),
    gross_minor             BIGINT NOT NULL DEFAULT 0 CHECK (gross_minor >= 0),
    retention_percent       NUMERIC(7,4) NOT NULL DEFAULT 0
                            CHECK (retention_percent >= 0 AND retention_percent <= 100),
    retention_minor         BIGINT NOT NULL DEFAULT 0 CHECK (retention_minor >= 0),
    advance_recovery_minor  BIGINT NOT NULL DEFAULT 0 CHECK (advance_recovery_minor >= 0),
    deductions_minor        BIGINT NOT NULL DEFAULT 0 CHECK (deductions_minor >= 0),
    net_minor               BIGINT NOT NULL DEFAULT 0 CHECK (net_minor >= 0),
    paid_minor              BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
    retention_released_minor BIGINT NOT NULL DEFAULT 0 CHECK (retention_released_minor >= 0),
    submitted_at            TIMESTAMPTZ,
    verified_at             TIMESTAMPTZ,
    finance_reviewed_at     TIMESTAMPTZ,
    posted_at               TIMESTAMPTZ,
    posted_by               UUID REFERENCES core.app_user(id),
    rejection_reason        TEXT,
    journal_id              UUID REFERENCES accounting.journal_entry(id),
    created_by              UUID REFERENCES core.app_user(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    version                 INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, claim_no),
    CHECK (period_end >= period_start),
    CHECK (retention_released_minor <= retention_minor)
);
CREATE INDEX idx_claim_contractor ON contractors.claim (company_id, contractor_id, period_end);
CREATE INDEX idx_claim_status ON contractors.claim (company_id, status, project_id);
CREATE INDEX idx_claim_contract ON contractors.claim (contract_id, period_end);

CREATE TABLE contractors.claim_line (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    claim_id        UUID NOT NULL REFERENCES contractors.claim(id) ON DELETE CASCADE,
    line_no         INTEGER NOT NULL,
    account_id      UUID NOT NULL REFERENCES accounting.account(id),
    description     TEXT,
    amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
    cost_center_id  UUID REFERENCES projects.cost_center(id),
    UNIQUE (claim_id, line_no)
);
CREATE INDEX idx_claim_line_claim ON contractors.claim_line (claim_id, line_no);

CREATE TABLE contractors.claim_deduction (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    claim_id        UUID NOT NULL REFERENCES contractors.claim(id) ON DELETE CASCADE,
    line_no         INTEGER NOT NULL,
    account_id      UUID NOT NULL REFERENCES accounting.account(id),
    description     TEXT,
    amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
    cost_center_id  UUID REFERENCES projects.cost_center(id),
    UNIQUE (claim_id, line_no)
);
CREATE INDEX idx_claim_deduction_claim ON contractors.claim_deduction (claim_id, line_no);

CREATE TABLE contractors.claim_advance_recovery (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    claim_id        UUID NOT NULL REFERENCES contractors.claim(id),
    advance_id      UUID NOT NULL REFERENCES contractors.contractor_advance(id),
    amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
    reversed_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (claim_id, advance_id)
);
CREATE INDEX idx_claim_recovery_advance ON contractors.claim_advance_recovery (advance_id);

CREATE TABLE contractors.retention_release (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    claim_id        UUID NOT NULL REFERENCES contractors.claim(id),
    release_date    DATE NOT NULL,
    amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
    journal_id      UUID REFERENCES accounting.journal_entry(id),
    reason          TEXT,
    created_by      UUID REFERENCES core.app_user(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_retention_release_claim ON contractors.retention_release (claim_id, release_date);
