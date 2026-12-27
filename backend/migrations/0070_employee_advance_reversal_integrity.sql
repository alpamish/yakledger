-- Persist source-document reversal identity and require a dedicated
-- permission for employee advance/loan reversals.
ALTER TABLE payroll.employee_advance
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_reason TEXT;

CREATE UNIQUE INDEX uq_employee_advance_reversal_journal
    ON payroll.employee_advance(reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;

INSERT INTO core.permission (code, module, description)
VALUES ('cashAdvance:reverse', 'cashAdvance', 'Reverse unrecovered employee advances and loans')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'cashAdvance:reverse'
FROM core.role r
WHERE r.code IN ('ADMIN', 'MANAGER')
ON CONFLICT (role_id, permission_code) DO NOTHING;
