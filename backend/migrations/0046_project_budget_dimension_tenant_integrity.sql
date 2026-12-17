-- Enforce tenant ownership across cost-center, project, and budget relationships.
-- Existing cross-company or orphaned references abort rather than being silently repaired.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM projects.cost_center child
        JOIN projects.cost_center parent ON parent.id = child.parent_id
        WHERE child.company_id <> parent.company_id
    ) THEN
        RAISE EXCEPTION '0046 preflight failed: cost-center parent belongs to another company';
    END IF;

    IF EXISTS (
        SELECT 1 FROM projects.project p
        JOIN projects.cost_center cc ON cc.id = p.default_cost_center_id
        WHERE p.company_id <> cc.company_id
    ) THEN
        RAISE EXCEPTION '0046 preflight failed: project default cost center belongs to another company';
    END IF;

    IF EXISTS (
        SELECT 1 FROM projects.project_budget b
        JOIN projects.project p ON p.id = b.project_id
        WHERE b.company_id <> p.company_id
    ) THEN
        RAISE EXCEPTION '0046 preflight failed: project budget references another company project';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM projects.budget_line bl
        LEFT JOIN projects.project_budget b ON b.id = bl.budget_id
        LEFT JOIN accounting.account a ON a.id = bl.account_id
        LEFT JOIN projects.cost_center cc ON cc.id = bl.cost_center_id
        WHERE b.id IS NULL
           OR a.id IS NULL
           OR a.company_id <> b.company_id
           OR (bl.cost_center_id IS NOT NULL AND
               (cc.id IS NULL OR cc.company_id <> b.company_id))
    ) THEN
        RAISE EXCEPTION '0046 preflight failed: budget line has missing or cross-company dimensions';
    END IF;
END;
$$;

ALTER TABLE projects.cost_center
    ADD CONSTRAINT cost_center_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE projects.cost_center
    ADD CONSTRAINT cost_center_company_parent_fkey
    FOREIGN KEY (company_id, parent_id)
    REFERENCES projects.cost_center (company_id, id);

ALTER TABLE projects.project
    ADD CONSTRAINT project_company_default_cost_center_fkey
    FOREIGN KEY (company_id, default_cost_center_id)
    REFERENCES projects.cost_center (company_id, id);

ALTER TABLE projects.project_budget
    ADD CONSTRAINT project_budget_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE projects.project_budget
    ADD CONSTRAINT project_budget_company_project_fkey
    FOREIGN KEY (company_id, project_id)
    REFERENCES projects.project (company_id, id);

-- company_id is deterministic metadata inherited from the owning budget.
-- Temporarily disable only the draft-only line trigger for this one-time backfill;
-- the migration is transactional and restores the trigger before adding constraints.
ALTER TABLE projects.budget_line
    ADD COLUMN company_id UUID;

ALTER TABLE projects.budget_line
    DISABLE TRIGGER trg_budget_line_draft_only;

UPDATE projects.budget_line bl
SET company_id = b.company_id
FROM projects.project_budget b
WHERE b.id = bl.budget_id;

ALTER TABLE projects.budget_line
    ENABLE TRIGGER trg_budget_line_draft_only;

ALTER TABLE projects.budget_line
    ALTER COLUMN company_id SET NOT NULL;

ALTER TABLE projects.budget_line
    ADD CONSTRAINT budget_line_company_budget_fkey
        FOREIGN KEY (company_id, budget_id)
        REFERENCES projects.project_budget (company_id, id),
    ADD CONSTRAINT budget_line_company_account_fkey
        FOREIGN KEY (company_id, account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT budget_line_company_cost_center_fkey
        FOREIGN KEY (company_id, cost_center_id)
        REFERENCES projects.cost_center (company_id, id);

CREATE INDEX idx_cost_center_company_parent_id
    ON projects.cost_center (company_id, parent_id);
CREATE INDEX idx_project_company_default_cost_center
    ON projects.project (company_id, default_cost_center_id);
CREATE INDEX idx_project_budget_company_project
    ON projects.project_budget (company_id, project_id);
CREATE INDEX idx_budget_line_company_budget
    ON projects.budget_line (company_id, budget_id);
CREATE INDEX idx_budget_line_company_account
    ON projects.budget_line (company_id, account_id);
CREATE INDEX idx_budget_line_company_cost_center
    ON projects.budget_line (company_id, cost_center_id);
