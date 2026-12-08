-- Keep approved project budgets and their lines immutable at the database boundary.
-- Status transitions remain explicit: DRAFT -> APPROVED and APPROVED -> SUPERSEDED/CLOSED.
CREATE OR REPLACE FUNCTION projects.guard_project_budget_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.company_id IS DISTINCT FROM OLD.company_id
       OR NEW.project_id IS DISTINCT FROM OLD.project_id
       OR NEW.version_no IS DISTINCT FROM OLD.version_no
       OR NEW.period_start IS DISTINCT FROM OLD.period_start
       OR NEW.period_end IS DISTINCT FROM OLD.period_end
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'project budget identity, version, and accounting period are immutable'
            USING ERRCODE = 'check_violation';
    END IF;

    IF OLD.status <> NEW.status
       AND NOT (
           (OLD.status = 'DRAFT' AND NEW.status = 'APPROVED')
           OR (OLD.status = 'APPROVED' AND NEW.status IN ('SUPERSEDED', 'CLOSED'))
       ) THEN
        RAISE EXCEPTION 'invalid project budget status transition: % -> %', OLD.status, NEW.status
            USING ERRCODE = 'check_violation';
    END IF;

    IF OLD.status <> 'DRAFT'
       AND (NEW.approved_by IS DISTINCT FROM OLD.approved_by
            OR NEW.approved_at IS DISTINCT FROM OLD.approved_at) THEN
        RAISE EXCEPTION 'approved budget metadata is immutable'
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_project_budget_immutable
BEFORE UPDATE ON projects.project_budget
FOR EACH ROW
EXECUTE FUNCTION projects.guard_project_budget_update();

CREATE OR REPLACE FUNCTION projects.guard_budget_line_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_budget_id UUID;
    v_status TEXT;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        SELECT status INTO v_status
        FROM projects.project_budget
        WHERE id = OLD.budget_id
        FOR UPDATE;

        -- Permit cascading cleanup after the parent budget row has been removed.
        IF NOT FOUND AND TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        IF NOT FOUND OR v_status <> 'DRAFT' THEN
            RAISE EXCEPTION 'budget lines can only be changed while the budget is DRAFT'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    IF TG_OP <> 'DELETE' THEN
        SELECT status INTO v_status
        FROM projects.project_budget
        WHERE id = NEW.budget_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'budget line parent budget does not exist'
                USING ERRCODE = 'foreign_key_violation';
        END IF;
        IF v_status <> 'DRAFT' THEN
            RAISE EXCEPTION 'budget lines can only be changed while the budget is DRAFT'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_budget_line_draft_only
BEFORE INSERT OR UPDATE OR DELETE ON projects.budget_line
FOR EACH ROW
EXECUTE FUNCTION projects.guard_budget_line_mutation();
