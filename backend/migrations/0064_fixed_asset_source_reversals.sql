-- Reversible fixed-asset acquisition and disposal workflows.
ALTER TABLE assets.fixed_asset
    DROP CONSTRAINT IF EXISTS fixed_asset_status_check;

ALTER TABLE assets.fixed_asset
    ADD CONSTRAINT fixed_asset_status_check
        CHECK (status IN ('ACTIVE', 'DISPOSED', 'REVERSED')),
    ADD COLUMN acquisition_reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN acquisition_reversed_at TIMESTAMPTZ,
    ADD COLUMN disposal_reversal_journal_id UUID REFERENCES accounting.journal_entry(id),
    ADD COLUMN disposal_reversed_at TIMESTAMPTZ;

CREATE UNIQUE INDEX idx_fixed_asset_acquisition_reversal_journal
    ON assets.fixed_asset (acquisition_reversal_journal_id)
    WHERE acquisition_reversal_journal_id IS NOT NULL;
CREATE UNIQUE INDEX idx_fixed_asset_disposal_reversal_journal
    ON assets.fixed_asset (disposal_reversal_journal_id)
    WHERE disposal_reversal_journal_id IS NOT NULL;

INSERT INTO core.permission (code, module, description)
VALUES ('assets:reverse', 'assets', 'Reverse fixed-asset acquisition and disposal entries')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;

INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'assets:reverse'
FROM core.role r
WHERE r.code IN ('ADMIN', 'MANAGER')
ON CONFLICT (role_id, permission_code) DO NOTHING;
