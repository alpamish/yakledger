-- Phase 2: authorize project membership administration.
INSERT INTO core.permission (code, module, description)
VALUES ('projects:members:manage', 'projects', 'Manage project members')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module,
    description = EXCLUDED.description;

-- Administrators and managers can manage membership within projects they can access.
INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'projects:members:manage'
FROM core.role r
WHERE r.code IN ('ADMIN', 'MANAGER')
ON CONFLICT (role_id, permission_code) DO NOTHING;
