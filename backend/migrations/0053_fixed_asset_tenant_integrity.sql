-- Enforce tenant ownership across fixed assets and depreciation history.
-- Preflight aborts on inconsistent legacy references. Financial values, depreciation
-- balances, acquisition/disposal journals, and historical posting data are untouched.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM assets.fixed_asset a
        LEFT JOIN assets.asset_category c ON c.id = a.category_id
        LEFT JOIN projects.project p ON p.id = a.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = a.cost_center_id
        LEFT JOIN accounting.account cash ON cash.id = a.cash_account_id
        LEFT JOIN procurement.supplier s ON s.id = a.supplier_id
        LEFT JOIN accounting.journal_entry acquisition ON acquisition.id = a.acquisition_journal_id
        LEFT JOIN accounting.journal_entry disposal ON disposal.id = a.disposal_journal_id
        LEFT JOIN core.app_user creator ON creator.id = a.created_by
        WHERE c.id IS NULL OR c.company_id <> a.company_id
           OR (a.project_id IS NOT NULL AND (p.id IS NULL OR p.company_id <> a.company_id))
           OR (a.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> a.company_id))
           OR (a.cash_account_id IS NOT NULL AND (cash.id IS NULL OR cash.company_id <> a.company_id))
           OR (a.supplier_id IS NOT NULL AND (s.id IS NULL OR s.company_id <> a.company_id))
           OR (a.acquisition_journal_id IS NOT NULL AND (acquisition.id IS NULL OR acquisition.company_id <> a.company_id))
           OR (a.disposal_journal_id IS NOT NULL AND (disposal.id IS NULL OR disposal.company_id <> a.company_id))
           OR (a.created_by IS NOT NULL AND (creator.id IS NULL OR creator.company_id <> a.company_id))
    ) THEN
        RAISE EXCEPTION '0053 preflight failed: fixed assets reference missing or cross-company category, dimensions, funding, journal, or creator';
    END IF;

    IF EXISTS (
        SELECT 1 FROM assets.depreciation_run r
        LEFT JOIN accounting.journal_entry je ON je.id = r.journal_id
        LEFT JOIN core.app_user creator ON creator.id = r.created_by
        WHERE (r.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> r.company_id))
           OR (r.created_by IS NOT NULL AND (creator.id IS NULL OR creator.company_id <> r.company_id))
    ) THEN
        RAISE EXCEPTION '0053 preflight failed: depreciation runs reference missing or cross-company journal or creator';
    END IF;

    IF EXISTS (
        SELECT 1 FROM assets.depreciation_line l
        LEFT JOIN assets.depreciation_run r ON r.id = l.run_id
        LEFT JOIN assets.fixed_asset a ON a.id = l.asset_id
        WHERE r.id IS NULL OR r.company_id <> l.company_id
           OR a.id IS NULL OR a.company_id <> l.company_id
    ) THEN
        RAISE EXCEPTION '0053 preflight failed: depreciation lines reference missing or cross-company run or asset';
    END IF;
END;
$$;

-- Composite parent keys used by tenant-aware foreign keys.
CREATE UNIQUE INDEX uq_asset_category_company_id ON assets.asset_category(company_id, id);
CREATE UNIQUE INDEX uq_fixed_asset_company_id ON assets.fixed_asset(company_id, id);
CREATE UNIQUE INDEX uq_depreciation_run_company_id ON assets.depreciation_run(company_id, id);
CREATE UNIQUE INDEX uq_core_app_user_company_id ON core.app_user(company_id, id);

ALTER TABLE assets.fixed_asset
    ADD CONSTRAINT fk_fixed_asset_category_tenant
        FOREIGN KEY (company_id, category_id) REFERENCES assets.asset_category(company_id, id),
    ADD CONSTRAINT fk_fixed_asset_project_tenant
        FOREIGN KEY (company_id, project_id) REFERENCES projects.project(company_id, id),
    ADD CONSTRAINT fk_fixed_asset_cost_center_tenant
        FOREIGN KEY (company_id, cost_center_id) REFERENCES projects.cost_center(company_id, id),
    ADD CONSTRAINT fk_fixed_asset_cash_account_tenant
        FOREIGN KEY (company_id, cash_account_id) REFERENCES accounting.account(company_id, id),
    ADD CONSTRAINT fk_fixed_asset_supplier_tenant
        FOREIGN KEY (company_id, supplier_id) REFERENCES procurement.supplier(company_id, id),
    ADD CONSTRAINT fk_fixed_asset_acquisition_journal_tenant
        FOREIGN KEY (company_id, acquisition_journal_id) REFERENCES accounting.journal_entry(company_id, id),
    ADD CONSTRAINT fk_fixed_asset_disposal_journal_tenant
        FOREIGN KEY (company_id, disposal_journal_id) REFERENCES accounting.journal_entry(company_id, id),
    ADD CONSTRAINT fk_fixed_asset_creator_tenant
        FOREIGN KEY (company_id, created_by) REFERENCES core.app_user(company_id, id);

ALTER TABLE assets.depreciation_run
    ADD CONSTRAINT fk_depreciation_run_journal_tenant
        FOREIGN KEY (company_id, journal_id) REFERENCES accounting.journal_entry(company_id, id),
    ADD CONSTRAINT fk_depreciation_run_creator_tenant
        FOREIGN KEY (company_id, created_by) REFERENCES core.app_user(company_id, id);

ALTER TABLE assets.depreciation_line
    ADD CONSTRAINT fk_depreciation_line_run_tenant
        FOREIGN KEY (company_id, run_id) REFERENCES assets.depreciation_run(company_id, id) ON DELETE CASCADE,
    ADD CONSTRAINT fk_depreciation_line_asset_tenant
        FOREIGN KEY (company_id, asset_id) REFERENCES assets.fixed_asset(company_id, id);

CREATE INDEX idx_fixed_asset_company_category_fk ON assets.fixed_asset(company_id, category_id);
CREATE INDEX idx_fixed_asset_company_project_fk ON assets.fixed_asset(company_id, project_id);
CREATE INDEX idx_fixed_asset_company_cost_center_fk ON assets.fixed_asset(company_id, cost_center_id);
CREATE INDEX idx_fixed_asset_company_cash_account_fk ON assets.fixed_asset(company_id, cash_account_id);
CREATE INDEX idx_fixed_asset_company_supplier_fk ON assets.fixed_asset(company_id, supplier_id);
CREATE INDEX idx_fixed_asset_company_acquisition_journal_fk ON assets.fixed_asset(company_id, acquisition_journal_id);
CREATE INDEX idx_fixed_asset_company_disposal_journal_fk ON assets.fixed_asset(company_id, disposal_journal_id);
CREATE INDEX idx_fixed_asset_company_creator_fk ON assets.fixed_asset(company_id, created_by);
CREATE INDEX idx_depreciation_run_company_journal_fk ON assets.depreciation_run(company_id, journal_id);
CREATE INDEX idx_depreciation_run_company_creator_fk ON assets.depreciation_run(company_id, created_by);
CREATE INDEX idx_depreciation_line_company_run_fk ON assets.depreciation_line(company_id, run_id);
CREATE INDEX idx_depreciation_line_company_asset_fk ON assets.depreciation_line(company_id, asset_id);
