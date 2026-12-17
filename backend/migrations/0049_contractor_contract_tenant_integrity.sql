-- Enforce tenant ownership for contractor, contract, variation, compliance,
-- and contractor-advance references. Existing mismatches abort deployment.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM contractors.contract c
        LEFT JOIN contractors.contractor ct ON ct.id = c.contractor_id
        LEFT JOIN projects.project p ON p.id = c.project_id
        WHERE ct.id IS NULL OR ct.company_id <> c.company_id
           OR p.id IS NULL OR p.company_id <> c.company_id
    ) THEN
        RAISE EXCEPTION
            '0049 preflight failed: contracts reference missing or cross-company contractor/project';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM contractors.contract_variation v
        LEFT JOIN contractors.contract c ON c.id = v.contract_id
        WHERE c.id IS NULL OR c.company_id <> v.company_id
    ) THEN
        RAISE EXCEPTION
            '0049 preflight failed: contract variations reference missing or cross-company contracts';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM contractors.compliance_document d
        LEFT JOIN contractors.contractor c ON c.id = d.contractor_id
        WHERE c.id IS NULL OR c.company_id <> d.company_id
    ) THEN
        RAISE EXCEPTION
            '0049 preflight failed: compliance documents reference missing or cross-company contractors';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM contractors.contractor_advance a
        LEFT JOIN contractors.contractor c ON c.id = a.contractor_id
        LEFT JOIN contractors.contract ct ON ct.id = a.contract_id
        LEFT JOIN projects.project p ON p.id = a.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = a.cost_center_id
        LEFT JOIN accounting.account gl ON gl.id = a.cash_account_id
        LEFT JOIN wallets.wallet w ON w.id = a.wallet_id
        LEFT JOIN accounting.journal_entry je ON je.id = a.journal_id
        WHERE c.id IS NULL OR c.company_id <> a.company_id
           OR (a.contract_id IS NOT NULL AND (ct.id IS NULL OR ct.company_id <> a.company_id))
           OR p.id IS NULL OR p.company_id <> a.company_id
           OR (a.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> a.company_id))
           OR gl.id IS NULL OR gl.company_id <> a.company_id
           OR (a.wallet_id IS NOT NULL AND (w.id IS NULL OR w.company_id <> a.company_id))
           OR (a.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> a.company_id))
    ) THEN
        RAISE EXCEPTION
            '0049 preflight failed: contractor advances reference missing or cross-company business/accounting records';
    END IF;
END;
$$;

ALTER TABLE contractors.contractor
    ADD CONSTRAINT contractor_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE contractors.contract
    ADD CONSTRAINT contract_company_id_id_key UNIQUE (company_id, id),
    ADD CONSTRAINT contract_company_contractor_fkey
        FOREIGN KEY (company_id, contractor_id)
        REFERENCES contractors.contractor (company_id, id),
    ADD CONSTRAINT contract_company_project_fkey
        FOREIGN KEY (company_id, project_id)
        REFERENCES projects.project (company_id, id);

ALTER TABLE contractors.contract_variation
    ADD CONSTRAINT contract_variation_company_contract_fkey
        FOREIGN KEY (company_id, contract_id)
        REFERENCES contractors.contract (company_id, id);

ALTER TABLE contractors.compliance_document
    ADD CONSTRAINT compliance_document_company_contractor_fkey
        FOREIGN KEY (company_id, contractor_id)
        REFERENCES contractors.contractor (company_id, id);

ALTER TABLE contractors.contractor_advance
    ADD CONSTRAINT contractor_advance_company_id_id_key UNIQUE (company_id, id),
    ADD CONSTRAINT contractor_advance_company_contractor_fkey
        FOREIGN KEY (company_id, contractor_id)
        REFERENCES contractors.contractor (company_id, id),
    ADD CONSTRAINT contractor_advance_company_contract_fkey
        FOREIGN KEY (company_id, contract_id)
        REFERENCES contractors.contract (company_id, id),
    ADD CONSTRAINT contractor_advance_company_project_fkey
        FOREIGN KEY (company_id, project_id)
        REFERENCES projects.project (company_id, id),
    ADD CONSTRAINT contractor_advance_company_cost_center_fkey
        FOREIGN KEY (company_id, cost_center_id)
        REFERENCES projects.cost_center (company_id, id),
    ADD CONSTRAINT contractor_advance_company_cash_account_fkey
        FOREIGN KEY (company_id, cash_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT contractor_advance_company_wallet_fkey
        FOREIGN KEY (company_id, wallet_id)
        REFERENCES wallets.wallet (company_id, id),
    ADD CONSTRAINT contractor_advance_company_journal_fkey
        FOREIGN KEY (company_id, journal_id)
        REFERENCES accounting.journal_entry (company_id, id);

CREATE INDEX idx_contract_company_contractor_fk
    ON contractors.contract (company_id, contractor_id);
CREATE INDEX idx_contract_company_project_fk
    ON contractors.contract (company_id, project_id);
CREATE INDEX idx_contract_variation_company_contract_fk
    ON contractors.contract_variation (company_id, contract_id);
CREATE INDEX idx_compliance_company_contractor_fk
    ON contractors.compliance_document (company_id, contractor_id);
CREATE INDEX idx_contractor_advance_company_contractor_fk
    ON contractors.contractor_advance (company_id, contractor_id);
CREATE INDEX idx_contractor_advance_company_contract_fk
    ON contractors.contractor_advance (company_id, contract_id);
CREATE INDEX idx_contractor_advance_company_project_fk
    ON contractors.contractor_advance (company_id, project_id);
CREATE INDEX idx_contractor_advance_company_cost_center_fk
    ON contractors.contractor_advance (company_id, cost_center_id);
CREATE INDEX idx_contractor_advance_company_cash_account_fk
    ON contractors.contractor_advance (company_id, cash_account_id);
CREATE INDEX idx_contractor_advance_company_wallet_fk
    ON contractors.contractor_advance (company_id, wallet_id);
CREATE INDEX idx_contractor_advance_company_journal_fk
    ON contractors.contractor_advance (company_id, journal_id);
