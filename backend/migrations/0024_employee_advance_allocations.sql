-- Phase 1C.6: immutable payroll-to-employee-advance recovery allocations.
-- Reversals mark allocations reversed and restore the advance's recovered balance;
-- the original rows remain as an audit trail.
CREATE TABLE payroll.employee_advance_allocation (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    employee_advance_id UUID NOT NULL REFERENCES payroll.employee_advance(id),
    payroll_run_id      UUID NOT NULL REFERENCES payroll.payroll_run(id),
    payroll_line_id     UUID NOT NULL REFERENCES payroll.payroll_line(id),
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE','REVERSED')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    reversed_at         TIMESTAMPTZ,
    UNIQUE (employee_advance_id, payroll_run_id),
    CHECK ((status = 'ACTIVE' AND reversed_at IS NULL)
        OR (status = 'REVERSED' AND reversed_at IS NOT NULL))
);

CREATE INDEX idx_employee_advance_allocation_run
    ON payroll.employee_advance_allocation (company_id, payroll_run_id, status);
CREATE INDEX idx_employee_advance_allocation_advance
    ON payroll.employee_advance_allocation (employee_advance_id, status);

-- Company/employee scope is validated in the API transaction. The composite
-- indexes support deterministic FIFO selection and lock ordering.
CREATE INDEX idx_employee_advance_fifo
    ON payroll.employee_advance (company_id, employee_id, advance_date, created_at, id)
    WHERE status IN ('OPEN','PARTIALLY_RECOVERED');
