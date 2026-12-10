//! PostgreSQL integration tests for canonical per-user permission administration.

use axum::{Json, extract::{Path, State}, http::StatusCode};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth::permissions::{
        ClearPermissionOverride, SetPermissionOverride,
        clear_user_permission, list_user_permissions, set_user_permission,
    },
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
        .bind(format!("PERM-{suffix}"))
        .bind(format!("Permission Test {suffix}"))
        .fetch_one(pool).await.expect("company")
}

async fn user(pool: &PgPool, company_id: Uuid, super_admin: bool) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name, is_super_admin) VALUES ($1, $2, 'test-hash', 'Permission Test', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("permission-{suffix}@test.invalid"))
    .bind(super_admin)
    .fetch_one(pool).await.expect("user")
}

fn actor(user_id: Uuid, company_id: Uuid, permissions: &[&str], is_super_admin: bool) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "permission-admin@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin,
        permissions: PermissionSet(permissions.iter().map(|p| (*p).to_string()).collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

#[tokio::test]
async fn per_user_permission_overrides_are_company_scoped_audited_and_least_privilege() {
    let Some(pool) = test_pool().await else { return };
    let company_id = company(&pool).await;
    let other_company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let manager_id = user(&pool, company_id, false).await;
    let target_id = user(&pool, company_id, false).await;
    let foreign_target_id = user(&pool, other_company_id, false).await;
    let super_admin_target_id = user(&pool, company_id, true).await;

    let role_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.role (company_id, code, name, is_system) VALUES ($1, 'PERMISSION_TEST', 'Permission Test', true) RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&pool).await.expect("role");
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2)")
        .bind(target_id).bind(role_id).execute(&pool).await.expect("target role");
    sqlx::query("INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'expenses:create')")
        .bind(role_id).execute(&pool).await.expect("role permission");

    let state = State(AppState { pool: pool.clone(), config: Config::default() });
    let listed = list_user_permissions(
        state.clone(),
        actor(manager_id, company_id, &["users:managePermissions", "expenses:view"], false),
        Path(target_id),
    ).await.expect("list permissions");
    let create_permission = listed.0.iter().find(|p| p.code == "expenses:create").expect("create permission");
    assert_eq!(create_permission.granted, None);
    assert!(create_permission.role_granted);
    assert_eq!(create_permission.override_effect, None);

    let denied = set_user_permission(
        state.clone(),
        actor(manager_id, company_id, &["users:managePermissions", "expenses:view"], false),
        Path(target_id),
        Json(SetPermissionOverride {
            permission_code: "expenses:create".to_string(),
            granted: false,
        }),
    ).await.expect("set deny override");
    assert_eq!(denied, StatusCode::NO_CONTENT);

    let after_deny = list_user_permissions(
        state.clone(),
        actor(manager_id, company_id, &["users:managePermissions", "expenses:view"], false),
        Path(target_id),
    ).await.expect("list after deny");
    let create_permission = after_deny.0.iter().find(|p| p.code == "expenses:create").expect("create permission");
    assert_eq!(create_permission.granted, Some(false));
    assert!(create_permission.role_granted);
    assert_eq!(create_permission.override_effect.as_deref(), Some("DENY"));

    let escalation_by_grant = set_user_permission(
        state.clone(),
        actor(manager_id, company_id, &["users:managePermissions", "expenses:view"], false),
        Path(target_id),
        Json(SetPermissionOverride {
            permission_code: "expenses:reverse".to_string(),
            granted: true,
        }),
    ).await;
    assert!(matches!(escalation_by_grant, Err(AppError::Forbidden)));

    let escalation_by_clear = clear_user_permission(
        state.clone(),
        actor(manager_id, company_id, &["users:managePermissions", "expenses:view"], false),
        Path(target_id),
        Json(ClearPermissionOverride {
            permission_code: "expenses:create".to_string(),
        }),
    ).await;
    assert!(matches!(escalation_by_clear, Err(AppError::Forbidden)));

    set_user_permission(
        state.clone(),
        actor(manager_id, company_id, &["users:managePermissions", "expenses:view"], false),
        Path(target_id),
        Json(SetPermissionOverride {
            permission_code: "expenses:view".to_string(),
            granted: true,
        }),
    ).await.expect("grant permission actor holds");

    clear_user_permission(
        state.clone(),
        actor(manager_id, company_id, &["users:managePermissions", "expenses:view"], false),
        Path(target_id),
        Json(ClearPermissionOverride {
            permission_code: "expenses:view".to_string(),
        }),
    ).await.expect("clear grant that does not restore a role permission");

    let foreign = list_user_permissions(
        state.clone(),
        actor(manager_id, company_id, &["users:managePermissions", "expenses:view"], false),
        Path(foreign_target_id),
    ).await;
    assert!(matches!(foreign, Err(AppError::NotFound(_))));

    let super_admin_change = set_user_permission(
        state.clone(),
        actor(admin_id, company_id, &[], true),
        Path(super_admin_target_id),
        Json(SetPermissionOverride {
            permission_code: "expenses:view".to_string(),
            granted: false,
        }),
    ).await;
    assert!(matches!(super_admin_change, Err(AppError::Validation(_))));

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.audit_event WHERE company_id = $1 AND actor_id = $2 AND entity_id = $3 AND action IN ('USER_PERMISSION_OVERRIDE_SET', 'USER_PERMISSION_OVERRIDE_CLEARED')",
    )
    .bind(company_id).bind(manager_id).bind(target_id)
    .fetch_one(&pool).await.expect("audit count");
    assert_eq!(audit_count, 3);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = ANY($1)")
        .bind(vec![company_id, other_company_id]).execute(&pool).await.expect("cleanup audit");
    sqlx::query("DELETE FROM core.app_user WHERE id = ANY($1)")
        .bind(vec![admin_id, manager_id, target_id, foreign_target_id, super_admin_target_id])
        .execute(&pool).await.expect("cleanup users");
    sqlx::query("DELETE FROM core.role WHERE id = $1")
        .bind(role_id).execute(&pool).await.expect("cleanup role");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(vec![company_id, other_company_id]).execute(&pool).await.expect("cleanup companies");
}
