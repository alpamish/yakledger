//! PostgreSQL integration tests for canonical company-user lifecycle updates.

use axum::{Json, extract::{Path, State}, http::StatusCode};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth::users::{UpdateCompanyUser, update_company_user},
    auth_ext::CurrentUser,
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
        .bind(format!("LIFECYCLE-{suffix}"))
        .bind(format!("Lifecycle Test {suffix}"))
        .fetch_one(pool).await.expect("company")
}

async fn user(pool: &PgPool, company_id: Uuid, super_admin: bool) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name, is_super_admin) VALUES ($1, $2, 'test-hash', 'Lifecycle Test', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("lifecycle-{suffix}@test.invalid"))
    .bind(super_admin)
    .fetch_one(pool).await.expect("user")
}

fn actor(user_id: Uuid, company_id: Uuid, permissions: &[&str], is_super_admin: bool) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "lifecycle-actor@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin,
        permissions: PermissionSet(permissions.iter().map(|p| (*p).to_string()).collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

#[tokio::test]
async fn user_lifecycle_is_company_scoped_audited_and_revokes_sessions_on_disable() {
    let Some(pool) = test_pool().await else { return };
    let company_id = company(&pool).await;
    let other_company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let manager_id = user(&pool, company_id, false).await;
    let target_id = user(&pool, company_id, false).await;
    let foreign_id = user(&pool, other_company_id, false).await;
    let protected_admin_id = user(&pool, company_id, true).await;

    let safe_role_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.role (company_id, code, name, is_system) VALUES ($1, 'LIFECYCLE_SAFE', 'Lifecycle Safe', true) RETURNING id",
    )
    .bind(company_id).fetch_one(&pool).await.expect("safe role");
    let elevated_role_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.role (company_id, code, name, is_system) VALUES ($1, 'LIFECYCLE_ELEVATED', 'Lifecycle Elevated', true) RETURNING id",
    )
    .bind(company_id).fetch_one(&pool).await.expect("elevated role");
    sqlx::query("INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'expenses:view'), ($2, 'expenses:create')")
        .bind(safe_role_id).bind(elevated_role_id)
        .execute(&pool).await.expect("role permissions");
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2)")
        .bind(target_id).bind(safe_role_id)
        .execute(&pool).await.expect("target role");

    let session_id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO core.session
            (id, user_id, company_id, token_hash, access_token_hash, family_id,
             created_at, access_expires_at, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, now(), now() + interval '15 minutes', now() + interval '30 days')
        "#,
    )
    .bind(session_id)
    .bind(target_id)
    .bind(company_id)
    .bind(vec![1u8; 32])
    .bind(vec![2u8; 32])
    .bind(Uuid::now_v7())
    .execute(&pool).await.expect("target session");

    let state = State(AppState { pool: pool.clone(), config: Config::default() });
    let manager_permissions = &["users:edit", "expenses:view"];

    let (status, Json(updated)) = update_company_user(
        state.clone(),
        actor(manager_id, company_id, manager_permissions, false),
        Path(target_id),
        Json(UpdateCompanyUser {
            full_name: Some("Updated Lifecycle User".to_string()),
            role_code: None,
            status: Some("DISABLED".to_string()),
        }),
    ).await.expect("disable target");
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated.full_name, "Updated Lifecycle User");
    assert_eq!(updated.status, "DISABLED");

    let revoked_at: Option<chrono::DateTime<chrono::Utc>> = sqlx::query_scalar(
        "SELECT revoked_at FROM core.session WHERE id = $1",
    )
    .bind(session_id).fetch_one(&pool).await.expect("session revocation");
    assert!(revoked_at.is_some());

    let (_, Json(reactivated)) = update_company_user(
        state.clone(),
        actor(manager_id, company_id, manager_permissions, false),
        Path(target_id),
        Json(UpdateCompanyUser {
            full_name: None,
            role_code: None,
            status: Some("ACTIVE".to_string()),
        }),
    ).await.expect("reactivate target");
    assert_eq!(reactivated.status, "ACTIVE");

    let forbidden_role_escalation = update_company_user(
        state.clone(),
        actor(manager_id, company_id, manager_permissions, false),
        Path(target_id),
        Json(UpdateCompanyUser {
            full_name: None,
            role_code: Some("LIFECYCLE_ELEVATED".to_string()),
            status: None,
        }),
    ).await;
    assert!(matches!(forbidden_role_escalation, Err(AppError::Forbidden)));

    let (_, Json(role_updated)) = update_company_user(
        state.clone(),
        actor(manager_id, company_id, manager_permissions, false),
        Path(target_id),
        Json(UpdateCompanyUser {
            full_name: None,
            role_code: Some("LIFECYCLE_SAFE".to_string()),
            status: None,
        }),
    ).await.expect("assign role within actor permissions");
    assert_eq!(role_updated.role_code.as_deref(), Some("LIFECYCLE_SAFE"));

    let foreign_update = update_company_user(
        state.clone(),
        actor(manager_id, company_id, manager_permissions, false),
        Path(foreign_id),
        Json(UpdateCompanyUser {
            full_name: Some("Cross Company".to_string()),
            role_code: None,
            status: None,
        }),
    ).await;
    assert!(matches!(foreign_update, Err(AppError::NotFound(_))));

    let protected_admin_update = update_company_user(
        state.clone(),
        actor(admin_id, company_id, &[], true),
        Path(protected_admin_id),
        Json(UpdateCompanyUser {
            full_name: Some("Attempted Admin Edit".to_string()),
            role_code: None,
            status: None,
        }),
    ).await;
    assert!(matches!(protected_admin_update, Err(AppError::Forbidden)));

    let self_disable = update_company_user(
        state.clone(),
        actor(manager_id, company_id, manager_permissions, false),
        Path(manager_id),
        Json(UpdateCompanyUser {
            full_name: None,
            role_code: None,
            status: Some("DISABLED".to_string()),
        }),
    ).await;
    assert!(matches!(self_disable, Err(AppError::Validation(_))));

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.audit_event WHERE company_id = $1 AND actor_id = $2 AND entity_id = $3 AND action = 'USER_UPDATED'",
    )
    .bind(company_id).bind(manager_id).bind(target_id)
    .fetch_one(&pool).await.expect("audit count");
    assert_eq!(audit_count, 3);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = ANY($1)")
        .bind(vec![company_id, other_company_id]).execute(&pool).await.expect("cleanup audit");
    sqlx::query("DELETE FROM core.app_user WHERE id = ANY($1)")
        .bind(vec![admin_id, manager_id, target_id, foreign_id, protected_admin_id])
        .execute(&pool).await.expect("cleanup users");
    sqlx::query("DELETE FROM core.role WHERE id = ANY($1)")
        .bind(vec![safe_role_id, elevated_role_id]).execute(&pool).await.expect("cleanup roles");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(vec![company_id, other_company_id]).execute(&pool).await.expect("cleanup companies");
}
