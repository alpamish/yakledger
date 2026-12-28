-- Install the posting guard defined in 0084. Keeping this as a separate
-- migration preserves the checksum of 0084 for databases that already applied
-- the serialized line-mutation function update.
DROP TRIGGER IF EXISTS trg_journal_entry_posting_balance ON accounting.journal_entry;

CREATE TRIGGER trg_journal_entry_posting_balance
BEFORE INSERT OR UPDATE OF status ON accounting.journal_entry
FOR EACH ROW EXECUTE FUNCTION accounting.validate_journal_entry_posting();
