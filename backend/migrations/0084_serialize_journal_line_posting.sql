-- Reassert the serialized line-mutation guard for databases that applied the
-- earlier posting-protection migration before its concurrency hardening.
CREATE OR REPLACE FUNCTION accounting.guard_journal_line()
RETURNS trigger AS $$
DECLARE
    old_status TEXT;
    new_status TEXT;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        -- Lock both parent journals in deterministic UUID order to avoid
        -- deadlocks when a DRAFT line is moved between two journals.
        PERFORM 1
        FROM accounting.journal_entry
        WHERE id IN (OLD.journal_id, NEW.journal_id)
        ORDER BY id
        FOR UPDATE;

        SELECT status INTO old_status
        FROM accounting.journal_entry
        WHERE id = OLD.journal_id;
        SELECT status INTO new_status
        FROM accounting.journal_entry
        WHERE id = NEW.journal_id;

        IF old_status IN ('POSTED', 'REVERSED') OR new_status IN ('POSTED', 'REVERSED') THEN
            RAISE EXCEPTION 'journal lines of posted or reversed journals are immutable'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT status INTO old_status
        FROM accounting.journal_entry
        WHERE id = OLD.journal_id
        FOR UPDATE;

        IF old_status IN ('POSTED', 'REVERSED') THEN
            RAISE EXCEPTION 'journal lines of a % journal are immutable', old_status
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    ELSE
        SELECT status INTO new_status
        FROM accounting.journal_entry
        WHERE id = NEW.journal_id
        FOR UPDATE;

        IF new_status IN ('POSTED', 'REVERSED') THEN
            RAISE EXCEPTION 'journal lines of a % journal are immutable', new_status
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Keep INSERT and UPDATE paths distinct: OLD is not assigned on INSERT.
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

DROP TRIGGER IF EXISTS trg_journal_entry_posting_balance ON accounting.journal_entry;

CREATE TRIGGER trg_journal_entry_posting_balance
BEFORE INSERT OR UPDATE OF status ON accounting.journal_entry
FOR EACH ROW EXECUTE FUNCTION accounting.validate_journal_entry_posting();
