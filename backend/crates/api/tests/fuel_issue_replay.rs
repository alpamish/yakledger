//! PostgreSQL integration coverage for fuel stock issue idempotency,
//! availability checks, concurrent depletion, accounting, and stock reversals.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::NaiveDate;
use rust_decimal::Decimal;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_accounting::{accounts, reconciliation};
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::inventory::{
        self, AdjustStock, CreateOpeningStock, IssueStock, ReverseStockMovement,
    },
};
use yl_core::{
    account_role::AccountRole,
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

struct Fixture {
    pool: PgPool,
    state: AppState,
    company_id: Uuid,
    user_id: Uuid,
    email: String,
    project_id: Uuid,
    cost_center_id: Uuid,
    item_id: Uuid,
    warehouse_id: Uuid,
    fuel_expense_account_id: Uuid,
    inventory_fuel_account_id: Uuid,
    date: NaiveDate,
}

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
            .max_connections(6)
            .connect(&url)
            .await
            .expect("connect isolated PostgreSQL test database"),
    )
}

fn actor(fx: &Fixture) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id: fx.user_id,
        company_id: fx.company_id,
        email: fx.email.clone(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "inventory:adjust".to_string(),
            "inventory:issue".to_string(),
            "accounting:reverse".to_string(),
        ]),
        project_scope: ProjectScope {
            all: true,
            ids: Vec::new(),
        },
    })
}

async fn fixture() -> Option<Fixture> {
    let pool = test_pool().await?;
    let suffix = Uuid::now_v7().simple().to_string();
    let mut tx = pool.begin().await.expect("begin inventory fixture");

    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("FUEL-REPLAY-{suffix}"))
    .bind(format!("Fuel replay reconciliation {suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert company");

    let email = format!("fuel-replay-{suffix}@test.invalid");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Fuel Replay Test') RETURNING id",
    )
    .bind(company_id)
    .bind(&email)
    .fetch_one(&mut *tx)
    .await
    .expect("insert actor");

    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Fuel Replay Cost Center') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("FUEL-REPLAY-CC-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert cost center");

    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Fuel Replay Project', 'AFN', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("FUEL-REPLAY-P-{suffix}"))
    .bind(cost_center_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert project");

    let item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, category, unit, inventory_role) VALUES ($1, $2, 'Diesel for replay test', 'FUEL', 'L', 'FUEL') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("FUEL-REPLAY-I-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert fuel item");

    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name, project_id, cost_center_id) VALUES ($1, $2, 'Fuel Replay Warehouse', $3, $4) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("FUEL-REPLAY-WH-{suffix}"))
    .bind(project_id)
    .bind(cost_center_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert fuel warehouse");

    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("FUEL-REPLAY-FY-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert fiscal year");

    sqlx::query(
        "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 2, DATE '2026-02-01', DATE '2026-02-28')",
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .execute(&mut *tx)
    .await
    .expect("insert open accounting period");

    accounts::seed_chart(&mut tx, company_id)
        .await
        .expect("seed chart of accounts");
    let fuel_expense = accounts::resolve_role(
        &mut tx,
        company_id,
        AccountRole::ConstructionCostFuel,
    )
    .await
    .expect("resolve fuel expense account");
    let inventory_fuel = accounts::resolve_role(
        &mut tx,
        company_id,
        AccountRole::InventoryFuel,
    )
    .await
    .expect("resolve fuel inventory account");

    tx.commit().await.expect("commit fuel fixture");

    let date = NaiveDate::from_ymd_opt(2026, 2, 5).expect("valid test date");
    Some(Fixture {
        pool: pool.clone(),
        state: AppState {
            pool,
            config: Config::default(),
        },
        company_id,
        user_id,
        email,
        project_id,
        cost_center_id,
        item_id,
        warehouse_id,
        fuel_expense_account_id: fuel_expense.id,
        inventory_fuel_account_id: inventory_fuel.id,
        date,
    })
}

fn issue_payload(fx: &Fixture, quantity: i64, key: &str) -> IssueStock {
    IssueStock {
        issue_date: Some(fx.date),
        item_id: fx.item_id,
        warehouse_id: fx.warehouse_id,
        quantity: Decimal::new(quantity, 0),
        project_id: Some(fx.project_id),
        cost_center_id: Some(fx.cost_center_id),
        expense_account_code: None,
        description: Some("Diesel issued to project".to_string()),
        idempotency_key: Some(key.to_string()),
    }
}

async fn assert_fuel_balance(fx: &Fixture, expected_quantity: i64, expected_value: i64) {
    let mut conn = fx.pool.acquire().await.expect("acquire fuel balance connection");
    let (quantity, value_minor): (Decimal, i64) = sqlx::query_as(
        r#"
        SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(value_minor), 0)::bigint
        FROM inventory.stock_move
        WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3
        "#,
    )
    .bind(fx.company_id)
    .bind(fx.item_id)
    .bind(fx.warehouse_id)
    .fetch_one(&mut *conn)
    .await
    .expect("read fuel stock balance");

    assert_eq!(quantity, Decimal::new(expected_quantity, 0));
    assert_eq!(value_minor, expected_value);

    let lines = reconciliation::reconcile_inventory(&mut *conn, fx.company_id)
        .await
        .expect("reconcile fuel inventory");
    let fuel = lines
        .iter()
        .find(|line| line.subledger == "inventory_fuel")
        .expect("fuel inventory reconciliation line");
    assert_eq!(fuel.subledger_balance_minor, expected_value, "{fuel:?}");
    assert_eq!(fuel.gl_balance_minor, expected_value, "{fuel:?}");
    assert_eq!(fuel.difference_minor, 0, "{fuel:?}");
    assert!(fuel.reconciled, "{fuel:?}");
}

async fn reverse_move(fx: &Fixture, movement_id: Uuid, reason: &str) {
    let _reversed = inventory::reverse_stock_movement(
        State(fx.state.clone()),
        actor(fx),
        Path(movement_id),
        Json(ReverseStockMovement {
            reversal_date: Some(fx.date),
            reason: reason.to_string(),
        }),
    )
    .await
    .expect("reverse stock movement");
}

#[tokio::test]
async fn fuel_issue_replay_concurrency_and_reversal_preserve_stock_and_gl() {
    let Some(fx) = fixture().await else {
        return;
    };

    let opening = inventory::create_opening_stock(
        State(fx.state.clone()),
        actor(&fx),
        Json(CreateOpeningStock {
            opening_date: fx.date,
            item_id: fx.item_id,
            warehouse_id: fx.warehouse_id,
            quantity: Decimal::new(6, 0),
            unit_cost: Decimal::new(1_000, 0),
            project_id: Some(fx.project_id),
            cost_center_id: Some(fx.cost_center_id),
            description: Some("Opening diesel stock".to_string()),
        }),
    )
    .await
    .expect("create opening fuel stock");
    assert_eq!(opening.0, StatusCode::CREATED);
    let opening_id = opening.1 .0.id;
    assert_fuel_balance(&fx, 6, 6_000).await;

    let gain = inventory::adjust_stock(
        State(fx.state.clone()),
        actor(&fx),
        Json(AdjustStock {
            adjustment_date: Some(fx.date),
            item_id: fx.item_id,
            warehouse_id: fx.warehouse_id,
            direction: "GAIN".to_string(),
            quantity: Decimal::new(1, 0),
            unit_cost: Some(Decimal::new(1_000, 0)),
            project_id: Some(fx.project_id),
            cost_center_id: Some(fx.cost_center_id),
            reason: "Positive physical count correction".to_string(),
        }),
    )
    .await
    .expect("record fuel adjustment gain");
    let gain_id = gain.1 .0.id;
    assert_fuel_balance(&fx, 7, 7_000).await;
    reverse_move(&fx, gain_id, "Reverse fuel adjustment gain").await;
    assert_fuel_balance(&fx, 6, 6_000).await;

    let loss = inventory::adjust_stock(
        State(fx.state.clone()),
        actor(&fx),
        Json(AdjustStock {
            adjustment_date: Some(fx.date),
            item_id: fx.item_id,
            warehouse_id: fx.warehouse_id,
            direction: "LOSS".to_string(),
            quantity: Decimal::new(1, 0),
            unit_cost: None,
            project_id: Some(fx.project_id),
            cost_center_id: Some(fx.cost_center_id),
            reason: "Negative physical count correction".to_string(),
        }),
    )
    .await
    .expect("record fuel adjustment loss");
    let loss_id = loss.1 .0.id;
    assert_fuel_balance(&fx, 5, 5_000).await;
    reverse_move(&fx, loss_id, "Reverse fuel adjustment loss").await;
    assert_fuel_balance(&fx, 6, 6_000).await;

    let first = inventory::issue_stock(
        State(fx.state.clone()),
        actor(&fx),
        Json(issue_payload(&fx, 2, "fuel-replay-key")),
    )
    .await
    .expect("post first fuel issue");
    assert_eq!(first.0, StatusCode::CREATED);
    let first_id = first.1 .0.id;
    let first_journal_id = first.1 .0.journal_id.expect("issue journal");
    assert_fuel_balance(&fx, 4, 4_000).await;

    let replay = inventory::issue_stock(
        State(fx.state.clone()),
        actor(&fx),
        Json(issue_payload(&fx, 2, "fuel-replay-key")),
    )
    .await
    .expect("replay identical fuel issue");
    assert_eq!(replay.0, StatusCode::OK);
    assert_eq!(replay.1 .0.id, first_id);
    assert_eq!(replay.1 .0.journal_id, Some(first_journal_id));
    assert_fuel_balance(&fx, 4, 4_000).await;

    let mismatch = inventory::issue_stock(
        State(fx.state.clone()),
        actor(&fx),
        Json(issue_payload(&fx, 3, "fuel-replay-key")),
    )
    .await;
    assert!(matches!(mismatch, Err(AppError::IdempotencyMismatch)));

    let insufficient = inventory::issue_stock(
        State(fx.state.clone()),
        actor(&fx),
        Json(issue_payload(&fx, 5, "fuel-insufficient-key")),
    )
    .await;
    assert!(matches!(insufficient, Err(AppError::Conflict(_))));
    assert_fuel_balance(&fx, 4, 4_000).await;

    let (left, right) = tokio::join!(
        inventory::issue_stock(
            State(fx.state.clone()),
            actor(&fx),
            Json(issue_payload(&fx, 3, "fuel-concurrent-a")),
        ),
        inventory::issue_stock(
            State(fx.state.clone()),
            actor(&fx),
            Json(issue_payload(&fx, 3, "fuel-concurrent-b")),
        ),
    );

    let concurrent_move = match (left, right) {
        (Ok((_, Json(movement))), Err(AppError::Conflict(_))) => movement,
        (Err(AppError::Conflict(_)), Ok((_, Json(movement)))) => movement,
        (left, right) => panic!(
            "expected exactly one concurrent issue to succeed and one to conflict; left={:?}, right={:?}",
            left.as_ref().err(),
            right.as_ref().err()
        ),
    };
    let concurrent_move_id = concurrent_move.id;
    assert_fuel_balance(&fx, 1, 1_000).await;

    let (issue_count, replay_key_count): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*)::bigint FROM inventory.stock_move
             WHERE company_id = $1 AND item_id = $2 AND source_type = 'STOCK_ISSUE'),
            (SELECT COUNT(*)::bigint FROM inventory.stock_move
             WHERE company_id = $1 AND item_id = $2 AND idempotency_key = 'fuel-replay-key')
        "#,
    )
    .bind(fx.company_id)
    .bind(fx.item_id)
    .fetch_one(&fx.pool)
    .await
    .expect("count fuel issue movements");
    assert_eq!(issue_count, 2, "replay/mismatch/failed requests must not duplicate stock issues");
    assert_eq!(replay_key_count, 1, "one idempotency key must create exactly one movement");

    let (expense_debit, inventory_credit): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COALESCE(SUM(jl.debit_minor) FILTER (WHERE jl.account_id = $3), 0)::bigint,
            COALESCE(SUM(jl.credit_minor) FILTER (WHERE jl.account_id = $4), 0)::bigint
        FROM inventory.stock_move sm
        JOIN accounting.journal_line jl
          ON jl.company_id = sm.company_id AND jl.journal_id = sm.journal_id
        WHERE sm.company_id = $1 AND sm.item_id = $2 AND sm.source_type = 'STOCK_ISSUE'
        "#,
    )
    .bind(fx.company_id)
    .bind(fx.item_id)
    .bind(fx.fuel_expense_account_id)
    .bind(fx.inventory_fuel_account_id)
    .fetch_one(&fx.pool)
    .await
    .expect("sum fuel issue journal lines");
    assert_eq!(expense_debit, 5_000, "fuel issues must debit fuel expense");
    assert_eq!(inventory_credit, 5_000, "fuel issues must credit fuel inventory");

    let premature_opening_reversal = inventory::reverse_stock_movement(
        State(fx.state.clone()),
        actor(&fx),
        Path(opening_id),
        Json(ReverseStockMovement {
            reversal_date: Some(fx.date),
            reason: "Attempt opening reversal while stock remains issued".to_string(),
        }),
    )
    .await;
    assert!(
        matches!(premature_opening_reversal, Err(AppError::Conflict(_))),
        "opening stock cannot be reversed while its quantity/value has been consumed",
    );
    assert_fuel_balance(&fx, 1, 1_000).await;

    reverse_move(&fx, first_id, "Reverse first fuel issue").await;
    assert_fuel_balance(&fx, 3, 3_000).await;
    reverse_move(&fx, concurrent_move_id, "Reverse concurrent fuel issue").await;
    assert_fuel_balance(&fx, 6, 6_000).await;
    reverse_move(&fx, opening_id, "Reverse opening fuel stock").await;
    assert_fuel_balance(&fx, 0, 0).await;

    let reversal_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND source_type = 'STOCK_MOVE_REVERSAL'",
    )
    .bind(fx.company_id)
    .bind(fx.item_id)
    .fetch_one(&fx.pool)
    .await
    .expect("count compensating stock movements");
    assert_eq!(reversal_count, 5, "gain, loss, two issues and opening stock each have one reversal");
}
