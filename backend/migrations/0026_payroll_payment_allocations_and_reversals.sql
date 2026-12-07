-- Phase 1C.7: auditable per-line payroll payment allocations and reversals.
ALTER TABLE payroll.payroll_payment
    ADD COLUMN IF NOT EXISTS reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reversal_reason TEXT;

CREATE TABLE payroll.payroll_payment_allocation (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    payroll_payment_id  UUID NOT NULL REFERENCES payroll.payroll_payment(id),
    payroll_run_id      UUID NOT NULL REFERENCES payroll.payroll_run(id),
    payroll_line_id     UUID NOT NULL REFERENCES payroll.payroll_line(id),
    employee_id         UUID NOT NULL REFERENCES payroll.employee(id),
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE','REVERSED')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    reversed_at         TIMESTAMPTZ,
    UNIQUE (payroll_payment_id, payroll_line_id),
    CHECK ((status = 'ACTIVE' AND reversed_at IS NULL)
        OR (status = 'REVERSED' AND reversed_at IS NOT NULL))
);

CREATE INDEX idx_payroll_payment_allocation_payment
    ON payroll.payroll_payment_allocation (company_id, payroll_payment_id, status);
CREATE INDEX idx_payroll_payment_allocation_line
    ON payroll.payroll_payment_allocation (payroll_line_id, status);
CREATE INDEX idx_payroll_payment_allocation_run
    ON payroll.payroll_payment_allocation (company_id, payroll_run_id, status);
