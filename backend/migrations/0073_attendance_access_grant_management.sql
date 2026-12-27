INSERT INTO core.permission (code, module, description)
VALUES ('employees:attendance:access:manage', 'employees', 'Grant and revoke employee-level attendance roster access')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'employees:attendance:access:manage'
FROM core.role r
WHERE r.code = 'ADMIN'
ON CONFLICT (role_id, permission_code) DO NOTHING;
