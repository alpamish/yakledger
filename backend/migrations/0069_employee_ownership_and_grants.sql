-- Attendance roster authorization: employee ownership, project assignments,
-- and explicit employee-level grants.
--
-- Shared model across Next.js (Prisma) and Rust:
--   * ownership      -> payroll.employee.owner_user_id (Next.js Employee.createdBy)
--   * assignments    -> payroll.employee_project_assignment (informational; never
--                       grants attendance access on its own and never grants
--                       company-wide visibility)
--   * explicit grant -> payroll.employee_grant (equivalent to Next.js RecordAccess:
--                       entity='employee', entityId=employee id, accessType view/edit)
--
-- Legacy rows without a determinable owner keep owner_user_id = NULL. The
-- migration never invents owners and never grants company-wide access; those
-- records remain accessible only through explicit grants (or an explicit
-- company-wide permission / administrator).

-- 1. Employee ownership.
ALTER TABLE payroll.employee
    ADD COLUMN IF NOT EXISTS owner_user_id UUID;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_payroll_employee_owner_tenant'
    ) THEN
        ALTER TABLE payroll.employee
            ADD CONSTRAINT fk_payroll_employee_owner_tenant
            FOREIGN KEY (company_id, owner_user_id)
            REFERENCES core.app_user (company_id, id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_payroll_employee_owner
    ON payroll.employee (company_id, owner_user_id);

-- 2. Employee project assignments. Effective-dated assignment history aligned
-- with Prisma EmployeeProjectAssignment. Project is a descriptive code/name
-- string, not an authorization principal.
CREATE TABLE IF NOT EXISTS payroll.employee_project_assignment (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id     UUID NOT NULL REFERENCES core.company(id),
    employee_id    UUID NOT NULL,
    project        TEXT NOT NULL,
    position       TEXT,
    start_date     TIMESTAMPTZ NOT NULL DEFAULT now(),
    end_date       TIMESTAMPTZ,
    notes          TEXT,
    created_by_id  UUID,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_payroll_emp_proj_assignment
        UNIQUE (company_id, employee_id, project, start_date),
    CONSTRAINT fk_payroll_emp_proj_employee_tenant
        FOREIGN KEY (company_id, employee_id)
        REFERENCES payroll.employee (company_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_payroll_emp_proj_creator_tenant
        FOREIGN KEY (company_id, created_by_id)
        REFERENCES core.app_user (company_id, id),
    CONSTRAINT chk_payroll_emp_proj_effective_dates
        CHECK (end_date IS NULL OR end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_payroll_emp_proj_employee
    ON payroll.employee_project_assignment (company_id, employee_id, start_date);
CREATE INDEX IF NOT EXISTS idx_payroll_emp_proj_project
    ON payroll.employee_project_assignment (company_id, project);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_emp_proj_active
    ON payroll.employee_project_assignment (company_id, employee_id, project)
    WHERE end_date IS NULL;

-- 3. Explicit employee-level grants equivalent to Prisma RecordAccess:
--    unique per (company, entity_type='employee', employee, user), where
--    access_type 'view' grants read and 'edit' grants read + manage.
--    Revocation takes effect immediately (revoked_at) and expired grants are
--    ignored (expires_at <= now()).
CREATE TABLE IF NOT EXISTS payroll.employee_grant (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id   UUID NOT NULL REFERENCES core.company(id),
    entity_type  TEXT NOT NULL DEFAULT 'employee'
                 CHECK (entity_type = 'employee'),
    entity_id    UUID NOT NULL,
    user_id      UUID NOT NULL,
    access_type  TEXT NOT NULL CHECK (access_type IN ('view', 'edit')),
    granted_by   UUID NOT NULL,
    granted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at   TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ,
    CONSTRAINT uq_payroll_employee_grant
        UNIQUE (company_id, entity_type, entity_id, user_id),
    CONSTRAINT fk_payroll_emp_grant_employee_tenant
        FOREIGN KEY (company_id, entity_id)
        REFERENCES payroll.employee (company_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_payroll_emp_grant_user_tenant
        FOREIGN KEY (company_id, user_id)
        REFERENCES core.app_user (company_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_payroll_emp_grant_granter_tenant
        FOREIGN KEY (company_id, granted_by)
        REFERENCES core.app_user (company_id, id),
    CONSTRAINT chk_payroll_emp_grant_expiry
        CHECK (expires_at IS NULL OR expires_at > granted_at),
    CONSTRAINT chk_payroll_emp_grant_revocation
        CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);

CREATE INDEX IF NOT EXISTS idx_payroll_emp_grant_entity
    ON payroll.employee_grant (company_id, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_payroll_emp_grant_user
    ON payroll.employee_grant (company_id, user_id);
CREATE INDEX IF NOT EXISTS idx_payroll_emp_grant_active
    ON payroll.employee_grant (company_id, user_id, entity_id)
    WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_payroll_emp_grant_revoked
    ON payroll.employee_grant (company_id, revoked_at);

-- Advisory lock used to serialize grant/revoke against attendance writes is
-- acquired with pg_advisory_xact_lock(hashtext('yakledger-attendance-employee'),
-- hashtext(employee_id::text)) on both backends. No table change is needed.
