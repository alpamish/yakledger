-- Give contractor advances an explicit reversal permission and repair their
-- source identity so the journal is traceable to the advance document.
INSERT INTO core.permission (code, module, description)
VALUES ('contractors:advances:reverse', 'contractors', 'Reverse unrecovered contractor advances')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'contractors:advances:reverse'
FROM core.role r
WHERE r.code IN ('ADMIN', 'MANAGER')
ON CONFLICT (role_id, permission_code) DO NOTHING;

-- Older create_advance versions generated a separate random journal source_id.
-- The advance's journal_id is the authoritative relationship; align source_id
-- with the document ID so future reversal checks can verify the full identity.
UPDATE accounting.journal_entry je
SET source_id = a.id
FROM contractors.contractor_advance a
WHERE a.company_id = je.company_id
  AND a.journal_id = je.id
  AND je.source_type = 'CONTRACTOR_ADVANCE'
  AND je.source_id IS DISTINCT FROM a.id;
