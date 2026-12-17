-- Equipment-linked inventory consumption and contractor settlement provenance.
-- This is an additive operational subledger: existing stock quantities, values,
-- journals, fixed-asset balances, and posted claims are not rewritten.

CREATE UNIQUE INDEX uq_stock_move_company_id
    ON inventory.stock_move(company_id, id);

CREATE TABLE inventory.equipment_issue (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    stock_move_id       UUID NOT NULL,
    fixed_asset_id      UUID NOT NULL,
    issue_date          DATE NOT NULL,
    usage_kind          TEXT NOT NULL DEFAULT 'NONE'
                        CHECK (usage_kind IN ('NONE','HOURS','ODOMETER','CYCLES')),
    usage_reading       NUMERIC(18,4),
    usage_delta         NUMERIC(18,4),
    contractor_id       UUID,
    settlement_mode     TEXT NOT NULL DEFAULT 'PROJECT_COST'
                        CHECK (settlement_mode IN ('PROJECT_COST','CONTRACTOR_DEDUCTION','FREE_ISSUE')),
    recoverable_minor   BIGINT NOT NULL DEFAULT 0 CHECK (recoverable_minor >= 0),
    settled_claim_id    UUID,
    notes               TEXT,
    created_by          UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, id),
    UNIQUE (company_id, stock_move_id),
    CHECK (
        (usage_kind = 'NONE' AND usage_reading IS NULL AND usage_delta IS NULL)
        OR
        (usage_kind <> 'NONE' AND usage_reading IS NOT NULL
         AND usage_reading >= 0 AND usage_delta IS NOT NULL AND usage_delta >= 0)
    ),
    CHECK (
        (settlement_mode = 'CONTRACTOR_DEDUCTION'
            AND contractor_id IS NOT NULL AND recoverable_minor > 0)
        OR
        (settlement_mode IN ('PROJECT_COST','FREE_ISSUE')
            AND recoverable_minor = 0)
    ),
    FOREIGN KEY (company_id, stock_move_id)
        REFERENCES inventory.stock_move(company_id, id),
    FOREIGN KEY (company_id, fixed_asset_id)
        REFERENCES assets.fixed_asset(company_id, id),
    FOREIGN KEY (company_id, contractor_id)
        REFERENCES contractors.contractor(company_id, id),
    FOREIGN KEY (company_id, settled_claim_id)
        REFERENCES contractors.claim(company_id, id),
    FOREIGN KEY (company_id, created_by)
        REFERENCES core.app_user(company_id, id)
);

CREATE INDEX idx_equipment_issue_company_asset_date
    ON inventory.equipment_issue(company_id, fixed_asset_id, issue_date, id);
CREATE INDEX idx_equipment_issue_company_contractor
    ON inventory.equipment_issue(company_id, contractor_id, issue_date)
    WHERE contractor_id IS NOT NULL;
CREATE INDEX idx_equipment_issue_company_claim
    ON inventory.equipment_issue(company_id, settled_claim_id)
    WHERE settled_claim_id IS NOT NULL;

-- An equipment issue must be backed by a posted stock ISSUE for the same
-- company. A contractor deduction can only be settled against that
-- contractor's claim, and cannot be settled twice.
CREATE FUNCTION inventory.validate_equipment_issue() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    move_type TEXT;
    claim_contractor UUID;
BEGIN
    SELECT movement_type INTO move_type
    FROM inventory.stock_move
    WHERE company_id = NEW.company_id AND id = NEW.stock_move_id;

    IF move_type IS DISTINCT FROM 'ISSUE' THEN
        RAISE EXCEPTION 'equipment issue must reference an ISSUE stock movement';
    END IF;

    IF NEW.settlement_mode = 'CONTRACTOR_DEDUCTION' AND NEW.settled_claim_id IS NOT NULL THEN
        SELECT contractor_id INTO claim_contractor
        FROM contractors.claim
        WHERE company_id = NEW.company_id AND id = NEW.settled_claim_id;

        IF claim_contractor IS DISTINCT FROM NEW.contractor_id THEN
            RAISE EXCEPTION 'equipment issue contractor must match settlement claim contractor';
        END IF;
    ELSIF NEW.settled_claim_id IS NOT NULL THEN
        RAISE EXCEPTION 'only contractor-deduction issues can be linked to a settlement claim';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_validate_equipment_issue
BEFORE INSERT OR UPDATE OF company_id, stock_move_id, settlement_mode,
    contractor_id, settled_claim_id
ON inventory.equipment_issue
FOR EACH ROW EXECUTE FUNCTION inventory.validate_equipment_issue();
