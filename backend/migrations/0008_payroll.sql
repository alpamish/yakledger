-- YakhshiLedger 2.0 — Phase 4: Employees, payroll runs, employee advances,
-- and payroll payments. Wallets can settle payroll as well as contractor
-- obligations.

CREATE SCHEMA IF NOT EXISTS payroll;

CREATE TABLE payroll.employee (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    code                TEXT NOT NULL,
    full_name           TEXT NOT NULL,
    father_name         TEXT,
    position            TEXT,
    department          TEXT,
    phone               TEXT,
    national_id         TEXT,
    bank_account        TEXT,
    salary_minor        BIGINT NOT NULL DEFAULT 0 CHECK (salary_minor >= 0),
    currency            CHAR(3) NOT NULL DEFAULT 'AFN',
    project_id          UUID REFERENCES projects.project(id),
    cost_center_id      UUID REFERENCES projects.cost_center(id),
    hire_date           DATE,
    termination_date    DATE,
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE','ON_LEAVE','TERMINATED')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code),
    CHECK (termination_date IS NULL OR hire_date IS NULL OR termination_date >= hire_date)
);
CREATE INDEX idx_employee_status ON payroll.employee (company_id, status);

CREATE TABLE payroll.employee_advance (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    employee_id         UUID NOT NULL REFERENCES payroll.employee(id),
    project_id          UUID REFERENCES projects.project(id),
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
    UNIQUE (company_id, idempotency_key),
    CHECK (project_id IS NOT NULL OR cost_center_id IS NOT NULL)
);
CREATE INDEX idx_employee_advance ON payroll.employee_advance (company_id, employee_id, status);

CREATE TABLE payroll.payroll_run (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id              UUID NOT NULL REFERENCES core.company(id),
    run_no                  TEXT NOT NULL,
    description             TEXT,
    period_start            DATE NOT NULL,
    period_end              DATE NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'DRAFT'
                            CHECK (status IN ('DRAFT','APPROVED','POSTED','REVERSED')),
    gross_minor             BIGINT NOT NULL DEFAULT 0 CHECK (gross_minor >= 0),
    advance_offset_minor    BIGINT NOT NULL DEFAULT 0 CHECK (advance_offset_minor >= 0),
    loan_offset_minor       BIGINT NOT NULL DEFAULT 0 CHECK (loan_offset_minor >= 0),
    net_minor               BIGINT NOT NULL DEFAULT 0 CHECK (net_minor >= 0),
    paid_minor              BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
    journal_id              UUID REFERENCES accounting.journal_entry(id),
    created_by              UUID REFERENCES core.app_user(id),
    approved_by             UUID REFERENCES core.app_user(id),
    approved_at             TIMESTAMPTZ,
    posted_by               UUID REFERENCES core.app_user(id),
    posted_at               TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    version                 INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, run_no),
    CHECK (period_end >= period_start),
    CHECK (net_minor = gross_minor - advance_offset_minor - loan_offset_minor)
);
CREATE INDEX idx_payroll_run_status ON payroll.payroll_run (company_id, status, period_end);

CREATE TABLE payroll.payroll_line (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id                  UUID NOT NULL REFERENCES payroll.payroll_run(id) ON DELETE CASCADE,
    employee_id             UUID NOT NULL REFERENCES payroll.employee(id),
    project_id              UUID REFERENCES projects.project(id),
    cost_center_id          UUID REFERENCES projects.cost_center(id),
    gross_minor             BIGINT NOT NULL CHECK (gross_minor >= 0),
    advance_offset_minor    BIGINT NOT NULL DEFAULT 0 CHECK (advance_offset_minor >= 0),
    loan_offset_minor       BIGINT NOT NULL DEFAULT 0 CHECK (loan_offset_minor >= 0),
    net_minor               BIGINT NOT NULL CHECK (net_minor >= 0),
    paid_minor              BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
    UNIQUE (run_id, employee_id),
    CHECK (project_id IS NOT NULL OR cost_center_id IS NOT NULL),
    CHECK (net_minor = gross_minor - advance_offset_minor - loan_offset_minor)
);
CREATE INDEX idx_payroll_line_run ON payroll.payroll_line (run_id);

CREATE TABLE payroll.payroll_payment (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    payment_no          TEXT NOT NULL,
    run_id              UUID NOT NULL REFERENCES payroll.payroll_run(id),
    employee_id         UUID REFERENCES payroll.employee(id),
    payment_date        DATE NOT NULL,
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    cash_account_id     UUID NOT NULL REFERENCES accounting.account(id),
    wallet_id           UUID REFERENCES wallets.wallet(id),
    journal_id          UUID REFERENCES accounting.journal_entry(id),
    method              TEXT NOT NULL DEFAULT 'CASH',
    reference           TEXT,
    status              TEXT NOT NULL DEFAULT 'POSTED'
                        CHECK (status IN ('POSTED','REVERSED')),
    idempotency_key     TEXT,
    created_by          UUID REFERENCES core.app_user(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    posted_at           TIMESTAMPTZ,
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, payment_no),
    UNIQUE (company_id, idempotency_key)
);
CREATE INDEX idx_payroll_payment_run ON payroll.payroll_payment (run_id, payment_date);
