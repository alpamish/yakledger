//! Route-level regression for reversing a posted claim that settles equipment consumption.
//! The test calls the actual claims::reverse_claim handler, then proves the issue
//! can be settled against a later claim without losing the original deduction history.

use axum::{extract::{Path, Query, State}, Json};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_accounting::{accounts, posting};
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::{assets, claims, contractors, inventory, journals::ReverseJournal},
};
use yl_core::{
    account_role::AccountRole,
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
    Currency, MoneyMinor,
};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType};

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
    else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED")
            .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
        {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(
        PgPoolOptions::new()
            .max_connections(4)
            .connect(&url)
            .await
            .expect("connect isolated PostgreSQL test database"),
    )
}

fn journal_command(
    company_id: Uuid,
    project_id: Uuid,
    cost_center_id: Uuid,
    source_type: &str,
    source_id: Uuid,
    journal_type: JournalType,
    debit: AccountRole,
    credit: AccountRole,
) -> JournalCommand {
    let amount = MoneyMinor::new(1_200);
    JournalCommand {
        company_id,
        journal_type,
        posting_date: NaiveDate::from_ymd_opt(2026, 2, 5).unwrap(),
        source_type: source_type.to_string(),
        source_id,
        reversal_of_id: None,
        description: "Equipment issue claim reversal integration fixture".to_string(),
        currency: Currency::AFN,
        lines: vec![
            JournalLineCommand::debit(debit, amount)
                .with_dimensions(Some(project_id), Some(cost_center_id)),
            JournalLineCommand::credit(credit, amount)
                .with_dimensions(Some(project_id), Some(cost_center_id)),
        ],
    }
}

#[tokio::test]
async fn reverse_claim_handler_releases_equipment_issue_and_preserves_history_for_resettlement() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let mut tx = pool.begin().await.expect("begin fixture transaction");

    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("EQ-API-{suffix}"))
    .bind(format!("Equipment API reversal {suffix}"))
    .fetch_one(&mut *tx).await.expect("insert company");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Equipment API Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("equipment-api-{suffix}@test.invalid"))
    .fetch_one(&mut *tx).await.expect("insert actor");
    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Equipment API Cost Center') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EQ-API-CC-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert cost center");
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Equipment API Project', 'AFN', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EQ-API-P-{suffix}"))
    .bind(cost_center_id)
    .fetch_one(&mut *tx).await.expect("insert project");

    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', 'Equipment API Contractor') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&mut *tx).await.expect("insert contractor partner");
    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Equipment API Contractor', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EQ-API-C-{suffix}"))
    .bind(partner_id)
    .fetch_one(&mut *tx).await.expect("insert contractor");
    sqlx::query("INSERT INTO core.business_partner_role (company_id, business_partner_id, role_code) VALUES ($1, $2, 'CONTRACTOR')")
        .bind(company_id).bind(partner_id).execute(&mut *tx).await.expect("insert contractor role");
    sqlx::query("INSERT INTO core.business_partner_source_link (company_id, business_partner_id, source_system, source_type, source_id, link_status) VALUES ($1, $2, 'YAKLEDGER_RUST', 'CONTRACTOR', $3, 'LINKED')")
        .bind(company_id).bind(partner_id).bind(contractor_id.to_string())
        .execute(&mut *tx).await.expect("insert contractor source link");
    let contract_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contract (company_id, contractor_id, project_id, contract_no, title, start_date) VALUES ($1, $2, $3, $4, 'Equipment API Contract', DATE '2026-01-01') RETURNING id",
    )
    .bind(company_id).bind(contractor_id).bind(project_id).bind(format!("EQ-API-CON-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert contract");
    let foreign_partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', 'Foreign Recovery Contractor') RETURNING id",
    )
    .bind(company_id).fetch_one(&mut *tx).await.expect("insert foreign recovery partner");
    let foreign_contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Foreign Recovery Contractor', $3) RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-FOREIGN-{suffix}")).bind(foreign_partner_id)
    .fetch_one(&mut *tx).await.expect("insert foreign recovery contractor");

    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-FY-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert fiscal year");
    sqlx::query(
        "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 2, DATE '2026-02-01', DATE '2026-02-28')",
    )
    .bind(company_id).bind(fiscal_year_id).execute(&mut *tx).await.expect("insert open accounting period");
    accounts::seed_chart(&mut tx, company_id).await.expect("seed chart of accounts");

    let category_id: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.asset_category (company_id, code, name, useful_life_months) VALUES ($1, $2, 'Equipment API Category', 60) RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-CAT-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert asset category");
    let cash = accounts::resolve_role(&mut tx, company_id, AccountRole::Cash).await.expect("resolve cash");
    let asset_id: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.fixed_asset (company_id, asset_no, name, category_id, acquisition_date, cost_minor, useful_life_months, cash_account_id, project_id, cost_center_id, created_by) VALUES ($1, $2, 'API lifecycle excavator', $3, DATE '2026-01-01', 500000, 60, $4, $5, $6, $7) RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-ASSET-{suffix}")).bind(category_id)
    .bind(cash.id).bind(project_id).bind(cost_center_id).bind(user_id)
    .fetch_one(&mut *tx).await.expect("insert fixed asset");

    let item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, category, unit, inventory_role) VALUES ($1, $2, 'Diesel API', 'FUEL', 'L', 'FUEL') RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-ITEM-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert fuel item");
    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Equipment API Warehouse') RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-WH-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert warehouse");

    let stock_source_id = Uuid::now_v7();
    let stock_journal = posting::post(
        &mut tx,
        user_id,
        &journal_command(
            company_id, project_id, cost_center_id, "STOCK_ISSUE", stock_source_id,
            JournalType::Stock, AccountRole::ConstructionCostFuel, AccountRole::InventoryFuel,
        ),
    ).await.expect("post stock issue journal");
    let stock_move_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.stock_move (company_id, move_no, move_date, item_id, warehouse_id, movement_type, quantity, value_minor, project_id, cost_center_id, journal_id, source_type, source_id, description) VALUES ($1, $2, DATE '2026-02-05', $3, $4, 'ISSUE', -2, -1200, $5, $6, $7, 'STOCK_ISSUE', $8, 'Diesel issued to excavator') RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-SM-{suffix}")).bind(item_id).bind(warehouse_id)
    .bind(project_id).bind(cost_center_id).bind(stock_journal.entry.id).bind(stock_source_id)
    .fetch_one(&mut *tx).await.expect("insert stock movement");

    let advance_id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO contractors.contractor_advance (id, company_id, contractor_id, project_id, advance_no, advance_date, amount_minor, recovered_minor, status, cash_account_id, created_by, posted_at) VALUES ($1, $2, $3, $4, $5, DATE '2026-01-15', 1000, 300, 'PARTIALLY_RECOVERED', $6, $7, now())",
    )
    .bind(advance_id).bind(company_id).bind(contractor_id).bind(project_id)
    .bind(format!("EQ-API-ADV-{suffix}")).bind(cash.id).bind(user_id)
    .execute(&mut *tx).await.expect("insert partially recovered advance");

    let first_claim_id = Uuid::now_v7();
    let fuel_expense = accounts::resolve_role(&mut tx, company_id, AccountRole::ConstructionCostFuel).await.expect("resolve fuel expense");
    let inserted_claim_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.claim (id, company_id, claim_no, contract_id, contractor_id, project_id, cost_center_id, period_start, period_end, status, gross_minor, advance_recovery_minor, deductions_minor, net_minor) VALUES ($1, $2, $3, $4, $5, $6, $7, DATE '2026-02-01', DATE '2026-02-28', 'DRAFT', 5000, 300, 1200, 3500) RETURNING id",
    )
    .bind(first_claim_id).bind(company_id).bind(format!("EQ-API-CLM1-{suffix}")).bind(contract_id)
    .bind(contractor_id).bind(project_id).bind(cost_center_id)
    .fetch_one(&mut *tx).await.expect("insert draft first claim");
    assert_eq!(inserted_claim_id, first_claim_id);
    sqlx::query(
        "INSERT INTO contractors.claim_line (company_id, claim_id, line_no, account_id, description, amount_minor, cost_center_id) VALUES ($1, $2, 1, $3, 'Gross construction cost', 5000, $4)",
    )
    .bind(company_id).bind(first_claim_id).bind(fuel_expense.id).bind(cost_center_id)
    .execute(&mut *tx).await.expect("insert claim gross line");

    let mut first_claim_command = journal_command(
        company_id, project_id, cost_center_id, "CLAIM", first_claim_id,
        JournalType::Claim, AccountRole::ConstructionCostFuel, AccountRole::AccountsPayableContractor,
    );
    // Mirror the production claim journal: gross expense/payable plus the
    // deduction pair (Dr contractor payable / Cr deduction account).
    first_claim_command.lines = vec![
        JournalLineCommand::debit(AccountRole::ConstructionCostFuel, MoneyMinor::new(5_000))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
        JournalLineCommand::credit(AccountRole::AccountsPayableContractor, MoneyMinor::new(5_000))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
        JournalLineCommand::debit(AccountRole::AccountsPayableContractor, MoneyMinor::new(1_200))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
        JournalLineCommand::credit(AccountRole::ConstructionCostFuel, MoneyMinor::new(1_200))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
        JournalLineCommand::debit(AccountRole::AccountsPayableContractor, MoneyMinor::new(300))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
        JournalLineCommand::credit(AccountRole::ContractorAdvance, MoneyMinor::new(300))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
    ];
    let first_claim_journal = posting::post(&mut tx, user_id, &first_claim_command)
        .await.expect("post first claim journal");
    sqlx::query(
        "UPDATE contractors.claim SET status='POSTED', journal_id=$3, posted_at=now(), version=version+1 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id).bind(first_claim_id).bind(first_claim_journal.entry.id)
    .execute(&mut *tx).await.expect("post first claim document");
    sqlx::query(
        "INSERT INTO contractors.claim_advance_recovery (company_id, claim_id, advance_id, amount_minor) VALUES ($1, $2, $3, 300)",
    )
    .bind(company_id).bind(first_claim_id).bind(advance_id)
    .execute(&mut *tx).await.expect("record claim advance recovery");

    let issue_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.equipment_issue (company_id, stock_move_id, fixed_asset_id, issue_date, contractor_id, settlement_mode, recoverable_minor, usage_kind, usage_reading, usage_delta, settled_claim_id, created_by) VALUES ($1, $2, $3, DATE '2026-02-05', $4, 'CONTRACTOR_DEDUCTION', 1200, 'HOURS', 100, 0, $5, $6) RETURNING id",
    )
    .bind(company_id).bind(stock_move_id).bind(asset_id).bind(contractor_id).bind(first_claim_id).bind(user_id)
    .fetch_one(&mut *tx).await.expect("insert settled equipment issue");
    sqlx::query(
        "INSERT INTO contractors.claim_deduction (company_id, claim_id, line_no, account_id, description, amount_minor, cost_center_id, equipment_issue_id) VALUES ($1, $2, 1, $3, 'Equipment diesel recovery', 1200, $4, $5)",
    )
    .bind(company_id).bind(first_claim_id).bind(fuel_expense.id).bind(cost_center_id).bind(issue_id)
    .execute(&mut *tx).await.expect("insert equipment deduction");

    let second_claim_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.claim (company_id, claim_no, contract_id, contractor_id, project_id, cost_center_id, period_start, period_end, status, gross_minor, net_minor) VALUES ($1, $2, $3, $4, $5, $6, DATE '2026-03-01', DATE '2026-03-31', 'DRAFT', 5000, 5000) RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-CLM2-{suffix}")).bind(contract_id)
    .bind(contractor_id).bind(project_id).bind(cost_center_id)
    .fetch_one(&mut *tx).await.expect("insert second claim");

    tx.commit().await.expect("commit fixture");

    // A stock movement assigned to equipment must not be reversed while the
    // equipment issue still references it. This exercises the source-aware
    // inventory endpoint and the lower-level accounting reversal guard.
    let reversal_actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("equipment-api-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "inventory:adjust".to_string(),
            "accounting:reverse".to_string(),
        ]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let protected_reversal = inventory::reverse_stock_movement(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        reversal_actor,
        Path(stock_move_id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()),
            reason: "Must preserve equipment issue journal".to_string(),
        }),
    ).await;
    assert!(
        matches!(&protected_reversal, Err(AppError::Conflict(_))),
        "equipment-linked stock movement reversal must conflict: {protected_reversal:?}"
    );
    let (protected_status, protected_reversals): (String, i64) = sqlx::query_as(
        "SELECT je.status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry reversal WHERE reversal.company_id = je.company_id AND reversal.reversal_of_id = je.id) FROM accounting.journal_entry je WHERE je.company_id = $1 AND je.id = $2",
    )
    .bind(company_id)
    .bind(stock_journal.entry.id)
    .fetch_one(&pool)
    .await
    .expect("verify equipment stock journal remains posted");
    assert_eq!(protected_status, "POSTED");
    assert_eq!(protected_reversals, 0);

    let state = AppState { pool: pool.clone(), config: Config::default() };

    // A deduction on a posted claim is recognized as recovered before the
    // claim reversal below archives that deduction.
    let posted_report_actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("equipment-api-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec!["inventory:view".to_string()]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let posted_report = inventory::equipment_issue_report(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        posted_report_actor,
        Query(inventory::EquipmentIssueReportQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: Some(contractor_id),
            from: Some(NaiveDate::from_ymd_opt(2026, 2, 1).unwrap()),
            to: Some(NaiveDate::from_ymd_opt(2026, 2, 28).unwrap()),
            limit: Some(1),
            offset: Some(0),
        }),
    )
    .await
    .expect("load posted-claim equipment recovery report");
    assert_eq!(posted_report.0.rows.len(), 1);
    assert_eq!(posted_report.0.total_count, 1);
    assert_eq!(posted_report.0.totals.recovered_minor, 1_200);
    assert_eq!(posted_report.0.rows[0].recovered_minor, 1_200);

    let actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("equipment-api-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec!["contractors:claims:reverse".to_string()]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });

    // A damaged deduction ledger must block reversal instead of silently
    // restoring a partial amount while reversing the full claim journal.
    sqlx::query(
        "INSERT INTO contractors.claim_deduction (company_id, claim_id, line_no, account_id, description, amount_minor, cost_center_id) VALUES ($1, $2, 2, $3, 'Corrupt aggregate mismatch', 1, $4)",
    )
    .bind(company_id)
    .bind(first_claim_id)
    .bind(fuel_expense.id)
    .bind(cost_center_id)
    .execute(&pool)
    .await
    .expect("insert extra deduction fixture for fail-closed assertion");
    let inconsistent = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()),
        Path(first_claim_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()),
            reason: Some("reject inconsistent claim deductions".to_string()),
        }),
    ).await;
    assert!(
        matches!(&inconsistent, Err(AppError::Conflict(_))),
        "claim reversal must reject a deduction ledger mismatch: {inconsistent:?}",
    );
    sqlx::query(
        "DELETE FROM contractors.claim_deduction WHERE company_id = $1 AND claim_id = $2 AND line_no = 2 AND description = 'Corrupt aggregate mismatch'",
    )
    .bind(company_id)
    .bind(first_claim_id)
    .execute(&pool)
    .await
    .expect("remove extra deduction fixture");

    // Draft allocations are reservations too: they must not be left
    // pointing at a claim that has already been reversed.
    let draft_payment_id: Uuid = sqlx::query_scalar(
        "INSERT INTO payments.payment (company_id, payment_no, direction, party_type, party_id, payment_date, cash_account_id, total_minor, unallocated_minor, currency, method, status, created_by) VALUES ($1, $2, 'PAY', 'CONTRACTOR', $3, DATE '2026-02-15', $4, 500, 0, 'AFN', 'CASH', 'DRAFT', $5) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EQ-API-DRAFT-PAY-{suffix}"))
    .bind(contractor_id)
    .bind(cash.id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert draft payment with claim allocation");
    sqlx::query(
        "INSERT INTO payments.payment_allocation (payment_id, target_type, target_id, amount_minor) VALUES ($1, 'CLAIM', $2, 500)",
    )
    .bind(draft_payment_id)
    .bind(first_claim_id)
    .execute(&pool)
    .await
    .expect("insert draft claim payment allocation");
    let draft_payment_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()),
        Path(first_claim_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()),
            reason: Some("reject draft claim payment allocation".to_string()),
        }),
    ).await;
    assert!(
        matches!(&draft_payment_mismatch, Err(AppError::Conflict(_))),
        "claim reversal must reject draft payment allocations: {draft_payment_mismatch:?}",
    );
    sqlx::query("DELETE FROM payments.payment WHERE company_id = $1 AND id = $2")
        .bind(company_id)
        .bind(draft_payment_id)
        .execute(&pool)
        .await
        .expect("remove draft payment mismatch fixture");

    // A posted payment allocation must block claim reversal even if the
    // denormalized claim.paid_minor balance is stale and still says zero.
    let mismatched_payment_id: Uuid = sqlx::query_scalar(
        "INSERT INTO payments.payment (company_id, payment_no, direction, party_type, party_id, payment_date, cash_account_id, total_minor, unallocated_minor, currency, method, status, created_by, posted_at) VALUES ($1, $2, 'PAY', 'CONTRACTOR', $3, DATE '2026-02-15', $4, 500, 0, 'AFN', 'CASH', 'POSTED', $5, now()) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EQ-API-PAY-{suffix}"))
    .bind(contractor_id)
    .bind(cash.id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert posted payment with stale claim balance");
    sqlx::query(
        "INSERT INTO payments.payment_allocation (payment_id, target_type, target_id, amount_minor) VALUES ($1, 'CLAIM', $2, 500)",
    )
    .bind(mismatched_payment_id)
    .bind(first_claim_id)
    .execute(&pool)
    .await
    .expect("insert claim payment allocation");
    let payment_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()),
        Path(first_claim_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()),
            reason: Some("reject claim payment allocation mismatch".to_string()),
        }),
    ).await;
    assert!(
        matches!(&payment_mismatch, Err(AppError::Conflict(_))),
        "claim reversal must reject posted payment allocations missing from paid_minor: {payment_mismatch:?}",
    );
    sqlx::query("DELETE FROM payments.payment WHERE company_id = $1 AND id = $2")
        .bind(company_id)
        .bind(mismatched_payment_id)
        .execute(&pool)
        .await
        .expect("remove payment mismatch fixture");

    // A balanced journal that exceeds the claim's own source amount must
    // also fail closed; matching journal headers/lines alone is insufficient.
    let mismatch_claim_id = Uuid::now_v7();
    let mut mismatch_tx = pool.begin().await.expect("begin mismatched claim fixture");
    sqlx::query(
        "INSERT INTO contractors.claim (id, company_id, claim_no, contract_id, contractor_id, project_id, cost_center_id, period_start, period_end, status, gross_minor, deductions_minor, net_minor) VALUES ($1, $2, $3, $4, $5, $6, $7, DATE '2026-04-01', DATE '2026-04-30', 'DRAFT', 5000, 0, 5000)",
    )
    .bind(mismatch_claim_id).bind(company_id).bind(format!("EQ-API-CLM-MISMATCH-{suffix}"))
    .bind(contract_id).bind(contractor_id).bind(project_id).bind(cost_center_id)
    .execute(&mut *mismatch_tx).await.expect("insert mismatched claim");
    sqlx::query(
        "INSERT INTO contractors.claim_line (company_id, claim_id, line_no, account_id, description, amount_minor, cost_center_id) VALUES ($1, $2, 1, $3, 'Mismatched claim gross', 5000, $4)",
    )
    .bind(company_id).bind(mismatch_claim_id).bind(fuel_expense.id).bind(cost_center_id)
    .execute(&mut *mismatch_tx).await.expect("insert mismatched claim line");
    let mut mismatch_claim_command = journal_command(
        company_id, project_id, cost_center_id, "CLAIM", mismatch_claim_id,
        JournalType::Claim, AccountRole::ConstructionCostFuel, AccountRole::AccountsPayableContractor,
    );
    mismatch_claim_command.lines = vec![
        JournalLineCommand::debit(AccountRole::ConstructionCostFuel, MoneyMinor::new(6_000))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
        JournalLineCommand::credit(AccountRole::AccountsPayableContractor, MoneyMinor::new(6_000))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
    ];
    let mismatch_claim_journal = posting::post(
        &mut mismatch_tx, user_id, &mismatch_claim_command,
    ).await.expect("post balanced but mismatched claim journal");
    sqlx::query(
        "UPDATE contractors.claim SET status='POSTED', journal_id=$3, posted_at=now(), version=version+1 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id).bind(mismatch_claim_id).bind(mismatch_claim_journal.entry.id)
    .execute(&mut *mismatch_tx).await.expect("post mismatched claim source");
    mismatch_tx.commit().await.expect("commit mismatched claim fixture");
    let mismatch_claim_reversal = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()),
        Path(mismatch_claim_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 4, 22).unwrap()),
            reason: Some("reject claim journal amount mismatch".to_string()),
        }),
    ).await;
    assert!(
        matches!(&mismatch_claim_reversal, Err(AppError::Conflict(message)) if message.contains("source document")),
        "claim reversal must reject a balanced but mismatched source journal: {mismatch_claim_reversal:?}",
    );
    let (mismatch_claim_status, mismatch_journal_status, mismatch_reversal_count): (String, String, i64) = sqlx::query_as(
        "SELECT c.status, je.status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.company_id=je.company_id AND r.reversal_of_id=je.id) FROM contractors.claim c JOIN accounting.journal_entry je ON je.company_id=c.company_id AND je.id=c.journal_id WHERE c.company_id=$1 AND c.id=$2",
    )
    .bind(company_id).bind(mismatch_claim_id).fetch_one(&pool).await.expect("read unchanged mismatched claim");
    assert_eq!(mismatch_claim_status, "POSTED");
    assert_eq!(mismatch_journal_status, "POSTED");
    assert_eq!(mismatch_reversal_count, 0);

    // Denormalized advance balances must reconcile with all active recovery rows.
    sqlx::query("UPDATE contractors.contractor_advance SET recovered_minor = 500 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(advance_id).execute(&pool).await.expect("corrupt recovered aggregate");
    let aggregate_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()), Path(first_claim_id),
        Json(ReverseJournal { reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()), reason: Some("reject advance aggregate mismatch".to_string()) }),
    ).await;
    assert!(matches!(&aggregate_mismatch, Err(AppError::Conflict(_))),
        "claim reversal must reject a mismatched advance recovery aggregate: {aggregate_mismatch:?}");
    sqlx::query("UPDATE contractors.contractor_advance SET recovered_minor = 300 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(advance_id).execute(&pool).await.expect("restore recovered aggregate");

    // A recovery cannot restore another contractor's advance, even within the same company/project.
    sqlx::query("UPDATE contractors.contractor_advance SET contractor_id = $3 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(advance_id).bind(foreign_contractor_id)
        .execute(&pool).await.expect("corrupt advance contractor link");
    let contractor_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()), Path(first_claim_id),
        Json(ReverseJournal { reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()), reason: Some("reject foreign contractor advance".to_string()) }),
    ).await;
    assert!(matches!(&contractor_mismatch, Err(AppError::Conflict(_))),
        "claim reversal must reject a foreign contractor advance: {contractor_mismatch:?}");
    sqlx::query("UPDATE contractors.contractor_advance SET contractor_id = $3 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(advance_id).bind(contractor_id)
        .execute(&pool).await.expect("restore advance contractor link");

    // An advance explicitly assigned to a different same-company contract
    // must not be restored against this claim, even when contractor/project match.
    let other_contract_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contract (company_id, contractor_id, project_id, contract_no, title, start_date) VALUES ($1, $2, $3, $4, 'Other advance contract', DATE '2026-01-01') RETURNING id",
    )
    .bind(company_id).bind(contractor_id).bind(project_id)
    .bind(format!("EQ-API-OTHER-CON-{}-{}", suffix, Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("insert alternate same-contractor contract");
    sqlx::query("UPDATE contractors.contractor_advance SET contract_id = $3 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(advance_id).bind(other_contract_id)
        .execute(&pool).await.expect("assign advance to a different contract");
    let advance_contract_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()), Path(first_claim_id),
        Json(ReverseJournal { reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()), reason: Some("reject advance contract mismatch".to_string()) }),
    ).await;
    assert!(matches!(&advance_contract_mismatch, Err(AppError::Conflict(message)) if message.contains("contract")),
        "claim reversal must reject an advance assigned to another contract: {advance_contract_mismatch:?}");
    sqlx::query("UPDATE contractors.contractor_advance SET contract_id = NULL WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(advance_id)
        .execute(&pool).await.expect("restore uncontracted advance");

    // The claim's own contract must also agree with its denormalized
    // contractor/project dimensions; tenant-valid foreign keys alone are not enough.
    let foreign_contract_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contract (company_id, contractor_id, project_id, contract_no, title, start_date) VALUES ($1, $2, $3, $4, 'Foreign contractor contract', DATE '2026-01-01') RETURNING id",
    )
    .bind(company_id).bind(foreign_contractor_id).bind(project_id)
    .bind(format!("EQ-API-FOREIGN-CON-{suffix}"))
    .fetch_one(&pool).await.expect("insert foreign contractor contract");
    sqlx::query("UPDATE contractors.claim SET contract_id = $3 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(first_claim_id).bind(foreign_contract_id)
        .execute(&pool).await.expect("corrupt claim contract relationship");
    let claim_contract_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()), Path(first_claim_id),
        Json(ReverseJournal { reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()), reason: Some("reject claim contract mismatch".to_string()) }),
    ).await;
    assert!(matches!(&claim_contract_mismatch, Err(AppError::Conflict(message)) if message.contains("claim contract")),
        "claim reversal must reject a contract belonging to another contractor: {claim_contract_mismatch:?}");
    sqlx::query("UPDATE contractors.claim SET contract_id = $3 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(first_claim_id).bind(contract_id)
        .execute(&pool).await.expect("restore claim contract");

    // A tenant-valid equipment issue with a tampered recoverable amount
    // must not be released by claim reversal.
    sqlx::query(
        "UPDATE inventory.equipment_issue SET recoverable_minor = recoverable_minor + 1 WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id).bind(issue_id).execute(&pool).await.expect("tamper equipment issue recovery amount");
    let equipment_source_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()), Path(first_claim_id),
        Json(ReverseJournal { reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()), reason: Some("reject equipment source mismatch".to_string()) }),
    ).await;
    assert!(matches!(&equipment_source_mismatch, Err(AppError::Conflict(message)) if message.contains("equipment issue deduction")),
        "claim reversal must reject a mismatched equipment source amount: {equipment_source_mismatch:?}");
    sqlx::query(
        "UPDATE inventory.equipment_issue ei SET recoverable_minor = cd.amount_minor FROM contractors.claim_deduction cd WHERE ei.company_id = cd.company_id AND ei.id = cd.equipment_issue_id AND cd.company_id = $1 AND cd.claim_id = $2",
    )
    .bind(company_id).bind(first_claim_id).execute(&pool).await.expect("restore equipment issue recovery amount");

    // An active recovery row linked to a draft claim is corrupt history and
    // must block reversal of another claim sharing the same advance.
    sqlx::query(
        "INSERT INTO contractors.claim_advance_recovery (company_id, claim_id, advance_id, amount_minor) VALUES ($1, $2, $3, 1)",
    )
    .bind(company_id).bind(second_claim_id).bind(advance_id)
    .execute(&pool).await.expect("insert recovery linked to draft claim");
    let draft_recovery_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()), Path(first_claim_id),
        Json(ReverseJournal { reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()), reason: Some("reject active recovery linked to draft claim".to_string()) }),
    ).await;
    assert!(matches!(&draft_recovery_mismatch, Err(AppError::Conflict(message)) if message.contains("inconsistent tenant or foreign-key data")),
        "claim reversal must reject active recovery linked to a draft claim: {draft_recovery_mismatch:?}");
    sqlx::query("DELETE FROM contractors.claim_advance_recovery WHERE company_id = $1 AND claim_id = $2 AND advance_id = $3 AND amount_minor = 1 AND reversed_at IS NULL")
        .bind(company_id).bind(second_claim_id).bind(advance_id)
        .execute(&pool).await.expect("remove corrupt draft recovery fixture");

    // A reversed advance must never be reopened by reversing an old claim.
    sqlx::query("UPDATE contractors.contractor_advance SET status = 'REVERSED' WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(advance_id).execute(&pool).await.expect("mark advance reversed");
    let reversed_advance_mismatch = claims::reverse_claim(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()), Path(first_claim_id),
        Json(ReverseJournal { reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()), reason: Some("reject reversed advance recovery".to_string()) }),
    ).await;
    assert!(matches!(&reversed_advance_mismatch, Err(AppError::Conflict(_))),
        "claim reversal must not reopen a reversed advance: {reversed_advance_mismatch:?}");
    sqlx::query("UPDATE contractors.contractor_advance SET status = 'PARTIALLY_RECOVERED' WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(advance_id).execute(&pool).await.expect("restore advance status");

    let response = claims::reverse_claim(
        State(state),
        actor,
        Path(first_claim_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()),
            reason: Some("reverse equipment deduction claim".to_string()),
        }),
    ).await.expect("reverse posted claim through actual route handler");
    assert_eq!(response.0.status, "REVERSED");
    assert_eq!(response.0.retention_released_minor, 0);

    let (advance_recovered, advance_status): (i64, String) = sqlx::query_as(
        "SELECT recovered_minor, status FROM contractors.contractor_advance WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id).bind(advance_id).fetch_one(&pool).await.expect("read restored contractor advance");
    assert_eq!(advance_recovered, 0);
    assert_eq!(advance_status, "OPEN");
    let (recovery_count, reversed_recovery_count): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*)::bigint, COUNT(*) FILTER (WHERE reversed_at IS NOT NULL)::bigint FROM contractors.claim_advance_recovery WHERE company_id = $1 AND claim_id = $2",
    )
    .bind(company_id).bind(first_claim_id).fetch_one(&pool).await.expect("read advance recovery audit");
    assert_eq!(recovery_count, 1);
    assert_eq!(reversed_recovery_count, 1);

    let (settled_claim, issue_version): (Option<Uuid>, i32) = sqlx::query_as(
        "SELECT settled_claim_id, version FROM inventory.equipment_issue WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id).bind(issue_id).fetch_one(&pool).await.expect("read released issue");
    assert_eq!(settled_claim, None);
    assert_eq!(issue_version, 2);

    let (old_history, old_reversed): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*)::bigint, COUNT(*) FILTER (WHERE reversed_at IS NOT NULL)::bigint FROM contractors.claim_deduction WHERE company_id = $1 AND equipment_issue_id = $2",
    )
    .bind(company_id).bind(issue_id).fetch_one(&pool).await.expect("read archived deduction history");
    assert_eq!(old_history, 1);
    assert_eq!(old_reversed, 1);

    sqlx::query("UPDATE inventory.equipment_issue SET settled_claim_id = $1, version = version + 1 WHERE company_id = $2 AND id = $3 AND settled_claim_id IS NULL")
        .bind(second_claim_id).bind(company_id).bind(issue_id)
        .execute(&pool).await.expect("re-settle issue against second claim");
    sqlx::query(
        "INSERT INTO contractors.claim_deduction (company_id, claim_id, line_no, account_id, description, amount_minor, cost_center_id, equipment_issue_id) VALUES ($1, $2, 1, $3, 'Equipment diesel recovery after claim reversal', 1200, $4, $5)",
    )
    .bind(company_id).bind(second_claim_id).bind(fuel_expense.id).bind(cost_center_id).bind(issue_id)
    .execute(&pool).await.expect("insert second claim equipment deduction");

    let (history_count, active_count, reversed_count, current_claim): (i64, i64, i64, Option<Uuid>) = sqlx::query_as(
        "SELECT COUNT(cd.*)::bigint, COUNT(*) FILTER (WHERE cd.reversed_at IS NULL)::bigint, COUNT(*) FILTER (WHERE cd.reversed_at IS NOT NULL)::bigint, (SELECT settled_claim_id FROM inventory.equipment_issue WHERE company_id = $1 AND id = $2) FROM contractors.claim_deduction cd WHERE cd.company_id = $1 AND cd.equipment_issue_id = $2",
    )
    .bind(company_id).bind(issue_id).fetch_one(&pool).await.expect("read re-settled equipment history");
    assert_eq!(history_count, 2);
    assert_eq!(active_count, 1);
    assert_eq!(reversed_count, 1);
    assert_eq!(current_claim, Some(second_claim_id));

    // Ensure the claim journal was reversed exactly once; the stock-issue
    // journal remains posted because the equipment issue still references it.
    let (original_status, reversal_count, stock_status): (String, i64, String) = sqlx::query_as(
        "SELECT cj.status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id = $1 AND reversal_of_id = cj.id), sj.status FROM accounting.journal_entry cj CROSS JOIN accounting.journal_entry sj WHERE cj.company_id = $1 AND cj.id = $2 AND sj.id = $3",
    )
    .bind(company_id).bind(first_claim_journal.entry.id).bind(stock_journal.entry.id)
    .fetch_one(&pool).await.expect("verify journal states");
    assert_eq!(original_status, "REVERSED");
    assert_eq!(reversal_count, 1);
    assert_eq!(stock_status, "POSTED");

    // Reconcile the equipment issue's signed inventory movement to the
    // posted stock journal and the expense account carrying its project cost.
    let (movement_value, journal_debit, journal_credit, fuel_expense_debit, journal_project, journal_cost_center): (i64, i64, i64, i64, Option<Uuid>, Option<Uuid>) = sqlx::query_as(
        "SELECT sm.value_minor, COALESCE(SUM(jl.debit_minor), 0)::bigint, COALESCE(SUM(jl.credit_minor), 0)::bigint, COALESCE(SUM(jl.debit_minor) FILTER (WHERE jl.account_id = $4), 0)::bigint, MIN(jl.project_id::text)::uuid, MIN(jl.cost_center_id::text)::uuid FROM inventory.stock_move sm JOIN accounting.journal_line jl ON jl.company_id = sm.company_id AND jl.journal_id = sm.journal_id WHERE sm.company_id = $1 AND sm.id = $2 AND sm.journal_id = $3 GROUP BY sm.value_minor",
    )
    .bind(company_id).bind(stock_move_id).bind(stock_journal.entry.id).bind(fuel_expense.id)
    .fetch_one(&pool).await.expect("reconcile equipment movement to posted journal");
    assert_eq!(movement_value, -1_200);
    assert_eq!(journal_debit, 1_200);
    assert_eq!(journal_credit, 1_200);
    assert_eq!(fuel_expense_debit, 1_200);
    assert_eq!(journal_project, Some(project_id));
    assert_eq!(journal_cost_center, Some(cost_center_id));

    // The active deduction is still on a DRAFT claim, so it is pending rather
    // than recovered. The report must exclude it until the claim is posted.
    let active_recovery: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM contractors.claim_deduction WHERE company_id = $1 AND equipment_issue_id = $2 AND reversed_at IS NULL",
    )
    .bind(company_id).bind(issue_id).fetch_one(&pool).await.expect("sum active equipment recovery");
    assert_eq!(active_recovery, 1_200);

    // The operational report must reconcile to the posted stock journal and
    // active (non-reversed) contractor deduction, not the capped UI lists.
    let report_actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("equipment-api-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec!["inventory:view".to_string()]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let first_history_page = inventory::list_equipment_issues(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(report_actor.0.clone()),
        Query(inventory::EquipmentIssueQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: Some(contractor_id),
            from: Some(NaiveDate::from_ymd_opt(2026, 2, 1).unwrap()),
            to: Some(NaiveDate::from_ymd_opt(2026, 2, 28).unwrap()),
            limit: Some(1),
            offset: Some(0),
        }),
    )
    .await
    .expect("load first equipment history page");
    assert_eq!(first_history_page.0.len(), 1);
    assert_eq!(first_history_page.0[0].id, issue_id);

    let second_history_page = inventory::list_equipment_issues(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(report_actor.0.clone()),
        Query(inventory::EquipmentIssueQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: Some(contractor_id),
            from: Some(NaiveDate::from_ymd_opt(2026, 2, 1).unwrap()),
            to: Some(NaiveDate::from_ymd_opt(2026, 2, 28).unwrap()),
            limit: Some(1),
            offset: Some(1),
        }),
    )
    .await
    .expect("load second equipment history page");
    assert!(second_history_page.0.is_empty(), "offset must advance beyond the only matching issue");

    // Add a second issue for the same asset/project but without a contractor.
    // This creates a second grouped report row so page boundaries and whole-filter
    // totals are exercised against real PostgreSQL aggregation.
    let mut extra_tx = pool.begin().await.expect("begin second equipment issue fixture");
    let second_stock_source_id = Uuid::now_v7();
    let second_stock_journal = posting::post(
        &mut extra_tx,
        user_id,
        &journal_command(
            company_id, project_id, cost_center_id, "STOCK_ISSUE",
            second_stock_source_id, JournalType::Stock,
            AccountRole::ConstructionCostFuel, AccountRole::InventoryFuel,
        ),
    ).await.expect("post second equipment stock issue journal");
    let second_stock_move_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.stock_move (company_id, move_no, move_date, item_id, warehouse_id, movement_type, quantity, value_minor, project_id, cost_center_id, journal_id, source_type, source_id, description) VALUES ($1, $2, DATE '2026-02-05', $3, $4, 'ISSUE', -2, -1200, $5, $6, $7, 'STOCK_ISSUE', $8, 'Second diesel issue for pagination') RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-SM2-{suffix}")).bind(item_id).bind(warehouse_id)
    .bind(project_id).bind(cost_center_id).bind(second_stock_journal.entry.id).bind(second_stock_source_id)
    .fetch_one(&mut *extra_tx).await.expect("insert second stock movement");
    let second_issue_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.equipment_issue (company_id, stock_move_id, fixed_asset_id, issue_date, contractor_id, settlement_mode, recoverable_minor, usage_kind, usage_reading, usage_delta, created_by) VALUES ($1, $2, $3, DATE '2026-02-05', NULL, 'PROJECT_COST', 0, 'HOURS', 150, 50, $4) RETURNING id",
    )
    .bind(company_id).bind(second_stock_move_id).bind(asset_id).bind(user_id)
    .fetch_one(&mut *extra_tx).await.expect("insert second equipment issue");
    extra_tx.commit().await.expect("commit second equipment issue fixture");

    // The first issue's meter reading is now historical input to the second
    // issue's persisted usage_delta. Temporarily release its claim settlement
    // so this test isolates the usage-order guard rather than the settlement guard.
    sqlx::query(
        "UPDATE inventory.equipment_issue SET settled_claim_id = NULL WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(issue_id)
    .execute(&pool)
    .await
    .expect("temporarily release first issue settlement");
    sqlx::query(
        "UPDATE contractors.claim_deduction SET reversed_at = now() WHERE company_id = $1 AND equipment_issue_id = $2 AND claim_id = $3 AND reversed_at IS NULL",
    )
    .bind(company_id)
    .bind(issue_id)
    .bind(second_claim_id)
    .execute(&pool)
    .await
    .expect("temporarily release first issue deduction");

    let usage_order_actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("equipment-usage-order-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "inventory:adjust".to_string(),
            "accounting:reverse".to_string(),
        ]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let older_usage_reversal = inventory::reverse_equipment_issue(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        usage_order_actor,
        Path(issue_id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 24).unwrap()),
            reason: "reject reversal before later meter reading".into(),
        }),
    )
    .await;
    assert!(
        matches!(&older_usage_reversal, Err(AppError::Conflict(message)) if message.contains("later active equipment usage readings")),
        "an older meter reading must not be reversed before a later active reading: {older_usage_reversal:?}",
    );

    sqlx::query(
        "UPDATE contractors.claim_deduction SET reversed_at = NULL WHERE company_id = $1 AND equipment_issue_id = $2 AND claim_id = $3",
    )
    .bind(company_id)
    .bind(issue_id)
    .bind(second_claim_id)
    .execute(&pool)
    .await
    .expect("restore first issue deduction");
    sqlx::query(
        "UPDATE inventory.equipment_issue SET settled_claim_id = $1 WHERE company_id = $2 AND id = $3",
    )
    .bind(second_claim_id)
    .bind(company_id)
    .bind(issue_id)
    .execute(&pool)
    .await
    .expect("restore first issue settlement");

    // Reconcile the warehouse/item valuation (the signed stock-ledger sum)
    // for both issues against their posted GL journals. The stock ledger must
    // decrease by 2,400 minor units while the journals carry equal debit and
    // credit totals; this catches a movement whose value drifts from GL.
    let (movement_count, valuation_minor, journal_debit, journal_credit): (i64, i64, i64, i64) =
        sqlx::query_as(
            "WITH selected_moves AS (SELECT id, journal_id, value_minor FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3 AND id IN ($4, $5)), selected_journals AS (SELECT DISTINCT journal_id FROM selected_moves), stock_totals AS (SELECT COUNT(*)::bigint AS movement_count, COALESCE(SUM(value_minor), 0)::bigint AS valuation_minor FROM selected_moves), journal_totals AS (SELECT COALESCE(SUM(jl.debit_minor), 0)::bigint AS debit_minor, COALESCE(SUM(jl.credit_minor), 0)::bigint AS credit_minor FROM selected_journals sj JOIN accounting.journal_line jl ON jl.company_id = $1 AND jl.journal_id = sj.journal_id) SELECT st.movement_count, st.valuation_minor, jt.debit_minor, jt.credit_minor FROM stock_totals st CROSS JOIN journal_totals jt",
        )
        .bind(company_id)
        .bind(item_id)
        .bind(warehouse_id)
        .bind(stock_move_id)
        .bind(second_stock_move_id)
        .fetch_one(&pool)
        .await
        .expect("reconcile inventory valuation to both posted issue journals");
    assert_eq!(movement_count, 2);
    assert_eq!(valuation_minor, -2_400);
    assert_eq!(journal_debit, 2_400);
    assert_eq!(journal_credit, 2_400);

    let report = inventory::equipment_issue_report(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(report_actor.0.clone()),
        Query(inventory::EquipmentIssueReportQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: None,
            from: Some(NaiveDate::from_ymd_opt(2026, 2, 1).unwrap()),
            to: Some(NaiveDate::from_ymd_opt(2026, 2, 28).unwrap()),
            limit: Some(1),
            offset: Some(0),
        }),
    ).await.expect("load journal-reconciled equipment report");
    assert_eq!(report.0.rows.len(), 1);
    assert_eq!(report.0.total_count, 2);
    assert_eq!(report.0.totals.issue_count, 2);
    assert_eq!(report.0.totals.issued_cost_minor, 2_400);
    assert_eq!(report.0.totals.project_cost_minor, 2_400);
    assert_eq!(report.0.totals.recoverable_minor, 1_200);
    assert_eq!(report.0.totals.recovered_minor, 0);

    let second_report_page = inventory::equipment_issue_report(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(report_actor.0.clone()),
        Query(inventory::EquipmentIssueReportQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: None,
            from: Some(NaiveDate::from_ymd_opt(2026, 2, 1).unwrap()),
            to: Some(NaiveDate::from_ymd_opt(2026, 2, 28).unwrap()),
            limit: Some(1),
            offset: Some(1),
        }),
    ).await.expect("load second equipment report page");
    assert_eq!(second_report_page.0.rows.len(), 1);
    assert_eq!(second_report_page.0.total_count, 2);
    assert_eq!(second_report_page.0.totals.issue_count, report.0.totals.issue_count);
    assert_eq!(second_report_page.0.totals.issued_cost_minor, report.0.totals.issued_cost_minor);
    assert_eq!(second_report_page.0.totals.project_cost_minor, report.0.totals.project_cost_minor);
    assert_eq!(second_report_page.0.totals.recoverable_minor, report.0.totals.recoverable_minor);
    assert_eq!(second_report_page.0.totals.recovered_minor, report.0.totals.recovered_minor);
    assert_eq!(second_report_page.0.totals.usage_delta, report.0.totals.usage_delta);
    assert_eq!(second_report_page.0.rows[0].contractor_id, None);
    assert_eq!(second_report_page.0.rows[0].issue_count, 1);

    let empty_report_page = inventory::equipment_issue_report(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(report_actor.0.clone()),
        Query(inventory::EquipmentIssueReportQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: None,
            from: Some(NaiveDate::from_ymd_opt(2026, 2, 1).unwrap()),
            to: Some(NaiveDate::from_ymd_opt(2026, 2, 28).unwrap()),
            limit: Some(1),
            offset: Some(2),
        }),
    ).await.expect("load empty equipment report page");
    assert!(empty_report_page.0.rows.is_empty());
    assert_eq!(empty_report_page.0.total_count, 2);
    assert_eq!(empty_report_page.0.totals.issue_count, report.0.totals.issue_count);
    assert_eq!(empty_report_page.0.totals.issued_cost_minor, report.0.totals.issued_cost_minor);
    assert_eq!(empty_report_page.0.totals.project_cost_minor, report.0.totals.project_cost_minor);
    assert_eq!(empty_report_page.0.totals.recoverable_minor, report.0.totals.recoverable_minor);
    assert_eq!(empty_report_page.0.totals.recovered_minor, report.0.totals.recovered_minor);
    assert_eq!(empty_report_page.0.totals.usage_delta, report.0.totals.usage_delta);
    let row = &report.0.rows[0];
    assert_eq!(row.fixed_asset_id, asset_id);
    assert_eq!(row.project_id, Some(project_id));
    assert_eq!(row.project_code.as_deref(), Some(format!("EQ-API-P-{suffix}").as_str()));
    assert_eq!(row.project_name.as_deref(), Some("Equipment API Project"));
    assert_eq!(row.contractor_id, Some(contractor_id));
    assert_eq!(row.contractor_code.as_deref(), Some(format!("EQ-API-C-{suffix}").as_str()));
    assert_eq!(row.contractor_name.as_deref(), Some("Equipment API Contractor"));
    assert_eq!(row.issue_count, 1);
    assert_eq!(row.issued_cost_minor, 1_200);
    assert_eq!(row.project_cost_minor, 1_200);
    assert_eq!(row.recoverable_minor, 1_200);
    assert_eq!(row.recovered_minor, 0);
    assert_eq!(row.usage_delta, rust_decimal::Decimal::ZERO);

    // A different company must not discover this tenant's equipment issue by
    // supplying a known asset UUID to either the history or report endpoint.
    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("EQ-FOREIGN-{suffix}"))
    .bind(format!("Equipment foreign tenant {suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert foreign tenant");
    let foreign_auth_user = AuthUser {
        user_id: Uuid::now_v7(),
        company_id: foreign_company_id,
        email: format!("equipment-foreign-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "inventory:view".to_string(),
            "assets:view".to_string(),
            "contractors:view".to_string(),
        ]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };
    let foreign_history = inventory::list_equipment_issues(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(foreign_auth_user.clone()),
        Query(inventory::EquipmentIssueQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: None,
            from: None,
            to: None,
            limit: Some(500),
            offset: None,
        }),
    )
    .await
    .expect("foreign tenant equipment history query");
    assert!(foreign_history.0.is_empty(), "foreign tenant must not see equipment issue history");
    let foreign_report = inventory::equipment_issue_report(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(foreign_auth_user.clone()),
        Query(inventory::EquipmentIssueReportQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: None,
            from: None,
            to: None,
            limit: Some(200),
            offset: Some(0),
        }),
    )
    .await
    .expect("foreign tenant equipment report query");
    assert!(foreign_report.0.rows.is_empty(), "foreign tenant must not see equipment report rows");
    assert_eq!(foreign_report.0.total_count, 0);
    assert_eq!(foreign_report.0.totals.issued_cost_minor, 0);

    // The equipment form's three selector endpoints must enforce the same
    // company boundary: a foreign tenant with broad project scope and all
    // relevant view permissions must not receive known identifiers from this
    // company's assets, stock movements or contractors.
    let foreign_assets = assets::list_assets(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(foreign_auth_user.clone()),
        Query(assets::AssetQuery { status: None, category_id: None, limit: Some(500) }),
    )
    .await
    .expect("foreign tenant asset selector query");
    assert!(!foreign_assets.0.iter().any(|row| row.id == asset_id),
        "asset selector must not leak another company's fixed asset");

    let foreign_moves = inventory::list_moves(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(foreign_auth_user.clone()),
        Query(inventory::MoveQuery {
            item_id: None, warehouse_id: None, from: None, to: None, limit: Some(500), offset: None,
        }),
    )
    .await
    .expect("foreign tenant stock movement selector query");
    assert!(!foreign_moves.0.iter().any(|row| row.id == stock_move_id),
        "stock movement selector must not leak another company's movement");

    let foreign_contractors = contractors::list_contractors(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(foreign_auth_user.clone()),
        Query(contractors::ContractorQuery { status: None, limit: Some(500) }),
    )
    .await
    .expect("foreign tenant contractor selector query");
    assert!(!foreign_contractors.0.iter().any(|row| row.id == contractor_id),
        "contractor selector must not leak another company's contractor");

    // A foreign tenant cannot create an issue by supplying known identifiers
    // from another company. Asset ownership is checked before stock movement
    // lookup or any write, so the handler returns NotFound without disclosing
    // the foreign asset's details.
    let foreign_create_actor = CurrentUser(AuthUser {
        user_id: Uuid::now_v7(),
        company_id: foreign_company_id,
        email: format!("equipment-foreign-create-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec!["inventory:issue".to_string()]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let foreign_create = inventory::create_equipment_issue(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        foreign_create_actor,
        Json(inventory::CreateEquipmentIssue {
            stock_move_id,
            fixed_asset_id: asset_id,
            usage_kind: None,
            usage_reading: None,
            contractor_id: Some(contractor_id),
            settlement_mode: Some("CONTRACTOR_DEDUCTION".to_string()),
            recoverable_minor: Some(1_200),
            notes: Some("cross-company access regression".to_string()),
        }),
    )
    .await;
    assert!(matches!(foreign_create, Err(AppError::NotFound(_))),
        "foreign tenant must not create an equipment issue using another company's asset");

    // Equipment issue history, aggregate reporting and issue creation are
    // company-wide operations. A same-company user restricted to one project
    // must not receive an unfiltered company-wide view or create an issue.
    let project_scoped_actor = CurrentUser(AuthUser {
        user_id: Uuid::now_v7(),
        company_id,
        email: format!("equipment-project-scoped-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "inventory:view".to_string(),
            "inventory:issue".to_string(),
        ]),
        project_scope: ProjectScope { all: false, ids: vec![project_id] },
    });
    let scoped_history = inventory::list_equipment_issues(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(project_scoped_actor.0.clone()),
        Query(inventory::EquipmentIssueQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: None,
            from: None,
            to: None,
            limit: Some(500),
            offset: None,
        }),
    )
    .await;
    assert!(matches!(scoped_history, Err(AppError::Forbidden)),
        "project-scoped users must not access unfiltered company-wide equipment history");

    let scoped_report = inventory::equipment_issue_report(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(project_scoped_actor.0.clone()),
        Query(inventory::EquipmentIssueReportQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: None,
            from: None,
            to: None,
            limit: Some(200),
            offset: Some(0),
        }),
    )
    .await;
    assert!(matches!(scoped_report, Err(AppError::Forbidden)),
        "project-scoped users must not access unfiltered company-wide equipment report totals");

    let scoped_create = inventory::create_equipment_issue(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        project_scoped_actor,
        Json(inventory::CreateEquipmentIssue {
            stock_move_id,
            fixed_asset_id: asset_id,
            usage_kind: None,
            usage_reading: None,
            contractor_id: None,
            settlement_mode: Some("PROJECT_COST".to_string()),
            recoverable_minor: None,
            notes: Some("project-scope access regression".to_string()),
        }),
    )
    .await;
    assert!(matches!(scoped_create, Err(AppError::Forbidden)),
        "project-scoped users must not create company-wide equipment issues");

    let issue_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM inventory.equipment_issue WHERE company_id = $1 AND stock_move_id = $2",
    )
    .bind(company_id)
    .bind(stock_move_id)
    .fetch_one(&pool)
    .await
    .expect("verify project-scope denial has no side effects");
    assert_eq!(issue_count, 1, "project-scope denials must not create duplicate equipment issues");

    // The un-settled second issue can be reversed only through its own source
    // workflow; this restores stock and marks the equipment consumption history.
    let issue_reversal_actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("equipment-api-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "inventory:adjust".to_string(),
            "accounting:reverse".to_string(),
        ]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let reversed_issue = inventory::reverse_equipment_issue(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        issue_reversal_actor,
        Path(second_issue_id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 25).unwrap()),
            reason: "correct un-settled equipment issue".into(),
        }),
    ).await.expect("reverse equipment issue through its source workflow");
    assert!(reversed_issue.1.0.reversed_at.is_some());
    assert!(reversed_issue.1.0.reversal_journal_id.is_some());
    let re_settlement = sqlx::query(
        "UPDATE inventory.equipment_issue SET settled_claim_id = $1 WHERE company_id = $2 AND id = $3",
    )
    .bind(second_claim_id)
    .bind(company_id)
    .bind(second_issue_id)
    .execute(&pool)
    .await;
    assert!(re_settlement.is_err(), "a reversed equipment issue must not be re-settled");
    let (original_status, reversal_moves, stock_value): (String, i64, i64) = sqlx::query_as(
        "SELECT je.status, (SELECT COUNT(*)::bigint FROM inventory.stock_move r WHERE r.company_id=$1 AND r.source_type='STOCK_MOVE_REVERSAL' AND r.source_id=$2), (SELECT COALESCE(SUM(value_minor),0)::bigint FROM inventory.stock_move WHERE company_id=$1 AND item_id=$3 AND warehouse_id=$4) FROM inventory.stock_move sm JOIN accounting.journal_entry je ON je.company_id=sm.company_id AND je.id=sm.journal_id WHERE sm.company_id=$1 AND sm.id=$2",
    )
    .bind(company_id).bind(second_stock_move_id).bind(item_id).bind(warehouse_id)
    .fetch_one(&pool).await.expect("verify equipment stock compensation");
    assert_eq!(original_status, "REVERSED");
    assert_eq!(reversal_moves, 1);
    assert_eq!(stock_value, -1_200);
    let active_report = inventory::equipment_issue_report(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(report_actor.0.clone()),
        Query(inventory::EquipmentIssueReportQuery {
            fixed_asset_id: Some(asset_id),
            contractor_id: None,
            from: Some(NaiveDate::from_ymd_opt(2026, 2, 1).unwrap()),
            to: Some(NaiveDate::from_ymd_opt(2026, 2, 28).unwrap()),
            limit: Some(10),
            offset: Some(0),
        }),
    ).await.expect("exclude reversed equipment issue from active report");
    assert_eq!(active_report.0.total_count, 1);

    // A balanced stock journal with a value different from the equipment
    // issue's stock movement must not be compensated as if it were correct.
    let mismatch_issue_source_id = Uuid::now_v7();
    let mut mismatch_issue_tx = pool.begin().await.expect("begin mismatched equipment issue");
    let mut mismatch_issue_command = journal_command(
        company_id, project_id, cost_center_id, "STOCK_ISSUE", mismatch_issue_source_id,
        JournalType::Stock, AccountRole::ConstructionCostFuel, AccountRole::InventoryFuel,
    );
    mismatch_issue_command.lines = vec![
        JournalLineCommand::debit(AccountRole::ConstructionCostFuel, MoneyMinor::new(1_300))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
        JournalLineCommand::credit(AccountRole::InventoryFuel, MoneyMinor::new(1_300))
            .with_dimensions(Some(project_id), Some(cost_center_id)),
    ];
    let mismatch_issue_journal = posting::post(
        &mut mismatch_issue_tx, user_id, &mismatch_issue_command,
    ).await.expect("post balanced but mismatched stock issue journal");
    let mismatch_stock_move_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.stock_move (company_id, move_no, move_date, item_id, warehouse_id, movement_type, quantity, value_minor, project_id, cost_center_id, journal_id, source_type, source_id, description) VALUES ($1, $2, DATE '2026-02-26', $3, $4, 'ISSUE', -2, -1200, $5, $6, $7, 'STOCK_ISSUE', $8, 'Mismatched equipment issue source') RETURNING id",
    )
    .bind(company_id).bind(format!("EQ-API-SM-MISMATCH-{suffix}")).bind(item_id).bind(warehouse_id)
    .bind(project_id).bind(cost_center_id).bind(mismatch_issue_journal.entry.id).bind(mismatch_issue_source_id)
    .fetch_one(&mut *mismatch_issue_tx).await.expect("insert mismatched stock move");
    let mismatch_issue_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.equipment_issue (company_id, stock_move_id, fixed_asset_id, issue_date, contractor_id, settlement_mode, recoverable_minor, usage_kind, created_by) VALUES ($1, $2, $3, DATE '2026-02-26', NULL, 'PROJECT_COST', 0, 'NONE', $4) RETURNING id",
    )
    .bind(company_id).bind(mismatch_stock_move_id).bind(asset_id).bind(user_id)
    .fetch_one(&mut *mismatch_issue_tx).await.expect("insert mismatched equipment issue");
    mismatch_issue_tx.commit().await.expect("commit mismatched equipment issue");

    let mismatch_issue_actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("equipment-api-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "inventory:adjust".to_string(),
            "accounting:reverse".to_string(),
        ]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let mismatch_issue_reversal = inventory::reverse_equipment_issue(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        mismatch_issue_actor,
        Path(mismatch_issue_id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 27).unwrap()),
            reason: "reject mismatched equipment source journal".into(),
        }),
    ).await;
    assert!(
        matches!(&mismatch_issue_reversal, Err(AppError::Conflict(message)) if message.contains("source document")),
        "equipment issue reversal must reject a balanced but mismatched source journal: {mismatch_issue_reversal:?}",
    );
    let (issue_reversed_at, reversal_journal, source_journal_status, reversal_count): (Option<chrono::DateTime<chrono::Utc>>, Option<Uuid>, String, i64) = sqlx::query_as(
        "SELECT ei.reversed_at, ei.reversal_journal_id, je.status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.company_id=je.company_id AND r.reversal_of_id=je.id) FROM inventory.equipment_issue ei JOIN inventory.stock_move sm ON sm.company_id=ei.company_id AND sm.id=ei.stock_move_id JOIN accounting.journal_entry je ON je.company_id=sm.company_id AND je.id=sm.journal_id WHERE ei.company_id=$1 AND ei.id=$2",
    )
    .bind(company_id).bind(mismatch_issue_id).fetch_one(&pool).await.expect("read unchanged mismatched equipment issue");
    assert!(issue_reversed_at.is_none());
    assert!(reversal_journal.is_none());
    assert_eq!(source_journal_status, "POSTED");
    assert_eq!(reversal_count, 0);

    pool.close().await;
}