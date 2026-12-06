-- YakhshiLedger 2.0 — Phase 6: common payroll fields on Rust payroll runs.
--
-- Adds the per-line figures the payroll generator needs (base salary proration,
-- work days, allowances, bonuses, deductions, net payable, payment status) plus
-- run-level type / days-per-month / default wallet. All columns are defaulted so
-- existing rows remain valid; no data backfill is required. The existing
-- gross/net CHECK constraints are intentionally left in place (offsets stay 0
-- in this phase, so gross = net = net_payable).

ALTER TABLE payroll.payroll_run
    ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'STANDARD'
        CHECK (type IN ('STANDARD','FINAL_SETTLEMENT')),
    ADD COLUMN IF NOT EXISTS days_per_month INTEGER NOT NULL DEFAULT 30
        CHECK (days_per_month IN (28, 30)),
    ADD COLUMN IF NOT EXISTS wallet_id UUID REFERENCES wallets.wallet(id);

ALTER TABLE payroll.payroll_line
    ADD COLUMN IF NOT EXISTS base_salary_minor BIGINT NOT NULL DEFAULT 0
        CHECK (base_salary_minor >= 0),
    ADD COLUMN IF NOT EXISTS salary_snapshot_minor BIGINT NOT NULL DEFAULT 0
        CHECK (salary_snapshot_minor >= 0),
    ADD COLUMN IF NOT EXISTS work_days INTEGER NOT NULL DEFAULT 0
        CHECK (work_days >= 0),
    ADD COLUMN IF NOT EXISTS allowances_minor BIGINT NOT NULL DEFAULT 0
        CHECK (allowances_minor >= 0),
    ADD COLUMN IF NOT EXISTS bonuses_minor BIGINT NOT NULL DEFAULT 0
        CHECK (bonuses_minor >= 0),
    ADD COLUMN IF NOT EXISTS deductions_minor BIGINT NOT NULL DEFAULT 0
        CHECK (deductions_minor >= 0),
    ADD COLUMN IF NOT EXISTS net_payable_minor BIGINT NOT NULL DEFAULT 0
        CHECK (net_payable_minor >= 0),
    ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'UNPAID'
        CHECK (payment_status IN ('UNPAID','PARTIAL','PAID'));
