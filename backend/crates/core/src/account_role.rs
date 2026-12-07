//! Account roles referenced by operational modules instead of hard-coded
//! account IDs. The accounting module resolves each role to a concrete
//! account via `company_account_default`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AccountRole {
    Cash,
    Bank,
    AccountsReceivable,
    AccountsPayableContractor,
    AccountsPayableSupplier,
    ExpensePayable,
    ContractorReceivable,
    RetentionPayable,
    ContractorAdvance,
    EmployeeAdvance,
    SupplierAdvance,
    SalaryExpense,
    SalaryPayable,
    EmployeeLoan,
    InventoryMaterials,
    InventoryFuel,
    GrIrClearing,
    FixedAsset,
    AccumulatedDepreciation,
    DepreciationExpense,
    GainOnDisposal,
    LossOnDisposal,
    ConstructionCostLabour,
    ConstructionCostMaterials,
    ConstructionCostSubcontract,
    ConstructionCostMachinery,
    ConstructionCostFuel,
    FuelVariance,
    InventoryAdjustment,
    ContractRevenue,
    BillableFuelIncome,
    OpeningBalanceEquity,
    RetainedEarnings,
    FxGain,
    FxLoss,
}

impl AccountRole {
    pub const ALL: &'static [AccountRole] = &[
        AccountRole::Cash,
        AccountRole::Bank,
        AccountRole::AccountsReceivable,
        AccountRole::AccountsPayableContractor,
        AccountRole::AccountsPayableSupplier,
        AccountRole::ExpensePayable,
        AccountRole::ContractorReceivable,
        AccountRole::RetentionPayable,
        AccountRole::ContractorAdvance,
        AccountRole::EmployeeAdvance,
        AccountRole::SupplierAdvance,
        AccountRole::SalaryExpense,
        AccountRole::SalaryPayable,
        AccountRole::EmployeeLoan,
        AccountRole::InventoryMaterials,
        AccountRole::InventoryFuel,
        AccountRole::GrIrClearing,
        AccountRole::FixedAsset,
        AccountRole::AccumulatedDepreciation,
        AccountRole::DepreciationExpense,
        AccountRole::GainOnDisposal,
        AccountRole::LossOnDisposal,
        AccountRole::ConstructionCostLabour,
        AccountRole::ConstructionCostMaterials,
        AccountRole::ConstructionCostSubcontract,
        AccountRole::ConstructionCostMachinery,
        AccountRole::ConstructionCostFuel,
        AccountRole::FuelVariance,
        AccountRole::InventoryAdjustment,
        AccountRole::ContractRevenue,
        AccountRole::BillableFuelIncome,
        AccountRole::OpeningBalanceEquity,
        AccountRole::RetainedEarnings,
        AccountRole::FxGain,
        AccountRole::FxLoss,
    ];

    /// Stable wire/DB name (SCREAMING_SNAKE_CASE).
    pub fn as_str(&self) -> &'static str {
        match self {
            AccountRole::Cash => "CASH",
            AccountRole::Bank => "BANK",
            AccountRole::AccountsReceivable => "ACCOUNTS_RECEIVABLE",
            AccountRole::AccountsPayableContractor => "ACCOUNTS_PAYABLE_CONTRACTOR",
            AccountRole::AccountsPayableSupplier => "ACCOUNTS_PAYABLE_SUPPLIER",
            AccountRole::ExpensePayable => "EXPENSE_PAYABLE",
            AccountRole::ContractorReceivable => "CONTRACTOR_RECEIVABLE",
            AccountRole::RetentionPayable => "RETENTION_PAYABLE",
            AccountRole::ContractorAdvance => "CONTRACTOR_ADVANCE",
            AccountRole::EmployeeAdvance => "EMPLOYEE_ADVANCE",
            AccountRole::SupplierAdvance => "SUPPLIER_ADVANCE",
            AccountRole::SalaryExpense => "SALARY_EXPENSE",
            AccountRole::SalaryPayable => "SALARY_PAYABLE",
            AccountRole::EmployeeLoan => "EMPLOYEE_LOAN",
            AccountRole::InventoryMaterials => "INVENTORY_MATERIALS",
            AccountRole::InventoryFuel => "INVENTORY_FUEL",
            AccountRole::GrIrClearing => "GR_IR_CLEARING",
            AccountRole::FixedAsset => "FIXED_ASSET",
            AccountRole::AccumulatedDepreciation => "ACCUMULATED_DEPRECIATION",
            AccountRole::DepreciationExpense => "DEPRECIATION_EXPENSE",
            AccountRole::GainOnDisposal => "GAIN_ON_DISPOSAL",
            AccountRole::LossOnDisposal => "LOSS_ON_DISPOSAL",
            AccountRole::ConstructionCostLabour => "CONSTRUCTION_COST_LABOUR",
            AccountRole::ConstructionCostMaterials => "CONSTRUCTION_COST_MATERIALS",
            AccountRole::ConstructionCostSubcontract => "CONSTRUCTION_COST_SUBCONTRACT",
            AccountRole::ConstructionCostMachinery => "CONSTRUCTION_COST_MACHINERY",
            AccountRole::ConstructionCostFuel => "CONSTRUCTION_COST_FUEL",
            AccountRole::FuelVariance => "FUEL_VARIANCE",
            AccountRole::InventoryAdjustment => "INVENTORY_ADJUSTMENT",
            AccountRole::ContractRevenue => "CONTRACT_REVENUE",
            AccountRole::BillableFuelIncome => "BILLABLE_FUEL_INCOME",
            AccountRole::OpeningBalanceEquity => "OPENING_BALANCE_EQUITY",
            AccountRole::RetainedEarnings => "RETAINED_EARNINGS",
            AccountRole::FxGain => "FX_GAIN",
            AccountRole::FxLoss => "FX_LOSS",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        let normalized = value.trim().to_ascii_uppercase();
        Some(match normalized.as_str() {
            "CASH" => AccountRole::Cash,
            "BANK" => AccountRole::Bank,
            "ACCOUNTS_RECEIVABLE" | "AR" => AccountRole::AccountsReceivable,
            "ACCOUNTS_PAYABLE_CONTRACTOR" | "AP_CONTRACTOR" => AccountRole::AccountsPayableContractor,
            "ACCOUNTS_PAYABLE_SUPPLIER" | "AP_SUPPLIER" => AccountRole::AccountsPayableSupplier,
            "EXPENSE_PAYABLE" => AccountRole::ExpensePayable,
            "CONTRACTOR_RECEIVABLE" => AccountRole::ContractorReceivable,
            "RETENTION_PAYABLE" => AccountRole::RetentionPayable,
            "CONTRACTOR_ADVANCE" => AccountRole::ContractorAdvance,
            "EMPLOYEE_ADVANCE" => AccountRole::EmployeeAdvance,
            "SUPPLIER_ADVANCE" => AccountRole::SupplierAdvance,
            "SALARY_EXPENSE" => AccountRole::SalaryExpense,
            "SALARY_PAYABLE" => AccountRole::SalaryPayable,
            "EMPLOYEE_LOAN" => AccountRole::EmployeeLoan,
            "INVENTORY_MATERIALS" => AccountRole::InventoryMaterials,
            "INVENTORY_FUEL" => AccountRole::InventoryFuel,
            "GR_IR_CLEARING" | "GRIR_CLEARING" => AccountRole::GrIrClearing,
            "FIXED_ASSET" => AccountRole::FixedAsset,
            "ACCUMULATED_DEPRECIATION" => AccountRole::AccumulatedDepreciation,
            "DEPRECIATION_EXPENSE" => AccountRole::DepreciationExpense,
            "GAIN_ON_DISPOSAL" => AccountRole::GainOnDisposal,
            "LOSS_ON_DISPOSAL" => AccountRole::LossOnDisposal,
            "CONSTRUCTION_COST_LABOUR" => AccountRole::ConstructionCostLabour,
            "CONSTRUCTION_COST_MATERIALS" => AccountRole::ConstructionCostMaterials,
            "CONSTRUCTION_COST_SUBCONTRACT" => AccountRole::ConstructionCostSubcontract,
            "CONSTRUCTION_COST_MACHINERY" => AccountRole::ConstructionCostMachinery,
            "CONSTRUCTION_COST_FUEL" => AccountRole::ConstructionCostFuel,
            "FUEL_VARIANCE" => AccountRole::FuelVariance,
            "INVENTORY_ADJUSTMENT" => AccountRole::InventoryAdjustment,
            "CONTRACT_REVENUE" => AccountRole::ContractRevenue,
            "BILLABLE_FUEL_INCOME" => AccountRole::BillableFuelIncome,
            "OPENING_BALANCE_EQUITY" => AccountRole::OpeningBalanceEquity,
            "RETAINED_EARNINGS" => AccountRole::RetainedEarnings,
            "FX_GAIN" => AccountRole::FxGain,
            "FX_LOSS" => AccountRole::FxLoss,
            _ => return None,
        })
    }

    pub fn root_type(&self) -> RootType {
        match self {
            AccountRole::Cash
            | AccountRole::Bank
            | AccountRole::AccountsReceivable
            | AccountRole::ContractorAdvance
            | AccountRole::EmployeeAdvance
            | AccountRole::SupplierAdvance
            | AccountRole::ContractorReceivable
            | AccountRole::EmployeeLoan
            | AccountRole::InventoryMaterials
            | AccountRole::InventoryFuel
            | AccountRole::FixedAsset
            | AccountRole::GrIrClearing => RootType::Asset,
            AccountRole::AccountsPayableContractor
            | AccountRole::AccountsPayableSupplier
            | AccountRole::ExpensePayable
            | AccountRole::RetentionPayable
            | AccountRole::SalaryPayable => RootType::Liability,
            AccountRole::OpeningBalanceEquity
            | AccountRole::RetainedEarnings => RootType::Equity,
            AccountRole::ContractRevenue
            | AccountRole::BillableFuelIncome => RootType::Income,
            AccountRole::ConstructionCostLabour
            | AccountRole::ConstructionCostMaterials
            | AccountRole::ConstructionCostSubcontract
            | AccountRole::ConstructionCostMachinery
            | AccountRole::ConstructionCostFuel
            | AccountRole::SalaryExpense
            | AccountRole::FuelVariance
            | AccountRole::InventoryAdjustment
            | AccountRole::DepreciationExpense
            | AccountRole::AccumulatedDepreciation
            | AccountRole::LossOnDisposal => RootType::Expense,
            AccountRole::GainOnDisposal | AccountRole::FxGain => RootType::Income,
            AccountRole::FxLoss => RootType::Expense,
        }
    }

    pub fn normal_balance(&self) -> NormalBalance {
        match self.root_type() {
            RootType::Asset | RootType::Expense => NormalBalance::Debit,
            RootType::Liability | RootType::Equity | RootType::Income => NormalBalance::Credit,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RootType {
    Asset,
    Liability,
    Equity,
    Income,
    Expense,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum NormalBalance {
    Debit,
    Credit,
}

impl Default for AccountRole {
    fn default() -> Self {
        AccountRole::Cash
    }
}

#[cfg(test)]
mod tests {
    use super::{AccountRole, NormalBalance, RootType};

    #[test]
    fn employee_loan_is_an_asset_receivable_with_debit_normal_balance() {
        assert_eq!(AccountRole::EmployeeLoan.root_type(), RootType::Asset);
        assert_eq!(AccountRole::EmployeeLoan.normal_balance(), NormalBalance::Debit);
    }
}
