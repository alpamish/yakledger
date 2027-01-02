//! PostgreSQL regression coverage for equipment-issue source validation when
//! a contractor claim settles equipment consumption.

use axum::{Json, extract::State};
use chrono::NaiveDate;
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_accounting::{accounts, posting};
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::claims::{self, ClaimLineRequest, CreateClaim},
};
use yl_core::{
    Currency, MoneyMinor,
    account_role::AccountRole,
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType};

struct Fixture {
    pool: PgPool,
    company_id: Uuid,
    user_id: Uuid,
    project_id: Uuid,
    cost_center_id: Uuid,
    contractor_id: Uuid,
    contract_id: Uuid,
    fuel_expense_id: Uuid,
    item_id: Uuid,
    warehouse_id: Uuid,
    asset_id: Uuid,
}

async fn fixture() -> Option<Fixture> {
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
    let pool = PgPoolOptions::new()
        .max_connections(6)
        .connect(&url)
        .await
        .expect("connect isolated PostgreSQL test database");
    let suffix = Uuid::now_v7().simple().to_string();

    let company_id: Uuid =
        sqlx::query_scalar("INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id")
            .bind(format!("CLAIM-EQ-{suffix}"))
            .bind(format!("Claim equipment source validation {suffix}"))
            .fetch_one(&pool)
            .await
            .expect("insert company");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Claim Equipment Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("claim-equipment-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .expect("insert actor");
    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Claim Equipment Cost Center') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-EQ-CC-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert cost center");
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Claim Equipment Project', 'AFN', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-EQ-P-{suffix}"))
    .bind(cost_center_id)
    .fetch_one(&pool)
    .await
    .expect("insert project");
    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', 'Claim Equipment Contractor') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("insert contractor partner");
    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Claim Equipment Contractor', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-EQ-C-{suffix}"))
    .bind(partner_id)
    .fetch_one(&pool)
    .await
    .expect("insert contractor");
    sqlx::query(
        "INSERT INTO core.business_partner_role (company_id, business_partner_id, role_code) VALUES ($1, $2, 'CONTRACTOR')",
    )
    .bind(company_id)
    .bind(partner_id)
    .execute(&pool)
    .await
    .expect("insert contractor role");
    sqlx::query(
        "INSERT INTO core.business_partner_source_link (company_id, business_partner_id, source_system, source_type, source_id, link_status) VALUES ($1, $2, 'YAKLEDGER_RUST', 'CONTRACTOR', $3, 'LINKED')",
    )
    .bind(company_id)
    .bind(partner_id)
    .bind(contractor_id.to_string())
    .execute(&pool)
    .await
    .expect("insert contractor source link");
    let contract_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contract (company_id, contractor_id, project_id, contract_no, title, start_date, status) VALUES ($1, $2, $3, $4, 'Claim Equipment Contract', DATE '2026-01-01', 'ACTIVE') RETURNING id",
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(project_id)
    .bind(format!("CLAIM-EQ-CON-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert contract");

    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-EQ-FY-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert fiscal year");
    sqlx::query(
        "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 2, DATE '2026-02-01', DATE '2026-02-28')",
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .execute(&pool)
    .await
    .expect("insert open accounting period");

    let mut chart_tx = pool.begin().await.expect("begin chart seed");
    accounts::seed_chart(&mut chart_tx, company_id)
        .await
        .expect("seed chart of accounts");
    let cash = accounts::resolve_role(&mut chart_tx, company_id, AccountRole::Cash)
        .await
        .expect("resolve cash account");
    let fuel_expense =
        accounts::resolve_role(&mut chart_tx, company_id, AccountRole::ConstructionCostFuel)
            .await
            .expect("resolve fuel expense account");
    chart_tx.commit().await.expect("commit chart seed");

    let category_id: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.asset_category (company_id, code, name, useful_life_months) VALUES ($1, $2, 'Claim Equipment Category', 60) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-EQ-CAT-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert asset category");
    let asset_id: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.fixed_asset (company_id, asset_no, name, category_id, acquisition_date, cost_minor, useful_life_months, cash_account_id, project_id, cost_center_id, created_by) VALUES ($1, $2, 'Claim Equipment Excavator', $3, DATE '2026-01-01', 500000, 60, $4, $5, $6, $7) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-EQ-ASSET-{suffix}"))
    .bind(category_id)
    .bind(cash.id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert fixed asset");
    let item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, category, unit, inventory_role) VALUES ($1, $2, 'Claim Equipment Fuel', 'FUEL', 'L', 'FUEL') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-EQ-ITEM-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert inventory item");
    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Claim Equipment Warehouse') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-EQ-WH-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert warehouse");

    Some(Fixture {
        pool,
        company_id,
        user_id,
        project_id,
        cost_center_id,
        contractor_id,
        contract_id,
        fuel_expense_id: fuel_expense.id,
        item_id,
        warehouse_id,
        asset_id,
    })
}

async fn create_issue(
    f: &Fixture,
    journal_amount_minor: i64,
    movement_value_minor: i64,
    reversed: bool,
) -> Uuid {
    let amount = MoneyMinor::new(journal_amount_minor);
    let command = JournalCommand {
        company_id: f.company_id,
        journal_type: JournalType::Stock,
        posting_date: NaiveDate::from_ymd_opt(2026, 2, 5).unwrap(),
        source_type: "STOCK_ISSUE".to_string(),
        source_id: Uuid::now_v7(),
        reversal_of_id: None,
        description: "Claim equipment issue fixture".to_string(),
        currency: Currency::AFN,
        lines: vec![
            JournalLineCommand::debit(AccountRole::ConstructionCostFuel, amount)
                .with_dimensions(Some(f.project_id), Some(f.cost_center_id)),
            JournalLineCommand::credit(AccountRole::InventoryFuel, amount)
                .with_dimensions(Some(f.project_id), Some(f.cost_center_id)),
        ],
    };
    let mut tx = f
        .pool
        .begin()
        .await
        .expect("begin issue fixture transaction");
    let journal = posting::post(&mut tx, f.user_id, &command)
        .await
        .expect("post stock issue journal");
    let stock_move_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.stock_move (company_id, move_no, move_date, item_id, warehouse_id, movement_type, quantity, value_minor, project_id, cost_center_id, journal_id, source_type, source_id, description) VALUES ($1, $2, DATE '2026-02-05', $3, $4, 'ISSUE', -2, $5, $6, $7, $8, 'STOCK_ISSUE', $9, 'Claim equipment issue fixture') RETURNING id",
    )
    .bind(f.company_id)
    .bind(format!("CLAIM-EQ-SM-{}", Uuid::now_v7().simple()))
    .bind(f.item_id)
    .bind(f.warehouse_id)
    .bind(movement_value_minor)
    .bind(f.project_id)
    .bind(f.cost_center_id)
    .bind(journal.entry.id)
    .bind(command.source_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert stock movement");
    let issue_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.equipment_issue (company_id, stock_move_id, fixed_asset_id, issue_date, contractor_id, settlement_mode, recoverable_minor, usage_kind, created_by) VALUES ($1, $2, $3, DATE '2026-02-05', $4, 'CONTRACTOR_DEDUCTION', $5, 'NONE', $6) RETURNING id",
    )
    .bind(f.company_id)
    .bind(stock_move_id)
    .bind(f.asset_id)
    .bind(f.contractor_id)
    .bind(movement_value_minor.abs())
    .bind(f.user_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert equipment issue");
    if reversed {
        sqlx::query(
            "UPDATE inventory.equipment_issue SET reversed_at = now() WHERE company_id = $1 AND id = $2",
        )
        .bind(f.company_id)
        .bind(issue_id)
        .execute(&mut *tx)
        .await
        .expect("mark equipment issue reversed");
    }
    tx.commit().await.expect("commit issue fixture transaction");
    issue_id
}

fn state(pool: PgPool) -> State<AppState> {
    State(AppState {
        pool,
        config: Config::default(),
    })
}

fn actor(user_id: Uuid, company_id: Uuid) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "claim-equipment-actor@test.invalid".into(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(
            ["contractors:claims:create".to_string()]
                .into_iter()
                .collect(),
        ),
        project_scope: ProjectScope {
            all: true,
            ids: Vec::new(),
        },
    })
}

fn claim_payload(f: &Fixture, issue_id: Uuid) -> Json<CreateClaim> {
    Json(CreateClaim {
        contract_id: f.contract_id,
        project_id: f.project_id,
        cost_center_id: Some(f.cost_center_id),
        claim_no: Some(format!("CLM-EQ-{}", Uuid::now_v7().simple())),
        period_start: NaiveDate::from_ymd_opt(2026, 2, 1).unwrap(),
        period_end: NaiveDate::from_ymd_opt(2026, 2, 28).unwrap(),
        retention_percent: None,
        retention_minor: None,
        advance_recovery_percent: None,
        lines: vec![ClaimLineRequest {
            line_no: 1,
            account_id: f.fuel_expense_id,
            description: Some("Claim gross line".into()),
            amount_minor: 5_000,
            cost_center_id: Some(f.cost_center_id),
        }],
        deductions: Vec::new(),
        equipment_issue_ids: vec![issue_id],
        description: Some("Claim equipment source validation".into()),
    })
}

async fn assert_claim_was_not_created(pool: &PgPool, company_id: Uuid, issue_id: Uuid) {
    let claim_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*)::bigint FROM contractors.claim WHERE company_id = $1")
            .bind(company_id)
            .fetch_one(pool)
            .await
            .expect("count claims");
    assert_eq!(
        claim_count, 0,
        "failed claim creation must roll back the claim"
    );
    let deduction_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM contractors.claim_deduction WHERE company_id = $1",
    )
    .bind(company_id)
    .fetch_one(pool)
    .await
    .expect("count claim deductions");
    assert_eq!(
        deduction_count, 0,
        "failed claim creation must roll back equipment deductions"
    );
    let settled_claim: Option<Uuid> = sqlx::query_scalar(
        "SELECT settled_claim_id FROM inventory.equipment_issue WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(issue_id)
    .fetch_one(pool)
    .await
    .expect("read equipment issue settlement");
    assert_eq!(
        settled_claim, None,
        "failed claim creation must not settle the equipment issue"
    );
}

#[tokio::test]
async fn create_claim_accepts_active_equipment_issue_with_reconciled_stock_journal() {
    let Some(f) = fixture().await else { return };
    let issue_id = create_issue(&f, 1_200, -1_200, false).await;

    let created = claims::create_claim(
        state(f.pool.clone()),
        actor(f.user_id, f.company_id),
        claim_payload(&f, issue_id),
    )
    .await
    .expect("valid equipment issue must settle on a new claim");
    let claim_id = created.1.0.id;
    assert_eq!(created.1.0.status, "DRAFT");
    let (deduction_equipment_issue, deduction_amount): (Option<Uuid>, i64) = sqlx::query_as(
        "SELECT equipment_issue_id, amount_minor FROM contractors.claim_deduction WHERE company_id = $1 AND claim_id = $2",
    )
    .bind(f.company_id)
    .bind(claim_id)
    .fetch_one(&f.pool)
    .await
    .expect("read claim equipment deduction");
    assert_eq!(deduction_equipment_issue, Some(issue_id));
    assert_eq!(deduction_amount, 1_200);
    let settled_claim: Option<Uuid> = sqlx::query_scalar(
        "SELECT settled_claim_id FROM inventory.equipment_issue WHERE company_id = $1 AND id = $2",
    )
    .bind(f.company_id)
    .bind(issue_id)
    .fetch_one(&f.pool)
    .await
    .expect("read equipment issue settlement");
    assert_eq!(settled_claim, Some(claim_id));
    f.pool.close().await;
}

#[tokio::test]
async fn create_claim_rejects_reversed_equipment_issue() {
    let Some(f) = fixture().await else { return };
    let issue_id = create_issue(&f, 1_200, -1_200, true).await;

    let result = claims::create_claim(
        state(f.pool.clone()),
        actor(f.user_id, f.company_id),
        claim_payload(&f, issue_id),
    )
    .await;
    match result {
        Err(AppError::Conflict(message)) => assert!(
            message.contains("unavailable or already settled"),
            "expected unavailable equipment issue conflict, got: {message}"
        ),
        other => panic!("reversed equipment issue must not settle on a new claim: {other:?}"),
    }
    assert_claim_was_not_created(&f.pool, f.company_id, issue_id).await;
    f.pool.close().await;
}

#[tokio::test]
async fn create_claim_rejects_equipment_issue_with_mismatched_stock_journal_amount() {
    let Some(f) = fixture().await else { return };
    let issue_id = create_issue(&f, 1_500, -1_200, false).await;

    let result = claims::create_claim(
        state(f.pool.clone()),
        actor(f.user_id, f.company_id),
        claim_payload(&f, issue_id),
    )
    .await;
    match result {
        Err(AppError::Conflict(message)) => assert!(
            message.contains("source journal amount does not reconcile"),
            "expected stock journal amount reconciliation conflict, got: {message}"
        ),
        other => panic!(
            "equipment issue backed by a mismatched stock journal must not settle on a new claim: {other:?}"
        ),
    }
    assert_claim_was_not_created(&f.pool, f.company_id, issue_id).await;
    f.pool.close().await;
}
