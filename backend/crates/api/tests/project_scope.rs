//! PostgreSQL route-level regression tests for project and company boundaries.

use axum::{
    Json,
    extract::{Path, Query, State},
};
use chrono::{NaiveDate, Utc};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::{CurrentUser, require_project_in_company, validate_project_dimensions_in_company},
    routes::{assets, claims, contractors, expenses, inventory, journals, payments, payroll, procurement, projects},
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

fn test_database_url() -> Option<String> {
    std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
}

async fn test_pool() -> Option<PgPool> {
    let Some(database_url) = test_database_url() else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED")
            .map(|value| value == "1")
            .unwrap_or(false)
        {
            panic!("YL_TEST_DATABASE_REQUIRED is set but no test database URL is configured");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };

    Some(
        PgPoolOptions::new()
            .max_connections(8)
            .connect(&database_url)
            .await
            .expect("connect to isolated PostgreSQL test database"),
    )
}

async fn insert_company(pool: &PgPool, label: &str) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar("INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id")
        .bind(format!("{label}-{suffix}"))
        .bind(format!("Project scope {label} {suffix}"))
        .fetch_one(pool)
        .await
        .expect("insert test company")
}

async fn insert_user(pool: &PgPool, company_id: Uuid) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user (company_id, email, password_hash, full_name)
        VALUES ($1, $2, 'test-hash', 'Project Scope Test')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("project-scope-{suffix}@test.invalid"))
    .fetch_one(pool)
    .await
    .expect("insert test user")
}

async fn insert_contractor(pool: &PgPool, company_id: Uuid, code: &str, name: &str) -> Uuid {
    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', $2) RETURNING id",
    ).bind(company_id).bind(name).fetch_one(pool).await.expect("insert test business partner");
    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, $3, $4) RETURNING id",
    ).bind(company_id).bind(code).bind(name).bind(partner_id).fetch_one(pool).await.expect("insert test contractor");
    sqlx::query("INSERT INTO core.business_partner_role (company_id, business_partner_id, role_code) VALUES ($1, $2, 'CONTRACTOR')")
        .bind(company_id).bind(partner_id).execute(pool).await.expect("insert contractor role");
    sqlx::query("INSERT INTO core.business_partner_source_link (company_id, business_partner_id, source_system, source_type, source_id, link_status) VALUES ($1, $2, 'YAKLEDGER_RUST', 'CONTRACTOR', $3, 'LINKED')")
        .bind(company_id).bind(partner_id).bind(contractor_id.to_string()).execute(pool).await.expect("insert contractor source link");
    contractor_id
}
async fn insert_project(pool: &PgPool, company_id: Uuid, code: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, $3, 'AFN') RETURNING id",
    )
    .bind(company_id)
    .bind(code)
    .bind(format!("Project {code}"))
    .fetch_one(pool)
    .await
    .expect("insert test project")
}

async fn insert_cost_center(pool: &PgPool, company_id: Uuid) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CC-{suffix}"))
    .bind("Test cost center")
    .fetch_one(pool)
    .await
    .expect("insert test cost center")
}

async fn insert_expense_account(pool: &PgPool, company_id: Uuid) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance)
        VALUES ($1, $2, 'Project Scope Expense', 'EXPENSE', 'EXPENSE', 'DEBIT')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("TEST-{suffix}"))
    .fetch_one(pool)
    .await
    .expect("insert test expense account")
}

async fn insert_accounting_period(pool: &PgPool, company_id: Uuid) -> Uuid {
    let fiscal_year_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date)
        VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("FY-{}", Uuid::now_v7().simple()))
    .fetch_one(pool)
    .await
    .expect("insert test fiscal year");

    sqlx::query_scalar(
        r#"
        INSERT INTO accounting.accounting_period
            (company_id, fiscal_year_id, period_no, start_date, end_date)
        VALUES ($1, $2, 1, DATE '2026-01-01', DATE '2026-01-31')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .fetch_one(pool)
    .await
    .expect("insert test accounting period")
}

async fn insert_expense(
    pool: &PgPool,
    company_id: Uuid,
    user_id: Uuid,
    account_id: Uuid,
    project_id: Option<Uuid>,
    cost_center_id: Option<Uuid>,
) -> Uuid {
    let expense_no = format!("EXP-{}", Uuid::now_v7().simple());
    sqlx::query_scalar(
        r#"
        INSERT INTO expenses.expense
            (company_id, expense_no, expense_date, expense_account_id, amount_minor,
             currency, project_id, cost_center_id, description, status, created_by)
        VALUES ($1, $2, $3, $4, 100, 'AFN', $5, $6, 'Project scope test', 'POSTED', $7)
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(expense_no)
    .bind(Utc::now().date_naive())
    .bind(account_id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(user_id)
    .fetch_one(pool)
    .await
    .expect("insert test expense")
}

async fn insert_journal(
    pool: &PgPool,
    company_id: Uuid,
    user_id: Uuid,
    account_id: Uuid,
    period_id: Uuid,
    journal_no: &str,
    lines: &[(Option<Uuid>, Option<Uuid>, bool)],
) -> Uuid {
    let journal_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id, journal_no, journal_type, posting_date, period_id, status,
             description, currency, total_debit_minor, total_credit_minor)
        VALUES ($1, $2, 'MANUAL', DATE '2026-01-15', $3, 'DRAFT',
                'Project scope test journal', 'AFN', 100, 100)
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(journal_no)
    .bind(period_id)
    .fetch_one(pool)
    .await
    .expect("insert test journal");

    for (index, (project_id, cost_center_id, debit)) in lines.iter().enumerate() {
        sqlx::query(
            r#"
            INSERT INTO accounting.journal_line
                (journal_id, company_id, line_no, account_id, debit_minor, credit_minor,
                 project_id, cost_center_id, currency)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'AFN')
            "#,
        )
        .bind(journal_id)
        .bind(company_id)
        .bind(index as i32 + 1)
        .bind(account_id)
        .bind(if *debit { 100_i64 } else { 0_i64 })
        .bind(if *debit { 0_i64 } else { 100_i64 })
        .bind(*project_id)
        .bind(*cost_center_id)
        .execute(pool)
        .await
        .expect("insert test journal line");
    }

    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(user_id)
    .execute(pool)
    .await
    .expect("post balanced test journal");

    journal_id
}

fn scoped_user(company_id: Uuid, user_id: Uuid, project_id: Uuid, permissions: &[&str]) -> AuthUser {
    AuthUser {
        user_id,
        company_id,
        email: "project-scope@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(permissions.iter().map(|value| (*value).to_string()).collect()),
        project_scope: ProjectScope {
            all: false,
            ids: vec![project_id],
        },
    }
}

async fn cleanup_finance_fixture(
    pool: &PgPool,
    company_ids: &[Uuid],
    user_ids: &[Uuid],
) {
    sqlx::query("DELETE FROM accounting.journal_line WHERE journal_id IN (SELECT id FROM accounting.journal_entry WHERE company_id = ANY($1))")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test journal lines");
    sqlx::query("DELETE FROM accounting.journal_entry WHERE company_id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test journals");
    sqlx::query("DELETE FROM expenses.expense WHERE company_id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test expenses");
    sqlx::query("DELETE FROM accounting.accounting_period WHERE company_id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test periods");
    sqlx::query("DELETE FROM accounting.fiscal_year WHERE company_id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test fiscal years");
    // The seeded chart's company-level role defaults reference its accounts.
    sqlx::query("DELETE FROM accounting.company_account_default WHERE company_id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test company account defaults");
    sqlx::query("DELETE FROM accounting.account WHERE company_id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test accounts");
    sqlx::query("DELETE FROM projects.project WHERE company_id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test projects");
    sqlx::query("DELETE FROM projects.cost_center WHERE company_id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test cost centers");
    sqlx::query("DELETE FROM core.app_user WHERE id = ANY($1)")
        .bind(user_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test users");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(company_ids.to_vec())
        .execute(pool)
        .await
        .expect("delete test companies");
}

#[tokio::test]
async fn project_and_financial_routes_hide_other_projects_unassigned_rows_and_other_companies() {
    let Some(pool) = test_pool().await else { return };
    let company_a = insert_company(&pool, "SCOPE-A").await;
    let company_b = insert_company(&pool, "SCOPE-B").await;
    let user_id = insert_user(&pool, company_a).await;
    let user_b = insert_user(&pool, company_b).await;
    let project_a = insert_project(&pool, company_a, "A-ONLY").await;
    let project_b = insert_project(&pool, company_a, "A-OTHER").await;
    let project_other_company = insert_project(&pool, company_b, "B-OTHER").await;
    let cost_center_a = insert_cost_center(&pool, company_a).await;
    let cost_center_b = insert_cost_center(&pool, company_b).await;
    let account_a = insert_expense_account(&pool, company_a).await;
    let account_b = insert_expense_account(&pool, company_b).await;
    let period_a = insert_accounting_period(&pool, company_a).await;
    let period_b = insert_accounting_period(&pool, company_b).await;

    let expense_a = insert_expense(&pool, company_a, user_id, account_a, Some(project_a), None).await;
    let expense_b = insert_expense(&pool, company_a, user_id, account_a, Some(project_b), None).await;
    let expense_unassigned =
        insert_expense(&pool, company_a, user_id, account_a, None, Some(cost_center_a)).await;
    let expense_other_company = insert_expense(
        &pool,
        company_b,
        user_b,
        account_b,
        Some(project_other_company),
        None,
    )
    .await;

    let journal_a = insert_journal(
        &pool,
        company_a,
        user_id,
        account_a,
        period_a,
        "SCOPE-JE-A",
        &[(Some(project_a), None, true), (Some(project_a), None, false)],
    )
    .await;
    let journal_mixed = insert_journal(
        &pool,
        company_a,
        user_id,
        account_a,
        period_a,
        "SCOPE-JE-MIXED",
        &[(Some(project_a), None, true), (Some(project_b), None, false)],
    )
    .await;
    let journal_unassigned = insert_journal(
        &pool,
        company_a,
        user_id,
        account_a,
        period_a,
        "SCOPE-JE-UNASSIGNED",
        &[(Some(project_a), None, true), (None, Some(cost_center_a), false)],
    )
    .await;
    let _journal_other_company = insert_journal(
        &pool,
        company_b,
        user_b,
        account_b,
        period_b,
        "SCOPE-JE-OTHER-COMPANY",
        &[
            (Some(project_other_company), None, true),
            (Some(project_other_company), None, false),
        ],
    )
    .await;

    let global_user = AuthUser {
        user_id,
        company_id: company_a,
        email: "company-global@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(Vec::new()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };
    let mut conn = pool.acquire().await.expect("acquire project-scope connection");
    assert!(matches!(
        require_project_in_company(&mut conn, &global_user, project_other_company).await,
        Err(AppError::NotFound(_))
    ), "company-wide scope must not authorize a project from another company");
    assert!(matches!(
        validate_project_dimensions_in_company(&mut conn, company_a, None, Some(cost_center_b)).await,
        Err(AppError::NotFound(_))
    ), "company-wide operations must reject another company's cost center");
    drop(conn);

    let state = AppState {
        pool: pool.clone(),
        config: Config::default(),
    };
    let auth = scoped_user(
        company_a,
        user_id,
        project_a,
        &["projects:view", "projects:create", "projects:costCenters:create", "expenses:view", "accounting:view"],
    );

    assert!(matches!(
        projects::create_project(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(projects::CreateProject {
                code: Some("SCOPED-CREATE-DENIED".to_string()),
                name: "Should not be created".to_string(),
                client_id: None,
                status: None,
                start_date: None,
                end_date: None,
                manager_id: None,
                contract_value_minor: None,
                currency: None,
                default_cost_center_id: None,
                description: None,
            }),
        )
        .await,
        Err(AppError::Forbidden)
    ));
    assert!(matches!(
        projects::create_cost_center(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(projects::CreateCostCenter {
                code: Some("SCOPED-CC-DENIED".to_string()),
                name: "Should not be created".to_string(),
                parent_id: None,
                is_group: None,
            }),
        )
        .await,
        Err(AppError::Forbidden)
    ));

    let Json(projects) = projects::list_projects(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Query(projects::ProjectQuery {
            status: None,
            search: None,
        }),
    )
    .await
    .expect("list scoped projects");
    assert_eq!(projects.iter().map(|row| row.id).collect::<Vec<_>>(), vec![project_a]);

    assert!(matches!(
        projects::list_cost_centers(
            State(state.clone()),
            CurrentUser(auth.clone()),
        )
        .await,
        Err(AppError::Forbidden)
    ), "project-scoped users must not receive the company-wide cost-center catalogue");

    assert!(projects::get_project(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path(project_b),
    )
    .await
    .is_err());
    assert!(matches!(
        projects::get_project(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(project_other_company),
        )
        .await,
        Err(AppError::NotFound(_))
    ));

    let Json(expenses) = expenses::list_expenses(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Query(expenses::ExpenseQuery {
            from: None,
            to: None,
            project_id: None,
            status: None,
            limit: Some(100),
        }),
    )
    .await
    .expect("list scoped expenses");
    assert_eq!(expenses.iter().map(|row| row.id).collect::<Vec<_>>(), vec![expense_a]);

    for hidden_expense in [expense_b, expense_unassigned, expense_other_company] {
        assert!(matches!(
            expenses::get_expense(
                State(state.clone()),
                CurrentUser(auth.clone()),
                Path(hidden_expense),
            )
            .await,
            Err(AppError::NotFound(_))
        ));
    }

    let Json(journals) = journals::list_journals(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Query(journals::JournalQuery {
            from: None,
            to: None,
            journal_type: None,
            status: None,
            project_id: None,
            limit: Some(100),
        }),
    )
    .await
    .expect("list scoped journals");
    assert_eq!(journals.iter().map(|row| row.id).collect::<Vec<_>>(), vec![journal_a]);

    for hidden_journal in [journal_mixed, journal_unassigned] {
        assert!(matches!(
            journals::get_journal(
                State(state.clone()),
                CurrentUser(auth.clone()),
                Path(hidden_journal),
            )
            .await,
            Err(AppError::NotFound(_))
        ));
    }

    cleanup_finance_fixture(&pool, &[company_a, company_b], &[user_id, user_b]).await;
    pool.close().await;
}

#[tokio::test]
async fn contractor_contracts_claims_and_claim_transitions_are_project_scoped() {
    let Some(pool) = test_pool().await else { return };
    let company_id = insert_company(&pool, "CLAIM-SCOPE").await;
    let user_id = insert_user(&pool, company_id).await;
    let project_a = insert_project(&pool, company_id, "CLAIM-A").await;
    let project_b = insert_project(&pool, company_id, "CLAIM-B").await;

    let contractor_code = format!("CON-{}", Uuid::now_v7().simple());
    let contractor_id = insert_contractor(&pool, company_id, &contractor_code, "Scope Contractor").await;

    let contract_a: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, 'SCOPE-CTR-A', 'Project A Contract', DATE '2026-01-01')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(project_a)
    .fetch_one(&pool)
    .await
    .expect("insert project A contract");

    let contract_b: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, 'SCOPE-CTR-B', 'Project B Contract', DATE '2026-01-01')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(project_b)
    .fetch_one(&pool)
    .await
    .expect("insert project B contract");

    let period_start = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
    let period_end = NaiveDate::from_ymd_opt(2026, 1, 31).unwrap();
    let claim_a: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.claim
            (company_id, claim_no, contract_id, contractor_id, project_id,
             period_start, period_end, created_by)
        VALUES ($1, 'SCOPE-CLM-A', $2, $3, $4, $5, $6, $7)
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(contract_a)
    .bind(contractor_id)
    .bind(project_a)
    .bind(period_start)
    .bind(period_end)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert project A claim");

    let claim_b: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.claim
            (company_id, claim_no, contract_id, contractor_id, project_id,
             period_start, period_end, created_by)
        VALUES ($1, 'SCOPE-CLM-B', $2, $3, $4, $5, $6, $7)
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(contract_b)
    .bind(contractor_id)
    .bind(project_b)
    .bind(period_start)
    .bind(period_end)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert project B claim");

    let state = AppState {
        pool: pool.clone(),
        config: Config::default(),
    };
    let auth = scoped_user(
        company_id,
        user_id,
        project_a,
        &[
            "contractors:view",
            "contractors:claims:view",
            "contractors:claims:approve",
        ],
    );

    assert!(matches!(
        contractors::list_contractors(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Query(contractors::ContractorQuery {
                status: None,
                limit: Some(100),
            }),
        )
        .await,
        Err(AppError::Forbidden)
    ));
    assert!(matches!(
        contractors::get_contractor(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(contractor_id),
        )
        .await,
        Err(AppError::Forbidden)
    ));

    let Json(contracts) = contractors::list_contracts(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Query(contractors::ContractorQuery {
            status: None,
            limit: Some(100),
        }),
    )
    .await
    .expect("list scoped contracts");
    assert_eq!(contracts.iter().map(|row| row.id).collect::<Vec<_>>(), vec![contract_a]);

    assert!(matches!(
        contractors::get_contract(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(contract_b),
        )
        .await,
        Err(AppError::NotFound(_))
    ));

    let Json(claims_list) = claims::list_claims(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Query(claims::ClaimQuery {
            status: None,
            contractor_id: None,
            project_id: None,
            from: None,
            to: None,
            limit: Some(100),
        }),
    )
    .await
    .expect("list scoped claims");
    assert_eq!(claims_list.iter().map(|row| row.id).collect::<Vec<_>>(), vec![claim_a]);

    let action = claims::ClaimAction {
        action_date: None,
        reason: Some("scope regression test".to_string()),
    };
    assert!(matches!(
        claims::submit_claim(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(claim_b),
            Json(claims::ClaimAction {
                action_date: action.action_date,
                reason: action.reason.clone(),
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        claims::verify_claim(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(claim_b),
            Json(claims::ClaimAction {
                action_date: None,
                reason: None,
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        claims::finance_review_claim(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(claim_b),
            Json(claims::ClaimAction {
                action_date: None,
                reason: None,
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ));

    let claim_b_status: String = sqlx::query_scalar("SELECT status FROM contractors.claim WHERE id = $1")
        .bind(claim_b)
        .fetch_one(&pool)
        .await
        .expect("read out-of-scope claim status");
    assert_eq!(claim_b_status, "DRAFT", "blocked transitions must not mutate the claim");

    assert!(matches!(
        claims::get_claim(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(claim_b),
        )
        .await,
        Err(AppError::NotFound(_))
    ));

    let submitted = claims::submit_claim(
        State(state.clone()),
        CurrentUser(auth),
        Path(claim_a),
        Json(claims::ClaimAction {
            action_date: None,
            reason: None,
        }),
    )
    .await
    .expect("submit in-scope claim");
    assert_eq!(submitted.0.status, "SUBMITTED");

    sqlx::query("DELETE FROM contractors.claim WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("delete test claims");
    sqlx::query("DELETE FROM contractors.contract WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("delete test contracts");
    let partner_id: Uuid = sqlx::query_scalar("SELECT business_partner_id FROM contractors.contractor WHERE id = $1")
        .bind(contractor_id).fetch_one(&pool).await.expect("read test contractor partner");
    sqlx::query("DELETE FROM contractors.contractor WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("delete test contractor");
    sqlx::query("DELETE FROM core.business_partner_source_link WHERE company_id = $1 AND business_partner_id = $2")
        .bind(company_id).bind(partner_id).execute(&pool).await.expect("delete contractor source link");
    sqlx::query("DELETE FROM core.business_partner_role WHERE company_id = $1 AND business_partner_id = $2")
        .bind(company_id).bind(partner_id).execute(&pool).await.expect("delete contractor role");
    sqlx::query("DELETE FROM core.business_partner WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(partner_id).execute(&pool).await.expect("delete business partner");
    sqlx::query("DELETE FROM projects.project WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("delete test projects");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id)
        .execute(&pool)
        .await
        .expect("delete test user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("delete test company");
    pool.close().await;
}

#[tokio::test]
async fn project_membership_crud_is_company_scoped_and_audited() {
    let Some(pool) = test_pool().await else { return };
    let company_a = insert_company(&pool, "MEMBER-A").await;
    let company_b = insert_company(&pool, "MEMBER-B").await;
    let actor_id = insert_user(&pool, company_a).await;
    let member_id = insert_user(&pool, company_a).await;
    let foreign_member_id = insert_user(&pool, company_b).await;
    let project_a = insert_project(&pool, company_a, "MEMBER-PROJECT-A").await;
    let project_b = insert_project(&pool, company_a, "MEMBER-PROJECT-B").await;

    sqlx::query(
        "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'MANAGER')",
    )
    .bind(project_a)
    .bind(actor_id)
    .execute(&pool)
    .await
    .expect("assign actor as project manager");

    let state = AppState {
        pool: pool.clone(),
        config: Config::default(),
    };
    let auth = scoped_user(
        company_a,
        actor_id,
        project_a,
        &["projects:view", "projects:members:manage"],
    );

    let mut view_only_auth = auth.clone();
    view_only_auth.permissions = PermissionSet(
        ["projects:view"].into_iter().map(str::to_string).collect(),
    );
    assert!(matches!(
        projects::upsert_project_member(
            State(state.clone()),
            CurrentUser(view_only_auth.clone()),
            Path(project_a),
            Json(projects::UpsertProjectMember {
                user_id: member_id,
                role: "ENGINEER".to_string(),
            }),
        )
        .await,
        Err(AppError::Forbidden)
    ), "view-only users must not assign project members");
    assert!(matches!(
        projects::remove_project_member(
            State(state.clone()),
            CurrentUser(view_only_auth),
            Path((project_a, actor_id)),
        )
        .await,
        Err(AppError::Forbidden)
    ), "view-only users must not remove project members");

    let Json(initial_members) = projects::list_project_members(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path(project_a),
    )
    .await
    .expect("list project members");
    assert_eq!(initial_members.len(), 1);
    assert_eq!(initial_members[0].user_id, actor_id);
    assert_eq!(initial_members[0].role, "MANAGER");

    let (created_status, Json(created)) = projects::upsert_project_member(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path(project_a),
        Json(projects::UpsertProjectMember {
            user_id: member_id,
            role: "engineer".to_string(),
        }),
    )
    .await
    .expect("add company user to project");
    assert_eq!(created_status, axum::http::StatusCode::CREATED);
    assert_eq!(created.user_id, member_id);
    assert_eq!(created.role, "ENGINEER");
    assert_eq!(created.user_status, "ACTIVE");

    let (updated_status, Json(updated)) = projects::upsert_project_member(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path(project_a),
        Json(projects::UpsertProjectMember {
            user_id: member_id,
            role: "FINANCE".to_string(),
        }),
    )
    .await
    .expect("update project member role");
    assert_eq!(updated_status, axum::http::StatusCode::OK);
    assert_eq!(updated.role, "FINANCE");

    assert!(matches!(
        projects::upsert_project_member(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(project_a),
            Json(projects::UpsertProjectMember {
                user_id: foreign_member_id,
                role: "ENGINEER".to_string(),
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ), "a user from another company must not be assigned");

    assert!(matches!(
        projects::upsert_project_member(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(project_a),
            Json(projects::UpsertProjectMember {
                user_id: member_id,
                role: "OWNER".to_string(),
            }),
        )
        .await,
        Err(AppError::Validation(_))
    ), "only the four documented project roles are accepted");

    assert!(matches!(
        projects::upsert_project_member(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(project_b),
            Json(projects::UpsertProjectMember {
                user_id: member_id,
                role: "ENGINEER".to_string(),
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ), "project membership management must respect the actor's project scope");

    let removed = projects::remove_project_member(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path((project_a, member_id)),
    )
    .await
    .expect("remove project member");
    assert_eq!(removed, axum::http::StatusCode::NO_CONTENT);

    assert!(matches!(
        projects::remove_project_member(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path((project_a, member_id)),
        )
        .await,
        Err(AppError::NotFound(_))
    ));

    let remaining: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM projects.project_member WHERE project_id = $1",
    )
    .bind(project_a)
    .fetch_one(&pool)
    .await
    .expect("count remaining members");
    assert_eq!(remaining, 1);

    let audit_count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
        FROM core.audit_event
        WHERE company_id = $1
          AND entity_type = 'PROJECT'
          AND entity_id = $2
          AND action IN ('PROJECT_MEMBER_UPSERTED', 'PROJECT_MEMBER_REMOVED')
        "#,
    )
    .bind(company_a)
    .bind(project_a)
    .fetch_one(&pool)
    .await
    .expect("count project membership audit events");
    assert_eq!(audit_count, 3);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b])
        .execute(&pool)
        .await
        .expect("cleanup membership audit events");
    sqlx::query("DELETE FROM projects.project WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b])
        .execute(&pool)
        .await
        .expect("cleanup membership projects");
    sqlx::query("DELETE FROM core.app_user WHERE id = ANY($1)")
        .bind(vec![actor_id, member_id, foreign_member_id])
        .execute(&pool)
        .await
        .expect("cleanup membership users");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(vec![company_a, company_b])
        .execute(&pool)
        .await
        .expect("cleanup membership companies");
}

#[tokio::test]
async fn project_master_validates_company_managers_lifecycle_and_nullable_clears() {
    let Some(pool) = test_pool().await else { return };
    let company_a = insert_company(&pool, "PROJECT-MASTER-A").await;
    let company_b = insert_company(&pool, "PROJECT-MASTER-B").await;
    let actor_id = insert_user(&pool, company_a).await;
    let manager_id = insert_user(&pool, company_a).await;
    let foreign_manager_id = insert_user(&pool, company_b).await;
    let cost_center_id = insert_cost_center(&pool, company_a).await;

    let state = AppState {
        pool: pool.clone(),
        config: Config::default(),
    };
    let admin = AuthUser {
        user_id: actor_id,
        company_id: company_a,
        email: "project-master@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(
            ["projects:create", "projects:edit"]
                .into_iter()
                .map(str::to_string)
                .collect(),
        ),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };

    assert!(matches!(
        projects::create_project(
            State(state.clone()),
            CurrentUser(admin.clone()),
            Json(projects::CreateProject {
                code: Some("CROSS-COMPANY-MANAGER".to_string()),
                name: "Invalid manager project".to_string(),
                client_id: None,
                status: None,
                start_date: None,
                end_date: None,
                manager_id: Some(foreign_manager_id),
                contract_value_minor: None,
                currency: None,
                default_cost_center_id: None,
                description: None,
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ));

    assert!(matches!(
        projects::create_project(
            State(state.clone()),
            CurrentUser(admin.clone()),
            Json(projects::CreateProject {
                code: Some("ACTIVE-WITHOUT-DIMENSIONS".to_string()),
                name: "Invalid active project".to_string(),
                client_id: None,
                status: Some("ACTIVE".to_string()),
                start_date: None,
                end_date: None,
                manager_id: None,
                contract_value_minor: None,
                currency: None,
                default_cost_center_id: None,
                description: None,
            }),
        )
        .await,
        Err(AppError::Validation(_))
    ));

    let (created_status, Json(created)) = projects::create_project(
        State(state.clone()),
        CurrentUser(admin.clone()),
        Json(projects::CreateProject {
            code: Some("  PHASE2-PROJECT  ".to_string()),
            name: "Phase 2 Test Project".to_string(),
            client_id: None,
            status: None,
            start_date: None,
            end_date: None,
            manager_id: None,
            contract_value_minor: Some(100_000),
            currency: Some("afn".to_string()),
            default_cost_center_id: None,
            description: Some("draft description".to_string()),
        }),
    )
    .await
    .expect("create planned project");
    assert_eq!(created_status, axum::http::StatusCode::CREATED);
    assert_eq!(created.code, "PHASE2-PROJECT");
    assert_eq!(created.currency, "AFN");
    assert_eq!(created.status, "PLANNED");

    let Json(active) = projects::update_project(
        State(state.clone()),
        CurrentUser(admin.clone()),
        Path(created.id),
        Json(projects::UpdateProject {
            name: None,
            status: Some("ACTIVE".to_string()),
            start_date: None,
            end_date: None,
            manager_id: Some(Some(manager_id)),
            contract_value_minor: None,
            default_cost_center_id: Some(Some(cost_center_id)),
            description: None,
        }),
    )
    .await
    .expect("activate project with manager and cost center");
    assert_eq!(active.status, "ACTIVE");
    assert_eq!(active.manager_id, Some(manager_id));
    assert_eq!(active.default_cost_center_id, Some(cost_center_id));

    assert!(matches!(
        projects::update_project(
            State(state.clone()),
            CurrentUser(admin.clone()),
            Path(created.id),
            Json(projects::UpdateProject {
                name: None,
                status: None,
                start_date: None,
                end_date: None,
                manager_id: Some(None),
                contract_value_minor: None,
                default_cost_center_id: None,
                description: None,
            }),
        )
        .await,
        Err(AppError::Validation(_))
    ), "an active project cannot clear its required manager");

    assert!(matches!(
        projects::update_project(
            State(state.clone()),
            CurrentUser(admin.clone()),
            Path(created.id),
            Json(projects::UpdateProject {
                name: None,
                status: Some("CLOSED".to_string()),
                start_date: None,
                end_date: None,
                manager_id: None,
                contract_value_minor: None,
                default_cost_center_id: None,
                description: None,
            }),
        )
        .await,
        Err(AppError::Validation(_))
    ), "ACTIVE projects must complete before closing");

    let Json(completed) = projects::update_project(
        State(state.clone()),
        CurrentUser(admin.clone()),
        Path(created.id),
        Json(projects::UpdateProject {
            name: None,
            status: Some("COMPLETED".to_string()),
            start_date: None,
            end_date: None,
            manager_id: None,
            contract_value_minor: None,
            default_cost_center_id: None,
            description: Some(None),
        }),
    )
    .await
    .expect("complete project and clear nullable description");
    assert_eq!(completed.status, "COMPLETED");
    assert!(completed.description.is_none());

    let Json(closed) = projects::update_project(
        State(state.clone()),
        CurrentUser(admin.clone()),
        Path(created.id),
        Json(projects::UpdateProject {
            name: None,
            status: Some("CLOSED".to_string()),
            start_date: None,
            end_date: None,
            manager_id: None,
            contract_value_minor: None,
            default_cost_center_id: None,
            description: None,
        }),
    )
    .await
    .expect("close completed project");
    assert_eq!(closed.status, "CLOSED");

    assert!(matches!(
        projects::update_project(
            State(state.clone()),
            CurrentUser(admin.clone()),
            Path(created.id),
            Json(projects::UpdateProject {
                name: None,
                status: Some("ACTIVE".to_string()),
                start_date: None,
                end_date: None,
                manager_id: None,
                contract_value_minor: None,
                default_cost_center_id: None,
                description: None,
            }),
        )
        .await,
        Err(AppError::Validation(_))
    ), "closed projects are terminal");

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM core.audit_event WHERE company_id = $1 AND entity_type = 'PROJECT' AND entity_id = $2 AND action IN ('PROJECT_CREATED', 'PROJECT_UPDATED')",
    )
    .bind(company_a)
    .bind(created.id)
    .fetch_one(&pool)
    .await
    .expect("count project master audit events");
    assert_eq!(audit_count, 4);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b])
        .execute(&pool)
        .await
        .expect("cleanup project audit events");
    sqlx::query("DELETE FROM projects.project WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b])
        .execute(&pool)
        .await
        .expect("cleanup project master rows");
    sqlx::query("DELETE FROM projects.cost_center WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b])
        .execute(&pool)
        .await
        .expect("cleanup project cost centers");
    sqlx::query("DELETE FROM core.app_user WHERE id = ANY($1)")
        .bind(vec![actor_id, manager_id, foreign_manager_id])
        .execute(&pool)
        .await
        .expect("cleanup project master users");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(vec![company_a, company_b])
        .execute(&pool)
        .await
        .expect("cleanup project master companies");
}

#[tokio::test]
async fn project_budget_versions_are_serialized_and_approval_supersedes_previous_version() {
    let Some(pool) = test_pool().await else { return };
    let company_id = insert_company(&pool, "BUDGET-VERSION").await;
    let actor_id = insert_user(&pool, company_id).await;
    let project_id = insert_project(&pool, company_id, "BUDGET-VERSION-PROJECT").await;
    let account_id = insert_expense_account(&pool, company_id).await;

    sqlx::query(
        "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'MANAGER')",
    )
    .bind(project_id)
    .bind(actor_id)
    .execute(&pool)
    .await
    .expect("assign budget manager");

    let state = AppState {
        pool: pool.clone(),
        config: Config::default(),
    };
    let auth = scoped_user(
        company_id,
        actor_id,
        project_id,
        &["projects:view", "projects:budgets:create", "projects:approve"],
    );
    let create = || {
        projects::CreateBudget {
            period_start: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
            period_end: NaiveDate::from_ymd_opt(2026, 12, 31).unwrap(),
            lines: vec![projects::BudgetLineRequest {
                account_id,
                cost_center_id: None,
                amount_minor: 500_000,
                control_action: Some("STOP".to_string()),
            }],
        }
    };

    let (first, second) = tokio::join!(
        projects::create_budget(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(project_id),
            Json(create()),
        ),
        projects::create_budget(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(project_id),
            Json(create()),
        ),
    );
    let (_, Json(first)) = first.expect("first concurrent budget create");
    let (_, Json(second)) = second.expect("second concurrent budget create");
    let mut versions = vec![first.budget.version_no, second.budget.version_no];
    versions.sort_unstable();
    assert_eq!(versions, vec![1, 2], "concurrent creates must receive unique sequential versions");

    // Two distinct drafts for the same project/period are approved at the
    // same time. The project row lock must serialize the transitions so both
    // requests succeed and exactly one version remains APPROVED.
    let (first_approval, second_approval) = tokio::join!(
        projects::approve_budget(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path((project_id, first.budget.id)),
        ),
        projects::approve_budget(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path((project_id, second.budget.id)),
        ),
    );
    let first_approval = first_approval.expect("concurrent approval of first version");
    let second_approval = second_approval.expect("concurrent approval of second version");
    assert_eq!(first_approval.0.budget.status, "APPROVED");
    assert_eq!(second_approval.0.budget.status, "APPROVED");

    let statuses: Vec<(i32, String)> = sqlx::query_as(
        "SELECT version_no, status FROM projects.project_budget WHERE project_id = $1 ORDER BY version_no",
    )
    .bind(project_id)
    .fetch_all(&pool)
    .await
    .expect("read budget version statuses");
    assert_eq!(statuses.len(), 2);
    assert_eq!(statuses.iter().filter(|(_, status)| status == "APPROVED").count(), 1);
    assert_eq!(statuses.iter().filter(|(_, status)| status == "SUPERSEDED").count(), 1);

    assert!(matches!(
        projects::approve_budget(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path((project_id, first.budget.id)),
        )
        .await,
        Err(AppError::Conflict(_))
    ), "a superseded version cannot be approved again");

    let audit_count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
        FROM core.audit_event
        WHERE company_id = $1
          AND entity_type = 'PROJECT_BUDGET'
          AND action IN ('PROJECT_BUDGET_CREATED', 'PROJECT_BUDGET_APPROVED', 'PROJECT_BUDGET_SUPERSEDED')
        "#,
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("count project budget audit events");
    assert_eq!(audit_count, 5);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup budget audit events");
    sqlx::query("DELETE FROM projects.project_budget WHERE project_id = $1")
        .bind(project_id)
        .execute(&pool)
        .await
        .expect("cleanup project budgets");
    sqlx::query("DELETE FROM projects.project WHERE id = $1")
        .bind(project_id)
        .execute(&pool)
        .await
        .expect("cleanup budget project");
    sqlx::query("DELETE FROM accounting.account WHERE id = $1")
        .bind(account_id)
        .execute(&pool)
        .await
        .expect("cleanup budget account");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(actor_id)
        .execute(&pool)
        .await
        .expect("cleanup budget user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup budget company");
}



#[tokio::test]
async fn cost_center_management_enforces_hierarchy_versions_references_and_audit() {
    let Some(pool) = test_pool().await else { return };
    let company_id = insert_company(&pool, "COST-CENTER-MGMT").await;
    let actor_id = insert_user(&pool, company_id).await;
    let state = AppState { pool: pool.clone(), config: Config::default() };
    let auth = AuthUser {
        user_id: actor_id,
        company_id,
        email: "cost-center@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet([
            "projects:view", "projects:costCenters:create",
            "projects:costCenters:edit", "projects:costCenters:archive",
        ].into_iter().map(str::to_string).collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };

    let (_, Json(group)) = projects::create_cost_center(
        State(state.clone()), CurrentUser(auth.clone()),
        Json(projects::CreateCostCenter { code: None, name: "Operations".into(), parent_id: None, is_group: Some(true) }),
    ).await.expect("create cost-center group");

    let (_, Json(subgroup)) = projects::create_cost_center(
        State(state.clone()), CurrentUser(auth.clone()),
        Json(projects::CreateCostCenter { code: None, name: "Operations Subgroup".into(), parent_id: Some(group.id), is_group: Some(true) }),
    ).await.expect("create nested cost-center group");
    let (_, Json(leaf)) = projects::create_cost_center(
        State(state.clone()), CurrentUser(auth.clone()),
        Json(projects::CreateCostCenter { code: None, name: "Fuel".into(), parent_id: Some(subgroup.id), is_group: Some(false) }),
    ).await.expect("create cost-center leaf");
    assert_eq!(leaf.parent_id, Some(subgroup.id));

    // Company-wide scope does not replace the dedicated mutation permissions.
    let mut view_only_auth = auth.clone();
    view_only_auth.permissions = PermissionSet(["projects:view".to_string()].into_iter().collect());
    assert!(matches!(
        projects::create_cost_center(
            State(state.clone()), CurrentUser(view_only_auth.clone()),
            Json(projects::CreateCostCenter { code: None, name: "Forbidden".into(), parent_id: None, is_group: Some(false) }),
        ).await,
        Err(AppError::Forbidden)
    ), "view permission alone must not allow cost-center creation");
    assert!(matches!(
        projects::update_cost_center(
            State(state.clone()), CurrentUser(view_only_auth.clone()), Path(leaf.id),
            Json(projects::UpdateCostCenter { expected_version: leaf.version, name: "Forbidden".into(), parent_id: Some(subgroup.id), is_group: false, status: "ACTIVE".into() }),
        ).await,
        Err(AppError::Forbidden)
    ), "view permission alone must not allow cost-center editing");
    assert!(matches!(
        projects::archive_cost_center(
            State(state.clone()), CurrentUser(view_only_auth.clone()), Path(leaf.id),
            Json(projects::ArchiveCostCenter { expected_version: leaf.version }),
        ).await,
        Err(AppError::Forbidden)
    ), "view permission alone must not allow cost-center archiving");

    assert!(matches!(
        projects::update_cost_center(State(state.clone()), CurrentUser(auth.clone()), Path(group.id),
            Json(projects::UpdateCostCenter { expected_version: group.version, name: "Operations".into(), parent_id: None, is_group: false, status: "ACTIVE".into() })).await,
        Err(AppError::Conflict(_))
    ), "a group with children cannot be converted to a leaf");
    assert!(matches!(
        projects::create_cost_center(State(state.clone()), CurrentUser(auth.clone()),
            Json(projects::CreateCostCenter { code: None, name: "Invalid nested".into(), parent_id: Some(leaf.id), is_group: Some(false) })).await,
        Err(AppError::Validation(_))
    ), "a leaf cannot be used as a parent");

    let Json(read_back) = projects::get_cost_center(State(state.clone()), CurrentUser(auth.clone()), Path(leaf.id))
        .await.expect("read cost center");
    assert_eq!(read_back.id, leaf.id);

    assert!(matches!(
        projects::update_cost_center(State(state.clone()), CurrentUser(auth.clone()), Path(group.id),
            Json(projects::UpdateCostCenter { expected_version: group.version, name: "Operations".into(), parent_id: Some(subgroup.id), is_group: true, status: "ACTIVE".into() })).await,
        Err(AppError::Validation(_))
    ), "a group cannot be reparented beneath its own descendant");

    assert!(matches!(
        projects::update_cost_center(State(state.clone()), CurrentUser(auth.clone()), Path(leaf.id),
            Json(projects::UpdateCostCenter { expected_version: leaf.version, name: "Fuel".into(), parent_id: Some(group.id), is_group: false, status: "ACTIVE".into() })).await,
        Ok(_)
    ));
    let updated_leaf: projects::CostCenter = sqlx::query_as(
        "SELECT id, company_id, parent_id, code, name, is_group, status, created_at, updated_at, version FROM projects.cost_center WHERE id = $1",
    ).bind(leaf.id).fetch_one(&pool).await.expect("read updated leaf");

    assert!(matches!(
        projects::update_cost_center(State(state.clone()), CurrentUser(auth.clone()), Path(leaf.id),
            Json(projects::UpdateCostCenter { expected_version: leaf.version, name: "Stale".into(), parent_id: Some(group.id), is_group: false, status: "ACTIVE".into() })).await,
        Err(AppError::Conflict(_))
    ), "stale versions must be rejected");

    let project_id = insert_project(&pool, company_id, "CC-DEFAULT-REF").await;
    sqlx::query("UPDATE projects.project SET status = 'ACTIVE', default_cost_center_id = $2 WHERE id = $1")
        .bind(project_id).bind(leaf.id).execute(&pool).await.expect("set active project default");
    assert!(matches!(
        projects::archive_cost_center(State(state.clone()), CurrentUser(auth.clone()), Path(leaf.id),
            Json(projects::ArchiveCostCenter { expected_version: updated_leaf.version })).await,
        Err(AppError::Conflict(_))
    ), "active project defaults prevent archiving");

    sqlx::query("UPDATE projects.project SET status = 'PLANNED', default_cost_center_id = NULL WHERE id = $1")
        .bind(project_id).execute(&pool).await.expect("remove project default");
    projects::archive_cost_center(State(state.clone()), CurrentUser(auth.clone()), Path(leaf.id),
        Json(projects::ArchiveCostCenter { expected_version: updated_leaf.version })).await
        .expect("archive unreferenced leaf");
    let archived: String = sqlx::query_scalar("SELECT status FROM projects.cost_center WHERE id = $1")
        .bind(leaf.id).fetch_one(&pool).await.expect("read archived status");
    assert_eq!(archived, "ARCHIVED");

    assert!(matches!(
        projects::archive_cost_center(State(state.clone()), CurrentUser(auth.clone()), Path(group.id),
            Json(projects::ArchiveCostCenter { expected_version: group.version })).await,
        Err(AppError::Conflict(_))
    ), "groups with children cannot be archived");

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM core.audit_event WHERE company_id = $1 AND entity_type = 'COST_CENTER' AND action IN ('COST_CENTER_CREATED','COST_CENTER_UPDATED','COST_CENTER_ARCHIVED')",
    ).bind(company_id).fetch_one(&pool).await.expect("count cost-center audit events");
    assert!(audit_count >= 3);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup cost-center audit");
    sqlx::query("DELETE FROM projects.project WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup test project");
    sqlx::query("UPDATE projects.cost_center SET parent_id = NULL WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("detach test cost-center hierarchy");
    sqlx::query("DELETE FROM projects.cost_center WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup test cost centers");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1").bind(actor_id).execute(&pool).await.expect("cleanup test user");
    sqlx::query("DELETE FROM core.sequence WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup test sequences");
    sqlx::query("DELETE FROM core.company WHERE id = $1").bind(company_id).execute(&pool).await.expect("cleanup test company");
}


#[tokio::test]
async fn approved_project_budget_and_lines_are_immutable_in_postgres() {
    let Some(pool) = test_pool().await else { return };
    let company_id = insert_company(&pool, "BUDGET-IMMUTABLE").await;
    let actor_id = insert_user(&pool, company_id).await;
    let project_id = insert_project(&pool, company_id, "BUDGET-IMMUTABLE-PROJECT").await;
    let account_id = insert_expense_account(&pool, company_id).await;
    sqlx::query(
        "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'MANAGER')",
    )
    .bind(project_id)
    .bind(actor_id)
    .execute(&pool)
    .await
    .expect("assign budget manager");

    let state = AppState { pool: pool.clone(), config: Config::default() };
    let auth = scoped_user(
        company_id,
        actor_id,
        project_id,
        &["projects:view", "projects:budgets:create", "projects:approve"],
    );
    let (_, Json(created)) = projects::create_budget(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path(project_id),
        Json(projects::CreateBudget {
            period_start: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
            period_end: NaiveDate::from_ymd_opt(2026, 12, 31).unwrap(),
            lines: vec![projects::BudgetLineRequest {
                account_id,
                cost_center_id: None,
                amount_minor: 750_000,
                control_action: Some("STOP".to_string()),
            }],
        }),
    )
    .await
    .expect("create draft budget");

    let line_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM projects.budget_line WHERE budget_id = $1",
    )
    .bind(created.budget.id)
    .fetch_one(&pool)
    .await
    .expect("find budget line");

    projects::approve_budget(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path((project_id, created.budget.id)),
    )
    .await
    .expect("approve budget");

    let Json(variance) = projects::project_budget_variance(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Path(project_id),
    )
    .await
    .expect("read approved budget variance");
    assert_eq!(variance.len(), 1);
    assert_eq!(variance[0].budget_amount_minor, 750_000);
    assert_eq!(variance[0].currency, "AFN");
    assert_eq!(variance[0].actual_minor, 0);
    assert_eq!(variance[0].remaining_minor, 750_000);
    assert_eq!(variance[0].variance_minor, -750_000);

    let line_update = sqlx::query(
        "UPDATE projects.budget_line SET amount_minor = amount_minor + 1 WHERE id = $1",
    )
    .bind(line_id)
    .execute(&pool)
    .await;
    assert!(line_update.is_err(), "approved budget lines must reject direct SQL updates");

    let period_update = sqlx::query(
        "UPDATE projects.project_budget SET period_end = DATE '2027-12-31' WHERE id = $1",
    )
    .bind(created.budget.id)
    .execute(&pool)
    .await;
    assert!(period_update.is_err(), "approved budget accounting periods must be immutable");

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup budget audit");
    sqlx::query("DELETE FROM projects.project_budget WHERE project_id = $1")
        .bind(project_id).execute(&pool).await.expect("cleanup budget");
    sqlx::query("DELETE FROM projects.project WHERE id = $1")
        .bind(project_id).execute(&pool).await.expect("cleanup project");
    sqlx::query("DELETE FROM accounting.account WHERE id = $1")
        .bind(account_id).execute(&pool).await.expect("cleanup account");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(actor_id).execute(&pool).await.expect("cleanup user");
    sqlx::query("DELETE FROM core.sequence WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup sequences");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup company");
}


#[tokio::test]
async fn expense_budget_controls_stop_warn_and_ignore_are_transactional_and_reported() {
    let Some(pool) = test_pool().await else { return };
    let company_id = insert_company(&pool, "BUDGET-CONTROLS").await;
    let actor_id = insert_user(&pool, company_id).await;
    let account_id = insert_expense_account(&pool, company_id).await;
    let other_account_id = insert_expense_account(&pool, company_id).await;
    let cost_center_id = insert_cost_center(&pool, company_id).await;
    // Expense posting resolves the EXPENSE_PAYABLE counterpart through the
    // company's canonical chart-role defaults. Seed the real chart here,
    // rather than bypassing journal posting or weakening the route assertion.
    {
        let mut conn = pool.acquire().await.expect("acquire chart seed connection");
        yl_accounting::accounts::seed_chart(&mut conn, company_id)
            .await
            .expect("seed chart and account-role defaults");
    }
    let state = AppState { pool: pool.clone(), config: Config::default() };
    // Expense journal posting requires an open accounting period.
    // The budget itself is narrower (Jan 15–30), so Jan 31 remains a valid
    // accounting date while exercising the out-of-budget-period dimension.
    insert_accounting_period(&pool, company_id).await;
    let expense_date = NaiveDate::from_ymd_opt(2026, 1, 15).unwrap();

    for (action, code) in [("STOP", "BUDGET-STOP"), ("WARN", "BUDGET-WARN"), ("IGNORE", "BUDGET-IGNORE")] {
        let project_id = insert_project(&pool, company_id, code).await;
        sqlx::query(
            "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'MANAGER')",
        )
        .bind(project_id)
        .bind(actor_id)
        .execute(&pool)
        .await
        .expect("assign budget manager");

        let auth = scoped_user(
            company_id,
            actor_id,
            project_id,
            &["projects:view", "projects:budgets:create", "projects:approve", "expenses:create", "expenses:reverse"],
        );
        let (_, Json(draft)) = projects::create_budget(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(project_id),
            Json(projects::CreateBudget {
                period_start: NaiveDate::from_ymd_opt(2026, 1, 15).unwrap(),
                period_end: NaiveDate::from_ymd_opt(2026, 1, 30).unwrap(),
                lines: vec![projects::BudgetLineRequest {
                    account_id,
                    cost_center_id: None,
                    amount_minor: 100,
                    control_action: Some(action.to_string()),
                }],
            }),
        )
        .await
        .expect("create controlled budget");
        projects::approve_budget(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path((project_id, draft.budget.id)),
        )
        .await
        .expect("approve controlled budget");

        let mut warn_expense_id: Option<Uuid> = None;
        let result = expenses::create_expense(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(expenses::CreateExpense {
                expense_date: Some(expense_date),
                account_code: None,
                account_id: Some(account_id),
                amount_minor: 150,
                currency: Some("AFN".to_string()),
                project_id: Some(project_id),
                cost_center_id: None,
                payee_type: None,
                payee_id: None,
                description: format!("{action} budget control test"),
            }),
        )
        .await;

        match action {
            "STOP" => {
                assert!(matches!(result, Err(AppError::Conflict(_))), "STOP must reject an over-budget expense");
                let count: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*)::bigint FROM expenses.expense WHERE company_id = $1 AND project_id = $2",
                )
                .bind(company_id)
                .bind(project_id)
                .fetch_one(&pool)
                .await
                .expect("count stopped expenses");
                assert_eq!(count, 0, "STOP must not persist an expense or journal");
            }
            "WARN" => {
                let (_, Json(expense)) = result.expect("WARN permits the expense");
                assert_eq!(expense.status, "POSTED");
                assert_eq!(expense.budget_warnings.len(), 1);
                assert_eq!(expense.budget_warnings[0].currency, "AFN");
                assert_eq!(expense.budget_warnings[0].over_budget_minor, 50);
                assert_eq!(expense.budget_warnings[0].projected_total_minor, 150);
                warn_expense_id = Some(expense.id);

                // Verify the complete posting chain from the returned expense
                // through its persisted document and both dimension-tagged GL
                // lines, then reconcile those values to the variance report.
                let journal_id = expense.journal_id.expect("posted expense has a journal");
                let persisted = sqlx::query_as::<_, (String, i64, String, Option<Uuid>, Option<Uuid>, Option<Uuid>)>(
                    r#"
                    SELECT status, amount_minor, currency, project_id, cost_center_id, journal_id
                    FROM expenses.expense
                    WHERE company_id = $1 AND id = $2
                    "#,
                )
                .bind(company_id)
                .bind(expense.id)
                .fetch_one(&pool)
                .await
                .expect("load persisted posted expense");
                assert_eq!(persisted.0, "POSTED");
                assert_eq!(persisted.1, 150);
                assert_eq!(persisted.2, "AFN");
                assert_eq!(persisted.3, Some(project_id));
                assert_eq!(persisted.4, None);
                assert_eq!(persisted.5, Some(journal_id));

                let journal_dimensions = sqlx::query_as::<_, (i64, i64, i64, i64, i64, i64)>(
                    r#"
                    SELECT COUNT(*)::bigint,
                           COALESCE(SUM(debit_minor), 0)::bigint,
                           COALESCE(SUM(credit_minor), 0)::bigint,
                           COUNT(*) FILTER (
                               WHERE project_id = $2 AND cost_center_id IS NULL
                           )::bigint,
                           COUNT(*) FILTER (
                               WHERE account_id = $3 AND debit_minor = 150 AND credit_minor = 0
                           )::bigint,
                           COUNT(*) FILTER (
                               WHERE project_id IS DISTINCT FROM $2 OR cost_center_id IS NOT NULL
                           )::bigint
                    FROM accounting.journal_line
                    WHERE journal_id = $1
                    "#,
                )
                .bind(journal_id)
                .bind(project_id)
                .bind(account_id)
                .fetch_one(&pool)
                .await
                .expect("aggregate expense journal lines");
                assert_eq!(journal_dimensions.0, 2, "expense journal has exactly two lines");
                assert_eq!(journal_dimensions.1, 150, "journal debits equal expense amount");
                assert_eq!(journal_dimensions.2, 150, "journal credits equal expense amount");
                assert_eq!(journal_dimensions.3, 2, "both journal lines carry the project and NULL cost center");
                assert_eq!(journal_dimensions.4, 1, "expense account is debited exactly once");
                assert_eq!(journal_dimensions.5, 0, "no journal line may lose or alter expense dimensions");

                let mismatched_currency = expenses::create_expense(
                    State(state.clone()),
                    CurrentUser(auth.clone()),
                    Json(expenses::CreateExpense {
                        expense_date: Some(expense_date),
                        account_code: None,
                        account_id: Some(account_id),
                        amount_minor: 1,
                        currency: Some("USD".to_string()),
                        project_id: Some(project_id),
                        cost_center_id: None,
                        payee_type: None,
                        payee_id: None,
                        description: "mismatched budget currency".to_string(),
                    }),
                )
                .await;
                assert!(
                    matches!(mismatched_currency, Err(AppError::Validation(_))),
                    "budget-controlled expenses must use the project's budget currency"
                );

                // A different cost center, account, or out-of-period date must
                // not match this exact budget line and therefore must not warn.
                for (account, cost_center, date) in [
                    (account_id, Some(cost_center_id), expense_date),
                    (other_account_id, None, expense_date),
                    (account_id, None, NaiveDate::from_ymd_opt(2026, 1, 31).unwrap()),
                ] {
                    let (_, Json(unmatched)) = expenses::create_expense(
                        State(state.clone()),
                        CurrentUser(auth.clone()),
                        Json(expenses::CreateExpense {
                            expense_date: Some(date),
                            account_code: None,
                            account_id: Some(account),
                            amount_minor: 1,
                            currency: Some("AFN".to_string()),
                            project_id: Some(project_id),
                            cost_center_id: cost_center,
                            payee_type: None,
                            payee_id: None,
                            description: "non-matching budget dimensions".to_string(),
                        }),
                    )
                    .await
                    .expect("non-matching expense is not controlled by this line");
                    assert!(unmatched.budget_warnings.is_empty());
                }

                // A legacy/imported POSTED expense in another currency must
                // not be silently added to AFN actuals or ignored by controls.
                let legacy_foreign = insert_expense(
                    &pool, company_id, actor_id, account_id, Some(project_id), None,
                ).await;
                sqlx::query("UPDATE expenses.expense SET expense_date = $2, currency = 'USD' WHERE id = $1")
                    .bind(legacy_foreign)
                    .bind(expense_date)
                    .execute(&pool)
                    .await
                    .expect("seed legacy foreign-currency actual");

                assert!(matches!(
                    projects::project_budget_variance(
                        State(state.clone()), CurrentUser(auth.clone()), Path(project_id),
                    ).await,
                    Err(AppError::Conflict(_))
                ), "variance must fail visibly instead of mixing currencies");

                assert!(matches!(
                    expenses::create_expense(
                        State(state.clone()),
                        CurrentUser(auth.clone()),
                        Json(expenses::CreateExpense {
                            expense_date: Some(expense_date),
                            account_code: None,
                            account_id: Some(account_id),
                            amount_minor: 1,
                            currency: Some("AFN".to_string()),
                            project_id: Some(project_id),
                            cost_center_id: None,
                            payee_type: None,
                            payee_id: None,
                            description: "posting with inconsistent historical actuals".to_string(),
                        }),
                    ).await,
                    Err(AppError::Conflict(_))
                ), "posting must stop until legacy mixed-currency actuals are reconciled");

                sqlx::query("DELETE FROM expenses.expense WHERE id = $1")
                    .bind(legacy_foreign)
                    .execute(&pool)
                    .await
                    .expect("remove legacy currency fixture");
            }
            "IGNORE" => {
                let (_, Json(expense)) = result.expect("IGNORE permits the expense");
                assert_eq!(expense.status, "POSTED");
                assert!(expense.budget_warnings.is_empty());
            }
            _ => unreachable!(),
        }

        let Json(variance) = projects::project_budget_variance(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Path(project_id),
        )
        .await
        .expect("read budget variance");
        assert_eq!(variance.len(), 1);
        assert_eq!(variance[0].actual_minor, if action == "STOP" { 0 } else { 150 });
        assert_eq!(variance[0].account_id, account_id);
        assert_eq!(variance[0].cost_center_id, None);
        assert_eq!(variance[0].budget_amount_minor, 100);
        assert_eq!(variance[0].remaining_minor, if action == "STOP" { 100 } else { -50 });
        assert_eq!(variance[0].variance_minor, if action == "STOP" { -100 } else { 50 });
        assert_eq!(variance[0].currency, "AFN");

        if action == "WARN" {
            let reversed_expense_id = warn_expense_id.expect("WARN expense ID retained for reversal");
            let original_journal_id: Uuid = sqlx::query_scalar(
                "SELECT journal_id FROM expenses.expense WHERE company_id = $1 AND id = $2",
            )
            .bind(company_id)
            .bind(reversed_expense_id)
            .fetch_one(&pool)
            .await
            .expect("read WARN expense journal ID");

            let Json(reversed) = expenses::reverse_expense(
                State(state.clone()),
                CurrentUser(auth.clone()),
                Path(reversed_expense_id),
                Json(journals::ReverseJournal {
                    reversal_date: Some(expense_date),
                    reason: Some("budget actual reversal regression test".to_string()),
                }),
            )
            .await
            .expect("reverse posted WARN expense");
            assert_eq!(reversed.status, "REVERSED");

            let original_status: String = sqlx::query_scalar(
                "SELECT status FROM accounting.journal_entry WHERE id = $1",
            )
            .bind(original_journal_id)
            .fetch_one(&pool)
            .await
            .expect("read reversed original journal status");
            assert_eq!(original_status, "REVERSED");

            let Json(after_reversal) = projects::project_budget_variance(
                State(state.clone()),
                CurrentUser(auth.clone()),
                Path(project_id),
            )
            .await
            .expect("read budget variance after expense reversal");
            assert_eq!(after_reversal.len(), 1);
            assert_eq!(after_reversal[0].actual_minor, 0);
            assert_eq!(after_reversal[0].remaining_minor, 100);
            assert_eq!(after_reversal[0].variance_minor, -100);

            let reversed_expense_count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*)::bigint FROM expenses.expense WHERE company_id = $1 AND id = $2 AND status = 'REVERSED'",
            )
            .bind(company_id)
            .bind(reversed_expense_id)
            .fetch_one(&pool)
            .await
            .expect("confirm reversed expense is excluded from actuals");
            assert_eq!(reversed_expense_count, 1);
        }
    }

    // Concurrent STOP-controlled posts must serialize on the approved
    // budget row. Exactly one may consume the available 200 minor units.
    let concurrent_project = insert_project(&pool, company_id, "BUDGET-STOP-CONCURRENT").await;
    sqlx::query(
        "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'MANAGER')",
    )
    .bind(concurrent_project)
    .bind(actor_id)
    .execute(&pool)
    .await
    .expect("assign concurrent budget manager");
    let concurrent_auth = scoped_user(
        company_id,
        actor_id,
        concurrent_project,
        &["projects:view", "projects:budgets:create", "projects:approve", "expenses:create"],
    );
    let (_, Json(concurrent_draft)) = projects::create_budget(
        State(state.clone()),
        CurrentUser(concurrent_auth.clone()),
        Path(concurrent_project),
        Json(projects::CreateBudget {
            period_start: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
            period_end: NaiveDate::from_ymd_opt(2026, 12, 31).unwrap(),
            lines: vec![projects::BudgetLineRequest {
                account_id,
                cost_center_id: None,
                amount_minor: 200,
                control_action: Some("STOP".to_string()),
            }],
        }),
    )
    .await
    .expect("create concurrent STOP budget");
    projects::approve_budget(
        State(state.clone()),
        CurrentUser(concurrent_auth.clone()),
        Path((concurrent_project, concurrent_draft.budget.id)),
    )
    .await
    .expect("approve concurrent STOP budget");

    let make_concurrent_expense = || {
        expenses::create_expense(
            State(state.clone()),
            CurrentUser(concurrent_auth.clone()),
            Json(expenses::CreateExpense {
                expense_date: Some(expense_date),
                account_code: None,
                account_id: Some(account_id),
                amount_minor: 150,
                currency: Some("AFN".to_string()),
                project_id: Some(concurrent_project),
                cost_center_id: None,
                payee_type: None,
                payee_id: None,
                description: "concurrent STOP budget test".to_string(),
            }),
        )
    };
    let (post_a, post_b) = tokio::join!(make_concurrent_expense(), make_concurrent_expense());
    let results = [post_a, post_b];
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results.iter().filter(|result| matches!(result, Err(AppError::Conflict(_)))).count(),
        1,
        "the second concurrent post must observe the first committed expense and STOP"
    );
    let concurrent_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM expenses.expense WHERE company_id = $1 AND project_id = $2 AND status = 'POSTED'",
    )
    .bind(company_id)
    .bind(concurrent_project)
    .fetch_one(&pool)
    .await
    .expect("count concurrent budget-controlled expenses");
    assert_eq!(concurrent_count, 1);

    // Successful WARN/IGNORE and concurrent posts create immutable POSTED
    // journals. The database intentionally rejects deleting their lines, so
    // this fixture keeps its uniquely keyed company graph in the disposable
    // integration-test database rather than bypassing accounting guards.

}


#[tokio::test]
async fn project_scope_policy_matrix_blocks_company_wide_catalogues_and_operations() {
    let Some(pool) = test_pool().await else { return };
    let company_id = insert_company(&pool, "SCOPE-MATRIX").await;
    let user_id = insert_user(&pool, company_id).await;
    let project_id = insert_project(&pool, company_id, "MATRIX-A").await;
    let state = AppState { pool: pool.clone(), config: Config::default() };
    let auth = scoped_user(
        company_id,
        user_id,
        project_id,
        &[
            "assets:view",
            "inventory:view",
            "suppliers:view",
            "employees:view",
            "payments:view",
            "contractors:view",
        ],
    );

    // These domains expose company-wide master data or operations. Until their
    // endpoints implement row-level project filtering, scoped users must be denied.
    assert!(matches!(
        assets::list_assets(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Query(assets::AssetQuery { status: None, category_id: None, limit: Some(10) }),
        ).await,
        Err(AppError::Forbidden)
    ), "asset register must not leak across projects");

    assert!(matches!(
        inventory::list_items(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Query(inventory::ItemQuery { category: None, active: None, limit: Some(10) }),
        ).await,
        Err(AppError::Forbidden)
    ), "inventory item catalogue must require company-wide scope");

    assert!(matches!(
        inventory::list_warehouses(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Query(inventory::WarehouseQuery { active: None }),
        ).await,
        Err(AppError::Forbidden)
    ), "warehouse catalogue must require company-wide scope");

    assert!(matches!(
        procurement::list_suppliers(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Query(procurement::SupplierQuery { status: None, limit: Some(10) }),
        ).await,
        Err(AppError::Forbidden)
    ), "supplier catalogue must require company-wide scope");

    assert!(matches!(
        payroll::list_employees(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Query(contractors::ContractorQuery { status: None, limit: Some(10) }),
        ).await,
        Err(AppError::Forbidden)
    ), "employee records must require company-wide scope");

    assert!(matches!(
        payments::list_payments(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Query(payments::PaymentQuery {
                from: None, to: None, party_type: None, party_id: None,
                status: None, wallet_id: None, limit: Some(10),
            }),
        ).await,
        Err(AppError::Forbidden)
    ), "payments must require company-wide scope");

    assert!(matches!(
        contractors::list_contractors(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Query(contractors::ContractorQuery { status: None, limit: Some(10) }),
        ).await,
        Err(AppError::Forbidden)
    ), "contractor master data must require company-wide scope");

    let company_wide = AuthUser {
        user_id,
        company_id,
        email: "company-wide-scope@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(
            [
                "assets:view", "inventory:view", "suppliers:view",
                "employees:view", "payments:view", "contractors:view",
            ]
            .into_iter()
            .map(str::to_string)
            .collect(),
        ),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };
    assert!(assets::list_assets(
        State(state.clone()), CurrentUser(company_wide.clone()),
        Query(assets::AssetQuery { status: None, category_id: None, limit: Some(10) }),
    ).await.is_ok(), "company-wide actor can list assets");
    assert!(inventory::list_items(
        State(state.clone()), CurrentUser(company_wide.clone()),
        Query(inventory::ItemQuery { category: None, active: None, limit: Some(10) }),
    ).await.is_ok(), "company-wide actor can list inventory items");
    assert!(inventory::list_warehouses(
        State(state.clone()), CurrentUser(company_wide.clone()),
        Query(inventory::WarehouseQuery { active: None }),
    ).await.is_ok(), "company-wide actor can list warehouses");
    assert!(procurement::list_suppliers(
        State(state.clone()), CurrentUser(company_wide.clone()),
        Query(procurement::SupplierQuery { status: None, limit: Some(10) }),
    ).await.is_ok(), "company-wide actor can list suppliers");
    assert!(payroll::list_employees(
        State(state.clone()), CurrentUser(company_wide.clone()),
        Query(contractors::ContractorQuery { status: None, limit: Some(10) }),
    ).await.is_ok(), "company-wide actor can list employees");
    assert!(payments::list_payments(
        State(state.clone()), CurrentUser(company_wide.clone()),
        Query(payments::PaymentQuery {
            from: None, to: None, party_type: None, party_id: None,
            status: None, wallet_id: None, limit: Some(10),
        }),
    ).await.is_ok(), "company-wide actor can list payments");
    assert!(contractors::list_contractors(
        State(state.clone()), CurrentUser(company_wide),
        Query(contractors::ContractorQuery { status: None, limit: Some(10) }),
    ).await.is_ok(), "company-wide actor can list contractors");

    sqlx::query("DELETE FROM projects.project WHERE id = $1")
        .bind(project_id).execute(&pool).await.expect("cleanup scope matrix project");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id).execute(&pool).await.expect("cleanup scope matrix user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup scope matrix company");
    pool.close().await;
}

