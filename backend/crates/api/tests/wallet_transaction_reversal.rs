//! PostgreSQL regression coverage for exactly-once single wallet transaction reversals.
use axum::{extract::{Path, State}, Json};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_api::{app::AppState, auth_ext::CurrentUser, routes::{journals::ReverseJournal, wallets}};
use yl_core::{config::Config, errors::AppError, session::{AuthUser, PermissionSet, ProjectScope}};

struct Fixture {
    pool: PgPool,
    company_id: Uuid,
    user_id: Uuid,
    wallet_id: Uuid,
    transaction_id: Uuid,
    journal_id: Uuid,
}

async fn fixture(
    journal_total_minor: i64,
    line_amount_minor: i64,
    post_journal: bool,
) -> Option<Fixture> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    let pool = PgPoolOptions::new().max_connections(6).connect(&url).await.expect("isolated test DB");
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code,name) VALUES ($1,$2) RETURNING id",
    )
    .bind(format!("WAL-REV-{suffix}"))
    .bind(format!("Wallet reversal {suffix}"))
    .fetch_one(&pool).await.unwrap();
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id,email,password_hash,full_name) VALUES ($1,$2,'test-hash','Wallet Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("wallet-rev-{suffix}@test.invalid"))
    .fetch_one(&pool).await.unwrap();
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id,code,name,currency) VALUES ($1,$2,'Wallet Reversal Project','AFN') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("WPRJ-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id,code,name) VALUES ($1,$2,'Wallet Reversal CC') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("WCC-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let cash_account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Wallet Cash','ASSET','CASH','DEBIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("WCASH-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let wallet_account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Wallet Control','ASSET','CASH','DEBIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("WCTRL-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id,code,start_date,end_date) VALUES ($1,$2,DATE '2026-01-01',DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("WFY-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let period_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.accounting_period (company_id,fiscal_year_id,period_no,start_date,end_date) VALUES ($1,$2,1,DATE '2026-01-01',DATE '2026-01-31') RETURNING id",
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .fetch_one(&pool).await.unwrap();
    let wallet_id: Uuid = sqlx::query_scalar(
        "INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,created_by) VALUES ($1,$2,'Test Wallet','CUSTODIAL','OTHER','Wallet Test',$3,$4) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("WALLET-{suffix}"))
    .bind(wallet_account_id)
    .bind(user_id)
    .fetch_one(&pool).await.unwrap();

    let transaction_id = Uuid::now_v7();
    let journal_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor) VALUES ($1,$2,'MANUAL',DATE '2026-01-16',$3,'DRAFT','WALLET_ADJUSTMENT',$4,'Test wallet adjustment','AFN',$5,$5) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("WJE-{suffix}"))
    .bind(period_id)
    .bind(transaction_id)
    .bind(journal_total_minor)
    .fetch_one(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,project_id,cost_center_id,description,currency) VALUES ($1,$2,1,$3,$7,0,$5,$6,'Wallet adjustment debit','AFN'),($1,$2,2,$4,0,$7,$5,$6,'Wallet adjustment credit','AFN')",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(wallet_account_id)
    .bind(cash_account_id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(line_amount_minor)
    .execute(&pool).await.unwrap();
    // Insert journal lines while the journal is still DRAFT. Normal fixtures
    // are posted; malformed fixtures remain DRAFT so the posting trigger can
    // reject them without bypassing database immutability.
    if post_journal {
        sqlx::query(
            "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2",
        )
        .bind(company_id)
        .bind(journal_id)
        .bind(user_id)
        .execute(&pool).await.unwrap();
    }
    sqlx::query(
        "INSERT INTO wallets.wallet_transaction (id,company_id,wallet_id,transaction_type,amount_minor,journal_id,project_id,cost_center_id,description,source_type,source_id,created_by) VALUES ($1,$2,$3,'ADJUSTMENT',100,$4,$5,$6,'Test adjustment','WALLET_ADJUSTMENT',$1,$7)",
    )
    .bind(transaction_id)
    .bind(company_id)
    .bind(wallet_id)
    .bind(journal_id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(user_id)
    .execute(&pool).await.unwrap();

    Some(Fixture { pool, company_id, user_id, wallet_id, transaction_id, journal_id })
}

fn state(pool: PgPool) -> State<AppState> {
    State(AppState { pool, config: Config::default() })
}
fn actor(user_id: Uuid, company_id: Uuid) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "wallet-test@test.invalid".into(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(["wallets:reverse".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}
fn payload() -> Json<ReverseJournal> {
    Json(ReverseJournal {
        reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
        reason: Some("wallet transaction reversal integration test".into()),
    })
}

#[tokio::test]
async fn posted_journals_reject_appended_lines() {
    let Some(f) = fixture(100, 100, true).await else { return };
    let result = sqlx::query(
        r#"
        INSERT INTO accounting.journal_line
            (company_id, journal_id, line_no, account_id, debit_minor, credit_minor,
             project_id, cost_center_id, description, currency)
        SELECT $1, $2, 3, jl.account_id, 1, 0, jl.project_id, jl.cost_center_id,
               'late posted journal line', 'AFN'
          FROM accounting.journal_line jl
         WHERE jl.company_id = $1 AND jl.journal_id = $2
         LIMIT 1
        "#,
    )
    .bind(f.company_id)
    .bind(f.journal_id)
    .execute(&f.pool)
    .await;
    match result {
        Err(sqlx::Error::Database(error)) if error.code().as_deref() == Some("23514") => {}
        other => panic!("posted journal line insert must be rejected by the immutability trigger: {other:?}"),
    }

    let line_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_line WHERE company_id=$1 AND journal_id=$2",
    )
    .bind(f.company_id)
    .bind(f.journal_id)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(line_count, 2);
    f.pool.close().await;
}

#[tokio::test]
async fn direct_posted_journal_insert_without_lines_is_rejected() {
    let Some(f) = fixture(100, 100, true).await else { return };
    let period_id: Uuid = sqlx::query_scalar(
        "SELECT period_id FROM accounting.journal_entry WHERE company_id=$1 AND id=$2",
    )
    .bind(f.company_id)
    .bind(f.journal_id)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    let journal_no = format!("JE-DIRECT-POST-{}", Uuid::now_v7());
    let result = sqlx::query_scalar::<_, Uuid>(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id, journal_no, journal_type, posting_date, period_id, status,
             source_type, source_id, description, currency, total_debit_minor,
             total_credit_minor, posted_at, posted_by)
        VALUES ($1, $2, 'MANUAL', DATE '2026-01-20', $3, 'POSTED',
                'WALLET_ADJUSTMENT', $4, 'Invalid direct posted insert', 'AFN', 100, 100, now(), $5)
        RETURNING id
        "#,
    )
    .bind(f.company_id)
    .bind(&journal_no)
    .bind(period_id)
    .bind(f.transaction_id)
    .bind(f.user_id)
    .fetch_one(&f.pool)
    .await;
    match result {
        Err(sqlx::Error::Database(error)) if error.code().as_deref() == Some("23514") => {}
        other => panic!("direct POSTED journal insert without balanced lines must fail: {other:?}"),
    }

    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id=$1 AND journal_no=$2",
    )
    .bind(f.company_id)
    .bind(&journal_no)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(count, 0);
    f.pool.close().await;
}

#[tokio::test]
async fn concurrent_line_insert_cannot_race_journal_posting() {
    use std::time::Duration;

    let Some(f) = fixture(100, 100, false).await else { return };
    let mut posting_tx = f.pool.begin().await.unwrap();
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2",
    )
    .bind(f.company_id)
    .bind(f.journal_id)
    .bind(f.user_id)
    .execute(&mut *posting_tx)
    .await
    .unwrap();

    // The posting transaction now holds the journal row lock after validating
    // its two lines. A concurrent append must wait, then observe POSTED and fail.
    let pool = f.pool.clone();
    let company_id = f.company_id;
    let journal_id = f.journal_id;
    let (started_tx, started_rx) = tokio::sync::oneshot::channel();
    let mut insert_task = tokio::spawn(async move {
        let mut conn = pool.acquire().await.unwrap();
        let _ = started_tx.send(());
        sqlx::query(
            r#"
            INSERT INTO accounting.journal_line
                (company_id, journal_id, line_no, account_id, debit_minor, credit_minor,
                 project_id, cost_center_id, description, currency)
            SELECT $1, $2, 3, jl.account_id, 1, 0, jl.project_id, jl.cost_center_id,
                   'concurrent late line', 'AFN'
              FROM accounting.journal_line jl
             WHERE jl.company_id = $1 AND jl.journal_id = $2
             LIMIT 1
            "#,
        )
        .bind(company_id)
        .bind(journal_id)
        .execute(&mut *conn)
        .await
    });
    started_rx.await.unwrap();
    let before_post_commit =
        tokio::time::timeout(Duration::from_millis(150), &mut insert_task).await;
    assert!(
        before_post_commit.is_err(),
        "line insertion should wait for the in-flight journal posting lock"
    );

    posting_tx.commit().await.unwrap();
    let insert_result = insert_task.await.unwrap();
    match insert_result {
        Err(sqlx::Error::Database(error)) if error.code().as_deref() == Some("23514") => {}
        other => panic!("concurrent line insert must fail after posting commits: {other:?}"),
    }

    let line_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_line WHERE company_id=$1 AND journal_id=$2",
    )
    .bind(f.company_id)
    .bind(f.journal_id)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(line_count, 2);
    f.pool.close().await;
}

#[tokio::test]
async fn mismatched_wallet_source_journal_totals_block_reversal_without_side_effects() {
    // The journal header and balanced journal lines record 101 while the
    // wallet transaction records 100. Reversal must not mirror the mismatch.
    let Some(f) = fixture(101, 101, true).await else { return };
    let result = wallets::reverse_wallet_transaction(
        state(f.pool.clone()), actor(f.user_id, f.company_id),
        Path(f.wallet_id), Path(f.transaction_id), payload()
    ).await;
    assert!(
        matches!(&result, Err(AppError::Conflict(_))),
        "mismatched source journal totals must block reversal: {result:?}"
    );

    let (journal_status, reversal_journals, compensation_rows): (String, i64, i64) = sqlx::query_as(
        r#"
        SELECT je.status,
               (SELECT COUNT(*)::bigint FROM accounting.journal_entry r
                 WHERE r.company_id = je.company_id AND r.reversal_of_id = je.id),
               (SELECT COUNT(*)::bigint FROM wallets.wallet_transaction wt
                 WHERE wt.company_id = je.company_id
                   AND wt.reversal_of_transaction_id = $2)
          FROM accounting.journal_entry je
         WHERE je.company_id = $1 AND je.source_id = $2
        "#,
    )
    .bind(f.company_id)
    .bind(f.transaction_id)
    .fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_status, "POSTED");
    assert_eq!(reversal_journals, 0);
    assert_eq!(compensation_rows, 0);
    f.pool.close().await;
}


#[tokio::test]
async fn posting_rejects_journal_lines_that_disagree_with_header() {
    let Some(f) = fixture(100, 99, false).await else { return };
    let result = sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2",
    )
    .bind(f.company_id)
    .bind(f.journal_id)
    .bind(f.user_id)
    .execute(&f.pool)
    .await;
    match result {
        Err(sqlx::Error::Database(error)) if error.code().as_deref() == Some("23514") => {}
        other => panic!("posting must reject journal lines that do not match header totals: {other:?}"),
    }

    let (status, posted_at): (String, Option<chrono::DateTime<chrono::Utc>>) = sqlx::query_as(
        "SELECT status, posted_at FROM accounting.journal_entry WHERE company_id=$1 AND id=$2",
    )
    .bind(f.company_id)
    .bind(f.journal_id)
    .fetch_one(&f.pool)
    .await
    .unwrap();
    assert_eq!(status, "DRAFT");
    assert!(posted_at.is_none());
    f.pool.close().await;
}

#[tokio::test]
async fn wallet_reversal_rejects_unposted_journal_without_side_effects() {
    let Some(f) = fixture(100, 99, false).await else { return };
    let result = wallets::reverse_wallet_transaction(
        state(f.pool.clone()), actor(f.user_id, f.company_id),
        Path(f.wallet_id), Path(f.transaction_id), payload()
    ).await;
    assert!(
        matches!(&result, Err(AppError::Conflict(_))),
        "wallet reversal must reject a non-posted source journal: {result:?}"
    );

    let (journal_status, reversal_journals, compensation_rows): (String, i64, i64) = sqlx::query_as(
        r#"
        SELECT je.status,
               (SELECT COUNT(*)::bigint FROM accounting.journal_entry r
                 WHERE r.company_id = je.company_id AND r.reversal_of_id = je.id),
               (SELECT COUNT(*)::bigint FROM wallets.wallet_transaction wt
                 WHERE wt.company_id = je.company_id
                   AND wt.reversal_of_transaction_id = $2)
          FROM accounting.journal_entry je
         WHERE je.company_id = $1 AND je.source_id = $2
        "#,
    )
    .bind(f.company_id)
    .bind(f.transaction_id)
    .fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_status, "DRAFT");
    assert_eq!(reversal_journals, 0);
    assert_eq!(compensation_rows, 0);
    f.pool.close().await;
}

#[tokio::test]
async fn concurrent_wallet_transaction_reversal_creates_one_compensation_row() {
    let Some(f) = fixture(100, 100, true).await else { return };
    let (first, second) = tokio::join!(
        wallets::reverse_wallet_transaction(
            state(f.pool.clone()), actor(f.user_id, f.company_id),
            Path(f.wallet_id), Path(f.transaction_id), payload()
        ),
        wallets::reverse_wallet_transaction(
            state(f.pool.clone()), actor(f.user_id, f.company_id),
            Path(f.wallet_id), Path(f.transaction_id), payload()
        )
    );
    assert_eq!(usize::from(first.is_ok()) + usize::from(second.is_ok()), 1);
    assert_eq!(
        usize::from(matches!(first, Err(AppError::Conflict(_))))
            + usize::from(matches!(second, Err(AppError::Conflict(_)))),
        1
    );

    let (reversal_count, reversal_of): (i64, Option<Uuid>) = sqlx::query_as(
        "SELECT COUNT(*)::bigint, (ARRAY_AGG(reversal_of_transaction_id))[1] FROM wallets.wallet_transaction WHERE company_id=$1 AND transaction_type='REVERSAL' AND reversal_of_transaction_id=$2",
    )
    .bind(f.company_id)
    .bind(f.transaction_id)
    .fetch_one(&f.pool).await.unwrap();
    assert_eq!(reversal_count, 1);
    assert_eq!(reversal_of, Some(f.transaction_id));

    let (original_status, reversal_journal_count): (String, i64) = sqlx::query_as(
        "SELECT original.status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry reversal WHERE reversal.company_id=original.company_id AND reversal.reversal_of_id=original.id) FROM accounting.journal_entry original WHERE original.company_id=$1 AND original.source_id=$2",
    )
    .bind(f.company_id)
    .bind(f.transaction_id)
    .fetch_one(&f.pool).await.unwrap();
    assert_eq!(original_status, "REVERSED");
    assert_eq!(reversal_journal_count, 1);
    f.pool.close().await;
}
