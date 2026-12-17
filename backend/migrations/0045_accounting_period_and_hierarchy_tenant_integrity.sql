-- Enforce tenant ownership for fiscal-year, period, journal and account hierarchy links.
-- Existing mismatches abort the migration; no historical financial data is rewritten.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM accounting.accounting_period ap
        JOIN accounting.fiscal_year fy ON fy.id = ap.fiscal_year_id
        WHERE ap.company_id <> fy.company_id
    ) THEN
        RAISE EXCEPTION
            '0045 preflight failed: accounting periods reference another company fiscal year';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM accounting.journal_entry je
        JOIN accounting.accounting_period ap ON ap.id = je.period_id
        WHERE je.company_id <> ap.company_id
    ) THEN
        RAISE EXCEPTION
            '0045 preflight failed: journals reference another company accounting period';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM accounting.journal_entry je
        JOIN accounting.journal_entry reversal ON reversal.id = je.reversal_of_id
        WHERE je.company_id <> reversal.company_id
    ) THEN
        RAISE EXCEPTION
            '0045 preflight failed: journal reversals reference another company journal';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM accounting.account child
        JOIN accounting.account parent ON parent.id = child.parent_id
        WHERE child.company_id <> parent.company_id
    ) THEN
        RAISE EXCEPTION
            '0045 preflight failed: account hierarchy contains cross-company parent references';
    END IF;
END;
$$;

ALTER TABLE accounting.fiscal_year
    ADD CONSTRAINT fiscal_year_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE accounting.accounting_period
    ADD CONSTRAINT accounting_period_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE accounting.accounting_period
    ADD CONSTRAINT accounting_period_company_fiscal_year_fkey
        FOREIGN KEY (company_id, fiscal_year_id)
        REFERENCES accounting.fiscal_year (company_id, id);

ALTER TABLE accounting.journal_entry
    ADD CONSTRAINT journal_entry_company_period_fkey
        FOREIGN KEY (company_id, period_id)
        REFERENCES accounting.accounting_period (company_id, id),
    ADD CONSTRAINT journal_entry_company_reversal_fkey
        FOREIGN KEY (company_id, reversal_of_id)
        REFERENCES accounting.journal_entry (company_id, id);

ALTER TABLE accounting.account
    ADD CONSTRAINT account_company_parent_fkey
        FOREIGN KEY (company_id, parent_id)
        REFERENCES accounting.account (company_id, id);

CREATE INDEX idx_accounting_period_company_fiscal_year
    ON accounting.accounting_period (company_id, fiscal_year_id);
CREATE INDEX idx_journal_entry_company_period
    ON accounting.journal_entry (company_id, period_id);
CREATE INDEX idx_journal_entry_company_reversal
    ON accounting.journal_entry (company_id, reversal_of_id);
CREATE INDEX idx_account_company_parent
    ON accounting.account (company_id, parent_id);
