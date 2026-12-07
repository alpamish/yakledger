//! Chart of accounts: seed data, role resolution, and CRUD helpers.

use sqlx::PgConnection;
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};

use crate::model::Account;

struct SeedAccount {
    code: &'static str,
    name: &'static str,
    root_type: &'static str,
    account_type: &'static str,
    is_group: bool,
}

const fn a(
    code: &'static str,
    name: &'static str,
    root_type: &'static str,
    account_type: &'static str,
) -> SeedAccount {
    SeedAccount { code, name, root_type, account_type, is_group: false }
}

const fn g(code: &'static str, name: &'static str, root_type: &'static str) -> SeedAccount {
    SeedAccount {
        code,
        name,
        root_type,
        account_type: "GENERAL",
        is_group: true,
    }
}

/// v1 seed chart from the accounting design document.
static SEED_ACCOUNTS: &[SeedAccount] = &[
    g("1000", "ASSETS", "ASSET"),
    g("1140", "Partner and employee wallets", "ASSET"),
    g("2000", "LIABILITIES", "LIABILITY"),
    g("2050", "Wallet payables — partners and employees", "LIABILITY"),
    g("3000", "EQUITY", "EQUITY"),
    g("4000", "INCOME", "INCOME"),
    g("5000", "EXPENSES", "EXPENSE"),
    a("1001", "Cash on hand", "ASSET", "CASH"),
    a("1002", "Bank — operating", "ASSET", "BANK"),
    a("1100", "Accounts receivable", "ASSET", "RECEIVABLE"),
    a("1110", "Contractor advances", "ASSET", "GENERAL"),
    a("1120", "Employee advances", "ASSET", "GENERAL"),
    a("1130", "Supplier advances", "ASSET", "GENERAL"),
    a("1150", "Employee loans receivable", "ASSET", "RECEIVABLE"),
    a("1200", "Inventory — materials", "ASSET", "STOCK"),
    a("1210", "Inventory — fuel", "ASSET", "STOCK"),
    a("1300", "Fixed assets", "ASSET", "FIXED_ASSET"),
    a("1310", "Accumulated depreciation", "ASSET", "ACCUMULATED_DEPRECIATION"),
    a("1400", "GR/IR clearing", "ASSET", "GR_IR_CLEARING"),
    a("2001", "Accounts payable — contractors", "LIABILITY", "PAYABLE"),
    a("2002", "Accounts payable — suppliers", "LIABILITY", "PAYABLE"),
    a("2010", "Retention payable", "LIABILITY", "PAYABLE"),
    a("2020", "Payroll payable", "LIABILITY", "PAYABLE"),
    a("2030", "Employee loans", "LIABILITY", "GENERAL"),
    a("2040", "Tax payable", "LIABILITY", "PAYABLE"),
    a("3001", "Share capital", "EQUITY", "GENERAL"),
    a("3002", "Retained earnings", "EQUITY", "RETAINED_EARNINGS"),
    a("3003", "Opening balance equity", "EQUITY", "GENERAL"),
    a("4001", "Contract revenue", "INCOME", "INCOME"),
    a("4010", "Billable fuel income", "INCOME", "INCOME"),
    a("4090", "Other income", "INCOME", "INCOME"),
    a("5001", "Construction cost — labour", "EXPENSE", "EXPENSE"),
    a("5002", "Construction cost — materials", "EXPENSE", "EXPENSE"),
    a("5003", "Construction cost — subcontract", "EXPENSE", "EXPENSE"),
    a("5004", "Construction cost — machinery", "EXPENSE", "EXPENSE"),
    a("5005", "Construction cost — fuel", "EXPENSE", "EXPENSE"),
    a("5010", "Salaries and wages", "EXPENSE", "EXPENSE"),
    a("5020", "Maintenance", "EXPENSE", "EXPENSE"),
    a("5030", "Depreciation", "EXPENSE", "EXPENSE"),
    a("5040", "Fuel variance", "EXPENSE", "EXPENSE"),
    a("5050", "Inventory adjustment", "EXPENSE", "EXPENSE"),
    a("5090", "General and administrative", "EXPENSE", "EXPENSE"),
];

fn parent_code(code: &str) -> Option<&'static str> {
    match code.chars().next() {
        Some('1') => Some("1000"),
        Some('2') => Some("2000"),
        Some('3') => Some("3000"),
        Some('4') => Some("4000"),
        Some('5') => Some("5000"),
        _ => None,
    }
}

pub fn normal_balance(root_type: &str) -> &'static str {
    match root_type {
        "ASSET" | "EXPENSE" => "DEBIT",
        _ => "CREDIT",
    }
}

/// Insert the v1 chart (idempotent) and wire the company role defaults.
pub async fn seed_chart(conn: &mut PgConnection, company_id: Uuid) -> AppResult<()> {
    for account in SEED_ACCOUNTS.iter().filter(|a| a.is_group) {
        sqlx::query(
            r#"
            INSERT INTO accounting.account
                (company_id, parent_id, code, name, root_type, account_type, is_group, normal_balance)
            VALUES ($1, NULL, $2, $3, $4, $5, true, $6)
            ON CONFLICT (company_id, code) DO NOTHING
            "#,
        )
        .bind(company_id)
        .bind(account.code)
        .bind(account.name)
        .bind(account.root_type)
        .bind(account.account_type)
        .bind(normal_balance(account.root_type))
        .execute(&mut *conn)
        .await?;
    }

    for account in SEED_ACCOUNTS.iter().filter(|a| !a.is_group) {
        let parent = parent_code(account.code);
        sqlx::query(
            r#"
            INSERT INTO accounting.account
                (company_id, parent_id, code, name, root_type, account_type, is_group, normal_balance)
            VALUES (
                $1,
                (SELECT id FROM accounting.account WHERE company_id = $1 AND code = $2),
                $3, $4, $5, $6, false, $7
            )
            ON CONFLICT (company_id, code) DO NOTHING
            "#,
        )
        .bind(company_id)
        .bind(parent)
        .bind(account.code)
        .bind(account.name)
        .bind(account.root_type)
        .bind(account.account_type)
        .bind(normal_balance(account.root_type))
        .execute(&mut *conn)
        .await?;
    }

    seed_role_defaults(conn, company_id).await?;
    Ok(())
}

async fn account_id(conn: &mut PgConnection, company_id: Uuid, code: &str) -> AppResult<Uuid> {
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM accounting.account WHERE company_id = $1 AND code = $2",
    )
    .bind(company_id)
    .bind(code)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("account {code}")))
}

async fn seed_role_defaults(conn: &mut PgConnection, company_id: Uuid) -> AppResult<()> {
    let cash = account_id(conn, company_id, "1001").await?;
    let bank = account_id(conn, company_id, "1002").await?;
    let ar = account_id(conn, company_id, "1100").await?;
    let ap_contractor = account_id(conn, company_id, "2001").await?;
    let ap_supplier = account_id(conn, company_id, "2002").await?;
    let contractor_receivable = account_id(conn, company_id, "1110").await?;
    let retention = account_id(conn, company_id, "2010").await?;
    let employee_advance = account_id(conn, company_id, "1120").await?;
    let supplier_advance = account_id(conn, company_id, "1130").await?;
    let salary_expense = account_id(conn, company_id, "5010").await?;
    let salary_payable = account_id(conn, company_id, "2020").await?;
    let employee_loan = account_id(conn, company_id, "1150").await?;
    let inventory = account_id(conn, company_id, "1200").await?;
    let fuel_inventory = account_id(conn, company_id, "1210").await?;
    let gr_ir = account_id(conn, company_id, "1400").await?;
    let fixed_asset = account_id(conn, company_id, "1300").await?;
    let accumulated_depreciation = account_id(conn, company_id, "1310").await?;
    let depreciation_expense = account_id(conn, company_id, "5030").await?;
    let gain = account_id(conn, company_id, "4090").await?;
    let loss = account_id(conn, company_id, "5090").await?;
    let cost_labour = account_id(conn, company_id, "5001").await?;
    let cost_materials = account_id(conn, company_id, "5002").await?;
    let cost_subcontract = account_id(conn, company_id, "5003").await?;
    let cost_machinery = account_id(conn, company_id, "5004").await?;
    let cost_fuel = account_id(conn, company_id, "5005").await?;
    let fuel_variance = account_id(conn, company_id, "5040").await?;
    let inventory_adjustment = account_id(conn, company_id, "5050").await?;
    let contract_revenue = account_id(conn, company_id, "4001").await?;
    let billable_fuel_income = account_id(conn, company_id, "4010").await?;
    let opening_equity = account_id(conn, company_id, "3003").await?;
    let retained_earnings = account_id(conn, company_id, "3002").await?;

    sqlx::query(
        r#"
        INSERT INTO accounting.company_account_default (
            company_id, cash_account_id, bank_account_id, ar_account_id,
            ap_account_id, ap_supplier_account_id, expense_payable_account_id,
            contractor_receivable_account_id, retention_account_id,
            contractor_advance_account_id, employee_advance_account_id,
            supplier_advance_account_id, salary_expense_account_id,
            salary_payable_account_id, employee_loan_account_id,
            inventory_account_id, fuel_inventory_account_id, gr_ir_account_id,
            fixed_asset_account_id, accumulated_depreciation_account_id,
            depreciation_expense_account_id, gain_on_disposal_account_id,
            loss_on_disposal_account_id, cost_labour_account_id,
            cost_materials_account_id, cost_subcontract_account_id,
            cost_machinery_account_id, cost_fuel_account_id,
            fuel_variance_account_id, inventory_adjustment_account_id,
            contract_revenue_account_id, billable_fuel_income_account_id,
            fx_gain_account_id, fx_loss_account_id,
            opening_balance_equity_account_id, retained_earnings_account_id
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
            $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28,
            $29, $30, $31, $32, $33, $34, $35, $36
        )
        ON CONFLICT (company_id) DO UPDATE SET
            cash_account_id = EXCLUDED.cash_account_id,
            bank_account_id = EXCLUDED.bank_account_id,
            ar_account_id = EXCLUDED.ar_account_id,
            ap_account_id = EXCLUDED.ap_account_id,
            ap_supplier_account_id = EXCLUDED.ap_supplier_account_id,
            expense_payable_account_id = EXCLUDED.expense_payable_account_id,
            contractor_receivable_account_id = EXCLUDED.contractor_receivable_account_id,
            retention_account_id = EXCLUDED.retention_account_id,
            contractor_advance_account_id = EXCLUDED.contractor_advance_account_id,
            employee_advance_account_id = EXCLUDED.employee_advance_account_id,
            supplier_advance_account_id = EXCLUDED.supplier_advance_account_id,
            salary_expense_account_id = EXCLUDED.salary_expense_account_id,
            salary_payable_account_id = EXCLUDED.salary_payable_account_id,
            employee_loan_account_id = EXCLUDED.employee_loan_account_id,
            inventory_account_id = EXCLUDED.inventory_account_id,
            fuel_inventory_account_id = EXCLUDED.fuel_inventory_account_id,
            gr_ir_account_id = EXCLUDED.gr_ir_account_id,
            fixed_asset_account_id = EXCLUDED.fixed_asset_account_id,
            accumulated_depreciation_account_id = EXCLUDED.accumulated_depreciation_account_id,
            depreciation_expense_account_id = EXCLUDED.depreciation_expense_account_id,
            gain_on_disposal_account_id = EXCLUDED.gain_on_disposal_account_id,
            loss_on_disposal_account_id = EXCLUDED.loss_on_disposal_account_id,
            cost_labour_account_id = EXCLUDED.cost_labour_account_id,
            cost_materials_account_id = EXCLUDED.cost_materials_account_id,
            cost_subcontract_account_id = EXCLUDED.cost_subcontract_account_id,
            cost_machinery_account_id = EXCLUDED.cost_machinery_account_id,
            cost_fuel_account_id = EXCLUDED.cost_fuel_account_id,
            fuel_variance_account_id = EXCLUDED.fuel_variance_account_id,
            inventory_adjustment_account_id = EXCLUDED.inventory_adjustment_account_id,
            contract_revenue_account_id = EXCLUDED.contract_revenue_account_id,
            billable_fuel_income_account_id = EXCLUDED.billable_fuel_income_account_id,
            fx_gain_account_id = EXCLUDED.fx_gain_account_id,
            fx_loss_account_id = EXCLUDED.fx_loss_account_id,
            opening_balance_equity_account_id = EXCLUDED.opening_balance_equity_account_id,
            retained_earnings_account_id = EXCLUDED.retained_earnings_account_id
        "#,
    )
    .bind(company_id)
    .bind(cash)
    .bind(bank)
    .bind(ar)
    .bind(ap_contractor)
    .bind(ap_supplier)
    .bind(ap_supplier)
    .bind(contractor_receivable)
    .bind(retention)
    .bind(contractor_receivable)
    .bind(employee_advance)
    .bind(supplier_advance)
    .bind(salary_expense)
    .bind(salary_payable)
    .bind(employee_loan)
    .bind(inventory)
    .bind(fuel_inventory)
    .bind(gr_ir)
    .bind(fixed_asset)
    .bind(accumulated_depreciation)
    .bind(depreciation_expense)
    .bind(gain)
    .bind(loss)
    .bind(cost_labour)
    .bind(cost_materials)
    .bind(cost_subcontract)
    .bind(cost_machinery)
    .bind(cost_fuel)
    .bind(fuel_variance)
    .bind(inventory_adjustment)
    .bind(contract_revenue)
    .bind(billable_fuel_income)
    .bind(gain)
    .bind(loss)
    .bind(opening_equity)
    .bind(retained_earnings)
    .execute(&mut *conn)
    .await?;

    Ok(())
}

/// The `company_account_default` column backing each role.
pub fn role_column(role: AccountRole) -> &'static str {
    match role {
        AccountRole::Cash => "cash_account_id",
        AccountRole::Bank => "bank_account_id",
        AccountRole::AccountsReceivable => "ar_account_id",
        AccountRole::AccountsPayableContractor => "ap_account_id",
        AccountRole::AccountsPayableSupplier => "ap_supplier_account_id",
        AccountRole::ExpensePayable => "expense_payable_account_id",
        AccountRole::ContractorReceivable => "contractor_receivable_account_id",
        AccountRole::RetentionPayable => "retention_account_id",
        AccountRole::ContractorAdvance => "contractor_advance_account_id",
        AccountRole::EmployeeAdvance => "employee_advance_account_id",
        AccountRole::SupplierAdvance => "supplier_advance_account_id",
        AccountRole::SalaryExpense => "salary_expense_account_id",
        AccountRole::SalaryPayable => "salary_payable_account_id",
        AccountRole::EmployeeLoan => "employee_loan_account_id",
        AccountRole::InventoryMaterials => "inventory_account_id",
        AccountRole::InventoryFuel => "fuel_inventory_account_id",
        AccountRole::GrIrClearing => "gr_ir_account_id",
        AccountRole::FixedAsset => "fixed_asset_account_id",
        AccountRole::AccumulatedDepreciation => "accumulated_depreciation_account_id",
        AccountRole::DepreciationExpense => "depreciation_expense_account_id",
        AccountRole::GainOnDisposal => "gain_on_disposal_account_id",
        AccountRole::LossOnDisposal => "loss_on_disposal_account_id",
        AccountRole::ConstructionCostLabour => "cost_labour_account_id",
        AccountRole::ConstructionCostMaterials => "cost_materials_account_id",
        AccountRole::ConstructionCostSubcontract => "cost_subcontract_account_id",
        AccountRole::ConstructionCostMachinery => "cost_machinery_account_id",
        AccountRole::ConstructionCostFuel => "cost_fuel_account_id",
        AccountRole::FuelVariance => "fuel_variance_account_id",
        AccountRole::InventoryAdjustment => "inventory_adjustment_account_id",
        AccountRole::ContractRevenue => "contract_revenue_account_id",
        AccountRole::BillableFuelIncome => "billable_fuel_income_account_id",
        AccountRole::OpeningBalanceEquity => "opening_balance_equity_account_id",
        AccountRole::RetainedEarnings => "retained_earnings_account_id",
        AccountRole::FxGain => "fx_gain_account_id",
        AccountRole::FxLoss => "fx_loss_account_id",
    }
}

pub async fn resolve_role(
    conn: &mut PgConnection,
    company_id: Uuid,
    role: AccountRole,
) -> AppResult<Account> {
    let column = role_column(role);
    let sql = format!(
        r#"
        SELECT a.id, a.company_id, a.parent_id, a.code, a.name, a.root_type,
               a.account_type, a.is_group, a.is_active, a.normal_balance,
               a.currency, a.created_at, a.updated_at, a.version
        FROM accounting.company_account_default d
        JOIN accounting.account a ON a.id = d.{column}
        WHERE d.company_id = $1
        "#
    );

    let account = sqlx::query_as::<_, Account>(&sql)
        .bind(company_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| {
            AppError::InvalidAccount(format!("no account mapped for role {}", role.as_str()))
        })?;

    validate_account(&account, company_id)?;
    Ok(account)
}

pub fn validate_account(account: &Account, company_id: Uuid) -> AppResult<()> {
    if account.company_id != company_id {
        return Err(AppError::InvalidAccount(format!(
            "account {} belongs to another company",
            account.code
        )));
    }
    if !account.is_active {
        return Err(AppError::InvalidAccount(format!("account {} is inactive", account.code)));
    }
    if account.is_group {
        return Err(AppError::InvalidAccount(format!(
            "account {} is a group account",
            account.code
        )));
    }
    Ok(())
}

pub async fn list(conn: &mut PgConnection, company_id: Uuid) -> AppResult<Vec<Account>> {
    let rows = sqlx::query_as::<_, Account>(
        r#"
        SELECT id, company_id, parent_id, code, name, root_type, account_type,
               is_group, is_active, normal_balance, currency, created_at,
               updated_at, version
        FROM accounting.account
        WHERE company_id = $1
        ORDER BY code
        "#,
    )
    .bind(company_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

pub async fn by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<Account> {
    let account = sqlx::query_as::<_, Account>(
        r#"
        SELECT id, company_id, parent_id, code, name, root_type, account_type,
               is_group, is_active, normal_balance, currency, created_at,
               updated_at, version
        FROM accounting.account
        WHERE company_id = $1 AND id = $2
        "#,
    )
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("account {id}")))?;
    Ok(account)
}

pub async fn by_code(
    conn: &mut PgConnection,
    company_id: Uuid,
    code: &str,
) -> AppResult<Account> {
    let account = sqlx::query_as::<_, Account>(
        r#"
        SELECT id, company_id, parent_id, code, name, root_type, account_type,
               is_group, is_active, normal_balance, currency, created_at,
               updated_at, version
        FROM accounting.account
        WHERE company_id = $1 AND code = $2
        "#,
    )
    .bind(company_id)
    .bind(code)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("account {code}")))?;
    Ok(account)
}

pub struct NewAccount<'a> {
    pub code: &'a str,
    pub name: &'a str,
    pub root_type: &'a str,
    pub account_type: &'a str,
    pub parent_id: Option<Uuid>,
    pub is_group: bool,
    pub currency: Option<&'a str>,
}

pub async fn create(
    conn: &mut PgConnection,
    company_id: Uuid,
    new: NewAccount<'_>,
) -> AppResult<Account> {
    if !matches!(
        new.root_type,
        "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE"
    ) {
        return Err(AppError::Validation(format!("invalid root_type {}", new.root_type)));
    }
    if new.is_group && new.account_type != "GENERAL" {
        return Err(AppError::Validation(
            "group accounts must use account_type GENERAL".to_string(),
        ));
    }
    if let Some(parent_id) = new.parent_id {
        let parent_is_valid: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM accounting.account WHERE company_id = $1 AND id = $2 AND is_group = true)",
        )
        .bind(company_id)
        .bind(parent_id)
        .fetch_one(&mut *conn)
        .await?;
        if !parent_is_valid {
            return Err(AppError::NotFound(format!("parent account {parent_id}")));
        }
    }

    let account = sqlx::query_as::<_, Account>(
        r#"
        INSERT INTO accounting.account
            (company_id, parent_id, code, name, root_type, account_type,
             is_group, is_active, normal_balance, currency)
        VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9)
        RETURNING id, company_id, parent_id, code, name, root_type, account_type,
                  is_group, is_active, normal_balance, currency, created_at,
                  updated_at, version
        "#,
    )
    .bind(company_id)
    .bind(new.parent_id)
    .bind(new.code)
    .bind(new.name)
    .bind(new.root_type)
    .bind(new.account_type)
    .bind(new.is_group)
    .bind(normal_balance(new.root_type))
    .bind(new.currency)
    .fetch_one(&mut *conn)
    .await?;
    Ok(account)
}
