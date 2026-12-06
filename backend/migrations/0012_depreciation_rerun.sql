-- YakhshiLedger 2.0 — Phase 5: allow a corrected depreciation run for a
-- period after the previous run was reversed.
--
-- A period may have at most one POSTED depreciation run. Reversed runs remain
-- as history and no longer block a replacement run.

DROP INDEX IF EXISTS assets.idx_depreciation_run_unique_period;

CREATE UNIQUE INDEX idx_depreciation_run_posted_period
    ON assets.depreciation_run (company_id, period_end)
    WHERE status = 'POSTED';
