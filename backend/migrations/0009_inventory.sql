-- YakhshiLedger 2.0 — Phase 5: Warehouses, stock items, and the stock ledger.
--
-- The stock ledger is the subledger for inventory. Stock on hand is
-- SUM(quantity) and inventory valuation is SUM(value_minor); both are derived
-- from posted moves, never stored on the item. Every posting move carries a
-- journal so inventory valuation always reconciles to the GL.

CREATE SCHEMA IF NOT EXISTS inventory;

CREATE TABLE inventory.warehouse (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    project_id      UUID REFERENCES projects.project(id),
    cost_center_id  UUID REFERENCES projects.cost_center(id),
    is_active       BOOLEAN NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code)
);
CREATE INDEX idx_warehouse_company ON inventory.warehouse (company_id, is_active);

CREATE TABLE inventory.item (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    category        TEXT NOT NULL DEFAULT 'MATERIAL'
                    CHECK (category IN ('MATERIAL','FUEL','SPARE_PART','CONSUMABLE')),
    unit            TEXT NOT NULL DEFAULT 'UNIT',
    -- Which GL inventory account the item posts to.
    inventory_role  TEXT NOT NULL DEFAULT 'MATERIALS'
                    CHECK (inventory_role IN ('MATERIALS','FUEL')),
    reorder_level   NUMERIC(18,4),
    is_active       BOOLEAN NOT NULL DEFAULT true,
    notes           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code)
);
CREATE INDEX idx_item_company ON inventory.item (company_id, is_active, category);

CREATE TABLE inventory.stock_move (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    move_no         TEXT NOT NULL,
    move_date       DATE NOT NULL,
    item_id         UUID NOT NULL REFERENCES inventory.item(id),
    warehouse_id    UUID NOT NULL REFERENCES inventory.warehouse(id),
    -- RECEIPT / OPENING increase stock; ISSUE / ADJUSTMENT_OUT decrease it.
    movement_type   TEXT NOT NULL
                    CHECK (movement_type IN (
                      'RECEIPT','ISSUE','ADJUSTMENT_IN','ADJUSTMENT_OUT','OPENING'
                    )),
    -- Signed quantity and signed value: positive increases stock and
    -- inventory value, negative decreases both.
    quantity        NUMERIC(18,4) NOT NULL CHECK (quantity <> 0),
    unit_cost       NUMERIC(18,6),
    value_minor     BIGINT NOT NULL,
    project_id      UUID REFERENCES projects.project(id),
    cost_center_id  UUID REFERENCES projects.cost_center(id),
    journal_id      UUID REFERENCES accounting.journal_entry(id),
    source_type     TEXT NOT NULL,
    source_id       UUID NOT NULL,
    idempotency_key TEXT,
    description     TEXT NOT NULL,
    created_by      UUID REFERENCES core.app_user(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (
        (movement_type IN ('RECEIPT','OPENING','ADJUSTMENT_IN') AND quantity > 0 AND value_minor >= 0)
        OR
        (movement_type IN ('ISSUE','ADJUSTMENT_OUT') AND quantity < 0 AND value_minor <= 0)
    ),
    UNIQUE (company_id, move_no)
);
CREATE INDEX idx_stock_move_item ON inventory.stock_move (company_id, item_id, warehouse_id, move_date);
CREATE INDEX idx_stock_move_source ON inventory.stock_move (source_type, source_id);
CREATE UNIQUE INDEX idx_stock_move_idempotency
    ON inventory.stock_move (company_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
