-- Link contractor-recoverable equipment issues to the exact claim deduction
-- that settles them. Existing manual deductions remain unchanged.
ALTER TABLE contractors.claim_deduction
    ADD COLUMN equipment_issue_id UUID;

CREATE UNIQUE INDEX uq_claim_deduction_equipment_issue
    ON contractors.claim_deduction(company_id, equipment_issue_id)
    WHERE equipment_issue_id IS NOT NULL;

ALTER TABLE contractors.claim_deduction
    ADD CONSTRAINT claim_deduction_company_equipment_issue_fkey
    FOREIGN KEY (company_id, equipment_issue_id)
    REFERENCES inventory.equipment_issue(company_id, id);

-- A linked equipment issue must be assigned to the same claim and its
-- deduction must equal the recoverable amount. This prevents partial,
-- duplicated, or mismatched settlements through direct SQL/API paths.
CREATE FUNCTION contractors.validate_equipment_issue_deduction()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    issue inventory.equipment_issue%ROWTYPE;
BEGIN
    IF NEW.equipment_issue_id IS NULL THEN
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

CREATE TRIGGER trg_validate_equipment_issue_deduction
BEFORE INSERT OR UPDATE OF company_id, claim_id, equipment_issue_id, amount_minor
ON contractors.claim_deduction
FOR EACH ROW EXECUTE FUNCTION contractors.validate_equipment_issue_deduction();
