-- Equipment issues are source documents for stock ISSUE movements. Their
-- reversal must update both the stock ledger and equipment-consumption record.
ALTER TABLE inventory.equipment_issue
    ADD COLUMN reversed_at TIMESTAMPTZ,
    ADD COLUMN reversal_journal_id UUID REFERENCES accounting.journal_entry(id);

CREATE UNIQUE INDEX uq_equipment_issue_reversal_journal
    ON inventory.equipment_issue (reversal_journal_id)
    WHERE reversal_journal_id IS NOT NULL;

CREATE INDEX idx_equipment_issue_active_asset_usage
    ON inventory.equipment_issue(company_id, fixed_asset_id, usage_kind, issue_date DESC, created_at DESC)
    WHERE reversed_at IS NULL;
