-- Equipment consumption must be traceable to a genuinely posted stock issue.
-- 0054 originally checked movement_type only; a non-null journal reference
-- can still point at a draft or reversed journal when rows are written outside
-- the standard inventory posting endpoint.

CREATE OR REPLACE FUNCTION inventory.validate_equipment_issue() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    move_type TEXT;
    journal_status TEXT;
    journal_posted_at TIMESTAMPTZ;
    claim_contractor UUID;
BEGIN
    SELECT sm.movement_type, je.status, je.posted_at
      INTO move_type, journal_status, journal_posted_at
      FROM inventory.stock_move sm
      JOIN accounting.journal_entry je
        ON je.company_id = sm.company_id
       AND je.id = sm.journal_id
     WHERE sm.company_id = NEW.company_id
       AND sm.id = NEW.stock_move_id
     FOR SHARE OF sm, je;

    IF move_type IS DISTINCT FROM 'ISSUE' THEN
        RAISE EXCEPTION 'equipment issue must reference a stock ISSUE movement';
    END IF;

    IF journal_status IS DISTINCT FROM 'POSTED' OR journal_posted_at IS NULL THEN
        RAISE EXCEPTION 'equipment issue must reference a stock ISSUE with a posted journal';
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
