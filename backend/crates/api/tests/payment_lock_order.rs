//! PostgreSQL concurrency regression coverage for payment creation/reversal
//! lock ordering across funding wallets, allocation sources, and journals.

use std::time::Duration;

use axum::{
    Json,
    extract::{Path, State},
};
use chrono::NaiveDate;
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::{
        journals::ReverseJournal,
        payments::{self, AllocationRequest, CreatePayment},
    },
};
use yl_core::{
    config::Config,
    session::{AuthUser, PermissionSet, ProjectScope},
};

struct Fixture {
    pool: PgPool,
    company_id: Uuid,
    user_id: Uuid,
    wallet_id: Uuid,
    expenses: Vec<Uuid>,
    application_name: String,
}

async fn fixture(expense_amounts: &[i64]) -> Option<Fixture> {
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
    let suffix = Uuid::now_v7().simple().to_string();
    let application_name = format!("payment-lock-{suffix}");
    let options = url
        .parse::<PgConnectOptions>()
        .expect("parse PostgreSQL test URL")
        .application_name(&application_name);
    let pool = PgPoolOptions::new()
        .max_connections(8)
        .connect_with(options)
        .await
        .expect("connect isolated PostgreSQL test database");

    let company_id: Uuid =
        sqlx::query_scalar("INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id")
            .bind(format!("PAY-LOCK-{suffix}"))
            .bind(format!("Payment lock order {suffix}"))
            .fetch_one(&pool)
            .await
            .expect("insert company");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Payment Lock Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("payment-lock-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .expect("insert actor");
    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Payment Lock Cost Center') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("PAY-LOCK-CC-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert cost center");
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Payment Lock Project', 'AFN', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("PAY-LOCK-P-{suffix}"))
    .bind(cost_center_id)
    .fetch_one(&pool)
    .await
    .expect("insert project");
    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("PAY-LOCK-FY-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert fiscal year");
    sqlx::query(
        "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 1, DATE '2026-01-01', DATE '2026-01-31')",
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .execute(&pool)
    .await
    .expect("insert open accounting period");
    let mut chart_tx = pool.begin().await.expect("begin chart seed");
    yl_accounting::accounts::seed_chart(&mut chart_tx, company_id)
        .await
        .expect("seed chart of accounts");
    chart_tx.commit().await.expect("commit chart seed");

    let expense_account_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM accounting.account WHERE company_id = $1 AND code = '5005'",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("resolve fuel expense account");
    let wallet_account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id, code, name, root_type, account_type, normal_balance) VALUES ($1, $2, 'Payment Lock Wallet Account', 'ASSET', 'CASH', 'DEBIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("PAY-LOCK-WALLET-ACCT-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert wallet account");
    let wallet_id: Uuid = sqlx::query_scalar(
        "INSERT INTO wallets.wallet (company_id, code, name, wallet_type, holder_type, holder_name, account_id, currency, created_by) VALUES ($1, $2, 'Payment Lock Wallet', 'PERSONAL', 'OTHER', 'Payment Lock Holder', $3, 'AFN', $4) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("PAY-LOCK-WALLET-{suffix}"))
    .bind(wallet_account_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert wallet");

    let mut expenses = Vec::with_capacity(expense_amounts.len());
    for (index, amount_minor) in expense_amounts.iter().enumerate() {
        let expense_id: Uuid = sqlx::query_scalar(
            "INSERT INTO expenses.expense (company_id, expense_no, expense_date, expense_account_id, amount_minor, currency, project_id, cost_center_id, description, status, created_by, posted_at) VALUES ($1, $2, DATE '2026-01-10', $3, $4, 'AFN', $5, $6, 'Payment lock test expense', 'POSTED', $7, now()) RETURNING id",
        )
        .bind(company_id)
        .bind(format!("PAY-LOCK-EXP-{suffix}-{index}"))
        .bind(expense_account_id)
        .bind(*amount_minor)
        .bind(project_id)
        .bind(cost_center_id)
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .expect("insert posted expense");
        expenses.push(expense_id);
    }

    Some(Fixture {
        pool,
        company_id,
        user_id,
        wallet_id,
        expenses,
        application_name,
    })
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
        email: "payment-lock-actor@test.invalid".into(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(
            [
                "payments:create".to_string(),
                "payments:reverse".to_string(),
            ]
            .into_iter()
            .collect(),
        ),
        project_scope: ProjectScope {
            all: true,
            ids: Vec::new(),
        },
    })
}

fn payment_payload(wallet_id: Uuid, allocations: Vec<(Uuid, i64)>) -> Json<CreatePayment> {
    let total_minor = allocations.iter().map(|(_, amount)| *amount).sum();
    Json(CreatePayment {
        direction: Some("PAY".into()),
        party_type: None,
        party_id: None,
        payment_date: Some(NaiveDate::from_ymd_opt(2026, 1, 16).unwrap()),
        cash_account_code: None,
        wallet_id: Some(wallet_id),
        total_minor,
        unallocated_minor: Some(0),
        currency: Some("AFN".into()),
        method: Some("CASH".into()),
        reference: Some("lock-order-regression".into()),
        idempotency_key: None,
        project_id: None,
        cost_center_id: None,
        description: Some("Lock order regression payment".into()),
        allocations: allocations
            .into_iter()
            .map(|(target_id, amount_minor)| AllocationRequest {
                target_type: "EXPENSE".into(),
                target_id,
                amount_minor,
            })
            .collect(),
    })
}

fn reversal_payload() -> Json<ReverseJournal> {
    Json(ReverseJournal {
        reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
        reason: Some("lock order regression reversal".into()),
    })
}

async fn wait_for_waiting_transactions(
    pool: &PgPool,
    application_name: &str,
    expected_waiters: i64,
) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let waiting: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::bigint FROM pg_stat_activity \
             WHERE application_name = $1 AND state = 'active' AND wait_event_type = 'Lock'",
        )
        .bind(application_name)
        .fetch_one(pool)
        .await
        .expect("read pg_stat_activity");
        if waiting >= expected_waiters {
            return;
        }
        if tokio::time::Instant::now() >= deadline {
            panic!(
                "timed out waiting for {expected_waiters} lock waiter(s) on {application_name}; saw {waiting}"
            );
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn row_is_unlocked(pool: &PgPool, table: &str, company_id: Uuid, id: Uuid) -> bool {
    let sql = format!("SELECT id FROM {table} WHERE company_id = $1 AND id = $2 FOR UPDATE NOWAIT");
    sqlx::query_scalar::<_, Uuid>(&sql)
        .bind(company_id)
        .bind(id)
        .fetch_optional(pool)
        .await
        .is_ok()
}

#[tokio::test]
async fn reverse_payment_locks_funding_wallet_before_allocation_sources() {
    let Some(f) = fixture(&[500]).await else {
        return;
    };
    let created = payments::create_payment(
        state(f.pool.clone()),
        actor(f.user_id, f.company_id),
        payment_payload(f.wallet_id, vec![(f.expenses[0], 500)]),
    )
    .await
    .expect("create posted payment fixture");
    let payment_id = created.1.0.payment.id;

    let mut holder = f.pool.begin().await.expect("begin wallet lock holder");
    sqlx::query("SELECT id FROM wallets.wallet WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(f.company_id)
        .bind(f.wallet_id)
        .execute(&mut *holder)
        .await
        .expect("hold funding wallet row lock");

    let reverse_pool = f.pool.clone();
    let reverse_company = f.company_id;
    let reverse_user = f.user_id;
    let reverse_task = tokio::spawn(async move {
        payments::reverse_payment(
            state(reverse_pool),
            actor(reverse_user, reverse_company),
            Path(payment_id),
            reversal_payload(),
        )
        .await
    });

    wait_for_waiting_transactions(&f.pool, &f.application_name, 1).await;
    assert!(
        row_is_unlocked(&f.pool, "expenses.expense", f.company_id, f.expenses[0]).await,
        "reverse_payment must not lock an allocation source while waiting for its funding wallet",
    );

    holder.rollback().await.expect("release wallet lock holder");
    let reversed = tokio::time::timeout(Duration::from_secs(10), reverse_task)
        .await
        .expect("reverse_payment must finish after the wallet lock is released")
        .expect("join reverse_payment task")
        .expect("payment reversal must succeed once the wallet lock is released");
    assert_eq!(reversed.0.payment.status, "REVERSED");
    f.pool.close().await;
}

#[tokio::test]
async fn create_payment_locks_funding_wallet_before_allocation_sources() {
    let Some(f) = fixture(&[500]).await else {
        return;
    };
    let mut holder = f.pool.begin().await.expect("begin wallet lock holder");
    sqlx::query("SELECT id FROM wallets.wallet WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(f.company_id)
        .bind(f.wallet_id)
        .execute(&mut *holder)
        .await
        .expect("hold funding wallet row lock");

    let create_pool = f.pool.clone();
    let create_company = f.company_id;
    let create_user = f.user_id;
    let create_wallet = f.wallet_id;
    let create_expense = f.expenses[0];
    let create_task = tokio::spawn(async move {
        payments::create_payment(
            state(create_pool),
            actor(create_user, create_company),
            payment_payload(create_wallet, vec![(create_expense, 500)]),
        )
        .await
    });

    wait_for_waiting_transactions(&f.pool, &f.application_name, 1).await;
    assert!(
        row_is_unlocked(&f.pool, "expenses.expense", f.company_id, f.expenses[0]).await,
        "create_payment must not lock an allocation source while waiting for its funding wallet",
    );

    holder.rollback().await.expect("release wallet lock holder");
    let created = tokio::time::timeout(Duration::from_secs(10), create_task)
        .await
        .expect("create_payment must finish after the wallet lock is released")
        .expect("join create_payment task")
        .expect("payment creation must succeed once the wallet lock is released");
    assert_eq!(created.1.0.payment.status, "POSTED");
    f.pool.close().await;
}

#[tokio::test]
async fn create_payment_locks_allocation_sources_in_deterministic_order() {
    let Some(f) = fixture(&[500, 500]).await else {
        return;
    };
    let (smaller, larger) = if f.expenses[0] < f.expenses[1] {
        (f.expenses[0], f.expenses[1])
    } else {
        (f.expenses[1], f.expenses[0])
    };

    let mut holder = f.pool.begin().await.expect("begin source lock holder");
    sqlx::query("SELECT id FROM expenses.expense WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(f.company_id)
        .bind(smaller)
        .execute(&mut *holder)
        .await
        .expect("hold the first sorted allocation source");

    let create_pool = f.pool.clone();
    let create_company = f.company_id;
    let create_user = f.user_id;
    let create_wallet = f.wallet_id;
    let create_task = tokio::spawn(async move {
        payments::create_payment(
            state(create_pool),
            actor(create_user, create_company),
            // Deliberately reverse payload order relative to the sorted lock order.
            payment_payload(create_wallet, vec![(larger, 500), (smaller, 500)]),
        )
        .await
    });

    wait_for_waiting_transactions(&f.pool, &f.application_name, 1).await;
    assert!(
        row_is_unlocked(&f.pool, "expenses.expense", f.company_id, larger).await,
        "create_payment must not lock a later allocation source while waiting for an earlier sorted source",
    );

    holder.rollback().await.expect("release source lock holder");
    let created = tokio::time::timeout(Duration::from_secs(10), create_task)
        .await
        .expect("create_payment must finish after the source lock is released")
        .expect("join create_payment task")
        .expect("payment creation must succeed once the source lock is released");
    assert_eq!(created.1.0.payment.status, "POSTED");
    assert_eq!(created.1.0.allocations.len(), 2);
    f.pool.close().await;
}

#[tokio::test]
async fn concurrent_payment_create_and_reverse_do_not_deadlock_on_shared_wallet_and_source() {
    let Some(f) = fixture(&[1_000]).await else {
        return;
    };
    let existing = payments::create_payment(
        state(f.pool.clone()),
        actor(f.user_id, f.company_id),
        payment_payload(f.wallet_id, vec![(f.expenses[0], 500)]),
    )
    .await
    .expect("create existing payment fixture");
    let existing_payment_id = existing.1.0.payment.id;

    // Hold the shared expense so both workflows queue behind a real source lock.
    let mut holder = f
        .pool
        .begin()
        .await
        .expect("begin shared source lock holder");
    sqlx::query("SELECT id FROM expenses.expense WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(f.company_id)
        .bind(f.expenses[0])
        .execute(&mut *holder)
        .await
        .expect("hold shared expense row lock");

    let reverse_pool = f.pool.clone();
    let reverse_company = f.company_id;
    let reverse_user = f.user_id;
    let reverse_task = tokio::spawn(async move {
        payments::reverse_payment(
            state(reverse_pool),
            actor(reverse_user, reverse_company),
            Path(existing_payment_id),
            reversal_payload(),
        )
        .await
    });
    wait_for_waiting_transactions(&f.pool, &f.application_name, 1).await;

    let create_pool = f.pool.clone();
    let create_company = f.company_id;
    let create_user = f.user_id;
    let create_wallet = f.wallet_id;
    let create_expense = f.expenses[0];
    let create_task = tokio::spawn(async move {
        payments::create_payment(
            state(create_pool),
            actor(create_user, create_company),
            payment_payload(create_wallet, vec![(create_expense, 500)]),
        )
        .await
    });
    wait_for_waiting_transactions(&f.pool, &f.application_name, 2).await;

    holder
        .rollback()
        .await
        .expect("release shared source lock holder");

    let reversed = tokio::time::timeout(Duration::from_secs(10), reverse_task)
        .await
        .expect("reversal must not deadlock against concurrent payment creation")
        .expect("join reversal task");
    let created = tokio::time::timeout(Duration::from_secs(10), create_task)
        .await
        .expect("payment creation must not deadlock against concurrent reversal")
        .expect("join payment creation task");
    assert!(
        reversed.is_ok(),
        "existing payment reversal must succeed: {reversed:?}"
    );
    assert!(
        created.is_ok(),
        "concurrent payment creation must succeed: {created:?}"
    );
    assert_eq!(created.unwrap().1.0.payment.status, "POSTED");
    f.pool.close().await;
}
