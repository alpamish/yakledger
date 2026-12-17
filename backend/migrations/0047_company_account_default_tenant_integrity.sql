-- Ensure every configured company account role resolves to an account owned by that company.
-- Existing cross-company mappings abort; this migration does not rewrite accounting configuration.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM accounting.company_account_default d
        CROSS JOIN LATERAL (VALUES
            (d.cash_account_id),
            (d.bank_account_id),
            (d.ar_account_id),
            (d.ap_account_id),
            (d.ap_supplier_account_id),
            (d.expense_payable_account_id),
            (d.contractor_receivable_account_id),
            (d.retention_account_id),
            (d.contractor_advance_account_id),
            (d.employee_advance_account_id),
            (d.supplier_advance_account_id),
            (d.salary_expense_account_id),
            (d.salary_payable_account_id),
            (d.employee_loan_account_id),
            (d.inventory_account_id),
            (d.fuel_inventory_account_id),
            (d.gr_ir_account_id),
            (d.fixed_asset_account_id),
            (d.accumulated_depreciation_account_id),
            (d.depreciation_expense_account_id),
            (d.gain_on_disposal_account_id),
            (d.loss_on_disposal_account_id),
            (d.cost_labour_account_id),
            (d.cost_materials_account_id),
            (d.cost_subcontract_account_id),
            (d.cost_machinery_account_id),
            (d.cost_fuel_account_id),
            (d.fuel_variance_account_id),
            (d.inventory_adjustment_account_id),
            (d.contract_revenue_account_id),
            (d.billable_fuel_income_account_id),
            (d.fx_gain_account_id),
            (d.fx_loss_account_id),
            (d.opening_balance_equity_account_id),
            (d.retained_earnings_account_id)
        ) AS mapped(account_id)
        LEFT JOIN accounting.account a ON a.id = mapped.account_id
        WHERE mapped.account_id IS NOT NULL
          AND (a.id IS NULL OR a.company_id <> d.company_id)
    ) THEN
        RAISE EXCEPTION
            '0047 preflight failed: company account defaults contain missing or cross-company account mappings';
    END IF;
END;
$$;

ALTER TABLE accounting.company_account_default
    ADD CONSTRAINT company_account_default_cash_company_fkey
        FOREIGN KEY (company_id, cash_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_bank_company_fkey
        FOREIGN KEY (company_id, bank_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_ar_company_fkey
        FOREIGN KEY (company_id, ar_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_ap_company_fkey
        FOREIGN KEY (company_id, ap_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_ap_supplier_company_fkey
        FOREIGN KEY (company_id, ap_supplier_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_expense_payable_company_fkey
        FOREIGN KEY (company_id, expense_payable_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_contractor_receivable_company_fkey
        FOREIGN KEY (company_id, contractor_receivable_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_retention_company_fkey
        FOREIGN KEY (company_id, retention_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_contractor_advance_company_fkey
        FOREIGN KEY (company_id, contractor_advance_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_employee_advance_company_fkey
        FOREIGN KEY (company_id, employee_advance_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_supplier_advance_company_fkey
        FOREIGN KEY (company_id, supplier_advance_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_salary_expense_company_fkey
        FOREIGN KEY (company_id, salary_expense_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_salary_payable_company_fkey
        FOREIGN KEY (company_id, salary_payable_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_employee_loan_company_fkey
        FOREIGN KEY (company_id, employee_loan_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_inventory_company_fkey
        FOREIGN KEY (company_id, inventory_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_fuel_inventory_company_fkey
        FOREIGN KEY (company_id, fuel_inventory_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_gr_ir_company_fkey
        FOREIGN KEY (company_id, gr_ir_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_fixed_asset_company_fkey
        FOREIGN KEY (company_id, fixed_asset_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_accumulated_depreciation_company_fkey
        FOREIGN KEY (company_id, accumulated_depreciation_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_depreciation_expense_company_fkey
        FOREIGN KEY (company_id, depreciation_expense_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_gain_on_disposal_company_fkey
        FOREIGN KEY (company_id, gain_on_disposal_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_loss_on_disposal_company_fkey
        FOREIGN KEY (company_id, loss_on_disposal_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_cost_labour_company_fkey
        FOREIGN KEY (company_id, cost_labour_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_cost_materials_company_fkey
        FOREIGN KEY (company_id, cost_materials_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_cost_subcontract_company_fkey
        FOREIGN KEY (company_id, cost_subcontract_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_cost_machinery_company_fkey
        FOREIGN KEY (company_id, cost_machinery_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_cost_fuel_company_fkey
        FOREIGN KEY (company_id, cost_fuel_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_fuel_variance_company_fkey
        FOREIGN KEY (company_id, fuel_variance_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_inventory_adjustment_company_fkey
        FOREIGN KEY (company_id, inventory_adjustment_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_contract_revenue_company_fkey
        FOREIGN KEY (company_id, contract_revenue_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_billable_fuel_income_company_fkey
        FOREIGN KEY (company_id, billable_fuel_income_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_fx_gain_company_fkey
        FOREIGN KEY (company_id, fx_gain_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_fx_loss_company_fkey
        FOREIGN KEY (company_id, fx_loss_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_opening_balance_equity_company_fkey
        FOREIGN KEY (company_id, opening_balance_equity_account_id)
        REFERENCES accounting.account (company_id, id),
    ADD CONSTRAINT company_account_default_retained_earnings_company_fkey
        FOREIGN KEY (company_id, retained_earnings_account_id)
        REFERENCES accounting.account (company_id, id);
