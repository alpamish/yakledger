-- One approved budget version per project and accounting period.
-- Refuse migration if legacy rows already violate the invariant; resolve those
-- explicitly rather than silently superseding financial approvals.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM projects.project_budget
        WHERE status = 'APPROVED'
        GROUP BY company_id, project_id, period_start, period_end
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'duplicate approved project budgets exist; resolve them before applying migration 0031';
    END IF;
END
$$;

CREATE UNIQUE INDEX uq_project_budget_one_approved_period
    ON projects.project_budget (company_id, project_id, period_start, period_end)
    WHERE status = 'APPROVED';
