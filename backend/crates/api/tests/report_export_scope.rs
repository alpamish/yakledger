//! Company and permission scoping for CSV financial-report exports.

use axum::{
    body::to_bytes,
    extract::{Query, State},
    http::{header, StatusCode},
};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_accounting::{accounts, posting};
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::reports::{self, DateRangeQuery},
};
use yl_core::{
    account_role::AccountRole,
    config::Config,
    money::Currency,
    session::{AuthUser, PermissionSet, ProjectScope},
    MoneyMinor,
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

fn actor(company_id: Uuid, user_id: Uuid, can_view_reports: bool, company_wide: bool) -> CurrentUser {
    let permissions = if can_view_reports {
        vec!["reports:view".to_string()]
    } else {
        Vec::new()
    };
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "report-export-scope@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(permissions),
        project_scope: ProjectScope {
            all: company_wide,
            ids: Vec::new(),
        },
    })
}

fn csv_query(date: NaiveDate) -> Query<DateRangeQuery> {
    Query(DateRangeQuery {
        from: Some(date),
        to: Some(date),
        format: Some("csv".to_string()),
    })
}

async fn post_report_sentinel(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    actor_id: Uuid,
    project_id: Uuid,
    cost_center_id: Uuid,
    suffix: &str,
    date: NaiveDate,
) -> String {
    let code = format!("REPORT-SCOPE-{suffix}");
    let account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, 'Report Scope Sentinel', 'ASSET', 'CASH', 'DEBIT', 'AFN')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(&code)
    .fetch_one(&mut **tx)
    .await
    .expect("insert sentinel account");

    let _posted = posting::post(
        &mut **tx,
        actor_id,
        &JournalCommand {
            company_id,
            journal_type: JournalType::Manual,
            posting_date: date,
            source_type: "REPORT_SCOPE_TEST".to_string(),
            source_id: Uuid::now_v7(),
            reversal_of_id: None,
            description: format!("Report export tenant-scope sentinel {suffix}"),
            currency: Currency::AFN,
            lines: vec![
                JournalLineCommand::debit_account(account_id, MoneyMinor::new(1_234))
                    .with_dimensions(Some(project_id), Some(cost_center_id)),
                JournalLineCommand::credit(
                    AccountRole::OpeningBalanceEquity,
                    MoneyMinor::new(1_234),
                )
                .with_dimensions(Some(project_id), Some(cost_center_id)),
            ],
        },
    )
    .await
    .expect("post report scope sentinel journal");

    code
}

#[tokio::test]
async fn trial_balance_csv_requires_report_permission_and_company_scope() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let suffix = Uuid::now_v7().simple().to_string();
    let date = NaiveDate::from_ymd_opt(2026, 2, 5).expect("valid report date");
    let mut tx = pool.begin().await.expect("begin report fixture");

    let local_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("REPORT-LOCAL-{suffix}"))
    .bind("Local report company")
    .fetch_one(&mut *tx)
    .await
    .expect("insert local company");

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("REPORT-FOREIGN-{suffix}"))
    .bind("Foreign report company")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let local_user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Local Report User') RETURNING id",
    )
    .bind(local_company_id)
    .bind(format!("report-local-{suffix}@test.invalid"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert local report user");

    let foreign_user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Foreign Report User') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("report-foreign-{suffix}@test.invalid"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign report user");

    let local_cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Local Report Cost Center') RETURNING id",
    )
    .bind(local_company_id)
    .bind(format!("REPORT-LOCAL-CC-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert local report cost center");

    let foreign_cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Foreign Report Cost Center') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("REPORT-FOREIGN-CC-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign report cost center");

    let local_project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Local Report Project', 'AFN', $3) RETURNING id",
    )
    .bind(local_company_id)
    .bind(format!("REPORT-LOCAL-P-{suffix}"))
    .bind(local_cost_center_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert local report project");

    let foreign_project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Foreign Report Project', 'AFN', $3) RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("REPORT-FOREIGN-P-{suffix}"))
    .bind(foreign_cost_center_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign report project");

    let local_fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(local_company_id)
    .bind(format!("REPORT-LOCAL-FY-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert local fiscal year");

    let foreign_fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("REPORT-FOREIGN-FY-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign fiscal year");

    for (company_id, fiscal_year_id) in [
        (local_company_id, local_fiscal_year_id),
        (foreign_company_id, foreign_fiscal_year_id),
    ] {
        sqlx::query(
            "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 2, DATE '2026-02-01', DATE '2026-02-28')",
        )
        .bind(company_id)
        .bind(fiscal_year_id)
        .execute(&mut *tx)
        .await
        .expect("insert open report accounting period");
    }

    accounts::seed_chart(&mut tx, local_company_id)
        .await
        .expect("seed local chart");
    accounts::seed_chart(&mut tx, foreign_company_id)
        .await
        .expect("seed foreign chart");

    let local_code = post_report_sentinel(
        &mut tx,
        local_company_id,
        local_user_id,
        local_project_id,
        local_cost_center_id,
        &format!("LOCAL-{suffix}"),
        date,
    )
    .await;
    let foreign_code = post_report_sentinel(
        &mut tx,
        foreign_company_id,
        foreign_user_id,
        foreign_project_id,
        foreign_cost_center_id,
        &format!("FOREIGN-{suffix}"),
        date,
    )
    .await;

    tx.commit().await.expect("commit report fixture");

    let state = AppState {
        pool,
        config: Config::default(),
    };

    let no_permission = reports::trial_balance(
        State(state.clone()),
        actor(local_company_id, local_user_id, false, true),
        csv_query(date),
    )
    .await;
    assert!(
        no_permission.is_err(),
        "CSV export must reject users without reports:view",
    );

    let project_scoped = reports::trial_balance(
        State(state.clone()),
        actor(local_company_id, local_user_id, true, false),
        csv_query(date),
    )
    .await;
    assert!(
        project_scoped.is_err(),
        "company-wide financial exports must reject project-scoped users",
    );


    let scoped_actor = || actor(local_company_id, local_user_id, true, false);
    let date_range = || {
        Query(DateRangeQuery {
            from: Some(date),
            to: Some(date),
            format: None,
        })
    };
    let as_of = || {
        Query(reports::AsOfQuery {
            as_of: Some(date),
            format: None,
        })
    };
    let general_ledger = || {
        Query(reports::GeneralLedgerQuery {
            from: Some(date),
            to: Some(date),
            account_id: None,
        })
    };

    assert!(reports::income_statement(State(state.clone()), scoped_actor(), date_range()).await.is_err());
    assert!(reports::balance_sheet(State(state.clone()), scoped_actor(), as_of()).await.is_err());
    assert!(reports::project_pnl(State(state.clone()), scoped_actor(), date_range()).await.is_err());
    assert!(reports::general_ledger(State(state.clone()), scoped_actor(), general_ledger()).await.is_err());
    assert!(reports::kpis(State(state.clone()), scoped_actor(), date_range()).await.is_err());
    assert!(reports::reconciliation_full(State(state.clone()), scoped_actor(), as_of()).await.is_err());
    assert!(reports::reconciliation_supplier(State(state.clone()), scoped_actor()).await.is_err());
    assert!(reports::reconciliation_contractor(State(state.clone()), scoped_actor()).await.is_err());
    assert!(reports::reconciliation_retention(State(state.clone()), scoped_actor()).await.is_err());
    assert!(reports::reconciliation_salary(State(state.clone()), scoped_actor()).await.is_err());
    assert!(reports::reconciliation_employee_loans(State(state.clone()), scoped_actor()).await.is_err());
    assert!(reports::reconciliation_advances(State(state.clone()), scoped_actor()).await.is_err());
    assert!(reports::reconciliation_wallets(State(state.clone()), scoped_actor()).await.is_err());

    let response = reports::trial_balance(
        State(state.clone()),
        actor(local_company_id, local_user_id, true, true),
        csv_query(date),
    )
    .await
    .expect("authorized company-wide CSV export");
    assert_eq!(response.status(), StatusCode::OK);
    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .expect("CSV content type")
        .to_str()
        .expect("valid content type");
    assert!(content_type.starts_with("text/csv"));

    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("read trial balance CSV");
    let csv = String::from_utf8(body.to_vec()).expect("CSV UTF-8");
    assert!(csv.contains(&local_code), "local company account should be exported");
    assert!(
        !csv.contains(&foreign_code),
        "foreign company account must not leak into CSV export",
    );
}
