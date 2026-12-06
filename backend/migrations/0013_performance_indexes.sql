-- YakhshiLedger 2.0 — Phase 6: performance tuning indexes.
--
-- Added indexes for the hot financial-reporting / dashboard paths. These
-- queries join journal_line -> journal_entry and filter by company, status
-- and posting date; the supporting indexes below let the planner use index
-- scans instead of sequential scans on the growing journal tables.
-- Each index is created IF NOT EXISTS so the migration is idempotent.

-- journal_line -> journal_entry join used by trial balance, income statement,
-- balance sheet, general ledger and dashboard KPIs. No journal_id-leading
-- index existed previously.
CREATE INDEX IF NOT EXISTS idx_journal_line_journal
    ON accounting.journal_line (journal_id);

-- Report/KPI date-range filter on posted entries. The existing
-- idx_journal_company_date covers (company_id, posting_date, journal_type)
-- but not status, which every financial query restricts to 'POSTED'.
CREATE INDEX IF NOT EXISTS idx_journal_entry_company_status_date
    ON accounting.journal_entry (company_id, status, posting_date);

-- Cover the dashboard KPI balance figures: assets/liabilities/equity/cash as
-- of a date filter on account root_type within a company.
CREATE INDEX IF NOT EXISTS idx_account_company_root_type
    ON accounting.account (company_id, root_type);

-- Outbox consumer: claim the oldest pending events across companies.
-- idx_outbox_pending (occurred_at) WHERE processed_at IS NULL already exists;
-- this composite supports per-company pending enumeration.
CREATE INDEX IF NOT EXISTS idx_outbox_company_pending
    ON core.outbox_event (company_id, occurred_at)
    WHERE processed_at IS NULL;

-- Session refresh validation looks up a session by its token hash (unique)
-- and checks expiry; keep the lookup and expiry checks indexed.
CREATE INDEX IF NOT EXISTS idx_session_token_expires
    ON core.session (token_hash, expires_at);

-- ANALYZE so the planner picks up the new indexes immediately.
ANALYZE accounting.journal_line;
ANALYZE accounting.journal_entry;
ANALYZE accounting.account;
ANALYZE core.outbox_event;
ANALYZE core.session;
