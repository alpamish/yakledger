-- Posted and reversed journals are immutable. The original trigger protected
-- updates and deletes but omitted INSERT, allowing lines to be appended after
-- posting and creating header/line total mismatches.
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
