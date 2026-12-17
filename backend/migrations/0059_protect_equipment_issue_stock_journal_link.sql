-- Equipment issues bind the stock movement to its posted journal. Do not
-- allow that reference to be detached after the assignment, otherwise the
-- original journal could be reversed while the equipment issue still exists.
CREATE OR REPLACE FUNCTION inventory.prevent_equipment_issue_stock_journal_detach()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF (NEW.company_id, NEW.journal_id) IS DISTINCT FROM (OLD.company_id, OLD.journal_id)
       AND EXISTS (
           SELECT 1
           FROM inventory.equipment_issue ei
           WHERE ei.company_id = OLD.company_id
             AND ei.stock_move_id = OLD.id
       ) THEN
        RAISE EXCEPTION
            'stock movement journal cannot be changed while an equipment issue references the movement';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_prevent_equipment_issue_stock_journal_detach
BEFORE UPDATE OF company_id, journal_id ON inventory.stock_move
FOR EACH ROW
EXECUTE FUNCTION inventory.prevent_equipment_issue_stock_journal_detach();
