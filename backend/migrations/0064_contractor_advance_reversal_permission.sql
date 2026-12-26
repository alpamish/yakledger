-- Dedicated permission for reversing contractor advances. Keep this
-- separate from claim reversal and advance write-off authority.
INSERT INTO core.permission (code, module, description)
VALUES ('contractors:advances:reverse', 'contractors', 'Reverse Contractor Advances')
ON CONFLICT (code) DO NOTHING;

INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'contractors:advances:reverse'
FROM core.role r
WHERE r.code = 'ADMIN'
ON CONFLICT DO NOTHING;
