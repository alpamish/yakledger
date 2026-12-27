//! Route registry: mounts all feature route modules under /api/v1.

use axum::{
    routing::{delete, get, patch, post, put},
    Router,
};

use crate::app::AppState;
use crate::auth;

pub mod accounts;
pub mod ai;
pub mod attendance_access;
pub mod assets;
pub mod claims;
pub mod company;
pub mod contractors;
pub mod expenses;
pub mod health;
pub mod inventory;
pub mod journals;
pub mod payments;
pub mod payroll;
pub mod procurement;
pub mod projects;
pub mod reports;
pub mod wallets;

pub fn router() -> Router<AppState> {
    Router::new()
        // AI assistant conversations (provider and data tools are separate checkpoints)
        .route("/ai/conversations", get(ai::list_conversations).post(ai::create_conversation))
        .route("/ai/conversations/{conversation_id}/messages", get(ai::list_messages))
        .route("/ai/conversations/{conversation_id}", delete(ai::delete_conversation))
        .route("/ai/data/project-expenses", get(ai::project_expenses))
        .route("/ai/data/projects/{project_id}/budget-variance", get(ai::project_budget_variance))
        .route("/ai/data/contractor-balances", get(ai::contractor_balances))
        // Health
        .route("/health", get(health::check))
        .route("/health/live", get(health::live))
        .route("/health/ready", get(health::ready))
        // Auth
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/me", get(auth::me))
        .route("/auth/refresh", post(auth::refresh))
        .route(
            "/auth/legacy-identity-mappings",
            get(auth::list_legacy_identity_mappings).post(auth::create_legacy_identity_mapping),
        )
        .route("/admin/users", get(auth::list_company_users).post(auth::create_company_user))
        .route("/admin/users/{user_id}", patch(auth::users::update_company_user))
        .route(
            "/admin/users/{user_id}/permissions",
            get(auth::permissions::list_user_permissions)
                .put(auth::permissions::set_user_permission)
                .delete(auth::permissions::clear_user_permission),
        )
        .route(
            "/admin/legacy-users/{legacy_user_id}/permissions",
            put(auth::set_legacy_user_permission).delete(auth::clear_legacy_user_permission),
        )
        // Company
        .route(
            "/company",
            get(company::get_company).put(company::update_company),
        )
        .route(
            "/company/settings",
            get(company::get_company_settings).patch(company::patch_company_settings),
        )
        .route(
            "/company/settings/domains/{domain}",
            get(company::get_company_setting_domain).put(company::put_company_setting_domain),
        )
        .route(
            "/company/settings/import",
            post(company::import_legacy_app_settings),
        )
        // Projects and dimensions
        .route(
            "/projects",
            get(projects::list_projects).post(projects::create_project),
        )
        .route(
            "/projects/{id}",
            get(projects::get_project).patch(projects::update_project),
        )
        .route(
            "/projects/{id}/members",
            get(projects::list_project_members).put(projects::upsert_project_member),
        )
        .route(
            "/projects/{id}/members/{user_id}",
            delete(projects::remove_project_member),
        )
        .route(
            "/cost-centers",
            get(projects::list_cost_centers).post(projects::create_cost_center),
        )
        .route("/cost-centers/{id}", get(projects::get_cost_center).put(projects::update_cost_center))
        .route("/cost-centers/{id}/archive", post(projects::archive_cost_center))
        .route(
            "/projects/{id}/budgets",
            get(projects::list_budgets).post(projects::create_budget),
        )
        .route(
            "/projects/{id}/budget-variance",
            get(projects::project_budget_variance),
        )
        .route(
            "/projects/{id}/budgets/{budget_id}",
            get(projects::get_budget),
        )
        .route(
            "/projects/{id}/budgets/{budget_id}/approve",
            post(projects::approve_budget),
        )
        // Chart of accounts and periods
        .route(
            "/accounts",
            get(accounts::list_accounts).post(accounts::create_account),
        )
        .route("/account-roles", get(accounts::role_mappings))
        .route(
            "/fiscal-years",
            get(accounts::list_fiscal_years).post(accounts::create_fiscal_year),
        )
        .route("/periods", get(accounts::list_periods))
        .route("/periods/{id}/status", post(accounts::set_period_status))
        // Journals
        .route(
            "/journals",
            get(journals::list_journals).post(journals::create_journal),
        )
        .route("/journals/{id}", get(journals::get_journal))
        .route("/journals/{id}/reverse", post(journals::reverse_journal))
        // Expenses
        .route(
            "/expenses",
            get(expenses::list_expenses).post(expenses::create_expense),
        )
        .route("/expenses/{id}", get(expenses::get_expense))
        .route("/expenses/{id}/reverse", post(expenses::reverse_expense))
        // Payments
        .route(
            "/payments",
            get(payments::list_payments).post(payments::create_payment),
        )
        .route("/payments/{id}", get(payments::get_payment))
        .route("/payments/{id}/reverse", post(payments::reverse_payment))
        // Wallets
        .route("/wallets", get(wallets::list_wallets).post(wallets::create_wallet))
        .route(
            "/wallets/{id}",
            get(wallets::get_wallet)
                .patch(wallets::update_wallet)
                .delete(wallets::deactivate_wallet),
        )
        .route("/wallets/{id}/adjust", post(wallets::adjust_wallet))
        .route("/wallets/transfer", post(wallets::transfer_wallet))
        .route("/wallets/transfers/{id}/reverse", post(wallets::reverse_wallet_transfer))
        .route(
            "/wallets/{id}/transactions",
            get(wallets::list_wallet_transactions),
        )
        .route("/wallets/{id}/fund", post(wallets::fund_wallet))
        .route("/wallets/{id}/reimburse", post(wallets::reimburse_wallet))
        .route(
            "/wallets/{wallet_id}/transactions/{transaction_id}/reverse",
            post(wallets::reverse_wallet_transaction),
        )
        // Contractors
        .route(
            "/contractors",
            get(contractors::list_contractors).post(contractors::create_contractor),
        )
        .route("/contractors/{id}", get(contractors::get_contractor))
        .route("/contractors/{id}", patch(contractors::update_contractor))
        .route(
            "/contractors/{id}/compliance",
            get(contractors::list_compliance_docs),
        )
        .route(
            "/contractors/{id}/compliance",
            post(contractors::add_compliance_doc),
        )
        .route(
            "/contractors/{id}/compliance/status",
            get(contractors::compliance_status),
        )
        .route(
            "/contracts",
            get(contractors::list_contracts).post(contractors::create_contract),
        )
        .route("/contracts/{id}", get(contractors::get_contract))
        .route(
            "/contractors/advances",
            get(contractors::list_advances).post(contractors::create_advance),
        )
        .route("/contractors/advances/{id}", get(contractors::get_advance))
        .route("/contractors/advances/{id}/reverse", post(contractors::reverse_advance))
        // Claims
        .route(
            "/claims",
            get(claims::list_claims).post(claims::create_claim),
        )
        .route("/claims/{id}", get(claims::get_claim))
        .route("/claims/{id}/submit", post(claims::submit_claim))
        .route("/claims/{id}/verify", post(claims::verify_claim))
        .route(
            "/claims/{id}/finance-review",
            post(claims::finance_review_claim),
        )
        .route("/claims/{id}/post", post(claims::post_claim))
        .route("/claims/{id}/retention-release", post(claims::release_retention))
        .route("/claims/{id}/reverse", post(claims::reverse_claim))
        // Payroll attendance (new Rust policy; legacy Prisma records remain untouched)
        .route(
            "/payroll/attendance",
            get(payroll::list_attendance_records).post(payroll::create_attendance_record),
        )
        .route(
            "/payroll/attendance/{employee_id}/access-grants",
            get(attendance_access::list_employee_access_grants).post(attendance_access::grant_employee_access),
        )
        .route(
            "/payroll/attendance/access-grants/{id}",
            delete(attendance_access::revoke_employee_access_grant),
        )
        .route("/payroll/attendance/{id}", patch(payroll::revise_rejected_attendance_record))
        .route("/payroll/attendance/{id}/approve", post(payroll::approve_attendance_record))
        .route("/payroll/attendance/{id}/reject", post(payroll::reject_attendance_record))
        // Payroll
        .route(
            "/payroll/advances",
            get(payroll::list_employee_advances).post(payroll::create_employee_advance),
        )
        .route("/payroll/advances/{id}/reverse", post(payroll::reverse_employee_advance))
        .route(
            "/payroll/loans",
            get(payroll::list_employee_loans).post(payroll::create_employee_loan),
        )
        .route("/payroll/loans/{id}/reverse", post(payroll::reverse_employee_loan))
        .route(
            "/payroll/loans/{id}/repayments",
            get(payroll::list_employee_loan_repayments).post(payroll::create_employee_loan_repayment),
        )
        .route(
            "/payroll/loans/{loan_id}/repayments/{repayment_id}/reverse",
            post(payroll::reverse_employee_loan_repayment),
        )
        .route(
            "/payroll/employees",
            get(payroll::list_employees).post(payroll::create_employee),
        )
        .route("/payroll/employees/{id}", get(payroll::get_employee))
        .route(
            "/payroll/employees/{employee_id}/assignments",
            get(payroll::list_employee_project_assignments)
                .post(payroll::create_employee_project_assignment),
        )
        .route(
            "/payroll/employees/{employee_id}/assignments/{assignment_id}/end",
            post(payroll::end_employee_project_assignment),
        )
        .route(
            "/payroll/runs",
            get(payroll::list_payroll_runs).post(payroll::create_payroll_run),
        )
        .route("/payroll/runs/generate", post(payroll::generate_payroll_run))
        .route("/payroll/summary", get(payroll::get_payroll_summary))
        .route("/payroll/runs/{id}", get(payroll::get_payroll_run))
        .route("/payroll/runs/{id}/lines/{line_id}", patch(payroll::patch_payroll_line))
        .route("/payroll/runs/{id}/approve", post(payroll::approve_payroll_run))
        .route("/payroll/runs/{id}/post", post(payroll::post_payroll_run))
        .route("/payroll/runs/{id}/reverse", post(payroll::reverse_payroll_run))
        .route("/payroll/pay", post(payroll::pay_payroll))
        .route(
            "/payroll/payments",
            get(payroll::list_payroll_payments),
        )
        .route("/payroll/payments/{id}/reverse", post(payroll::reverse_payroll_payment))
        // Suppliers
        .route(
            "/suppliers",
            get(procurement::list_suppliers).post(procurement::create_supplier),
        )
        .route(
            "/suppliers/{id}",
            get(procurement::get_supplier).patch(procurement::update_supplier),
        )
        // Procurement
        .route(
            "/purchase-orders",
            get(procurement::list_purchase_orders).post(procurement::create_purchase_order),
        )
        .route(
            "/purchase-orders/{id}",
            get(procurement::get_purchase_order),
        )
        .route(
            "/purchase-orders/{id}/approve",
            post(procurement::approve_purchase_order),
        )
        .route(
            "/goods-receipts",
            get(procurement::list_goods_receipts).post(procurement::create_goods_receipt),
        )
        .route(
            "/goods-receipts/{id}",
            get(procurement::get_goods_receipt),
        )
        .route(
            "/goods-receipts/{id}/reverse",
            post(procurement::reverse_goods_receipt),
        )
        .route(
            "/supplier-invoices",
            get(procurement::list_supplier_invoices).post(procurement::create_supplier_invoice),
        )
        .route(
            "/supplier-invoices/{id}",
            get(procurement::get_supplier_invoice),
        )
        .route(
            "/supplier-invoices/{id}/post",
            post(procurement::post_supplier_invoice),
        )
        .route(
            "/supplier-invoices/{id}/reverse",
            post(procurement::reverse_supplier_invoice),
        )
        // Inventory
        .route(
            "/inventory/items",
            get(inventory::list_items).post(inventory::create_item),
        )
        .route(
            "/inventory/items/{id}",
            get(inventory::get_item).patch(inventory::update_item),
        )
        .route(
            "/inventory/warehouses",
            get(inventory::list_warehouses).post(inventory::create_warehouse),
        )
        .route("/inventory/moves", get(inventory::list_moves))
        .route(
            "/inventory/equipment-issues",
            get(inventory::list_equipment_issues).post(inventory::create_equipment_issue),
        )
        .route("/inventory/equipment-issues/report", get(inventory::equipment_issue_report))
        .route("/inventory/equipment-issues/{id}/reverse", post(inventory::reverse_equipment_issue))
        .route("/inventory/opening-balances", post(inventory::create_opening_stock))
        .route("/inventory/moves/{id}/reverse", post(inventory::reverse_stock_movement))
        .route("/inventory/issues", post(inventory::issue_stock))
        .route("/inventory/adjustments", post(inventory::adjust_stock))
        .route("/inventory/on-hand", get(inventory::on_hand))
        // Fixed assets
        .route(
            "/assets/categories",
            get(assets::list_categories).post(assets::create_category),
        )
        .route(
            "/assets",
            get(assets::list_assets).post(assets::create_asset),
        )
        .route("/assets/register", get(assets::asset_register))
        .route("/assets/{id}", get(assets::get_asset))
        .route(
            "/assets/depreciation-runs",
            get(assets::list_depreciation_runs).post(assets::create_depreciation_run),
        )
        .route(
            "/assets/depreciation-runs/{id}",
            get(assets::get_depreciation_run),
        )
        .route(
            "/assets/depreciation-runs/{id}/reverse",
            post(assets::reverse_depreciation_run),
        )
        .route("/assets/{id}/dispose", post(assets::dispose_asset))
        .route("/assets/{id}/reverse-acquisition", post(assets::reverse_asset_acquisition))
        .route("/assets/{id}/reverse-disposal", post(assets::reverse_asset_disposal))
        // Reports
        .route("/reports/trial-balance", get(reports::trial_balance))
        .route("/reports/income-statement", get(reports::income_statement))
        .route("/reports/balance-sheet", get(reports::balance_sheet))
        .route("/reports/project-pnl", get(reports::project_pnl))
        .route("/reports/general-ledger", get(reports::general_ledger))
        .route("/reports/kpis", get(reports::kpis))
        // Subledger reconciliation
        .route("/reports/reconciliation", get(reports::reconciliation_full))
        .route(
            "/reports/reconciliation/supplier",
            get(reports::reconciliation_supplier),
        )
        .route(
            "/reports/reconciliation/contractor",
            get(reports::reconciliation_contractor),
        )
        .route(
            "/reports/reconciliation/retention",
            get(reports::reconciliation_retention),
        )
        .route(
            "/reports/reconciliation/salary",
            get(reports::reconciliation_salary),
        )
        .route(
            "/reports/reconciliation/employee-loans",
            get(reports::reconciliation_employee_loans),
        )
        .route(
            "/reports/reconciliation/advances",
            get(reports::reconciliation_advances),
        )
        .route(
            "/reports/reconciliation/wallets",
            get(reports::reconciliation_wallets),
        )
}
