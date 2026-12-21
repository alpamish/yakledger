-- Inventory role determines which GL control account is reconciled to an item.
-- Once movements exist, changing that role would silently reclassify the full
-- historical stock value without posting a corresponding GL reclassification.
CREATE OR REPLACE FUNCTION inventory.prevent_item_role_change_after_moves()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.inventory_role IS DISTINCT FROM OLD.inventory_role
       AND EXISTS (
           SELECT 1
           FROM inventory.stock_move sm
           WHERE sm.company_id = OLD.company_id
             AND sm.item_id = OLD.id
       ) THEN
        RAISE EXCEPTION
            'inventory role cannot change after stock movements exist; use a controlled reclassification workflow';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_prevent_item_role_change_after_moves
BEFORE UPDATE OF inventory_role ON inventory.item
FOR EACH ROW
EXECUTE FUNCTION inventory.prevent_item_role_change_after_moves();

-- Serialize movement insertion with role changes. If a stock movement wins
-- the item-row lock first, the role-change trigger sees it; if the role change
-- wins first, the movement is recorded under the new stable role.
CREATE OR REPLACE FUNCTION inventory.lock_item_before_stock_move_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM 1
    FROM inventory.item i
    WHERE i.company_id = NEW.company_id
      AND i.id = NEW.item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'stock movement item does not exist in this company';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_lock_item_before_stock_move_insert
BEFORE INSERT ON inventory.stock_move
FOR EACH ROW
EXECUTE FUNCTION inventory.lock_item_before_stock_move_insert();
