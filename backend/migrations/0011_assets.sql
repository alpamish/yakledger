-- YakhshiLedger 2.0 — Phase 5: Fixed assets, straight-line depreciation,
-- and disposal.
--
-- Acquisition posts   Dr fixed assets / Cr cash or supplier payable.
-- Depreciation posts  Dr depreciation expense / Cr accumulated depreciation.
-- Disposal clears cost and accumulated depreciation and recognises the
-- gain or loss against proceeds.

CREATE SCHEMA IF NOT EXISTS assets;

CREATE TABLE assets.asset_category (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    code                TEXT NOT NULL,
    name                TEXT NOT NULL,
    useful_life_months  INTEGER NOT NULL CHECK (useful_life_months > 0),
    salvage_percent     NUMERIC(5,2) NOT NULL DEFAULT 0
                        CHECK (salvage_percent >= 0 AND salvage_percent <= 100),
    depreciation_method TEXT NOT NULL DEFAULT 'STRAIGHT_LINE'
                        CHECK (depreciation_method IN ('STRAIGHT_LINE')),
    is_active           BOOLEAN NOT NULL DEFAULT true,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code)
);

CREATE TABLE assets.fixed_asset (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id                  UUID NOT NULL REFERENCES core.company(id),
    asset_no                    TEXT NOT NULL,
    name                        TEXT NOT NULL,
    category_id                 UUID NOT NULL REFERENCES assets.asset_category(id),
    serial_no                   TEXT,
    acquisition_date            DATE NOT NULL,
    cost_minor                  BIGINT NOT NULL CHECK (cost_minor > 0),
    salvage_minor               BIGINT NOT NULL DEFAULT 0 CHECK (salvage_minor >= 0),
    useful_life_months          INTEGER NOT NULL CHECK (useful_life_months > 0),
    accumulated_depreciation_minor BIGINT NOT NULL DEFAULT 0
                                CHECK (accumulated_depreciation_minor >= 0),
    status                      TEXT NOT NULL DEFAULT 'ACTIVE'
                                CHECK (status IN ('ACTIVE','DISPOSED')),
    project_id                  UUID REFERENCES projects.project(id),
    cost_center_id              UUID REFERENCES projects.cost_center(id),
    funding_type                TEXT NOT NULL DEFAULT 'CASH'
                                CHECK (funding_type IN ('CASH','SUPPLIER')),
    cash_account_id             UUID REFERENCES accounting.account(id),
    supplier_id                 UUID REFERENCES procurement.supplier(id),
    acquisition_journal_id      UUID REFERENCES accounting.journal_entry(id),
    disposed_at                 DATE,
    disposal_proceeds_minor     BIGINT,
    disposal_journal_id         UUID REFERENCES accounting.journal_entry(id),
    notes                       TEXT,
    created_by                  UUID REFERENCES core.app_user(id),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    version                     INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, asset_no),
    CHECK (salvage_minor < cost_minor),
    CHECK (funding_type <> 'CASH' OR cash_account_id IS NOT NULL),
    CHECK (funding_type <> 'SUPPLIER' OR supplier_id IS NOT NULL)
);
CREATE INDEX idx_fixed_asset_company ON assets.fixed_asset (company_id, status);
CREATE INDEX idx_fixed_asset_category ON assets.fixed_asset (category_id);

CREATE TABLE assets.depreciation_run (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    run_no          TEXT NOT NULL,
    period_start    DATE NOT NULL,
    period_end      DATE NOT NULL,
    status          TEXT NOT NULL DEFAULT 'POSTED'
                    CHECK (status IN ('POSTED','REVERSED')),
    total_minor     BIGINT NOT NULL CHECK (total_minor >= 0),
    journal_id      UUID REFERENCES accounting.journal_entry(id),
    notes           TEXT,
    created_by      UUID REFERENCES core.app_user(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, run_no)
);
CREATE INDEX idx_depreciation_run_period ON assets.depreciation_run (company_id, period_end);
CREATE UNIQUE INDEX idx_depreciation_run_unique_period
    ON assets.depreciation_run (company_id, period_end);

CREATE TABLE assets.depreciation_line (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id              UUID NOT NULL REFERENCES core.company(id),
    run_id                  UUID NOT NULL REFERENCES assets.depreciation_run(id) ON DELETE CASCADE,
    asset_id                UUID NOT NULL REFERENCES assets.fixed_asset(id),
    amount_minor            BIGINT NOT NULL CHECK (amount_minor > 0),
    accumulated_after_minor BIGINT NOT NULL CHECK (accumulated_after_minor >= 0),
    UNIQUE (run_id, asset_id)
);
CREATE INDEX idx_depreciation_line_asset ON assets.depreciation_line (asset_id);
