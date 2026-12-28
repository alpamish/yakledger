-- Posted and reversed journals are immutable. The original line trigger
-- protected updates/deletes but omitted inserts, allowing lines to be appended
-- after posting. Posting itself must also verify that immutable lines reconcile
-- to the journal header before the status transition is committed.
CREATE OR REPLACE FUNCTION accounting.guard_journal_line()
RETURNS trigger AS $$
DECLARE
    journal_status TEXT;
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        SELECT status INTO journal_status
        FROM accounting.journal_entry
        WHERE id = OLD.journal_id;

        IF journal_status IN ('POSTED', 'REVERSED') THEN
            RAISE EXCEPTION 'journal lines of a % journal are immutable', journal_status
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        SELECT status INTO journal_status
        FROM accounting.journal_entry
        WHERE id = NEW.journal_id;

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

DROP TRIGGER IF EXISTS trg_journal_line_immutable ON accounting.journal_line;

CREATE TRIGGER trg_journal_line_immutable
BEFORE INSERT OR UPDATE OR DELETE ON accounting.journal_line
FOR EACH ROW EXECUTE FUNCTION accounting.guard_journal_line();

CREATE OR REPLACE FUNCTION accounting.validate_journal_entry_posting()
RETURNS trigger AS $$
DECLARE
    line_count BIGINT;
    line_debit BIGINT;
    line_credit BIGINT;
BEGIN
    IF NEW.status = 'POSTED'
       AND (TG_OP = 'INSERT' OR OLD.status <> 'POSTED') THEN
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

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_entry_posting_balance ON accounting.journal_entry;

CREATE TRIGGER trg_journal_entry_posting_balance
BEFORE INSERT OR UPDATE OF status ON accounting.journal_entry
FOR EACH ROW EXECUTE FUNCTION accounting.validate_journal_entry_posting();
