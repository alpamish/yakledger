-- Enforce tenant ownership for contractor claims and their dependent records.
-- Child-line ownership is derived from its parent claim; no financial values,
-- claim lifecycle fields, posting timestamps, or journals are modified.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM contractors.claim c
        LEFT JOIN contractors.contract ct ON ct.id = c.contract_id
        LEFT JOIN contractors.contractor co ON co.id = c.contractor_id
        LEFT JOIN projects.project p ON p.id = c.project_id
        LEFT JOIN projects.cost_center cc ON cc.id = c.cost_center_id
        LEFT JOIN accounting.journal_entry je ON je.id = c.journal_id
        WHERE ct.id IS NULL OR ct.company_id <> c.company_id
           OR co.id IS NULL OR co.company_id <> c.company_id
           OR p.id IS NULL OR p.company_id <> c.company_id
           OR (c.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> c.company_id))
           OR (c.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> c.company_id))
    ) THEN
        RAISE EXCEPTION
            '0050 preflight failed: claims reference missing or cross-company contract, contractor, project, cost center, or journal';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM contractors.claim_advance_recovery r
        LEFT JOIN contractors.claim c ON c.id = r.claim_id
        LEFT JOIN contractors.contractor_advance a ON a.id = r.advance_id
        WHERE c.id IS NULL OR c.company_id <> r.company_id
           OR a.id IS NULL OR a.company_id <> r.company_id
    ) THEN
        RAISE EXCEPTION
            '0050 preflight failed: claim advance recoveries reference missing or cross-company claim/advance';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM contractors.retention_release r
        LEFT JOIN contractors.claim c ON c.id = r.claim_id
        LEFT JOIN accounting.journal_entry je ON je.id = r.journal_id
        WHERE c.id IS NULL OR c.company_id <> r.company_id
           OR (r.journal_id IS NOT NULL AND (je.id IS NULL OR je.company_id <> r.company_id))
    ) THEN
        RAISE EXCEPTION
            '0050 preflight failed: retention releases reference missing or cross-company claim/journal';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM contractors.claim_line l
        JOIN contractors.claim c ON c.id = l.claim_id
        LEFT JOIN accounting.account a ON a.id = l.account_id
        LEFT JOIN projects.cost_center cc ON cc.id = l.cost_center_id
        WHERE a.id IS NULL OR a.company_id <> c.company_id
           OR (l.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> c.company_id))
    ) THEN
        RAISE EXCEPTION
            '0050 preflight failed: claim lines reference missing or cross-company account/cost center';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM contractors.claim_deduction d
        JOIN contractors.claim c ON c.id = d.claim_id
        LEFT JOIN accounting.account a ON a.id = d.account_id
        LEFT JOIN projects.cost_center cc ON cc.id = d.cost_center_id
        WHERE a.id IS NULL OR a.company_id <> c.company_id
           OR (d.cost_center_id IS NOT NULL AND (cc.id IS NULL OR cc.company_id <> c.company_id))
    ) THEN
        RAISE EXCEPTION
            '0050 preflight failed: claim deductions reference missing or cross-company account/cost center';
    END IF;
END;
$$;

-- Claim already has a company-scoped business key, but this composite key is
-- required as the target of dependent tenant-aware foreign keys.
ALTER TABLE contractors.claim
    ADD CONSTRAINT claim_company_id_id_key UNIQUE (company_id, id);

ALTER TABLE contractors.claim
    ADD CONSTRAINT claim_company_contract_fkey
        FOREIGN KEY (company_id, contract_id)
        REFERENCES contractors.contract (company_id, id),
    ADD CONSTRAINT claim_company_contractor_fkey
        FOREIGN KEY (company_id, contractor_id)
        REFERENCES contractors.contractor (company_id, id),
    ADD CONSTRAINT claim_company_project_fkey
        FOREIGN KEY (company_id, project_id)
        REFERENCES projects.project (company_id, id),
    ADD CONSTRAINT claim_company_cost_center_fkey
        FOREIGN KEY (company_id, cost_center_id)
        REFERENCES projects.cost_center (company_id, id),
    ADD CONSTRAINT claim_company_journal_fkey
        FOREIGN KEY (company_id, journal_id)
        REFERENCES accounting.journal_entry (company_id, id);

-- Add company ownership to claim children by deterministic parent-derived
-- backfill. Claim rows and all lifecycle/posting fields remain untouched.
ALTER TABLE contractors.claim_line
    ADD COLUMN company_id UUID;

UPDATE contractors.claim_line l
SET company_id = c.company_id
FROM contractors.claim c
WHERE c.id = l.claim_id
  AND l.company_id IS NULL;

ALTER TABLE contractors.claim_line
    ALTER COLUMN company_id SET NOT NULL,
    ADD CONSTRAINT claim_line_company_claim_fkey
        FOREIGN KEY (company_id, claim_id)
        REFERENCES contractors.claim (company_id, id),
    ADD CONSTRAINT claim_line_company_account_fkey
        FOREIGN KEY (company_id, account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT claim_line_company_cost_center_fkey
        FOREIGN KEY (company_id, cost_center_id)
        REFERENCES projects.cost_center (company_id, id);

ALTER TABLE contractors.claim_deduction
    ADD COLUMN company_id UUID;

UPDATE contractors.claim_deduction d
SET company_id = c.company_id
FROM contractors.claim c
WHERE c.id = d.claim_id
  AND d.company_id IS NULL;

ALTER TABLE contractors.claim_deduction
    ALTER COLUMN company_id SET NOT NULL,
    ADD CONSTRAINT claim_deduction_company_claim_fkey
        FOREIGN KEY (company_id, claim_id)
        REFERENCES contractors.claim (company_id, id),
    ADD CONSTRAINT claim_deduction_company_account_fkey
        FOREIGN KEY (company_id, account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT claim_deduction_company_cost_center_fkey
        FOREIGN KEY (company_id, cost_center_id)
        REFERENCES projects.cost_center (company_id, id);

ALTER TABLE contractors.claim_advance_recovery
    ADD CONSTRAINT claim_advance_recovery_company_claim_fkey
        FOREIGN KEY (company_id, claim_id)
        REFERENCES contractors.claim (company_id, id),
    ADD CONSTRAINT claim_advance_recovery_company_advance_fkey
        FOREIGN KEY (company_id, advance_id)
        REFERENCES contractors.contractor_advance (company_id, id);

ALTER TABLE contractors.retention_release
    ADD CONSTRAINT retention_release_company_claim_fkey
        FOREIGN KEY (company_id, claim_id)
        REFERENCES contractors.claim (company_id, id),
    ADD CONSTRAINT retention_release_company_journal_fkey
        FOREIGN KEY (company_id, journal_id)
        REFERENCES accounting.journal_entry (company_id, id);

CREATE INDEX idx_claim_company_contract_fk
    ON contractors.claim (company_id, contract_id);
CREATE INDEX idx_claim_company_contractor_fk
    ON contractors.claim (company_id, contractor_id);
CREATE INDEX idx_claim_company_project_fk
    ON contractors.claim (company_id, project_id);
CREATE INDEX idx_claim_company_cost_center_fk
    ON contractors.claim (company_id, cost_center_id);
CREATE INDEX idx_claim_company_journal_fk
    ON contractors.claim (company_id, journal_id);
CREATE INDEX idx_claim_line_company_claim_fk
    ON contractors.claim_line (company_id, claim_id);
CREATE INDEX idx_claim_line_company_account_fk
    ON contractors.claim_line (company_id, account_id);
CREATE INDEX idx_claim_line_company_cost_center_fk
    ON contractors.claim_line (company_id, cost_center_id);
CREATE INDEX idx_claim_deduction_company_claim_fk
    ON contractors.claim_deduction (company_id, claim_id);
CREATE INDEX idx_claim_deduction_company_account_fk
    ON contractors.claim_deduction (company_id, account_id);
CREATE INDEX idx_claim_deduction_company_cost_center_fk
    ON contractors.claim_deduction (company_id, cost_center_id);
CREATE INDEX idx_claim_recovery_company_claim_fk
    ON contractors.claim_advance_recovery (company_id, claim_id);
CREATE INDEX idx_claim_recovery_company_advance_fk
    ON contractors.claim_advance_recovery (company_id, advance_id);
CREATE INDEX idx_retention_release_company_claim_fk
    ON contractors.retention_release (company_id, claim_id);
CREATE INDEX idx_retention_release_company_journal_fk
    ON contractors.retention_release (company_id, journal_id);
