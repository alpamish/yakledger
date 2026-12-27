-- Attendance authorization parity: employee ownership and explicit project assignments.
-- Historical owners cannot be inferred safely from the Rust employee schema, so
-- owner_user_id remains NULL for legacy rows unless an authoritative mapping exists.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_employee_company_id_id
    ON payroll.employee(company_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_projects_project_company_id_id
    ON projects.project(company_id, id);

ALTER TABLE payroll.employee
    ADD COLUMN IF NOT EXISTS owner_user_id UUID;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'fk_payroll_employee_owner_tenant'
           AND conrelid = 'payroll.employee'::regclass
    ) THEN
        ALTER TABLE payroll.employee
            ADD CONSTRAINT fk_payroll_employee_owner_tenant
            FOREIGN KEY (company_id, owner_user_id)
            REFERENCES core.app_user(company_id, id)
            ON DELETE SET NULL (owner_user_id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_payroll_employee_owner
    ON payroll.employee(company_id, owner_user_id)
    WHERE owner_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS payroll.employee_project_assignment (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL,
    employee_id UUID NOT NULL,
    project_id UUID NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE,
    assigned_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_employee_project_assignment_employee
        FOREIGN KEY (company_id, employee_id)
        REFERENCES payroll.employee(company_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_employee_project_assignment_project
        FOREIGN KEY (company_id, project_id)
        REFERENCES projects.project(company_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_employee_project_assignment_assigner
        FOREIGN KEY (company_id, assigned_by)
        REFERENCES core.app_user(company_id, id) ON DELETE SET NULL (assigned_by),
    CONSTRAINT ck_employee_project_assignment_dates
        CHECK (end_date IS NULL OR end_date >= start_date),
    UNIQUE (company_id, employee_id, project_id, start_date)
);

CREATE INDEX IF NOT EXISTS idx_employee_project_assignment_active
    ON payroll.employee_project_assignment(company_id, employee_id, start_date, end_date);

CREATE INDEX IF NOT EXISTS idx_employee_project_assignment_project
    ON payroll.employee_project_assignment(company_id, project_id, employee_id);

-- The legacy project_id field represented the employee's current project.
-- Preserve that known relationship as an assignment, using hire_date where
-- available and the employee creation date otherwise. Do not fabricate owners.
INSERT INTO payroll.employee_project_assignment
    (company_id, employee_id, project_id, start_date)
SELECT e.company_id, e.id, e.project_id, COALESCE(e.hire_date, e.created_at::date)
  FROM payroll.employee e
  JOIN projects.project p
    ON p.id = e.project_id
   AND p.company_id = e.company_id
 WHERE e.project_id IS NOT NULL
ON CONFLICT (company_id, employee_id, project_id, start_date) DO NOTHING;
