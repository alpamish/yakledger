-- YakhshiLedger 2.0 — Phase 2: Projects, cost centers, budgets.
-- Company and project are the two mandatory financial dimensions.

CREATE SCHEMA IF NOT EXISTS projects;

-- ── Cost centers ────────────────────────────────────────────────────────
CREATE TABLE projects.cost_center (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id  UUID NOT NULL REFERENCES core.company(id),
    parent_id   UUID REFERENCES projects.cost_center(id),
    code        TEXT NOT NULL,
    name        TEXT NOT NULL,
    is_group    BOOLEAN NOT NULL DEFAULT false,
    status      TEXT NOT NULL DEFAULT 'ACTIVE'
                CHECK (status IN ('ACTIVE','INACTIVE','ARCHIVED')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    version     INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code)
);
CREATE INDEX idx_cost_center_parent ON projects.cost_center (company_id, parent_id);

-- ── Projects ────────────────────────────────────────────────────────────
CREATE TABLE projects.project (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id              UUID NOT NULL REFERENCES core.company(id),
    code                    TEXT NOT NULL,
    name                    TEXT NOT NULL,
    client_id               UUID,
    status                  TEXT NOT NULL DEFAULT 'PLANNED'
                            CHECK (status IN ('PLANNED','ACTIVE','SUSPENDED','COMPLETED','CLOSED','CANCELLED')),
    start_date              DATE,
    end_date                DATE,
    manager_id              UUID REFERENCES core.app_user(id),
    contract_value_minor    BIGINT NOT NULL DEFAULT 0 CHECK (contract_value_minor >= 0),
    currency                CHAR(3) NOT NULL,
    default_cost_center_id  UUID REFERENCES projects.cost_center(id),
    description             TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    version                 INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code),
    CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE INDEX idx_project_status ON projects.project (company_id, status);
CREATE INDEX idx_project_manager ON projects.project (manager_id);

CREATE TABLE projects.project_member (
    project_id  UUID NOT NULL REFERENCES projects.project(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('MANAGER','ENGINEER','FINANCE','VIEWER')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, user_id)
);

-- ── Budgets ─────────────────────────────────────────────────────────────
CREATE TABLE projects.project_budget (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    project_id      UUID NOT NULL REFERENCES projects.project(id),
    version_no      INTEGER NOT NULL,
    status          TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','APPROVED','CLOSED','SUPERSEDED')),
    period_start    DATE NOT NULL,
    period_end      DATE NOT NULL,
    approved_by     UUID REFERENCES core.app_user(id),
    approved_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, version_no),
    CHECK (period_end >= period_start)
);
CREATE INDEX idx_budget_project ON projects.project_budget (project_id, status);

CREATE TABLE projects.budget_line (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    budget_id           UUID NOT NULL REFERENCES projects.project_budget(id) ON DELETE CASCADE,
    account_id          UUID NOT NULL,
    cost_center_id      UUID REFERENCES projects.cost_center(id),
    amount_minor        BIGINT NOT NULL CHECK (amount_minor >= 0),
    control_action      TEXT NOT NULL DEFAULT 'WARN'
                        CHECK (control_action IN ('STOP','WARN','IGNORE')),
    UNIQUE (budget_id, account_id, cost_center_id)
);
