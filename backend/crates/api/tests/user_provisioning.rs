//! PostgreSQL integration tests for canonical Rust user provisioning.

use axum::{Json, extract::State, http::StatusCode};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth::{CreateCompanyUser, create_company_user, list_company_users},
    auth_ext::CurrentUser,
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope, verify_password},
};

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|v| v == "1").unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(PgPoolOptions::new().max_connections(5).connect(&url).await.expect("test DB"))
}

async fn company(pool: &PgPool, label: &str) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar("INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id")
        .bind(format!("{label}-{suffix}"))
        .bind(format!("Provisioning {label} {suffix}"))
        .fetch_one(pool).await.expect("company")
}

async fn user(pool: &PgPool, company_id: Uuid, super_admin: bool) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name, is_super_admin) VALUES ($1, $2, 'test-hash', 'Provisioning Test', $3) RETURNING id"
    )
    .bind(company_id)
    .bind(format!("provision-{suffix}@test.invalid"))
    .bind(super_admin)
    .fetch_one(pool).await.expect("user")
}

fn actor(user_id: Uuid, company_id: Uuid, is_super_admin: bool) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "provision-admin@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin,
        permissions: PermissionSet::empty(),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

fn actor_with_permissions(
    user_id: Uuid,
    company_id: Uuid,
    permissions: Vec<String>,
    project_ids: Vec<Uuid>,
) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "provision-manager@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(permissions),
        project_scope: ProjectScope { all: false, ids: project_ids },
    })
}


#[tokio::test]
async fn only_company_super_admins_can_provision_users_with_scoped_roles() {
    let Some(pool) = test_pool().await else { return };
    let company_a = company(&pool, "PROVISION-A").await;
    let company_b = company(&pool, "PROVISION-B").await;
    let admin = user(&pool, company_a, true).await;
    let regular_user = user(&pool, company_a, false).await;
    let foreign_project_owner = user(&pool, company_b, false).await;

    let role_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.role (company_id, code, name, is_system) VALUES ($1, 'USER', 'User', true) RETURNING id",
    )
    .bind(company_a)
    .fetch_one(&pool).await.expect("USER role");
    let manager_role_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.role (company_id, code, name, is_system) VALUES ($1, 'MANAGER', 'Manager', true) RETURNING id",
    )
    .bind(company_a)
    .fetch_one(&pool).await.expect("MANAGER role");
    sqlx::query("INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'users:managePermissions')")
        .bind(manager_role_id).execute(&pool).await.expect("manager permission");

    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Provisioning Project', 'AFN') RETURNING id",
    )
    .bind(company_a)
    .bind(format!("PRJ-{}", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("project");

    let foreign_project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Foreign Project', 'AFN') RETURNING id",
    )
    .bind(company_b)
    .bind(format!("PRJ-{}", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("foreign project");

    let state = State(AppState { pool: pool.clone(), config: Config::default() });
    let email = format!("new-user-{}@test.invalid", Uuid::now_v7().simple());
    let request = || CreateCompanyUser {
        email: email.clone(),
        full_name: "New Company User".to_string(),
        password: "correct-horse-battery".to_string(),
        role_code: "USER".to_string(),
        project_ids: vec![project_id],
        project_role: Some("ENGINEER".to_string()),
    };

    let (status, Json(created)) = create_company_user(
        state.clone(),
        actor(admin, company_a, true),
        Json(request()),
    ).await.expect("super admin creates user");

    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created.company_id, company_a);
    assert_eq!(created.role_code, "USER");

    let stored_hash: String = sqlx::query_scalar(
        "SELECT password_hash FROM core.app_user WHERE id = $1",
    )
    .bind(created.id)
    .fetch_one(&pool).await.expect("stored password hash");
    assert!(verify_password("correct-horse-battery", &stored_hash).expect("verify password"));

    let assigned_role: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM core.user_role WHERE user_id = $1 AND role_id = $2)",
    )
    .bind(created.id).bind(role_id)
    .fetch_one(&pool).await.expect("role assignment");
    assert!(assigned_role);

    let assigned_project: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM projects.project_member WHERE user_id = $1 AND project_id = $2 AND role = 'ENGINEER')",
    )
    .bind(created.id).bind(project_id)
    .fetch_one(&pool).await.expect("project assignment");
    assert!(assigned_project);


    let manager_created = create_company_user(
        state.clone(),
        actor_with_permissions(
            regular_user,
            company_a,
            vec!["users:create".to_string()],
            vec![project_id],
        ),
        Json(CreateCompanyUser {
            email: format!("manager-created-{}@test.invalid", Uuid::now_v7().simple()),
            full_name: "Manager Created User".to_string(),
            password: "correct-horse-battery".to_string(),
            role_code: "USER".to_string(),
            project_ids: vec![project_id],
            project_role: Some("VIEWER".to_string()),
        }),
    ).await.expect("manager creates lower-privilege user");
    assert_eq!(manager_created.1.role_code, "USER");

    let escalation_attempt = create_company_user(
        state.clone(),
        actor_with_permissions(
            regular_user,
            company_a,
            vec!["users:create".to_string()],
            vec![project_id],
        ),
        Json(CreateCompanyUser {
            email: format!("manager-escalation-{}@test.invalid", Uuid::now_v7().simple()),
            full_name: "Manager Escalation Attempt".to_string(),
            password: "correct-horse-battery".to_string(),
            role_code: "MANAGER".to_string(),
            project_ids: Vec::new(),
            project_role: None,
        }),
    ).await;
    assert!(matches!(escalation_attempt, Err(AppError::Forbidden)));

    let listed = list_company_users(state.clone(), actor(admin, company_a, true))
        .await.expect("list company users");
    assert!(listed.0.iter().any(|entry| entry.id == created.id && entry.role_code.as_deref() == Some("USER")));

    let forbidden = create_company_user(
        state.clone(),
        actor(regular_user, company_a, false),
        Json(request()),
    ).await;
    assert!(matches!(forbidden, Err(AppError::Forbidden)));

    let admin_role = create_company_user(
        state.clone(),
        actor(admin, company_a, true),
        Json(CreateCompanyUser {
            email: format!("admin-role-{}@test.invalid", Uuid::now_v7().simple()),
            full_name: "Not An Admin".to_string(),
            password: "correct-horse-battery".to_string(),
            role_code: "ADMIN".to_string(),
            project_ids: Vec::new(),
            project_role: None,
        }),
    ).await;
    assert!(matches!(admin_role, Err(AppError::Validation(_))));

    let cross_company = create_company_user(
        state.clone(),
        actor(admin, company_a, true),
        Json(CreateCompanyUser {
            email: format!("foreign-project-{}@test.invalid", Uuid::now_v7().simple()),
            full_name: "Foreign Project User".to_string(),
            password: "correct-horse-battery".to_string(),
            role_code: "USER".to_string(),
            project_ids: vec![foreign_project_id],
            project_role: None,
        }),
    ).await;
    assert!(matches!(cross_company, Err(AppError::Validation(_))));

    let duplicate = create_company_user(
        state,
        actor(admin, company_a, true),
        Json(request()),
    ).await;
    assert!(matches!(duplicate, Err(AppError::Conflict(_))));

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup audit");
    sqlx::query("DELETE FROM core.app_user WHERE id = ANY($1)")
        .bind(vec![admin, regular_user, foreign_project_owner, created.id, manager_created.1.id]).execute(&pool).await.expect("cleanup users");
    sqlx::query("DELETE FROM projects.project WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup projects");
    sqlx::query("DELETE FROM core.role WHERE company_id = $1")
        .bind(company_a).execute(&pool).await.expect("cleanup role");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup companies");
}
