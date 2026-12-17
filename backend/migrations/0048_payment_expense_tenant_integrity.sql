-- Enforce tenant ownership for payment and expense accounting/dimension references.
-- Abort on existing mismatches; no financial or operational rows are rewritten.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM payments.bank_account ba
        LEFT JOIN accounting.account a ON a.id = ba.account_id
        WHERE a.id IS NULL OR a.company_id <> ba.company_id
    ) THEN
        RAISE EXCEPTION
            '0048 preflight failed: bank accounts reference missing or cross-company GL accounts';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM payments.payment p
        LEFT JOIN accounting.account a ON a.id = p.cash_account_id
        LEFT JOIN accounting.journal_entry je ON je.id = p.journal_id
        LEFT JOIN wallets.wallet w ON w.id = p.wallet_id
        WHERE a.id IS NULL OR a.company_id <> p.company_id
           OR (p.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> p.company_id))
           OR (p.wallet_id IS NOT NULL AND (w.id IS NULL OR w.company_id <> p.company_id))
    ) THEN
        RAISE EXCEPTION
            '0048 preflight failed: payments reference missing or cross-company account, journal, or wallet';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM expenses.expense e
        LEFT JOIN accounting.account a ON a.id = e.expense_account_id
        LEFT JOIN accounting.journal_entry je ON je.id = e.journal_id
        LEFT JOIN projects.project p ON p.id = e.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = e.cost_center_id
        WHERE a.id IS NULL OR a.company_id <> e.company_id
           OR (e.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> e.company_id))
           OR (e.project_id IS NOT NULL AND (p.id IS NULL OR p.company_id <> e.company_id))
           OR (e.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> e.company_id))
    ) THEN
        RAISE EXCEPTION
            '0048 preflight failed: expenses reference missing or cross-company accounting/project dimensions';
    END IF;
END;
$$;

ALTER TABLE payments.bank_account
    ADD CONSTRAINT bank_account_company_id_id_key UNIQUE (company_id, id),
    ADD CONSTRAINT bank_account_company_account_fkey
        FOREIGN KEY (company_id, account_id)
        REFERENCES accounting.account (company_id, id);

ALTER TABLE payments.payment
    ADD CONSTRAINT payment_company_id_id_key UNIQUE (company_id, id),
    ADD CONSTRAINT payment_company_cash_account_fkey
        FOREIGN KEY (company_id, cash_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT payment_company_journal_fkey
        FOREIGN KEY (company_id, journal_id)
        REFERENCES accounting.journal_entry (company_id, id),
    ADD CONSTRAINT payment_company_wallet_fkey
        FOREIGN KEY (company_id, wallet_id)
        REFERENCES wallets.wallet (company_id, id);

ALTER TABLE expenses.expense
    ADD CONSTRAINT expense_company_id_id_key UNIQUE (company_id, id),
    ADD CONSTRAINT expense_company_account_fkey
        FOREIGN KEY (company_id, expense_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT expense_company_journal_fkey
        FOREIGN KEY (company_id, journal_id)
        REFERENCES accounting.journal_entry (company_id, id),
    ADD CONSTRAINT expense_company_project_fkey
        FOREIGN KEY (company_id, project_id)
        REFERENCES projects.project (company_id, id),
    ADD CONSTRAINT expense_company_cost_center_fkey
        FOREIGN KEY (company_id, cost_center_id)
        REFERENCES projects.cost_center (company_id, id);

CREATE INDEX idx_payment_company_cash_account
    ON payments.payment (company_id, cash_account_id);
CREATE INDEX idx_payment_company_journal
    ON payments.payment (company_id, journal_id);
CREATE INDEX idx_payment_company_wallet
    ON payments.payment (company_id, wallet_id);
CREATE INDEX idx_expense_company_account
    ON expenses.expense (company_id, expense_account_id);
CREATE INDEX idx_expense_company_journal
    ON expenses.expense (company_id, journal_id);
CREATE INDEX idx_expense_company_project
    ON expenses.expense (company_id, project_id);
CREATE INDEX idx_expense_company_cost_center
    ON expenses.expense (company_id, cost_center_id);
