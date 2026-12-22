-- Stock movements are the append-only inventory valuation subledger.
-- Corrections must be represented by source-aware compensating movements and
-- matching accounting reversals; editing or deleting history would silently
-- break stock balances, auditability, and inventory-to-GL reconciliation.
CREATE OR REPLACE FUNCTION inventory.prevent_stock_move_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'stock movements are immutable; use the originating workflow or a compensating reversal';
END;
$$;

CREATE TRIGGER trg_prevent_stock_move_update
BEFORE UPDATE ON inventory.stock_move
FOR EACH ROW
EXECUTE FUNCTION inventory.prevent_stock_move_mutation();

CREATE TRIGGER trg_prevent_stock_move_delete
BEFORE DELETE ON inventory.stock_move
FOR EACH ROW
EXECUTE FUNCTION inventory.prevent_stock_move_mutation();
