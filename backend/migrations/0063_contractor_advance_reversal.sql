-- Store the exact journal source ID on the advance document. Historical
-- journals remain immutable; the source ID is copied from the linked journal.
ALTER TABLE contractors.contractor_advance
    ADD COLUMN journal_source_id UUID;

UPDATE contractors.contractor_advance a
SET journal_source_id = je.source_id
FROM accounting.journal_entry je
WHERE a.company_id = je.company_id
  AND a.journal_id = je.id
  AND je.source_type = 'CONTRACTOR_ADVANCE';

INSERT INTO core.permission (code, module, description)
VALUES ('contractors:advances:reverse', 'contractors', 'Reverse unrecovered contractor advances')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'contractors:advances:reverse'
FROM core.role r
WHERE r.code IN ('ADMIN', 'MANAGER')
ON CONFLICT (role_id, permission_code) DO NOTHING;
