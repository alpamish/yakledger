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

-- Enforce source-document provenance even for direct SQL inserts into the
-- equipment issue subledger, not only through the HTTP route.
CREATE OR REPLACE FUNCTION inventory.validate_equipment_issue() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    move_type TEXT;
    move_source_type TEXT;
    move_source_id UUID;
    journal_source_type TEXT;
    journal_source_id UUID;
    journal_status TEXT;
    journal_posted_at TIMESTAMPTZ;
    asset_status TEXT;
    claim_contractor UUID;
BEGIN
    IF NEW.reversed_at IS NOT NULL THEN
        RAISE EXCEPTION 'a reversed equipment issue cannot be changed or re-settled';
    END IF;

    SELECT sm.movement_type, sm.source_type, sm.source_id,
           je.source_type, je.source_id, je.status, je.posted_at
      INTO move_type, move_source_type, move_source_id,
           journal_source_type, journal_source_id, journal_status, journal_posted_at
    FROM inventory.stock_move sm
    LEFT JOIN accounting.journal_entry je
      ON je.company_id = sm.company_id AND je.id = sm.journal_id
    WHERE sm.company_id = NEW.company_id AND sm.id = NEW.stock_move_id;

    IF move_type IS DISTINCT FROM 'ISSUE' THEN
        RAISE EXCEPTION 'equipment issue must reference an ISSUE stock movement';
    END IF;
    SELECT status INTO asset_status
    FROM assets.fixed_asset
    WHERE company_id = NEW.company_id AND id = NEW.fixed_asset_id
    FOR SHARE;
    IF asset_status IS DISTINCT FROM 'ACTIVE' THEN
        RAISE EXCEPTION 'equipment issue can only reference an active fixed asset';
    END IF;
    IF move_source_type IS DISTINCT FROM 'STOCK_ISSUE'
       OR journal_source_type IS DISTINCT FROM 'STOCK_ISSUE'
       OR journal_source_id IS DISTINCT FROM move_source_id
       OR journal_status IS DISTINCT FROM 'POSTED'
       OR journal_posted_at IS NULL THEN
        RAISE EXCEPTION 'equipment issue must reference its matching posted STOCK_ISSUE journal';
    END IF;

    IF NEW.settlement_mode = 'CONTRACTOR_DEDUCTION' AND NEW.settled_claim_id IS NOT NULL THEN
        SELECT contractor_id INTO claim_contractor
        FROM contractors.claim
        WHERE company_id = NEW.company_id AND id = NEW.settled_claim_id;
        IF claim_contractor IS DISTINCT FROM NEW.contractor_id THEN
            RAISE EXCEPTION 'equipment issue contractor must match settlement claim contractor';
        END IF;
    ELSIF NEW.settled_claim_id IS NOT NULL THEN
        RAISE EXCEPTION 'only contractor-deduction issues can be linked to a settlement claim';
    END IF;

    RETURN NEW;
END;
$$;

-- Permit the source workflow to reverse the stock journal only after it has
-- marked the equipment issue reversed in the same transaction. Active issues
-- continue to protect their posted stock journals.
CREATE OR REPLACE FUNCTION accounting.prevent_equipment_issue_journal_reversal()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.status = 'POSTED'
       AND NEW.status <> 'POSTED'
       AND EXISTS (
           SELECT 1
           FROM inventory.stock_move sm
           JOIN inventory.equipment_issue ei
             ON ei.company_id = sm.company_id
            AND ei.stock_move_id = sm.id
           WHERE sm.company_id = OLD.company_id
             AND sm.journal_id = OLD.id
             AND ei.reversed_at IS NULL
       ) THEN
        RAISE EXCEPTION
            'journal cannot be reversed while an active equipment issue references its stock movement';
    END IF;
    RETURN NEW;
END;
$$;
