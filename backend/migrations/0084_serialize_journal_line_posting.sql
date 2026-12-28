-- Serialize journal-line mutations with the journal's DRAFT -> POSTED transition.
-- The posting trigger validates line totals while holding the journal row lock.
-- Every line INSERT/UPDATE/DELETE must take that same lock before checking status,
-- so a concurrent late insert cannot slip between validation and commit.
CREATE OR REPLACE FUNCTION accounting.guard_journal_line()
RETURNS trigger AS $$
DECLARE
    journal_status TEXT;
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        SELECT status INTO journal_status
        FROM accounting.journal_entry
        WHERE id = OLD.journal_id
        FOR UPDATE;

        IF journal_status IN ('POSTED', 'REVERSED') THEN
            RAISE EXCEPTION 'journal lines of a % journal are immutable', journal_status
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        SELECT status INTO journal_status
        FROM accounting.journal_entry
        WHERE id = NEW.journal_id
        FOR UPDATE;

        IF journal_status IN ('POSTED', 'REVERSED') THEN
            RAISE EXCEPTION 'journal lines of a % journal are immutable', journal_status
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Avoid referencing OLD on INSERT; the row is unassigned for that operation.
CREATE OR REPLACE FUNCTION accounting.validate_journal_entry_posting()
RETURNS trigger AS $$
DECLARE
    line_count BIGINT;
    line_debit BIGINT;
    line_credit BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status = 'POSTED' THEN
            SELECT
                COUNT(*)::bigint,
                COALESCE(SUM(debit_minor), 0)::bigint,
                COALESCE(SUM(credit_minor), 0)::bigint
            INTO line_count, line_debit, line_credit
            FROM accounting.journal_line
            WHERE company_id = NEW.company_id
              AND journal_id = NEW.id;

            IF line_count < 2
               OR NEW.total_debit_minor <> NEW.total_credit_minor
               OR line_debit <> NEW.total_debit_minor
               OR line_credit <> NEW.total_credit_minor THEN
                RAISE EXCEPTION
                    'journal cannot be posted: journal lines do not reconcile with header totals'
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;
    ELSIF TG_OP = 'UPDATE' THEN
        IF NEW.status = 'POSTED' AND OLD.status IS DISTINCT FROM 'POSTED' THEN
            SELECT
                COUNT(*)::bigint,
                COALESCE(SUM(debit_minor), 0)::bigint,
                COALESCE(SUM(credit_minor), 0)::bigint
            INTO line_count, line_debit, line_credit
            FROM accounting.journal_line
            WHERE company_id = NEW.company_id
              AND journal_id = NEW.id;

            IF line_count < 2
               OR NEW.total_debit_minor <> NEW.total_credit_minor
               OR line_debit <> NEW.total_debit_minor
               OR line_credit <> NEW.total_credit_minor THEN
                RAISE EXCEPTION
                    'journal cannot be posted: journal lines do not reconcile with header totals'
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
