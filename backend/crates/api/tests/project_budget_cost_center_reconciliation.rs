//! PostgreSQL end-to-end reconciliation for a project budget's non-NULL cost-center dimension.

use axum::{Json, extract::{Path, State}};
use chrono::NaiveDate;
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::projects,
    routes::expenses,
};
use yl_core::{
    config::Config,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let Ok(url) = std::env::var("YL_TEST_DATABASE_URL") else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").as_deref() == Ok("1") {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(PgPoolOptions::new().max_connections(8).connect(&url).await.expect("connect isolated PostgreSQL test database"))
}

#[tokio::test]
async fn project_budget_cost_center_reconciles_expense_and_both_journal_lines() {
    let Some(pool) = test_pool().await else { return };

    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("BUDGET-CC-{}", Uuid::now_v7().simple()))
    .bind("Budget cost-center reconciliation")
    .fetch_one(&pool).await.expect("create company");

    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Budget CC Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("budget-cc-{}@test.invalid", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("create user");

    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Cost center reconciliation', 'AFN') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("BUDGET-CC-{}", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("create project");

    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Project fuel') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CC-{}", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("create cost center");

    let account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id, code, name, root_type, account_type, normal_balance) VALUES ($1, $2, 'Project fuel expense', 'EXPENSE', 'EXPENSE', 'DEBIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-{}", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("create expense account");

    sqlx::query("INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'MANAGER')")
        .bind(project_id).bind(user_id).execute(&pool).await.expect("assign project manager");

    {
        let mut conn = pool.acquire().await.expect("acquire chart seed connection");
        yl_accounting::accounts::seed_chart(&mut conn, company_id).await.expect("seed chart defaults");
    }

    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("FY-{}", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("create fiscal year");
    sqlx::query(
        "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 1, DATE '2026-01-01', DATE '2026-12-31')",
    )
    .bind(company_id).bind(fiscal_year_id).execute(&pool).await.expect("create open accounting period");

    let state = AppState { pool: pool.clone(), config: Config::default() };
    let auth = AuthUser {
        user_id,
        company_id,
        email: "budget-cc@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet([
            "projects:view", "projects:budgets:create", "projects:approve", "expenses:create", "expenses:reverse",
        ].into_iter().map(str::to_string).collect()),
        project_scope: ProjectScope { all: false, ids: vec![project_id] },
    };

    let (_, Json(draft)) = projects::create_budget(
        State(state.clone()), CurrentUser(auth.clone()), Path(project_id),
        Json(projects::CreateBudget {
            period_start: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
            period_end: NaiveDate::from_ymd_opt(2026, 12, 31).unwrap(),
            lines: vec![projects::BudgetLineRequest {
                account_id, cost_center_id: Some(cost_center_id), amount_minor: 100_000,
                control_action: Some("WARN".to_string()),
            }],
        }),
    ).await.expect("create cost-center budget");
    projects::approve_budget(
        State(state.clone()), CurrentUser(auth.clone()), Path((project_id, draft.budget.id)),
    ).await.expect("approve cost-center budget");

    let (_, Json(expense)) = expenses::create_expense(
        State(state.clone()), CurrentUser(auth.clone()),
        Json(expenses::CreateExpense {
            expense_date: Some(NaiveDate::from_ymd_opt(2026, 6, 15).unwrap()),
            account_code: None, account_id: Some(account_id), amount_minor: 125_000,
            currency: Some("AFN".to_string()), project_id: Some(project_id),
            cost_center_id: Some(cost_center_id), payee_type: None, payee_id: None,
            description: "Project fuel with explicit cost center".to_string(),
        }),
    ).await.expect("post cost-center expense");

    assert_eq!(expense.status, "POSTED");
    assert_eq!(expense.project_id, Some(project_id));
    assert_eq!(expense.cost_center_id, Some(cost_center_id));
    assert_eq!(expense.budget_warnings.len(), 1);
    assert_eq!(expense.budget_warnings[0].over_budget_minor, 25_000);
    let journal_id = expense.journal_id.expect("posted expense journal");

    let persisted: (String, i64, Option<Uuid>, Option<Uuid>, Option<Uuid>) = sqlx::query_as(
        "SELECT status, amount_minor, project_id, cost_center_id, journal_id FROM expenses.expense WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id).bind(expense.id).fetch_one(&pool).await.expect("read persisted expense");
    assert_eq!(persisted, ("POSTED".to_string(), 125_000, Some(project_id), Some(cost_center_id), Some(journal_id)));

    let journal: (i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*)::bigint, COALESCE(SUM(debit_minor), 0)::bigint,
               COALESCE(SUM(credit_minor), 0)::bigint,
               COUNT(*) FILTER (WHERE project_id = $2 AND cost_center_id = $3)::bigint,
               COUNT(*) FILTER (WHERE (account_id = $4 AND debit_minor = 125000 AND credit_minor = 0)
                                  OR (debit_minor = 0 AND credit_minor = 125000))::bigint
        FROM accounting.journal_line WHERE journal_id = $1
        "#,
    )
    .bind(journal_id).bind(project_id).bind(cost_center_id).bind(account_id)
    .fetch_one(&pool).await.expect("aggregate journal dimensions");
    assert_eq!(journal, (2, 125_000, 125_000, 2, 2), "both GL lines must preserve project and cost center and balance the expense");

    let Json(variance) = projects::project_budget_variance(
        State(state.clone()), CurrentUser(auth.clone()), Path(project_id),
    ).await.expect("read cost-center budget variance");
    assert_eq!(variance.len(), 1);
    assert_eq!(variance[0].account_id, account_id);
    assert_eq!(variance[0].cost_center_id, Some(cost_center_id));
    assert_eq!(variance[0].budget_amount_minor, 100_000);
    assert_eq!(variance[0].actual_minor, 125_000);
    assert_eq!(variance[0].remaining_minor, -25_000);
    assert_eq!(variance[0].variance_minor, 25_000);
    assert_eq!(variance[0].currency, "AFN");

    // Approving a revised budget for the same period must supersede the
    // previous version. The variance report must expose only the current
    // approved version while retaining the same posted actuals and dimensions.
    let (_, Json(revised_draft)) = projects::create_budget(
        State(state.clone()), CurrentUser(auth.clone()), Path(project_id),
        Json(projects::CreateBudget {
            period_start: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
            period_end: NaiveDate::from_ymd_opt(2026, 12, 31).unwrap(),
            lines: vec![projects::BudgetLineRequest {
                account_id, cost_center_id: Some(cost_center_id), amount_minor: 150_000,
                control_action: Some("WARN".to_string()),
            }],
        }),
    ).await.expect("create revised cost-center budget");
    assert_eq!(revised_draft.budget.version_no, draft.budget.version_no + 1);
    projects::approve_budget(
        State(state.clone()), CurrentUser(auth.clone()), Path((project_id, revised_draft.budget.id)),
    ).await.expect("approve revised cost-center budget");

    let old_status: String = sqlx::query_scalar(
        "SELECT status FROM projects.project_budget WHERE company_id = $1 AND project_id = $2 AND id = $3",
    )
    .bind(company_id).bind(project_id).bind(draft.budget.id)
    .fetch_one(&pool).await.expect("read superseded budget status");
    assert_eq!(old_status, "SUPERSEDED");

    let Json(revised_variance) = projects::project_budget_variance(
        State(state.clone()), CurrentUser(auth.clone()), Path(project_id),
    ).await.expect("read revised cost-center budget variance");
    assert_eq!(revised_variance.len(), 1, "superseded budget versions must not appear in variance");
    assert_eq!(revised_variance[0].budget_id, revised_draft.budget.id);
    assert_eq!(revised_variance[0].version_no, revised_draft.budget.version_no);
    assert_eq!(revised_variance[0].account_id, account_id);
    assert_eq!(revised_variance[0].cost_center_id, Some(cost_center_id));
    assert_eq!(revised_variance[0].budget_amount_minor, 150_000);
    assert_eq!(revised_variance[0].actual_minor, 125_000);
    assert_eq!(revised_variance[0].remaining_minor, 25_000);
    assert_eq!(revised_variance[0].variance_minor, -25_000);
    assert_eq!(revised_variance[0].currency, "AFN");

    // Reversing the posted expense must release its budget consumption.
    let Json(reversed_expense) = expenses::reverse_expense(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path(expense.id),
        Json(expenses::ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 6, 16).unwrap()),
            reason: Some("Project expense correction".to_string()),
        }),
    )
    .await
    .expect("reverse posted project expense");
    assert_eq!(reversed_expense.status, "REVERSED");
    assert_eq!(reversed_expense.journal_id, Some(journal_id));

    let original_journal_status: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_one(&pool)
    .await
    .expect("read reversed original journal status");
    assert_eq!(original_journal_status, "REVERSED");

    let Json(after_reversal) = projects::project_budget_variance(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path(project_id),
    )
    .await
    .expect("read project budget variance after expense reversal");
    assert_eq!(after_reversal.len(), 1);
    assert_eq!(after_reversal[0].budget_id, revised_draft.budget.id);
    assert_eq!(after_reversal[0].budget_amount_minor, 150_000);
    assert_eq!(after_reversal[0].actual_minor, 0);
    assert_eq!(after_reversal[0].remaining_minor, 150_000);
    assert_eq!(after_reversal[0].variance_minor, -150_000);
    assert_eq!(after_reversal[0].cost_center_id, Some(cost_center_id));

    // Keep the immutable posted/reversed journal graph in the isolated test database;
    // deleting journal lines is intentionally blocked by accounting guards.
}
