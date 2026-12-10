-- Phase 1C.5: versioned payroll attendance policy and 31-day salary basis.
-- Legacy Prisma Attendance rows are deliberately not copied or reinterpreted here.
-- Existing LEAVE remains unpaid; only new Rust records use the explicit SICK/OFF_DAY statuses.

ALTER TABLE payroll.payroll_run
    DROP CONSTRAINT IF EXISTS payroll_payroll_run_days_per_month_check;
ALTER TABLE payroll.payroll_run ALTER COLUMN days_per_month SET DEFAULT 31;

ALTER TABLE payroll.payroll_run
    ADD CONSTRAINT payroll_run_days_per_month_policy_check
    CHECK (days_per_month IN (28, 30, 31));

ALTER TABLE payroll.payroll_run
    ADD COLUMN IF NOT EXISTS attendance_policy_version INTEGER NOT NULL DEFAULT 1
        CHECK (attendance_policy_version > 0);

ALTER TABLE payroll.payroll_line
    ADD COLUMN IF NOT EXISTS attendance_half_days INTEGER NOT NULL DEFAULT 0
        CHECK (attendance_half_days >= 0);

-- Preserve the previous whole-day interpretation for existing generated lines.
UPDATE payroll.payroll_line
SET attendance_half_days = work_days * 2
WHERE attendance_half_days = 0 AND work_days > 0;

CREATE TABLE IF NOT EXISTS payroll.attendance_pay_factor (
    policy_version INTEGER NOT NULL,
    status TEXT NOT NULL,
    paid_half_days SMALLINT NOT NULL CHECK (paid_half_days IN (0, 1, 2)),
    description TEXT NOT NULL,
    PRIMARY KEY (policy_version, status)
);

INSERT INTO payroll.attendance_pay_factor
    (policy_version, status, paid_half_days, description)
VALUES
    (1, 'PRESENT', 2, 'Full paid day'),
    (1, 'SICK', 1, 'Sick leave paid at 50%'),
    (1, 'HALF_DAY', 1, 'Half day paid at 50%'),
    (1, 'HOLIDAY', 2, 'Holiday paid at 100%'),
    (1, 'OFF_DAY', 2, 'Scheduled off day paid at 100%'),
    (1, 'ABSENT', 0, 'Unpaid absence'),
    (1, 'LEAVE', 0, 'Legacy/general leave remains unpaid until explicitly classified')
ON CONFLICT (policy_version, status) DO NOTHING;

CREATE TABLE IF NOT EXISTS payroll.attendance_record (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES core.company(id),
    employee_id UUID NOT NULL REFERENCES payroll.employee(id),
    attendance_date DATE NOT NULL,
    status TEXT NOT NULL CHECK (status IN
        ('PRESENT','SICK','HALF_DAY','HOLIDAY','OFF_DAY','ABSENT','LEAVE')),
    notes TEXT,
    approval_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (approval_status IN ('PENDING','APPROVED','REJECTED')),
    policy_version INTEGER NOT NULL DEFAULT 1,
    created_by UUID REFERENCES core.app_user(id),
    approved_by UUID REFERENCES core.app_user(id),
    approved_at TIMESTAMPTZ,
    approval_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    FOREIGN KEY (policy_version, status)
        REFERENCES payroll.attendance_pay_factor(policy_version, status),
    UNIQUE (company_id, employee_id, attendance_date),
    CHECK (
        (approval_status = 'APPROVED' AND approved_by IS NOT NULL AND approved_at IS NOT NULL)
        OR approval_status <> 'APPROVED'
    )
);

CREATE INDEX IF NOT EXISTS idx_payroll_attendance_period
    ON payroll.attendance_record (company_id, employee_id, attendance_date, approval_status);
