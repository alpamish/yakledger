-- A posted stock-issue journal is part of the immutable accounting basis for
-- every equipment issue assigned to that movement. Prevent reversing it while
-- the equipment issue exists; callers must first resolve the equipment issue
-- through an explicit, audited lifecycle operation.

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
       ) THEN
        RAISE EXCEPTION
            'journal cannot be reversed while an equipment issue references its stock movement';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_prevent_equipment_issue_journal_reversal
BEFORE UPDATE OF status ON accounting.journal_entry
FOR EACH ROW
EXECUTE FUNCTION accounting.prevent_equipment_issue_journal_reversal();
