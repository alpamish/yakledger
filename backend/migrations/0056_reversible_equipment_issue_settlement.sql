-- Preserve equipment-issue deduction history while allowing a reversed claim
-- to release the issue for a later, legitimate claim settlement.
ALTER TABLE contractors.claim_deduction
    ADD COLUMN reversed_at TIMESTAMPTZ;

DROP INDEX contractors.uq_claim_deduction_equipment_issue;

CREATE UNIQUE INDEX uq_claim_deduction_equipment_issue
    ON contractors.claim_deduction(company_id, equipment_issue_id)
    WHERE equipment_issue_id IS NOT NULL AND reversed_at IS NULL;

CREATE OR REPLACE FUNCTION contractors.validate_equipment_issue_deduction()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    issue inventory.equipment_issue%ROWTYPE;
BEGIN
    -- A reversed deduction is immutable historical provenance. Its equipment
    -- issue may now be unlinked and settled by a later active claim.
    IF NEW.equipment_issue_id IS NULL OR NEW.reversed_at IS NOT NULL THEN
        RETURN NEW;
    END IF;

    SELECT * INTO issue
    FROM inventory.equipment_issue
    WHERE company_id = NEW.company_id AND id = NEW.equipment_issue_id
    FOR UPDATE;

    IF NOT FOUND
       OR issue.settlement_mode <> 'CONTRACTOR_DEDUCTION'
       OR issue.settled_claim_id IS DISTINCT FROM NEW.claim_id
       OR issue.recoverable_minor <> NEW.amount_minor THEN
        RAISE EXCEPTION 'claim deduction does not match its equipment issue';
    END IF;

    RETURN NEW;
END;
$$;
