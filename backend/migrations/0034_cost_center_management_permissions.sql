-- Phase 2.4: cost-center update and archive permissions.
INSERT INTO core.permission (code, module, description)
VALUES
  ('projects:costCenters:edit', 'projects', 'Edit cost centers'),
  ('projects:costCenters:archive', 'projects', 'Archive cost centers')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, p.code
FROM core.role r
JOIN core.permission p ON p.code IN ('projects:costCenters:edit', 'projects:costCenters:archive')
WHERE r.code IN ('ADMIN', 'MANAGER')
ON CONFLICT (role_id, permission_code) DO NOTHING;
