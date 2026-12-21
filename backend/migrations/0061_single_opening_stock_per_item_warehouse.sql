-- A physical item/warehouse pair can have only one opening movement.
-- The API also rejects opening stock after any movement; this index is the
-- final database guard against duplicate opening baselines.
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_move_single_opening
    ON inventory.stock_move (company_id, item_id, warehouse_id)
    WHERE movement_type = 'OPENING';

-- One compensating movement may reverse each original stock movement.
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_move_single_reversal
    ON inventory.stock_move (company_id, source_id)
    WHERE source_type = 'STOCK_MOVE_REVERSAL';
