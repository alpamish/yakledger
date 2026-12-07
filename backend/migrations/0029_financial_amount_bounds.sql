-- Phase 1C.7: protect settlement and depreciation balances from over-posting.
-- NOT VALID preserves migration safety for historical rows while enforcing the
-- invariant on every newly inserted or updated row. Existing violations must
-- be inspected and remediated before a later VALIDATE CONSTRAINT step.
ALTER TABLE contractors.claim
    ADD CONSTRAINT ck_claim_paid_not_over_net
    CHECK (paid_minor <= net_minor) NOT VALID;

ALTER TABLE procurement.supplier_invoice
    ADD CONSTRAINT ck_supplier_invoice_paid_not_over_total
    CHECK (paid_minor <= total_minor) NOT VALID;

ALTER TABLE payroll.payroll_run
    ADD CONSTRAINT ck_payroll_run_paid_not_over_net
    CHECK (paid_minor <= net_minor) NOT VALID;

ALTER TABLE payroll.payroll_line
    ADD CONSTRAINT ck_payroll_line_paid_not_over_net_payable
    CHECK (paid_minor <= net_payable_minor) NOT VALID;

ALTER TABLE assets.fixed_asset
    ADD CONSTRAINT ck_fixed_asset_depreciation_not_over_depreciable
    CHECK (accumulated_depreciation_minor <= cost_minor - salvage_minor) NOT VALID;
