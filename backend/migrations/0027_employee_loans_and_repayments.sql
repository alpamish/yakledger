-- Phase 1C.8: employee loans, approved repayments, and FIFO payroll recoveries.
CREATE TABLE payroll.employee_loan (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id                  UUID NOT NULL REFERENCES core.company(id),
    employee_id                 UUID NOT NULL REFERENCES payroll.employee(id),
    project_id                  UUID REFERENCES projects.project(id),
    cost_center_id              UUID REFERENCES projects.cost_center(id),
    loan_no                     TEXT NOT NULL,
    issue_date                  DATE NOT NULL,
    due_date                    DATE,
    principal_minor             BIGINT NOT NULL CHECK (principal_minor > 0),
    balance_minor               BIGINT NOT NULL CHECK (balance_minor >= 0 AND balance_minor <= principal_minor),
    monthly_installment_minor   BIGINT CHECK (monthly_installment_minor IS NULL OR monthly_installment_minor > 0),
    auto_deduct                 BOOLEAN NOT NULL DEFAULT TRUE,
    currency                    CHAR(3) NOT NULL DEFAULT 'AFN',
    status                      TEXT NOT NULL DEFAULT 'PENDING'
                                CHECK (status IN ('PENDING','ACTIVE','PAID','REJECTED','CANCELLED')),
    cash_account_id             UUID NOT NULL REFERENCES accounting.account(id),
    wallet_id                   UUID REFERENCES wallets.wallet(id),
    journal_id                  UUID REFERENCES accounting.journal_entry(id),
    reversal_journal_id         UUID REFERENCES accounting.journal_entry(id),
    reversed_at                 TIMESTAMPTZ,
    reversal_reason             TEXT,
    reference                   TEXT,
    note                        TEXT,
    idempotency_key             TEXT,
    created_by                  UUID REFERENCES core.app_user(id),
    approved_by                 UUID REFERENCES core.app_user(id),
    approved_at                 TIMESTAMPTZ,
    posted_at                   TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    version                     INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, loan_no),
    UNIQUE (company_id, idempotency_key),
    CHECK (due_date IS NULL OR due_date >= issue_date),
    CHECK (project_id IS NOT NULL OR cost_center_id IS NOT NULL),
    CHECK ((status = 'PENDING' AND journal_id IS NULL AND approved_at IS NULL AND reversal_journal_id IS NULL)
        OR (status = 'REJECTED' AND journal_id IS NULL)
        OR (status IN ('ACTIVE','PAID') AND journal_id IS NOT NULL AND reversal_journal_id IS NULL)
        OR (status = 'CANCELLED' AND journal_id IS NOT NULL AND reversal_journal_id IS NOT NULL AND reversed_at IS NOT NULL)),
    CHECK (status <> 'PAID' OR balance_minor = 0),
    CHECK (status <> 'CANCELLED' OR balance_minor = 0)
);
CREATE INDEX idx_employee_loan_employee_status
    ON payroll.employee_loan (company_id, employee_id, status, issue_date);

CREATE TABLE payroll.employee_loan_allocation (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    employee_loan_id    UUID NOT NULL REFERENCES payroll.employee_loan(id),
    payroll_run_id      UUID NOT NULL REFERENCES payroll.payroll_run(id),
    payroll_line_id     UUID NOT NULL REFERENCES payroll.payroll_line(id),
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE','REVERSED')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    reversed_at         TIMESTAMPTZ,
    UNIQUE (employee_loan_id, payroll_run_id, payroll_line_id),
    CHECK ((status = 'ACTIVE' AND reversed_at IS NULL)
        OR (status = 'REVERSED' AND reversed_at IS NOT NULL))
);
CREATE INDEX idx_employee_loan_allocation_loan
    ON payroll.employee_loan_allocation (company_id, employee_loan_id, status);
CREATE INDEX idx_employee_loan_allocation_run
    ON payroll.employee_loan_allocation (company_id, payroll_run_id, status);

CREATE TABLE payroll.employee_loan_repayment (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    employee_loan_id    UUID NOT NULL REFERENCES payroll.employee_loan(id),
    employee_id         UUID NOT NULL REFERENCES payroll.employee(id),
    repayment_no        TEXT NOT NULL,
    repayment_date      DATE NOT NULL,
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    cash_account_id     UUID NOT NULL REFERENCES accounting.account(id),
    wallet_id           UUID REFERENCES wallets.wallet(id),
    journal_id          UUID REFERENCES accounting.journal_entry(id),
    reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    status              TEXT NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING','POSTED','REJECTED','REVERSED')),
    reference           TEXT,
    note                TEXT,
    idempotency_key     TEXT,
    created_by          UUID REFERENCES core.app_user(id),
    approved_by         UUID REFERENCES core.app_user(id),
    approved_at         TIMESTAMPTZ,
    posted_at           TIMESTAMPTZ,
    reversed_at         TIMESTAMPTZ,
    reversal_reason     TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, repayment_no),
    UNIQUE (company_id, idempotency_key),
    CHECK ((status = 'PENDING' AND journal_id IS NULL AND approved_at IS NULL)
        OR (status = 'REJECTED' AND journal_id IS NULL)
        OR (status = 'POSTED' AND journal_id IS NOT NULL AND reversed_at IS NULL)
        OR (status = 'REVERSED' AND journal_id IS NOT NULL AND reversal_journal_id IS NOT NULL AND reversed_at IS NOT NULL))
);
CREATE INDEX idx_employee_loan_repayment_loan
    ON payroll.employee_loan_repayment (company_id, employee_loan_id, status, repayment_date);
