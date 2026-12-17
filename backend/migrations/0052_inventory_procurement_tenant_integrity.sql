-- Enforce company ownership for inventory and procurement references.
-- Preflight aborts on inconsistent legacy rows; no stock quantities, valuation,
-- purchase totals, invoice amounts, posting timestamps, or journal history change.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM inventory.warehouse w
        LEFT JOIN projects.project p ON p.id = w.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = w.cost_center_id
        WHERE (w.project_id IS NOT NULL AND (p.id IS NULL OR p.company_id <> w.company_id))
           OR (w.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> w.company_id))
    ) THEN
        RAISE EXCEPTION '0052 preflight failed: warehouse project/cost center is missing or cross-company';
    END IF;

    IF EXISTS (
        SELECT 1 FROM inventory.stock_move m
        LEFT JOIN inventory.item i ON i.id = m.item_id
        LEFT JOIN inventory.warehouse w ON w.id = m.warehouse_id
        LEFT JOIN projects.project p ON p.id = m.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = m.cost_center_id
        LEFT JOIN accounting.journal_entry je ON je.id = m.journal_id
        WHERE i.id IS NULL OR i.company_id <> m.company_id
           OR w.id IS NULL OR w.company_id <> m.company_id
           OR (m.project_id IS NOT NULL AND (p.id IS NULL OR p.company_id <> m.company_id))
           OR (m.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> m.company_id))
           OR (m.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> m.company_id))
    ) THEN
        RAISE EXCEPTION '0052 preflight failed: stock moves reference missing or cross-company item, warehouse, dimensions, or journal';
    END IF;

    IF EXISTS (
        SELECT 1 FROM procurement.purchase_order po
        LEFT JOIN procurement.supplier s ON s.id = po.supplier_id
        LEFT JOIN projects.project p ON p.id = po.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = po.cost_center_id
        WHERE s.id IS NULL OR s.company_id <> po.company_id
           OR (po.project_id IS NOT NULL AND (p.id IS NULL OR p.company_id <> po.company_id))
           OR (po.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> po.company_id))
    ) THEN
        RAISE EXCEPTION '0052 preflight failed: purchase orders reference missing or cross-company supplier/project/cost center';
    END IF;

    IF EXISTS (
        SELECT 1 FROM procurement.purchase_order_line l
        LEFT JOIN procurement.purchase_order po ON po.id = l.po_id
        LEFT JOIN inventory.item i ON i.id = l.item_id
        LEFT JOIN accounting.account a ON a.id = l.expense_account_id
        WHERE po.id IS NULL OR po.company_id <> l.company_id
           OR (l.item_id IS NOT NULL AND (i.id IS NULL OR i.company_id <> l.company_id))
           OR (l.expense_account_id IS NOT NULL AND (a.id IS NULL OR a.company_id <> l.company_id))
    ) THEN
        RAISE EXCEPTION '0052 preflight failed: purchase-order lines reference missing or cross-company PO/item/account';
    END IF;

    IF EXISTS (
        SELECT 1 FROM procurement.goods_receipt r
        LEFT JOIN procurement.supplier s ON s.id = r.supplier_id
        LEFT JOIN procurement.purchase_order po ON po.id = r.po_id
        LEFT JOIN inventory.warehouse w ON w.id = r.warehouse_id
        LEFT JOIN accounting.journal_entry je ON je.id = r.journal_id
        WHERE s.id IS NULL OR s.company_id <> r.company_id
           OR (r.po_id IS NOT NULL AND (po.id IS NULL OR po.company_id <> r.company_id))
           OR w.id IS NULL OR w.company_id <> r.company_id
           OR (r.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> r.company_id))
    ) THEN
        RAISE EXCEPTION '0052 preflight failed: goods receipts reference missing or cross-company supplier/PO/warehouse/journal';
    END IF;

    IF EXISTS (
        SELECT 1 FROM procurement.goods_receipt_line l
        LEFT JOIN procurement.goods_receipt r ON r.id = l.grn_id
        LEFT JOIN procurement.purchase_order_line po_line ON po_line.id = l.po_line_id
        LEFT JOIN inventory.item i ON i.id = l.item_id
        LEFT JOIN projects.project p ON p.id = l.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = l.cost_center_id
        WHERE r.id IS NULL OR r.company_id <> l.company_id
           OR (l.po_line_id IS NOT NULL AND (po_line.id IS NULL OR po_line.company_id <> l.company_id))
           OR i.id IS NULL OR i.company_id <> l.company_id
           OR (l.project_id IS NOT NULL AND (p.id IS NULL OR p.company_id <> l.company_id))
           OR (l.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> l.company_id))
    ) THEN
        RAISE EXCEPTION '0052 preflight failed: goods-receipt lines reference missing or cross-company receipt/PO line/item/dimensions';
    END IF;

    IF EXISTS (
        SELECT 1 FROM procurement.supplier_invoice i
        LEFT JOIN procurement.supplier s ON s.id = i.supplier_id
        LEFT JOIN procurement.purchase_order po ON po.id = i.po_id
        LEFT JOIN accounting.journal_entry je ON je.id = i.journal_id
        WHERE s.id IS NULL OR s.company_id <> i.company_id
           OR (i.po_id IS NOT NULL AND (po.id IS NULL OR po.company_id <> i.company_id))
           OR (i.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> i.company_id))
    ) THEN
        RAISE EXCEPTION '0052 preflight failed: supplier invoices reference missing or cross-company supplier/PO/journal';
    END IF;

    IF EXISTS (
        SELECT 1 FROM procurement.supplier_invoice_line l
        LEFT JOIN procurement.supplier_invoice i ON i.id = l.invoice_id
        LEFT JOIN inventory.item item ON item.id = l.item_id
        LEFT JOIN accounting.account a ON a.id = l.expense_account_id
        WHERE i.id IS NULL OR i.company_id <> l.company_id
           OR (l.item_id IS NOT NULL AND (item.id IS NULL OR item.company_id <> l.company_id))
           OR (l.expense_account_id IS NOT NULL AND (a.id IS NULL OR a.company_id <> l.company_id))
    ) THEN
        RAISE EXCEPTION '0052 preflight failed: supplier-invoice lines reference missing or cross-company invoice/item/account';
    END IF;
END;
$$;

-- Composite parent keys are required for PostgreSQL tenant-aware foreign keys.
ALTER TABLE inventory.warehouse
    ADD CONSTRAINT inventory_warehouse_company_id_key UNIQUE (company_id, id);
ALTER TABLE inventory.item
    ADD CONSTRAINT inventory_item_company_id_key UNIQUE (company_id, id);
ALTER TABLE procurement.supplier
    ADD CONSTRAINT procurement_supplier_company_id_key UNIQUE (company_id, id);
ALTER TABLE procurement.purchase_order
    ADD CONSTRAINT procurement_purchase_order_company_id_key UNIQUE (company_id, id);
ALTER TABLE procurement.purchase_order_line
    ADD CONSTRAINT procurement_purchase_order_line_company_id_key UNIQUE (company_id, id);
ALTER TABLE procurement.goods_receipt
    ADD CONSTRAINT procurement_goods_receipt_company_id_key UNIQUE (company_id, id);
ALTER TABLE procurement.supplier_invoice
    ADD CONSTRAINT procurement_supplier_invoice_company_id_key UNIQUE (company_id, id);

ALTER TABLE inventory.warehouse
    ADD CONSTRAINT inventory_warehouse_project_tenant_fkey
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT inventory_warehouse_cost_center_tenant_fkey
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id);

ALTER TABLE inventory.stock_move
    ADD CONSTRAINT inventory_stock_move_item_tenant_fkey
        FOREIGN KEY (company_id, item_id) REFERENCES inventory.item(company_id, id),
    ADD CONSTRAINT inventory_stock_move_warehouse_tenant_fkey
        FOREIGN KEY (company_id, warehouse_id) REFERENCES inventory.warehouse(company_id, id),
    ADD CONSTRAINT inventory_stock_move_project_tenant_fkey
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT inventory_stock_move_cost_center_tenant_fkey
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id),
    ADD CONSTRAINT inventory_stock_move_journal_tenant_fkey
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id);

ALTER TABLE procurement.purchase_order
    ADD CONSTRAINT procurement_po_supplier_tenant_fkey
        FOREIGN KEY (company_id, supplier_id) REFERENCES procurement.supplier(company_id, id),
    ADD CONSTRAINT procurement_po_project_tenant_fkey
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT procurement_po_cost_center_tenant_fkey
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id);

ALTER TABLE procurement.purchase_order_line
    ADD CONSTRAINT procurement_po_line_parent_tenant_fkey
        FOREIGN KEY (company_id, po_id) REFERENCES procurement.purchase_order(company_id, id) ON DELETE CASCADE,
    ADD CONSTRAINT procurement_po_line_item_tenant_fkey
        FOREIGN KEY (company_id, item_id) REFERENCES inventory.item(company_id, id),
    ADD CONSTRAINT procurement_po_line_account_tenant_fkey
        FOREIGN KEY (company_id, expense_account_id) REFERENCES accounting.account(company_id, id);

ALTER TABLE procurement.goods_receipt
    ADD CONSTRAINT procurement_grn_supplier_tenant_fkey
        FOREIGN KEY (company_id, supplier_id) REFERENCES procurement.supplier(company_id, id),
    ADD CONSTRAINT procurement_grn_po_tenant_fkey
        FOREIGN KEY (company_id, po_id) REFERENCES procurement.purchase_order(company_id, id),
    ADD CONSTRAINT procurement_grn_warehouse_tenant_fkey
        FOREIGN KEY (company_id, warehouse_id) REFERENCES inventory.warehouse(company_id, id),
    ADD CONSTRAINT procurement_grn_journal_tenant_fkey
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id);

ALTER TABLE procurement.goods_receipt_line
    ADD CONSTRAINT procurement_grn_line_parent_tenant_fkey
        FOREIGN KEY (company_id, grn_id) REFERENCES procurement.goods_receipt(company_id, id) ON DELETE CASCADE,
    ADD CONSTRAINT procurement_grn_line_po_line_tenant_fkey
        FOREIGN KEY (company_id, po_line_id) REFERENCES procurement.purchase_order_line(company_id, id),
    ADD CONSTRAINT procurement_grn_line_item_tenant_fkey
        FOREIGN KEY (company_id, item_id) REFERENCES inventory.item(company_id, id),
    ADD CONSTRAINT procurement_grn_line_project_tenant_fkey
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT procurement_grn_line_cost_center_tenant_fkey
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id);

ALTER TABLE procurement.supplier_invoice
    ADD CONSTRAINT procurement_invoice_supplier_tenant_fkey
        FOREIGN KEY (company_id, supplier_id) REFERENCES procurement.supplier(company_id, id),
    ADD CONSTRAINT procurement_invoice_po_tenant_fkey
        FOREIGN KEY (company_id, po_id) REFERENCES procurement.purchase_order(company_id, id),
    ADD CONSTRAINT procurement_invoice_journal_tenant_fkey
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id);

ALTER TABLE procurement.supplier_invoice_line
    ADD CONSTRAINT procurement_invoice_line_parent_tenant_fkey
        FOREIGN KEY (company_id, invoice_id) REFERENCES procurement.supplier_invoice(company_id, id) ON DELETE CASCADE,
    ADD CONSTRAINT procurement_invoice_line_item_tenant_fkey
        FOREIGN KEY (company_id, item_id) REFERENCES inventory.item(company_id, id),
    ADD CONSTRAINT procurement_invoice_line_account_tenant_fkey
        FOREIGN KEY (company_id, expense_account_id) REFERENCES accounting.account(company_id, id);

CREATE INDEX idx_inventory_warehouse_company_project_fk ON inventory.warehouse(company_id, project_id);
CREATE INDEX idx_inventory_warehouse_company_cost_center_fk ON inventory.warehouse(company_id, cost_center_id);
CREATE INDEX idx_inventory_stock_move_company_item_fk ON inventory.stock_move(company_id, item_id);
CREATE INDEX idx_inventory_stock_move_company_warehouse_fk ON inventory.stock_move(company_id, warehouse_id);
CREATE INDEX idx_inventory_stock_move_company_project_fk ON inventory.stock_move(company_id, project_id);
CREATE INDEX idx_inventory_stock_move_company_cost_center_fk ON inventory.stock_move(company_id, cost_center_id);
CREATE INDEX idx_inventory_stock_move_company_journal_fk ON inventory.stock_move(company_id, journal_id);
CREATE INDEX idx_procurement_po_company_supplier_fk ON procurement.purchase_order(company_id, supplier_id);
CREATE INDEX idx_procurement_po_company_project_fk ON procurement.purchase_order(company_id, project_id);
CREATE INDEX idx_procurement_po_company_cost_center_fk ON procurement.purchase_order(company_id, cost_center_id);
CREATE INDEX idx_procurement_po_line_company_po_fk ON procurement.purchase_order_line(company_id, po_id);
CREATE INDEX idx_procurement_po_line_company_item_fk ON procurement.purchase_order_line(company_id, item_id);
CREATE INDEX idx_procurement_po_line_company_account_fk ON procurement.purchase_order_line(company_id, expense_account_id);
CREATE INDEX idx_procurement_grn_company_supplier_fk ON procurement.goods_receipt(company_id, supplier_id);
CREATE INDEX idx_procurement_grn_company_po_fk ON procurement.goods_receipt(company_id, po_id);
CREATE INDEX idx_procurement_grn_company_warehouse_fk ON procurement.goods_receipt(company_id, warehouse_id);
CREATE INDEX idx_procurement_grn_company_journal_fk ON procurement.goods_receipt(company_id, journal_id);
CREATE INDEX idx_procurement_grn_line_company_parent_fk ON procurement.goods_receipt_line(company_id, grn_id);
CREATE INDEX idx_procurement_grn_line_company_po_line_fk ON procurement.goods_receipt_line(company_id, po_line_id);
CREATE INDEX idx_procurement_grn_line_company_item_fk ON procurement.goods_receipt_line(company_id, item_id);
CREATE INDEX idx_procurement_grn_line_company_project_fk ON procurement.goods_receipt_line(company_id, project_id);
CREATE INDEX idx_procurement_grn_line_company_cost_center_fk ON procurement.goods_receipt_line(company_id, cost_center_id);
CREATE INDEX idx_procurement_invoice_company_supplier_fk ON procurement.supplier_invoice(company_id, supplier_id);
CREATE INDEX idx_procurement_invoice_company_po_fk ON procurement.supplier_invoice(company_id, po_id);
CREATE INDEX idx_procurement_invoice_company_journal_fk ON procurement.supplier_invoice(company_id, journal_id);
CREATE INDEX idx_procurement_invoice_line_company_parent_fk ON procurement.supplier_invoice_line(company_id, invoice_id);
CREATE INDEX idx_procurement_invoice_line_company_item_fk ON procurement.supplier_invoice_line(company_id, item_id);
CREATE INDEX idx_procurement_invoice_line_company_account_fk ON procurement.supplier_invoice_line(company_id, expense_account_id);
