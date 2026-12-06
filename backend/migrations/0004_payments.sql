-- YakhshiLedger 2.0 — Phase 3: Payments (cash/bank movement).

CREATE SCHEMA IF NOT EXISTS payments;

CREATE TABLE payments.bank_account (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    account_id      UUID NOT NULL REFERENCES accounting.account(id),
    bank_name       TEXT,
    account_number  TEXT,
    iban            TEXT,
    currency        CHAR(3) NOT NULL,
    status          TEXT NOT NULL DEFAULT 'ACTIVE'
                    CHECK (status IN ('ACTIVE','INACTIVE','CLOSED')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (company_id, code)
);

CREATE TABLE payments.payment (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id        UUID NOT NULL REFERENCES core.company(id),
    payment_no        TEXT NOT NULL,
    direction         TEXT NOT NULL CHECK (direction IN ('PAY','RECEIVE','TRANSFER')),
    party_type        TEXT CHECK (party_type IN ('CONTRACTOR','EMPLOYEE','SUPPLIER','CLIENT','OTHER')),
    party_id          UUID,
    payment_date      DATE NOT NULL,
    cash_account_id   UUID NOT NULL REFERENCES accounting.account(id),
    total_minor       BIGINT NOT NULL CHECK (total_minor > 0),
    unallocated_minor BIGINT NOT NULL DEFAULT 0 CHECK (unallocated_minor >= 0),
    currency          CHAR(3) NOT NULL,
    method            TEXT NOT NULL,
    reference         TEXT,
    status            TEXT NOT NULL DEFAULT 'DRAFT'
                      CHECK (status IN ('DRAFT','POSTED','REVERSED')),
    journal_id        UUID REFERENCES accounting.journal_entry(id),
    idempotency_key   TEXT,
    created_by        UUID REFERENCES core.app_user(id),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    posted_at         TIMESTAMPTZ,
    version           INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, payment_no),
    UNIQUE (company_id, idempotency_key),
    CHECK (unallocated_minor <= total_minor)
);
CREATE INDEX idx_payment_party ON payments.payment (company_id, party_type, party_id);
CREATE INDEX idx_payment_date ON payments.payment (company_id, payment_date);

CREATE TABLE payments.payment_allocation (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id      UUID NOT NULL REFERENCES payments.payment(id) ON DELETE CASCADE,
    target_type     TEXT NOT NULL CHECK (target_type IN ('EXPENSE','CLAIM','PAYROLL','INVOICE','ADVANCE')),
    target_id       UUID NOT NULL,
    amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
    UNIQUE (payment_id, target_type, target_id)
);
CREATE INDEX idx_payment_allocation_target ON payments.payment_allocation (target_type, target_id);
