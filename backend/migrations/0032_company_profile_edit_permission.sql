-- Company profile management is an explicit administrative capability.
-- Settings permissions already exist in the canonical catalogue.
INSERT INTO core.permission (code, module, description)
VALUES ('company:edit', 'company', 'Edit company profile')
ON CONFLICT (code) DO NOTHING;

-- Only the company ADMIN role receives profile-edit capability by default.
-- Existing explicit permission overrides remain untouched.
INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'company:edit'
FROM core.role r
WHERE r.code = 'ADMIN'
ON CONFLICT (role_id, permission_code) DO NOTHING;
