-- Enforce tenant ownership for every accounting journal-line dimension.
-- Abort rather than silently repairing any historical cross-company reference.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        LEFT JOIN accounting.account a ON a.id = jl.account_id
        LEFT JOIN projects.project p ON p.id = jl.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = jl.cost_center_id
        WHERE a.id IS NULL OR a.company_id <> je.company_id
           OR (jl.project_id IS NOT NULL AND (p.id IS NULL OR p.company_id <> je.company_id))
           OR (jl.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> je.company_id))
    ) THEN
        RAISE EXCEPTION
            '0044 preflight failed: journal lines contain missing or cross-company account/project/cost-center references';
    END IF;
END;
$$;

ALTER TABLE projects.project
    ADD CONSTRAINT project_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE projects.cost_center
    ADD CONSTRAINT cost_center_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE accounting.journal_line
    ADD COLUMN company_id UUID;

UPDATE accounting.journal_line jl
SET company_id = je.company_id
FROM accounting.journal_entry je
WHERE je.id = jl.journal_id;

ALTER TABLE accounting.journal_line
    ALTER COLUMN company_id SET NOT NULL;

ALTER TABLE accounting.journal_line
    ADD CONSTRAINT journal_line_company_journal_fkey
        FOREIGN KEY (company_id, journal_id)
        REFERENCES accounting.journal_entry (company_id, id),
    ADD CONSTRAINT journal_line_company_account_fkey
        FOREIGN KEY (company_id, account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT journal_line_company_project_fkey
        FOREIGN KEY (company_id, project_id)
        REFERENCES projects.project (company_id, id),
    ADD CONSTRAINT journal_line_company_cost_center_fkey
        FOREIGN KEY (company_id, cost_center_id)
        REFERENCES projects.cost_center (company_id, id);

CREATE INDEX idx_journal_line_company_account
    ON accounting.journal_line (company_id, account_id, journal_id);
CREATE INDEX idx_journal_line_company_project
    ON accounting.journal_line (company_id, project_id, journal_id);
CREATE INDEX idx_journal_line_company_cost_center
    ON accounting.journal_line (company_id, cost_center_id, journal_id);
