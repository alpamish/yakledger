-- Enforce tenant ownership across payroll, employee advances/loans, attendance,
-- payment allocations, and payroll-run lines. Existing financial values and
-- posting/reversal timestamps are not modified.
BEGIN;

-- Parent keys used by tenant-scoped composite foreign keys.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_employee_company_id ON payroll.employee(company_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_run_company_id ON payroll.payroll_run(company_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_advance_company_id ON payroll.employee_advance(company_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_line_company_id ON payroll.payroll_line(company_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_payment_company_id ON payroll.payroll_payment(company_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_loan_company_id ON payroll.employee_loan(company_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_loan_repayment_company_id ON payroll.employee_loan_repayment(company_id, id);

-- Payroll lines historically inherited company ownership through payroll_run.
ALTER TABLE payroll.payroll_line ADD COLUMN IF NOT EXISTS company_id UUID;
UPDATE payroll.payroll_line line
SET company_id = run.company_id
FROM payroll.payroll_run run
WHERE run.id = line.run_id AND line.company_id IS NULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM payroll.payroll_line WHERE company_id IS NULL) THEN
        RAISE EXCEPTION 'payroll tenant migration: payroll_line rows without a parent payroll run';
    END IF;
END $$;

ALTER TABLE payroll.payroll_line ALTER COLUMN company_id SET NOT NULL;

-- Keep legacy/internal inserts safe: derive the line tenant from its parent run.
CREATE OR REPLACE FUNCTION payroll.set_payroll_line_company_id()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_company UUID;
BEGIN
    SELECT company_id INTO parent_company
    FROM payroll.payroll_run WHERE id = NEW.run_id;
    IF parent_company IS NULL THEN
        RAISE EXCEPTION 'payroll line parent run does not exist';
    END IF;
    IF NEW.company_id IS NULL THEN
        NEW.company_id := parent_company;
    ELSIF NEW.company_id <> parent_company THEN
        RAISE EXCEPTION 'payroll line company must match payroll run company';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER trg_payroll_line_company_id
BEFORE INSERT OR UPDATE OF company_id, run_id ON payroll.payroll_line
FOR EACH ROW EXECUTE FUNCTION payroll.set_payroll_line_company_id();

-- Employee master dimensions.
ALTER TABLE payroll.employee
    ADD CONSTRAINT fk_payroll_employee_project_tenant
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT fk_payroll_employee_cost_center_tenant
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id);

-- Employee advances.
ALTER TABLE payroll.employee_advance
    ADD CONSTRAINT fk_employee_advance_employee_tenant
        FOREIGN KEY (company_id, employee_id) REFERENCES payroll.employee(company_id, id),
    ADD CONSTRAINT fk_employee_advance_project_tenant
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT fk_employee_advance_cost_center_tenant
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id),
    ADD CONSTRAINT fk_employee_advance_account_tenant
        FOREIGN KEY (company_id, cash_account_id) REFERENCES accounting.account(company_id, id),
    ADD CONSTRAINT fk_employee_advance_wallet_tenant
        FOREIGN KEY (company_id, wallet_id) REFERENCES wallets.wallet(company_id, id),
    ADD CONSTRAINT fk_employee_advance_journal_tenant
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id);

-- Payroll runs and their dimensions/posting references.
ALTER TABLE payroll.payroll_run
    ADD CONSTRAINT fk_payroll_run_journal_tenant
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id),
    ADD CONSTRAINT fk_payroll_run_wallet_tenant
        FOREIGN KEY (company_id, wallet_id) REFERENCES wallets.wallet(company_id, id);

-- Payroll lines must belong to their run, employee, and project dimensions.
ALTER TABLE payroll.payroll_line
    ADD CONSTRAINT fk_payroll_line_run_tenant
        FOREIGN KEY (company_id, run_id) REFERENCES payroll.payroll_run(company_id, id) ON DELETE CASCADE,
    ADD CONSTRAINT fk_payroll_line_employee_tenant
        FOREIGN KEY (company_id, employee_id) REFERENCES payroll.employee(company_id, id),
    ADD CONSTRAINT fk_payroll_line_project_tenant
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT fk_payroll_line_cost_center_tenant
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id);

-- Payroll payments.
ALTER TABLE payroll.payroll_payment
    ADD CONSTRAINT fk_payroll_payment_run_tenant
        FOREIGN KEY (company_id, run_id) REFERENCES payroll.payroll_run(company_id, id),
    ADD CONSTRAINT fk_payroll_payment_employee_tenant
        FOREIGN KEY (company_id, employee_id) REFERENCES payroll.employee(company_id, id),
    ADD CONSTRAINT fk_payroll_payment_account_tenant
        FOREIGN KEY (company_id, cash_account_id) REFERENCES accounting.account(company_id, id),
    ADD CONSTRAINT fk_payroll_payment_wallet_tenant
        FOREIGN KEY (company_id, wallet_id) REFERENCES wallets.wallet(company_id, id),
    ADD CONSTRAINT fk_payroll_payment_journal_tenant
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id),
    ADD CONSTRAINT fk_payroll_payment_reversal_journal_tenant
        FOREIGN KEY (company_id, reversal_journal_id) REFERENCES accounting.journal_entry(company_id, id);

-- Attendance belongs to an employee in the same tenant.
ALTER TABLE payroll.attendance_record
    ADD CONSTRAINT fk_payroll_attendance_employee_tenant
        FOREIGN KEY (company_id, employee_id) REFERENCES payroll.employee(company_id, id);

-- Employee loan principal and repayment references.
ALTER TABLE payroll.employee_loan
    ADD CONSTRAINT fk_employee_loan_employee_tenant
        FOREIGN KEY (company_id, employee_id) REFERENCES payroll.employee(company_id, id),
    ADD CONSTRAINT fk_employee_loan_project_tenant
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT fk_employee_loan_cost_center_tenant
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id),
    ADD CONSTRAINT fk_employee_loan_account_tenant
        FOREIGN KEY (company_id, cash_account_id) REFERENCES accounting.account(company_id, id),
    ADD CONSTRAINT fk_employee_loan_wallet_tenant
        FOREIGN KEY (company_id, wallet_id) REFERENCES wallets.wallet(company_id, id),
    ADD CONSTRAINT fk_employee_loan_journal_tenant
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id),
    ADD CONSTRAINT fk_employee_loan_reversal_journal_tenant
        FOREIGN KEY (company_id, reversal_journal_id) REFERENCES accounting.journal_entry(company_id, id);

ALTER TABLE payroll.employee_loan_repayment
    ADD CONSTRAINT fk_employee_loan_repayment_loan_tenant
        FOREIGN KEY (company_id, employee_loan_id) REFERENCES payroll.employee_loan(company_id, id),
    ADD CONSTRAINT fk_employee_loan_repayment_employee_tenant
        FOREIGN KEY (company_id, employee_id) REFERENCES payroll.employee(company_id, id),
    ADD CONSTRAINT fk_employee_loan_repayment_account_tenant
        FOREIGN KEY (company_id, cash_account_id) REFERENCES accounting.account(company_id, id),
    ADD CONSTRAINT fk_employee_loan_repayment_wallet_tenant
        FOREIGN KEY (company_id, wallet_id) REFERENCES wallets.wallet(company_id, id),
    ADD CONSTRAINT fk_employee_loan_repayment_journal_tenant
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id),
    ADD CONSTRAINT fk_employee_loan_repayment_reversal_journal_tenant
        FOREIGN KEY (company_id, reversal_journal_id) REFERENCES accounting.journal_entry(company_id, id);

-- Allocation rows must agree on the tenant of every referenced record.
ALTER TABLE payroll.employee_advance_allocation
    ADD CONSTRAINT fk_employee_advance_allocation_advance_tenant
        FOREIGN KEY (company_id, employee_advance_id) REFERENCES payroll.employee_advance(company_id, id),
    ADD CONSTRAINT fk_employee_advance_allocation_run_tenant
        FOREIGN KEY (company_id, payroll_run_id) REFERENCES payroll.payroll_run(company_id, id),
    ADD CONSTRAINT fk_employee_advance_allocation_line_tenant
        FOREIGN KEY (company_id, payroll_line_id) REFERENCES payroll.payroll_line(company_id, id);

ALTER TABLE payroll.employee_loan_allocation
    ADD CONSTRAINT fk_employee_loan_allocation_loan_tenant
        FOREIGN KEY (company_id, employee_loan_id) REFERENCES payroll.employee_loan(company_id, id),
    ADD CONSTRAINT fk_employee_loan_allocation_run_tenant
        FOREIGN KEY (company_id, payroll_run_id) REFERENCES payroll.payroll_run(company_id, id),
    ADD CONSTRAINT fk_employee_loan_allocation_line_tenant
        FOREIGN KEY (company_id, payroll_line_id) REFERENCES payroll.payroll_line(company_id, id);

ALTER TABLE payroll.payroll_payment_allocation
    ADD CONSTRAINT fk_payroll_payment_allocation_payment_tenant
        FOREIGN KEY (company_id, payroll_payment_id) REFERENCES payroll.payroll_payment(company_id, id),
    ADD CONSTRAINT fk_payroll_payment_allocation_run_tenant
        FOREIGN KEY (company_id, payroll_run_id) REFERENCES payroll.payroll_run(company_id, id),
    ADD CONSTRAINT fk_payroll_payment_allocation_line_tenant
        FOREIGN KEY (company_id, payroll_line_id) REFERENCES payroll.payroll_line(company_id, id),
    ADD CONSTRAINT fk_payroll_payment_allocation_employee_tenant
        FOREIGN KEY (company_id, employee_id) REFERENCES payroll.employee(company_id, id);

CREATE INDEX IF NOT EXISTS idx_payroll_line_company_run ON payroll.payroll_line(company_id, run_id);
CREATE INDEX IF NOT EXISTS idx_payroll_line_company_employee ON payroll.payroll_line(company_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_payroll_attendance_company_employee ON payroll.attendance_record(company_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_payroll_payment_company_run ON payroll.payroll_payment(company_id, run_id);
CREATE INDEX IF NOT EXISTS idx_employee_advance_allocation_company_line ON payroll.employee_advance_allocation(company_id, payroll_line_id);
CREATE INDEX IF NOT EXISTS idx_employee_loan_allocation_company_line ON payroll.employee_loan_allocation(company_id, payroll_line_id);
CREATE INDEX IF NOT EXISTS idx_payroll_payment_allocation_company_line ON payroll.payroll_payment_allocation(company_id, payroll_line_id);

COMMIT;
