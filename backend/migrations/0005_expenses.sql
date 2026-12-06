-- YakhshiLedger 2.0 — Phase 3: Expenses (accrual documents that post to the GL).

CREATE SCHEMA IF NOT EXISTS expenses;

CREATE TABLE expenses.expense (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    expense_no          TEXT NOT NULL,
    expense_date        DATE NOT NULL,
    expense_account_id  UUID NOT NULL REFERENCES accounting.account(id),
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    currency            CHAR(3) NOT NULL,
    project_id          UUID REFERENCES projects.project(id),
    cost_center_id      UUID REFERENCES projects.cost_center(id),
    payee_type          TEXT CHECK (payee_type IN ('SUPPLIER','CONTRACTOR','EMPLOYEE','OTHER')),
    payee_id            UUID,
    description         TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'DRAFT'
                        CHECK (status IN ('DRAFT','POSTED','REVERSED')),
    journal_id          UUID REFERENCES accounting.journal_entry(id),
    created_by          UUID REFERENCES core.app_user(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    posted_at           TIMESTAMPTZ,
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, expense_no),
    CHECK (project_id IS NOT NULL OR cost_center_id IS NOT NULL)
);
CREATE INDEX idx_expense_date ON expenses.expense (company_id, expense_date);
CREATE INDEX idx_expense_project ON expenses.expense (project_id);
CREATE INDEX idx_expense_cost_center ON expenses.expense (cost_center_id);
CREATE INDEX idx_expense_status ON expenses.expense (company_id, status);
