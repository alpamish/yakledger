-- Attendance roster access is independent of general payroll/project-wide access.
CREATE UNIQUE INDEX IF NOT EXISTS uq_app_user_company_id_id
    ON core.app_user(company_id, id);
-- Project membership grants scoped default access; explicit employee grants can
-- narrow access to READ or MANAGE. Company-wide attendance capabilities are
-- separate permissions and are never inferred from payroll permissions.
CREATE TABLE payroll.attendance_access_grant (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES core.company(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL,
    user_id UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    access_level TEXT NOT NULL CHECK (access_level IN ('READ', 'MANAGE')),
    granted_by UUID NOT NULL REFERENCES core.app_user(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (company_id, employee_id, user_id),
    CONSTRAINT fk_attendance_access_employee_tenant
        FOREIGN KEY (company_id, employee_id)
        REFERENCES payroll.employee(company_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_attendance_access_user_tenant
        FOREIGN KEY (company_id, user_id)
        REFERENCES core.app_user(company_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_attendance_access_grantor_tenant
        FOREIGN KEY (company_id, granted_by)
        REFERENCES core.app_user(company_id, id)
);
CREATE INDEX idx_attendance_access_user
    ON payroll.attendance_access_grant(company_id, user_id, access_level);
CREATE INDEX idx_attendance_access_employee
    ON payroll.attendance_access_grant(company_id, employee_id);

INSERT INTO core.permission (code, module, description) VALUES
    ('employees:attendance:view', 'employees', 'View attendance for assigned or explicitly granted employees'),
    ('employees:attendance:manage', 'employees', 'Manage attendance for assigned or explicitly granted employees'),
    ('employees:attendance:view_all', 'employees', 'View attendance company-wide'),
    ('employees:attendance:manage_all', 'employees', 'Manage attendance company-wide')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;

-- Preserve an explicit company-wide capability for administrators. Other
-- company roles must receive these independently through permission admin.
INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, p.permission_code
FROM core.role r
CROSS JOIN (VALUES
    ('employees:attendance:view_all'),
    ('employees:attendance:manage_all')
) AS p(permission_code)
WHERE r.code = 'ADMIN'
ON CONFLICT (role_id, permission_code) DO NOTHING;
