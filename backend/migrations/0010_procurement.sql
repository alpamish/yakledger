-- YakhshiLedger 2.0 — Phase 5: Suppliers, purchase orders, goods receipts,
-- and supplier invoices with a three-way-match gate (PO ↔ receipt ↔ invoice).
--
-- Commitments (approved POs) do not post to the GL. Goods receipts post
--   Dr inventory / Cr GR/IR clearing.
-- Supplier invoices post
--   Dr GR/IR clearing (PO invoices) or Dr expense (direct invoices)
--   Cr accounts payable — suppliers.

CREATE SCHEMA IF NOT EXISTS procurement;

CREATE TABLE procurement.supplier (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    code                TEXT NOT NULL,
    name                TEXT NOT NULL,
    contact_person      TEXT,
    phone               TEXT,
    email               TEXT,
    tax_id              TEXT,
    address             TEXT,
    payment_term_days   INTEGER NOT NULL DEFAULT 30 CHECK (payment_term_days >= 0),
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE','INACTIVE','BLOCKED')),
    notes               TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code)
);
CREATE INDEX idx_supplier_company ON procurement.supplier (company_id, status);

CREATE TABLE procurement.purchase_order (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    po_no           TEXT NOT NULL,
    supplier_id     UUID NOT NULL REFERENCES procurement.supplier(id),
    project_id      UUID REFERENCES projects.project(id),
    cost_center_id  UUID REFERENCES projects.cost_center(id),
    order_date      DATE NOT NULL,
    expected_date   DATE,
    status          TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','APPROVED','PARTIALLY_RECEIVED','RECEIVED','CLOSED','CANCELLED')),
    currency        CHAR(3) NOT NULL DEFAULT 'AFN',
    subtotal_minor  BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
    tax_minor       BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
    total_minor     BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
    notes           TEXT,
    approved_by     UUID REFERENCES core.app_user(id),
    approved_at     TIMESTAMPTZ,
    created_by      UUID REFERENCES core.app_user(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, po_no)
);
CREATE INDEX idx_po_company ON procurement.purchase_order (company_id, status, order_date);
CREATE INDEX idx_po_supplier ON procurement.purchase_order (company_id, supplier_id);

CREATE TABLE procurement.purchase_order_line (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    po_id               UUID NOT NULL REFERENCES procurement.purchase_order(id) ON DELETE CASCADE,
    line_no             INTEGER NOT NULL,
    item_id             UUID REFERENCES inventory.item(id),
    description         TEXT NOT NULL,
    quantity            NUMERIC(18,4) NOT NULL CHECK (quantity > 0),
    unit_price          NUMERIC(18,6) NOT NULL CHECK (unit_price >= 0),
    line_total_minor    BIGINT NOT NULL CHECK (line_total_minor >= 0),
    received_quantity   NUMERIC(18,4) NOT NULL DEFAULT 0 CHECK (received_quantity >= 0),
    expense_account_id  UUID REFERENCES accounting.account(id),
    UNIQUE (po_id, line_no)
);
CREATE INDEX idx_po_line_po ON procurement.purchase_order_line (po_id);

CREATE TABLE procurement.goods_receipt (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    grn_no          TEXT NOT NULL,
    supplier_id     UUID NOT NULL REFERENCES procurement.supplier(id),
    po_id           UUID REFERENCES procurement.purchase_order(id),
    warehouse_id    UUID NOT NULL REFERENCES inventory.warehouse(id),
    receipt_date    DATE NOT NULL,
    status          TEXT NOT NULL DEFAULT 'POSTED'
                    CHECK (status IN ('POSTED','REVERSED')),
    total_value_minor BIGINT NOT NULL CHECK (total_value_minor > 0),
    journal_id      UUID REFERENCES accounting.journal_entry(id),
    notes           TEXT,
    created_by      UUID REFERENCES core.app_user(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, grn_no)
);
CREATE INDEX idx_grn_po ON procurement.goods_receipt (company_id, po_id);
CREATE INDEX idx_grn_supplier ON procurement.goods_receipt (company_id, supplier_id);

CREATE TABLE procurement.goods_receipt_line (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    grn_id          UUID NOT NULL REFERENCES procurement.goods_receipt(id) ON DELETE CASCADE,
    po_line_id      UUID REFERENCES procurement.purchase_order_line(id),
    item_id         UUID NOT NULL REFERENCES inventory.item(id),
    quantity        NUMERIC(18,4) NOT NULL CHECK (quantity > 0),
    unit_cost       NUMERIC(18,6) NOT NULL CHECK (unit_cost >= 0),
    value_minor     BIGINT NOT NULL CHECK (value_minor >= 0),
    project_id      UUID REFERENCES projects.project(id),
    cost_center_id  UUID REFERENCES projects.cost_center(id)
);
CREATE INDEX idx_grn_line_grn ON procurement.goods_receipt_line (grn_id);

CREATE TABLE procurement.supplier_invoice (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    invoice_no          TEXT NOT NULL,
    supplier_invoice_no TEXT NOT NULL,
    supplier_id         UUID NOT NULL REFERENCES procurement.supplier(id),
    po_id               UUID REFERENCES procurement.purchase_order(id),
    invoice_date        DATE NOT NULL,
    due_date            DATE,
    status              TEXT NOT NULL DEFAULT 'DRAFT'
                        CHECK (status IN ('DRAFT','MATCHED','POSTED','REVERSED')),
    subtotal_minor      BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
    tax_minor           BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
    total_minor         BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
    paid_minor          BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
    tolerance_percent   NUMERIC(5,2) NOT NULL DEFAULT 2.00
                        CHECK (tolerance_percent >= 0 AND tolerance_percent <= 100),
    journal_id          UUID REFERENCES accounting.journal_entry(id),
    notes               TEXT,
    created_by          UUID REFERENCES core.app_user(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    posted_at           TIMESTAMPTZ,
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, invoice_no),
    UNIQUE (company_id, supplier_id, supplier_invoice_no)
);
CREATE INDEX idx_supplier_invoice_supplier ON procurement.supplier_invoice
    (company_id, supplier_id, status);

CREATE TABLE procurement.supplier_invoice_line (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    invoice_id          UUID NOT NULL REFERENCES procurement.supplier_invoice(id) ON DELETE CASCADE,
    line_no             INTEGER NOT NULL,
    item_id             UUID REFERENCES inventory.item(id),
    description         TEXT NOT NULL,
    quantity            NUMERIC(18,4) NOT NULL DEFAULT 1 CHECK (quantity > 0),
    unit_price          NUMERIC(18,6) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    expense_account_id  UUID REFERENCES accounting.account(id),
    UNIQUE (invoice_id, line_no)
);
CREATE INDEX idx_supplier_invoice_line_invoice ON procurement.supplier_invoice_line (invoice_id);
