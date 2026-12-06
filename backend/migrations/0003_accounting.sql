-- YakhshiLedger 2.0 — Phase 3: Chart of accounts, periods, double-entry GL.
-- The general ledger is the single source of financial statements.

CREATE SCHEMA IF NOT EXISTS accounting;

-- ── Chart of accounts ───────────────────────────────────────────────────
CREATE TABLE accounting.account (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    parent_id       UUID REFERENCES accounting.account(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    root_type       TEXT NOT NULL
                    CHECK (root_type IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
    account_type    TEXT NOT NULL DEFAULT 'GENERAL'
                    CHECK (account_type IN (
                      'GENERAL','CASH','BANK','RECEIVABLE','PAYABLE','STOCK',
                      'FIXED_ASSET','ACCUMULATED_DEPRECIATION','COST_OF_GOODS_SOLD',
                      'EXPENSE','INCOME','RETAINED_EARNINGS','GR_IR_CLEARING'
                    )),
    is_group        BOOLEAN NOT NULL DEFAULT false,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    normal_balance  TEXT NOT NULL CHECK (normal_balance IN ('DEBIT','CREDIT')),
    currency        CHAR(3),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code),
    CHECK (NOT is_group OR account_type = 'GENERAL')
);
CREATE INDEX idx_account_parent ON accounting.account (company_id, parent_id);
CREATE INDEX idx_account_root ON accounting.account (company_id, root_type);

-- ── Role → account mapping (modules reference roles, never account IDs) ──
CREATE TABLE accounting.company_account_default (
    company_id      UUID PRIMARY KEY REFERENCES core.company(id),
    cash_account_id UUID NOT NULL REFERENCES accounting.account(id),
    bank_account_id UUID REFERENCES accounting.account(id),
    ar_account_id   UUID NOT NULL REFERENCES accounting.account(id),
    ap_account_id   UUID NOT NULL REFERENCES accounting.account(id),
    ap_supplier_account_id UUID REFERENCES accounting.account(id),
    expense_payable_account_id UUID REFERENCES accounting.account(id),
    contractor_receivable_account_id UUID REFERENCES accounting.account(id),
    retention_account_id UUID REFERENCES accounting.account(id),
    contractor_advance_account_id UUID REFERENCES accounting.account(id),
    employee_advance_account_id UUID REFERENCES accounting.account(id),
    supplier_advance_account_id UUID REFERENCES accounting.account(id),
    salary_expense_account_id UUID NOT NULL REFERENCES accounting.account(id),
    salary_payable_account_id UUID NOT NULL REFERENCES accounting.account(id),
    employee_loan_account_id UUID REFERENCES accounting.account(id),
    inventory_account_id UUID REFERENCES accounting.account(id),
    fuel_inventory_account_id UUID REFERENCES accounting.account(id),
    gr_ir_account_id UUID REFERENCES accounting.account(id),
    fixed_asset_account_id UUID REFERENCES accounting.account(id),
    accumulated_depreciation_account_id UUID REFERENCES accounting.account(id),
    depreciation_expense_account_id UUID REFERENCES accounting.account(id),
    gain_on_disposal_account_id UUID REFERENCES accounting.account(id),
    loss_on_disposal_account_id UUID REFERENCES accounting.account(id),
    cost_labour_account_id UUID REFERENCES accounting.account(id),
    cost_materials_account_id UUID REFERENCES accounting.account(id),
    cost_subcontract_account_id UUID REFERENCES accounting.account(id),
    cost_machinery_account_id UUID REFERENCES accounting.account(id),
    cost_fuel_account_id UUID REFERENCES accounting.account(id),
    fuel_variance_account_id UUID REFERENCES accounting.account(id),
    inventory_adjustment_account_id UUID REFERENCES accounting.account(id),
    contract_revenue_account_id UUID REFERENCES accounting.account(id),
    billable_fuel_income_account_id UUID REFERENCES accounting.account(id),
    fx_gain_account_id UUID REFERENCES accounting.account(id),
    fx_loss_account_id UUID REFERENCES accounting.account(id),
    opening_balance_equity_account_id UUID REFERENCES accounting.account(id),
    retained_earnings_account_id UUID NOT NULL REFERENCES accounting.account(id)
);

-- ── Fiscal years and periods ────────────────────────────────────────────
CREATE TABLE accounting.fiscal_year (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id  UUID NOT NULL REFERENCES core.company(id),
    code        TEXT NOT NULL,
    start_date  DATE NOT NULL,
    end_date    DATE NOT NULL,
    status      TEXT NOT NULL DEFAULT 'OPEN'
                CHECK (status IN ('OPEN','CLOSED','LOCKED')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (company_id, code),
    CHECK (end_date >= start_date)
);

CREATE TABLE accounting.accounting_period (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    fiscal_year_id  UUID NOT NULL REFERENCES accounting.fiscal_year(id),
    period_no       INTEGER NOT NULL CHECK (period_no BETWEEN 1 AND 12),
    start_date      DATE NOT NULL,
    end_date        DATE NOT NULL,
    status          TEXT NOT NULL DEFAULT 'OPEN'
                    CHECK (status IN ('OPEN','CLOSED','LOCKED')),
    closed_at       TIMESTAMPTZ,
    closed_by       UUID REFERENCES core.app_user(id),
    UNIQUE (fiscal_year_id, period_no),
    CHECK (end_date >= start_date)
);
CREATE INDEX idx_period_date ON accounting.accounting_period (company_id, start_date, end_date);

-- ── Journals ────────────────────────────────────────────────────────────
CREATE TABLE accounting.journal_entry (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    journal_no      TEXT NOT NULL,
    journal_type    TEXT NOT NULL
                    CHECK (journal_type IN (
                      'MANUAL','OPENING','EXPENSE','PAYMENT','RECEIPT','TRANSFER',
                      'PAYROLL_ACCRUAL','PAYROLL_PAYMENT','CLAIM','RETENTION',
                      'ADVANCE','STOCK','DEPRECIATION','DISPOSAL','CLOSING','REVERSAL'
                    )),
    posting_date    DATE NOT NULL,
    period_id       UUID NOT NULL REFERENCES accounting.accounting_period(id),
    status          TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','POSTED','REVERSED')),
    source_type     TEXT,
    source_id       UUID,
    reversal_of_id  UUID REFERENCES accounting.journal_entry(id),
    description     TEXT NOT NULL,
    currency        CHAR(3) NOT NULL,
    total_debit_minor  BIGINT NOT NULL DEFAULT 0 CHECK (total_debit_minor >= 0),
    total_credit_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_credit_minor >= 0),
    posted_at       TIMESTAMPTZ,
    posted_by       UUID REFERENCES core.app_user(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, journal_no),
    UNIQUE (company_id, source_type, source_id),
    CHECK (status <> 'POSTED' OR total_debit_minor = total_credit_minor)
);
CREATE INDEX idx_journal_company_date ON accounting.journal_entry (company_id, posting_date, journal_type);
CREATE INDEX idx_journal_source ON accounting.journal_entry (source_type, source_id);
CREATE INDEX idx_journal_reversal ON accounting.journal_entry (reversal_of_id);

CREATE TABLE accounting.journal_line (
    id              BIGSERIAL PRIMARY KEY,
    journal_id      UUID NOT NULL REFERENCES accounting.journal_entry(id) ON DELETE RESTRICT,
    line_no         INTEGER NOT NULL,
    account_id      UUID NOT NULL REFERENCES accounting.account(id),
    debit_minor     BIGINT NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
    credit_minor    BIGINT NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
    project_id      UUID REFERENCES projects.project(id),
    cost_center_id  UUID REFERENCES projects.cost_center(id),
    party_type      TEXT CHECK (party_type IN ('CONTRACTOR','EMPLOYEE','SUPPLIER','CLIENT','OTHER')),
    party_id        UUID,
    description     TEXT,
    currency        CHAR(3) NOT NULL,
    fx_rate         NUMERIC(18,8) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
    UNIQUE (journal_id, line_no),
    CHECK ((debit_minor > 0 AND credit_minor = 0)
        OR (credit_minor > 0 AND debit_minor = 0)),
    CHECK (project_id IS NOT NULL OR cost_center_id IS NOT NULL)
);
CREATE INDEX idx_journal_line_account ON accounting.journal_line (account_id, journal_id);
CREATE INDEX idx_journal_line_project ON accounting.journal_line (project_id, journal_id);
CREATE INDEX idx_journal_line_cost_center ON accounting.journal_line (cost_center_id, journal_id);
CREATE INDEX idx_journal_line_party ON accounting.journal_line (party_type, party_id);

-- ── Immutability guards ─────────────────────────────────────────────────
-- Posted journals and their lines can never be edited or deleted. Corrections
-- are made by posting a reversal journal.
CREATE OR REPLACE FUNCTION accounting.guard_journal_line()
RETURNS trigger AS $$
DECLARE
    journal_status TEXT;
    target_id UUID;
BEGIN
    target_id := COALESCE(NEW.journal_id, OLD.journal_id);
    SELECT status INTO journal_status FROM accounting.journal_entry WHERE id = target_id;
    IF journal_status = 'POSTED' OR journal_status = 'REVERSED' THEN
        RAISE EXCEPTION 'journal lines of a % journal are immutable', journal_status
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_line_immutable
BEFORE UPDATE OR DELETE ON accounting.journal_line
FOR EACH ROW EXECUTE FUNCTION accounting.guard_journal_line();

CREATE OR REPLACE FUNCTION accounting.guard_journal_entry()
RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.status <> 'DRAFT' THEN
            RAISE EXCEPTION 'only draft journals can be deleted'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;

    IF OLD.status IN ('POSTED','REVERSED') THEN
        IF NEW.status <> OLD.status
           AND NOT (OLD.status = 'POSTED' AND NEW.status = 'REVERSED') THEN
            RAISE EXCEPTION 'invalid status transition for journal %: % -> %',
                OLD.journal_no, OLD.status, NEW.status
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW.journal_no <> OLD.journal_no
           OR NEW.journal_type <> OLD.journal_type
           OR NEW.posting_date <> OLD.posting_date
           OR NEW.period_id <> OLD.period_id
           OR NEW.description <> OLD.description
           OR NEW.currency <> OLD.currency
           OR NEW.total_debit_minor <> OLD.total_debit_minor
           OR NEW.total_credit_minor <> OLD.total_credit_minor
           OR NEW.source_type IS DISTINCT FROM OLD.source_type
           OR NEW.source_id IS DISTINCT FROM OLD.source_id THEN
            RAISE EXCEPTION 'posted journal % is immutable', OLD.journal_no
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_entry_immutable
BEFORE UPDATE OR DELETE ON accounting.journal_entry
FOR EACH ROW EXECUTE FUNCTION accounting.guard_journal_entry();

-- ── Balance rollup (read-only view; never a mutable stored balance) ──────
CREATE VIEW accounting.account_balance AS
SELECT
    je.company_id,
    jl.account_id,
    date_trunc('month', je.posting_date)::date AS period_month,
    SUM(jl.debit_minor)  AS debit_minor,
    SUM(jl.credit_minor) AS credit_minor,
    SUM(jl.debit_minor - jl.credit_minor) AS net_debit_minor
FROM accounting.journal_line jl
JOIN accounting.journal_entry je ON je.id = jl.journal_id
WHERE je.status = 'POSTED'
GROUP BY 1, 2, 3;
