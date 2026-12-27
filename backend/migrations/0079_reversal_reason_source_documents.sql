ALTER TABLE assets.fixed_asset
    ADD COLUMN acquisition_reversal_reason TEXT,
    ADD COLUMN disposal_reversal_reason TEXT;

ALTER TABLE inventory.equipment_issue
    ADD COLUMN reversal_reason TEXT;

UPDATE assets.fixed_asset a
SET acquisition_reversal_reason = ae.after->>'reason'
FROM core.audit_event ae
WHERE a.acquisition_reversal_journal_id IS NOT NULL
  AND a.acquisition_reversal_reason IS NULL
  AND ae.company_id = a.company_id
  AND ae.entity_type = 'FIXED_ASSET'
  AND ae.entity_id = a.id
  AND ae.action = 'ASSET_ACQUISITION_REVERSED';

UPDATE assets.fixed_asset a
SET disposal_reversal_reason = ae.after->>'reason'
FROM core.audit_event ae
WHERE a.disposal_reversal_journal_id IS NOT NULL
  AND a.disposal_reversal_reason IS NULL
  AND ae.company_id = a.company_id
  AND ae.entity_type = 'FIXED_ASSET'
  AND ae.entity_id = a.id
  AND ae.action = 'ASSET_DISPOSAL_REVERSED';

UPDATE inventory.equipment_issue i
SET reversal_reason = ae.after->>'reason'
FROM core.audit_event ae
WHERE i.reversal_journal_id IS NOT NULL
  AND i.reversal_reason IS NULL
  AND ae.company_id = i.company_id
  AND ae.entity_type = 'EQUIPMENT_ISSUE'
  AND ae.entity_id = i.id
  AND ae.action = 'EQUIPMENT_ISSUE_REVERSED';
