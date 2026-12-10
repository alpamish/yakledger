-- Domain-scoped company settings foundation.
-- Each domain has its own version, audit trail, and authorization boundary.
CREATE TABLE core.company_setting_domain (
    company_id      UUID NOT NULL REFERENCES core.company(id) ON DELETE CASCADE,
    domain          TEXT NOT NULL CHECK (domain IN (
        'company', 'localization', 'finance', 'projects',
        'inventory', 'hr', 'documents', 'security',
        'integrations', 'operations'
    )),
    settings        JSONB NOT NULL DEFAULT '{}'::jsonb
                    CHECK (jsonb_typeof(settings) = 'object'),
    version         INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_by      UUID REFERENCES core.app_user(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (company_id, domain)
);

CREATE INDEX idx_company_setting_domain_updated
    ON core.company_setting_domain (company_id, updated_at DESC);

-- Fine-grained read/edit permissions. Existing settings:view/settings:edit
-- remain valid for the legacy compatibility endpoint; the new domain API
-- requires these explicit grants.
INSERT INTO core.permission (code, module, description)
VALUES
    ('settings:company:view', 'settings', 'View company identity and branding settings'),
    ('settings:company:edit', 'settings', 'Edit company identity and branding settings'),
    ('settings:localization:view', 'settings', 'View regional and localization settings'),
    ('settings:localization:edit', 'settings', 'Edit regional and localization settings'),
    ('settings:finance:view', 'settings', 'View finance and accounting settings'),
    ('settings:finance:edit', 'settings', 'Edit finance and accounting settings'),
    ('settings:projects:view', 'settings', 'View project and construction settings'),
    ('settings:projects:edit', 'settings', 'Edit project and construction settings'),
    ('settings:inventory:view', 'settings', 'View inventory and procurement settings'),
    ('settings:inventory:edit', 'settings', 'Edit inventory and procurement settings'),
    ('settings:hr:view', 'settings', 'View HR and payroll settings'),
    ('settings:hr:edit', 'settings', 'Edit HR and payroll settings'),
    ('settings:documents:view', 'settings', 'View document and printing settings'),
    ('settings:documents:edit', 'settings', 'Edit document and printing settings'),
    ('settings:security:view', 'settings', 'View security and approval settings'),
    ('settings:security:edit', 'settings', 'Edit security and approval settings'),
    ('settings:integrations:view', 'settings', 'View integration settings'),
    ('settings:integrations:edit', 'settings', 'Edit integration settings'),
    ('settings:operations:view', 'settings', 'View backup and operations settings'),
    ('settings:operations:edit', 'settings', 'Edit backup and operations settings')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module,
    description = EXCLUDED.description;

-- Preserve the existing administrator role's expected ability to administer
-- company settings. No non-admin role receives these grants implicitly.
INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, p.code
FROM core.role r
CROSS JOIN core.permission p
WHERE r.code = 'ADMIN'
  AND p.code LIKE 'settings:%'
  AND p.code NOT IN ('settings:view', 'settings:edit')
ON CONFLICT (role_id, permission_code) DO NOTHING;
