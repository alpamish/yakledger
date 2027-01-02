//! PostgreSQL source-document reversal tests for fixed assets.
use axum::{extract::{Path, State}, Json};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_api::{app::AppState, auth_ext::CurrentUser, routes::{assets, journals::ReverseJournal}};
use yl_core::{config::Config, errors::AppError, session::{AuthUser, PermissionSet, ProjectScope}};

struct Fixture {
    pool: PgPool,
    company: Uuid,
    user: Uuid,
    asset: Uuid,
    acquisition_journal: Uuid,
    disposal_journal: Option<Uuid>,
}

async fn fixture(disposed: bool, accumulated: i64) -> Option<Fixture> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    let pool = PgPoolOptions::new().max_connections(6).connect(&url).await.expect("isolated test DB");
    let suffix = Uuid::now_v7().simple().to_string();
    let company: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code,name) VALUES ($1,$2) RETURNING id",
    )
    .bind(format!("AST-REV-{suffix}"))
    .bind(format!("Asset reversal {suffix}"))
    .fetch_one(&pool).await.unwrap();
    let user: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id,email,password_hash,full_name) VALUES ($1,$2,'test-hash','Asset Test') RETURNING id",
    )
    .bind(company)
    .bind(format!("ast-rev-{suffix}@test.invalid"))
    .fetch_one(&pool).await.unwrap();
    let project: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id,code,name,currency) VALUES ($1,$2,'Asset Project','AFN') RETURNING id",
    )
    .bind(company)
    .bind(format!("AST-PRJ-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let cost_center: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id,code,name) VALUES ($1,$2,'Asset Cost Center') RETURNING id",
    )
    .bind(company)
    .bind(format!("AST-CC-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let category: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.asset_category (company_id,code,name,useful_life_months) VALUES ($1,$2,'Test Asset Category',60) RETURNING id",
    )
    .bind(company)
    .bind(format!("AST-CAT-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let cash: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Asset Test Cash','ASSET','CASH','DEBIT') RETURNING id",
    )
    .bind(company)
    .bind(format!("AST-CASH-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let fixed_asset_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Asset Test Fixed Asset','ASSET','FIXED_ASSET','DEBIT') RETURNING id",
    )
    .bind(company)
    .bind(format!("AST-FA-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let accum_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Asset Test Accum Dep','ASSET','ACCUMULATED_DEPRECIATION','CREDIT') RETURNING id",
    )
    .bind(company)
    .bind(format!("AST-ACCUM-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let loss_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Asset Test Disposal Loss','EXPENSE','GENERAL','DEBIT') RETURNING id",
    )
    .bind(company)
    .bind(format!("AST-LOSS-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let fiscal_year: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id,code,start_date,end_date) VALUES ($1,$2,DATE '2026-01-01',DATE '2026-12-31') RETURNING id",
    )
    .bind(company)
    .bind(format!("AST-FY-{suffix}"))
    .fetch_one(&pool).await.unwrap();
    let period: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.accounting_period (company_id,fiscal_year_id,period_no,start_date,end_date) VALUES ($1,$2,1,DATE '2026-01-01',DATE '2026-01-31') RETURNING id",
    )
    .bind(company)
    .bind(fiscal_year)
    .fetch_one(&pool).await.unwrap();
    let asset: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO assets.fixed_asset
            (company_id,asset_no,name,category_id,acquisition_date,cost_minor,salvage_minor,
             useful_life_months,accumulated_depreciation_minor,project_id,cost_center_id,
             funding_type,cash_account_id)
        VALUES ($1,$2,'Test Fixed Asset',$3,DATE '2026-01-10',1000,0,60,$4,$5,$6,'CASH',$7)
        RETURNING id
        "#,
    )
    .bind(company)
    .bind(format!("AST-{suffix}"))
    .bind(category)
    .bind(accumulated)
    .bind(project)
    .bind(cost_center)
    .bind(cash)
    .fetch_one(&pool).await.unwrap();

    let acquisition_journal: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,
             description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by)
        VALUES ($1,$2,'MANUAL',DATE '2026-01-10',$3,'DRAFT','ASSET_ACQUISITION',$4,
                'Asset acquisition','AFN',1000,1000,now(),$5)
        RETURNING id
        "#,
    )
    .bind(company)
    .bind(format!("AST-ACQ-JE-{suffix}"))
    .bind(period)
    .bind(asset)
    .bind(user)
    .fetch_one(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,project_id,cost_center_id,description,currency) VALUES ($1,$2,1,$3,1000,0,$5,$6,'Fixed asset','AFN'),($1,$2,2,$4,0,1000,$5,$6,'Cash funding','AFN')",
    )
    .bind(company).bind(acquisition_journal).bind(fixed_asset_account).bind(cash)
    .bind(project).bind(cost_center).execute(&pool).await.unwrap();
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company).bind(acquisition_journal).bind(user).execute(&pool).await.unwrap();
    sqlx::query("UPDATE assets.fixed_asset SET acquisition_journal_id=$3 WHERE company_id=$1 AND id=$2")
        .bind(company).bind(asset).bind(acquisition_journal).execute(&pool).await.unwrap();

    let disposal_journal = if disposed {
        let journal: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO accounting.journal_entry
                (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,
                 description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by)
            VALUES ($1,$2,'DISPOSAL',DATE '2026-01-20',$3,'DRAFT','ASSET_DISPOSAL',$4,
                    'Asset disposal','AFN',1000,1000,now(),$5)
            RETURNING id
            "#,
        )
        .bind(company)
        .bind(format!("AST-DISP-JE-{suffix}"))
        .bind(period)
        .bind(asset)
        .bind(user)
        .fetch_one(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,project_id,cost_center_id,description,currency) VALUES ($1,$2,1,$3,100,0,$5,$6,'Accumulated depreciation','AFN'),($1,$2,2,$4,900,0,$5,$6,'Disposal loss','AFN'),($1,$2,3,$7,0,1000,$5,$6,'Fixed asset cost','AFN')",
        )
        .bind(company).bind(journal).bind(accum_account).bind(loss_account)
        .bind(project).bind(cost_center).bind(fixed_asset_account)
        .execute(&pool).await.unwrap();
        sqlx::query(
            "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
        )
        .bind(company).bind(journal).bind(user).execute(&pool).await.unwrap();
        sqlx::query(
            "UPDATE assets.fixed_asset SET status='DISPOSED',disposed_at=DATE '2026-01-20',disposal_proceeds_minor=0,disposal_journal_id=$3 WHERE company_id=$1 AND id=$2",
        )
        .bind(company).bind(asset).bind(journal).execute(&pool).await.unwrap();
        Some(journal)
    } else { None };

    Some(Fixture { pool, company, user, asset, acquisition_journal, disposal_journal })
}

fn state(pool: PgPool) -> State<AppState> {
    State(AppState { pool, config: Config::default() })
}
fn actor(user: Uuid, company: Uuid) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id: user,
        company_id: company,
        email: "asset-test@test.invalid".into(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(["assets:reverse".to_string(), "assets:depreciate".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}
fn payload() -> Json<ReverseJournal> {
    Json(ReverseJournal {
        reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
        reason: Some("asset reversal integration test".into()),
    })
}

#[tokio::test]
async fn cash_asset_acquisition_can_be_reversed_before_depreciation() {
    let Some(f) = fixture(false, 0).await else { return };
    let result = assets::reverse_asset_acquisition(
        state(f.pool.clone()), actor(f.user, f.company), Path(f.asset), payload(),
    ).await;
    assert!(result.is_ok(), "un-depreciated cash acquisition should reverse: {result:?}");
    let (status, version): (String, i32) = sqlx::query_as(
        "SELECT status,version FROM assets.fixed_asset WHERE company_id=$1 AND id=$2",
    ).bind(f.company).bind(f.asset).fetch_one(&f.pool).await.unwrap();
    assert_eq!((status.as_str(), version), ("REVERSED", 2));
    let (journal_status, reversal_count): (String, i64) = sqlx::query_as(
        "SELECT status,(SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.company_id=je.company_id AND r.reversal_of_id=je.id) FROM accounting.journal_entry je WHERE je.company_id=$1 AND je.id=$2",
    ).bind(f.company).bind(f.acquisition_journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_status, "REVERSED");
    assert_eq!(reversal_count, 1);
    f.pool.close().await;
}

#[tokio::test]
async fn asset_acquisition_with_depreciation_cannot_be_reversed() {
    let Some(f) = fixture(false, 100).await else { return };
    let result = assets::reverse_asset_acquisition(
        state(f.pool.clone()), actor(f.user, f.company), Path(f.asset), payload(),
    ).await;
    assert!(matches!(result, Err(AppError::Conflict(_))));
    let status: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id=$1 AND id=$2",
    ).bind(f.company).bind(f.acquisition_journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(status, "POSTED");
    f.pool.close().await;
}

#[tokio::test]
async fn depreciation_reversal_rejects_asset_balance_mismatch_without_side_effects() {
    let Some(f) = fixture(false, 200).await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let expense_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Depreciation Test Expense','EXPENSE','GENERAL','DEBIT') RETURNING id",
    )
    .bind(f.company)
    .bind(format!("AST-DEP-EXP-{suffix}"))
    .fetch_one(&f.pool).await.unwrap();
    let period: Uuid = sqlx::query_scalar(
        "SELECT id FROM accounting.accounting_period WHERE company_id=$1 ORDER BY period_no LIMIT 1",
    )
    .bind(f.company).fetch_one(&f.pool).await.unwrap();
    let run_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO assets.depreciation_run
            (company_id,run_no,period_start,period_end,status,total_minor,created_by)
        VALUES ($1,$2,DATE '2026-01-01',DATE '2026-01-31','POSTED',100,$3)
        RETURNING id
        "#,
    )
    .bind(f.company)
    .bind(format!("AST-DEP-{suffix}"))
    .bind(f.user)
    .fetch_one(&f.pool).await.unwrap();
    let journal_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,
             description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by)
        VALUES ($1,$2,'DEPRECIATION',DATE '2026-01-31',$3,'DRAFT','DEPRECIATION_RUN',$4,
                'Depreciation run','AFN',100,100,now(),$5)
        RETURNING id
        "#,
    )
    .bind(f.company)
    .bind(format!("AST-DEP-JE-{suffix}"))
    .bind(period)
    .bind(run_id)
    .bind(f.user)
    .fetch_one(&f.pool).await.unwrap();
    let (asset_project_id, asset_cost_center_id): (Option<Uuid>, Option<Uuid>) = sqlx::query_as(
        "SELECT project_id, cost_center_id FROM assets.fixed_asset WHERE company_id=$1 AND id=$2",
    )
    .bind(f.company).bind(f.asset).fetch_one(&f.pool).await.unwrap();
    let accumulated_account: Uuid = sqlx::query_scalar(
        "SELECT id FROM accounting.account WHERE company_id=$1 AND name='Asset Test Accum Dep'",
    )
    .bind(f.company).fetch_one(&f.pool).await.unwrap();
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,project_id,cost_center_id,description,currency) VALUES ($1,$2,1,$3,100,0,$5,$6,'Depreciation expense','AFN'),($1,$2,2,$4,0,100,$5,$6,'Accumulated depreciation','AFN')",
    )
    .bind(f.company).bind(journal_id).bind(expense_account).bind(accumulated_account)
    .bind(asset_project_id).bind(asset_cost_center_id)
    .execute(&f.pool).await.unwrap();
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(f.company).bind(journal_id).bind(f.user).execute(&f.pool).await.unwrap();
    sqlx::query("UPDATE assets.depreciation_run SET journal_id=$3 WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(run_id).bind(journal_id).execute(&f.pool).await.unwrap();
    sqlx::query(
        "INSERT INTO assets.depreciation_line (company_id,run_id,asset_id,amount_minor,accumulated_after_minor) VALUES ($1,$2,$3,100,200)",
    )
    .bind(f.company).bind(run_id).bind(f.asset).execute(&f.pool).await.unwrap();
    // Simulate an independently corrupted asset subledger balance.
    sqlx::query("UPDATE assets.fixed_asset SET accumulated_depreciation_minor=99 WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.asset).execute(&f.pool).await.unwrap();

    let result = assets::reverse_depreciation_run(
        state(f.pool.clone()), actor(f.user, f.company), Path(run_id), payload(),
    ).await;
    assert!(matches!(result, Err(AppError::Conflict(_))),
        "depreciation reversal must reject a mismatched asset balance: {result:?}");

    let (run_status, journal_status, accumulated): (String, String, i64) = sqlx::query_as(
        "SELECT r.status,j.status,a.accumulated_depreciation_minor FROM assets.depreciation_run r JOIN accounting.journal_entry j ON j.company_id=r.company_id AND j.id=r.journal_id JOIN assets.fixed_asset a ON a.company_id=r.company_id AND a.id=$3 WHERE r.company_id=$1 AND r.id=$2",
    )
    .bind(f.company).bind(run_id).bind(f.asset).fetch_one(&f.pool).await.unwrap();
    assert_eq!(run_status, "POSTED");
    assert_eq!(journal_status, "POSTED");
    assert_eq!(accumulated, 99);
    f.pool.close().await;
}

#[tokio::test]
async fn asset_disposal_reversal_restores_active_asset_and_reverses_journal() {
    let Some(f) = fixture(true, 100).await else { return };
    let disposal_journal = f.disposal_journal.unwrap();
    let result = assets::reverse_asset_disposal(
        state(f.pool.clone()), actor(f.user, f.company), Path(f.asset), payload(),
    ).await;
    assert!(result.is_ok(), "disposal should reverse: {result:?}");
    let (status, disposed_at, proceeds, reversal_journal): (String, Option<chrono::NaiveDate>, Option<i64>, Option<Uuid>) =
        sqlx::query_as(
            "SELECT status,disposed_at,disposal_proceeds_minor,disposal_reversal_journal_id FROM assets.fixed_asset WHERE company_id=$1 AND id=$2",
        ).bind(f.company).bind(f.asset).fetch_one(&f.pool).await.unwrap();
    assert_eq!(status, "ACTIVE");
    assert_eq!(disposed_at, None);
    assert_eq!(proceeds, None);
    let reversal_journal = reversal_journal.unwrap();
    let reversal_of: Option<Uuid> = sqlx::query_scalar(
        "SELECT reversal_of_id FROM accounting.journal_entry WHERE company_id=$1 AND id=$2",
    ).bind(f.company).bind(reversal_journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(reversal_of, Some(disposal_journal));
    let original_status: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id=$1 AND id=$2",
    ).bind(f.company).bind(disposal_journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(original_status, "REVERSED");
    f.pool.close().await;
}


#[tokio::test]
async fn asset_disposal_reversal_rejects_orphaned_reversal_timestamp_without_side_effects() {
    let Some(f) = fixture(true, 100).await else { return };
    let disposal_journal = f.disposal_journal.unwrap();
    sqlx::query(
        "UPDATE assets.fixed_asset SET disposal_reversed_at = now() WHERE company_id = $1 AND id = $2",
    )
    .bind(f.company)
    .bind(f.asset)
    .execute(&f.pool)
    .await
    .expect("simulate inconsistent historical reversal provenance");

    let result = assets::reverse_asset_disposal(
        state(f.pool.clone()),
        actor(f.user, f.company),
        Path(f.asset),
        payload(),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Conflict(_))),
        "an orphaned reversal timestamp must fail closed: {result:?}",
    );

    let (asset_status, reversal_journal, reversed_at): (String, Option<Uuid>, Option<chrono::DateTime<chrono::Utc>>) =
        sqlx::query_as(
            "SELECT status, disposal_reversal_journal_id, disposal_reversed_at FROM assets.fixed_asset WHERE company_id = $1 AND id = $2",
        )
        .bind(f.company)
        .bind(f.asset)
        .fetch_one(&f.pool)
        .await
        .expect("read unchanged asset");
    assert_eq!(asset_status, "DISPOSED");
    assert!(reversal_journal.is_none());
    assert!(reversed_at.is_some());

    let (journal_status, reversal_count): (String, i64) = sqlx::query_as(
        "SELECT status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.company_id = je.company_id AND r.reversal_of_id = je.id) FROM accounting.journal_entry je WHERE je.company_id = $1 AND je.id = $2",
    )
    .bind(f.company)
    .bind(disposal_journal)
    .fetch_one(&f.pool)
    .await
    .expect("read unchanged disposal journal");
    assert_eq!(journal_status, "POSTED");
    assert_eq!(reversal_count, 0);
    f.pool.close().await;
}
