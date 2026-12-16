//! PostgreSQL integration tests for AI conversation tenant and owner isolation.
use axum::{Json, extract::{Path, State}, http::StatusCode};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::ai::{ContractorBalanceQuery, CreateConversation, ProjectExpenseQuery, contractor_balances, create_conversation, delete_conversation, list_conversations, list_messages, project_budget_variance, project_expenses},
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").as_deref() == Ok("1") {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(PgPoolOptions::new().max_connections(5).connect(&url).await.expect("test DB"))
}

async fn company(pool: &PgPool) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar("INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id")
        .bind(format!("AI-{suffix}"))
        .bind(format!("AI Chat Test {suffix}"))
        .fetch_one(pool).await.expect("company")
}

async fn user(pool: &PgPool, company_id: Uuid) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'AI Chat Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("ai-chat-{suffix}@test.invalid"))
    .fetch_one(pool).await.expect("user")
}

async fn contractor(pool: &PgPool, company_id: Uuid, code: &str, name: &str) -> Uuid {
    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', $2) RETURNING id",
    )
    .bind(company_id)
    .bind(name)
    .fetch_one(pool)
    .await
    .expect("insert test business partner");

    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(company_id)
    .bind(code)
    .bind(name)
    .bind(partner_id)
    .fetch_one(pool)
    .await
    .expect("insert test contractor");

    sqlx::query(
        "INSERT INTO core.business_partner_role (company_id, business_partner_id, role_code) VALUES ($1, $2, 'CONTRACTOR')",
    )
    .bind(company_id)
    .bind(partner_id)
    .execute(pool)
    .await
    .expect("insert contractor business-partner role");

    sqlx::query(
        "INSERT INTO core.business_partner_source_link (company_id, business_partner_id, source_system, source_type, source_id, link_status) VALUES ($1, $2, 'YAKLEDGER_RUST', 'CONTRACTOR', $3, 'LINKED')",
    )
    .bind(company_id)
    .bind(partner_id)
    .bind(contractor_id.to_string())
    .execute(pool)
    .await
    .expect("insert contractor source link");

    contractor_id
}

async fn cleanup_companies(pool: &PgPool, company_ids: &[Uuid]) {
    sqlx::query("DELETE FROM ai.message WHERE company_id = ANY($1)")
        .bind(company_ids).execute(pool).await.expect("cleanup AI messages");
    sqlx::query("DELETE FROM ai.conversation WHERE company_id = ANY($1)")
        .bind(company_ids).execute(pool).await.expect("cleanup AI conversations");
    sqlx::query("DELETE FROM core.app_user WHERE company_id = ANY($1)")
        .bind(company_ids).execute(pool).await.expect("cleanup users");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(company_ids).execute(pool).await.expect("cleanup companies");
}

fn actor(user_id: Uuid, company_id: Uuid, permissions: &[&str]) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "ai-chat@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(permissions.iter().map(|p| (*p).to_string()).collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

#[tokio::test]
async fn conversations_are_permission_gated_company_and_user_scoped() {
    let Some(pool) = test_pool().await else { return };
    let company_id = company(&pool).await;
    let other_company_id = company(&pool).await;
    let owner_id = user(&pool, company_id).await;
    let other_user_id = user(&pool, company_id).await;
    let foreign_user_id = user(&pool, other_company_id).await;
    // The database itself rejects a conversation that pairs one company with
    // a user belonging to another company, even if application code is bypassed.
    let mismatched_owner = sqlx::query(
        "INSERT INTO ai.conversation (company_id, user_id, title) VALUES ($1, $2, 'Invalid owner')",
    )
    .bind(company_id)
    .bind(foreign_user_id)
    .execute(&pool)
    .await;
    assert!(matches!(mismatched_owner, Err(sqlx::Error::Database(_))));

    let state = State(AppState { pool: pool.clone(), config: Config::default() });

    let denied = list_conversations(
        state.clone(),
        actor(owner_id, company_id, &[]),
    ).await;
    assert!(matches!(denied, Err(AppError::Forbidden)));

    let (status, created) = create_conversation(
        state.clone(),
        actor(owner_id, company_id, &["ai:chat"]),
        Json(CreateConversation { title: Some("  Project budget  ".into()) }),
    ).await.expect("create conversation");
    assert_eq!(status, StatusCode::CREATED);
    let conversation_id = created.0.id;
    assert_eq!(created.0.title, "Project budget");

    sqlx::query(
        "INSERT INTO ai.message (conversation_id, company_id, user_id, role, content) VALUES ($1, $2, $3, 'user', 'Show my budget')",
    )
    .bind(conversation_id).bind(company_id).bind(owner_id)
    .execute(&pool).await.expect("insert message");

    let owner_messages = list_messages(
        state.clone(),
        actor(owner_id, company_id, &["ai:chat"]),
        Path(conversation_id),
    ).await.expect("owner reads messages");
    assert_eq!(owner_messages.0.len(), 1);
    assert_eq!(owner_messages.0[0].content, "Show my budget");

    let other_user_messages = list_messages(
        state.clone(),
        actor(other_user_id, company_id, &["ai:chat"]),
        Path(conversation_id),
    ).await.expect("other user cannot probe conversation");
    assert!(other_user_messages.0.is_empty());

    let foreign_company_messages = list_messages(
        state.clone(),
        actor(foreign_user_id, other_company_id, &["ai:chat"]),
        Path(conversation_id),
    ).await.expect("foreign company cannot probe conversation");
    assert!(foreign_company_messages.0.is_empty());

    let listed = list_conversations(
        state.clone(),
        actor(owner_id, company_id, &["ai:chat"]),
    ).await.expect("list owner conversations");
    assert_eq!(listed.0.len(), 1);

    let deleted = delete_conversation(
        state.clone(),
        actor(other_user_id, company_id, &["ai:chat"]),
        Path(conversation_id),
    ).await;
    assert!(matches!(deleted, Err(AppError::NotFound(_))));

    delete_conversation(
        state.clone(),
        actor(owner_id, company_id, &["ai:chat"]),
        Path(conversation_id),
    ).await.expect("owner soft-deletes conversation");

    let after_delete = list_conversations(
        state,
        actor(owner_id, company_id, &["ai:chat"]),
    ).await.expect("list after delete");
    assert!(after_delete.0.is_empty());

    cleanup_companies(&pool, &[company_id, other_company_id]).await;
}

#[tokio::test]
async fn assistant_data_tools_require_ai_and_module_permissions() {
    let Some(pool) = test_pool().await else { return };
    let company_id = company(&pool).await;
    let user_id = user(&pool, company_id).await;
    let state = State(AppState { pool: pool.clone(), config: Config::default() });
    let project_id = Uuid::now_v7();

    let no_ai = project_expenses(
        state.clone(),
        actor(user_id, company_id, &["expenses:view", "projects:view"]),
        axum::extract::Query(ProjectExpenseQuery { project_id, from: None, to: None, limit: None }),
    ).await;
    assert!(matches!(no_ai, Err(AppError::Forbidden)));

    let no_expenses_permission = project_expenses(
        state.clone(),
        actor(user_id, company_id, &["ai:chat", "projects:view"]),
        axum::extract::Query(ProjectExpenseQuery { project_id, from: None, to: None, limit: None }),
    ).await;
    assert!(matches!(no_expenses_permission, Err(AppError::Forbidden)));

    let no_project_permission = project_budget_variance(
        state.clone(),
        actor(user_id, company_id, &["ai:chat"]),
        Path(project_id),
    ).await;
    assert!(matches!(no_project_permission, Err(AppError::Forbidden)));

    let no_ai = contractor_balances(
        state.clone(),
        actor(user_id, company_id, &["projects:view", "contractors:view", "contractors:claims:view"]),
        axum::extract::Query(ContractorBalanceQuery { project_id }),
    ).await;
    assert!(matches!(no_ai, Err(AppError::Forbidden)));

    let no_contractor_permission = contractor_balances(
        state.clone(),
        actor(user_id, company_id, &["ai:chat", "projects:view", "contractors:claims:view"]),
        axum::extract::Query(ContractorBalanceQuery { project_id }),
    ).await;
    assert!(matches!(no_contractor_permission, Err(AppError::Forbidden)));

    let no_claim_permission = contractor_balances(
        state.clone(),
        actor(user_id, company_id, &["ai:chat", "projects:view", "contractors:view"]),
        axum::extract::Query(ContractorBalanceQuery { project_id }),
    ).await;
    assert!(matches!(no_claim_permission, Err(AppError::Forbidden)));

    cleanup_companies(&pool, &[company_id]).await;
}


/// Verify the contractor tool returns separate, project-scoped AFN balances
/// and excludes draft claims and reversed advances.
#[tokio::test]
async fn contractor_balance_tool_reports_posted_payable_retention_and_open_advances() {
    let Some(pool) = test_pool().await else { return };
    let company_id = company(&pool).await;
    let user_id = user(&pool, company_id).await;

    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, 'AI-BAL-1', 'AI Balance Project', 'AFN') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&pool).await.expect("project");

    let contractor_id = contractor(&pool, company_id, "AI-CON-1", "Balance Contractor").await;

    let account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id, code, name, root_type, normal_balance) VALUES ($1, 'AI-CASH-1', 'AI Test Cash', 'ASSET', 'DEBIT') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&pool).await.expect("cash account");

    let contract_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contract (company_id, contractor_id, project_id, contract_no, title, start_date, currency) VALUES ($1, $2, $3, 'AI-CONTRACT-1', 'Test Contract', DATE '2026-01-01', 'AFN') RETURNING id",
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(project_id)
    .fetch_one(&pool).await.expect("contract");

    sqlx::query(
        "INSERT INTO contractors.claim (company_id, claim_no, contract_id, contractor_id, project_id, period_start, period_end, status, gross_minor, retention_minor, net_minor, paid_minor, retention_released_minor) VALUES ($1, 'AI-CLAIM-POSTED', $2, $3, $4, DATE '2026-01-01', DATE '2026-01-31', 'POSTED', 10000, 1000, 8000, 3000, 400), ($1, 'AI-CLAIM-DRAFT', $2, $3, $4, DATE '2026-02-01', DATE '2026-02-28', 'DRAFT', 90000, 9000, 80000, 0, 0)",
    )
    .bind(company_id)
    .bind(contract_id)
    .bind(contractor_id)
    .bind(project_id)
    .execute(&pool).await.expect("claims");

    sqlx::query(
        "INSERT INTO contractors.contractor_advance (company_id, contractor_id, contract_id, project_id, advance_no, advance_date, amount_minor, recovered_minor, status, cash_account_id) VALUES ($1, $2, $3, $4, 'AI-ADV-OPEN', DATE '2026-01-05', 2000, 500, 'PARTIALLY_RECOVERED', $5), ($1, $2, $3, $4, 'AI-ADV-REVERSED', DATE '2026-01-06', 9000, 0, 'REVERSED', $5)",
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(contract_id)
    .bind(project_id)
    .bind(account_id)
    .execute(&pool).await.expect("advances");

    let state = State(AppState { pool: pool.clone(), config: Config::default() });
    let result = contractor_balances(
        state.clone(),
        actor(user_id, company_id, &["ai:chat", "projects:view", "contractors:view", "contractors:claims:view"]),
        axum::extract::Query(ContractorBalanceQuery { project_id }),
    ).await.expect("contractor balances");

    assert_eq!(result.0.len(), 1);
    let balance = &result.0[0];
    assert_eq!(balance.contractor_id, contractor_id);
    assert_eq!(balance.contractor_name, "Balance Contractor");
    assert_eq!(balance.currency, "AFN");
    assert_eq!(balance.outstanding_claim_payable_minor, 5000);
    assert_eq!(balance.unreleased_retention_minor, 600);
    assert_eq!(balance.outstanding_advance_minor, 1500);

    let mut out_of_scope = actor(
        user_id,
        company_id,
        &["ai:chat", "projects:view", "contractors:view", "contractors:claims:view"],
    );
    out_of_scope.0.project_scope = ProjectScope { all: false, ids: Vec::new() };
    let denied = contractor_balances(
        state,
        out_of_scope,
        axum::extract::Query(ContractorBalanceQuery { project_id }),
    ).await;
    assert!(matches!(denied, Err(AppError::NotFound(_))));

    sqlx::query("DELETE FROM contractors.claim WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup claims");
    sqlx::query("DELETE FROM contractors.contractor_advance WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup advances");
    sqlx::query("DELETE FROM contractors.contract WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup contracts");
    let partner_id: Uuid = sqlx::query_scalar("SELECT business_partner_id FROM contractors.contractor WHERE company_id = $1")
        .bind(company_id).fetch_one(&pool).await.expect("read contractor business partner");
    sqlx::query("DELETE FROM contractors.contractor WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup contractors");
    sqlx::query("DELETE FROM core.business_partner_source_link WHERE company_id = $1 AND business_partner_id = $2").bind(company_id).bind(partner_id).execute(&pool).await.expect("cleanup contractor source link");
    sqlx::query("DELETE FROM core.business_partner_role WHERE company_id = $1 AND business_partner_id = $2").bind(company_id).bind(partner_id).execute(&pool).await.expect("cleanup contractor role");
    sqlx::query("DELETE FROM core.business_partner WHERE company_id = $1 AND id = $2").bind(company_id).bind(partner_id).execute(&pool).await.expect("cleanup business partner");
    sqlx::query("DELETE FROM accounting.account WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup accounts");
    sqlx::query("DELETE FROM projects.project WHERE company_id = $1").bind(company_id).execute(&pool).await.expect("cleanup projects");
    cleanup_companies(&pool, &[company_id]).await;
}
