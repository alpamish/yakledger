//! PostgreSQL integration tests for the explicit legacy identity bridge.

use axum::{Json, extract::{Path, State}, http::StatusCode};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth::{
        ClearLegacyPermissionOverride, CreateLegacyIdentityMapping, LegacyPermissionOverride,
        clear_legacy_user_permission, create_legacy_identity_mapping,
        list_legacy_identity_mappings, set_legacy_user_permission,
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
        .bind(format!("IDMAP-{suffix}"))
        .bind(format!("Identity Mapping Test {suffix}"))
        .fetch_one(pool).await.expect("company")
}

async fn user(pool: &PgPool, company_id: Uuid, super_admin: bool) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name, is_super_admin) VALUES ($1, $2, 'test-hash', 'Identity Test', $3) RETURNING id"
    )
    .bind(company_id)
    .bind(format!("idmap-{suffix}@test.invalid"))
    .bind(super_admin)
    .fetch_one(pool).await.expect("user")
}

fn actor(user_id: Uuid, company_id: Uuid, is_super_admin: bool) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "identity-admin@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin,
        permissions: PermissionSet::empty(),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

#[tokio::test]
async fn identity_mapping_is_explicit_company_scoped_audited_and_admin_only() {
    let Some(pool) = test_pool().await else { return };
    let company_a = company(&pool).await;
    let company_b = company(&pool).await;
    let admin = user(&pool, company_a, true).await;
    let target = user(&pool, company_a, false).await;
    let other_company_admin = user(&pool, company_b, true).await;
    let other_company_target = user(&pool, company_b, false).await;
    let user_role_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.role (company_id, code, name, is_system) VALUES ($1, 'USER', 'User', true) RETURNING id",
    )
    .bind(company_a)
    .fetch_one(&pool).await.expect("USER role");
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2)")
        .bind(target).bind(user_role_id).execute(&pool).await.expect("target role");
    let duplicate_target = user(&pool, company_a, false).await;
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2)")
        .bind(duplicate_target).bind(user_role_id).execute(&pool).await.expect("duplicate target role");
    let state = State(AppState { pool: pool.clone(), config: Config::default() });
    let legacy_id = format!("legacy-cuid-{}", Uuid::now_v7().simple());

    let (status, Json(mapping)) = create_legacy_identity_mapping(
        state.clone(),
        actor(admin, company_a, true),
        Json(CreateLegacyIdentityMapping {
            legacy_user_id: legacy_id.clone(),
            rust_user_id: target,
            legacy_role: "USER".to_string(),
            permission_overrides: vec![
                LegacyPermissionOverride {
                    permission_code: "expenses:create".to_string(),
                    granted: false,
                },
                LegacyPermissionOverride {
                    permission_code: "expenses:reverse".to_string(),
                    granted: true,
                },
            ],
        }),
    ).await.expect("admin creates mapping");

    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(mapping.legacy_user_id, legacy_id);
    assert_eq!(mapping.rust_user_id, target);
    assert_eq!(mapping.company_id, company_a);
    assert_eq!(mapping.mapped_by, admin);

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.audit_event WHERE company_id = $1 AND actor_id = $2 AND action = 'IDENTITY_MAPPED' AND entity_id = $3"
    )
    .bind(company_a).bind(admin).bind(target)
    .fetch_one(&pool).await.expect("audit event");
    assert_eq!(audit_count, 1);

    let overrides: Vec<(String, String)> = sqlx::query_as(
        "SELECT permission_code, effect FROM core.user_permission_override WHERE user_id = $1 ORDER BY permission_code",
    )
    .bind(target)
    .fetch_all(&pool).await.expect("migrated permission overrides");
    assert_eq!(
        overrides,
        vec![
            ("expenses:create".to_string(), "DENY".to_string()),
            ("expenses:reverse".to_string(), "GRANT".to_string()),
        ]
    );

    let set_status = set_legacy_user_permission(
        state.clone(),
        actor(admin, company_a, true),
        Path(legacy_id.clone()),
        Json(LegacyPermissionOverride {
            permission_code: "expenses:reverse".to_string(),
            granted: false,
        }),
    ).await.expect("set mapped-user override");
    assert_eq!(set_status, StatusCode::NO_CONTENT);

    let updated_effect: String = sqlx::query_scalar(
        "SELECT effect FROM core.user_permission_override WHERE user_id = $1 AND permission_code = 'expenses:reverse'",
    )
    .bind(target)
    .fetch_one(&pool).await.expect("updated override");
    assert_eq!(updated_effect, "DENY");

    let clear_status = clear_legacy_user_permission(
        state.clone(),
        actor(admin, company_a, true),
        Path(legacy_id.clone()),
        Json(ClearLegacyPermissionOverride {
            permission_code: "expenses:reverse".to_string(),
        }),
    ).await.expect("clear mapped-user override");
    assert_eq!(clear_status, StatusCode::NO_CONTENT);

    let cleared_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.user_permission_override WHERE user_id = $1 AND permission_code = 'expenses:reverse'",
    )
    .bind(target)
    .fetch_one(&pool).await.expect("cleared override count");
    assert_eq!(cleared_count, 0);

    let forbidden_override = set_legacy_user_permission(
        state.clone(),
        actor(target, company_a, false),
        Path(legacy_id.clone()),
        Json(LegacyPermissionOverride {
            permission_code: "expenses:reverse".to_string(),
            granted: true,
        }),
    ).await;
    assert!(matches!(forbidden_override, Err(AppError::Forbidden)));

    let listed = list_legacy_identity_mappings(
        state.clone(),
        actor(admin, company_a, true),
    ).await.expect("list mappings");
    assert_eq!(listed.0.len(), 1);
    assert_eq!(listed.0[0].legacy_user_id, legacy_id);

    let duplicate = create_legacy_identity_mapping(
        state.clone(),
        actor(admin, company_a, true),
        Json(CreateLegacyIdentityMapping {
            legacy_user_id: legacy_id.clone(),
            rust_user_id: duplicate_target,
            legacy_role: "USER".to_string(),
            permission_overrides: Vec::new(),
        }),
    ).await;
    assert!(matches!(duplicate, Err(AppError::Conflict(_))));

    let non_admin = create_legacy_identity_mapping(
        state.clone(),
        actor(target, company_a, false),
        Json(CreateLegacyIdentityMapping {
            legacy_user_id: "not-authorized".to_string(),
            rust_user_id: target,
            legacy_role: "USER".to_string(),
            permission_overrides: Vec::new(),
        }),
    ).await;
    assert!(matches!(non_admin, Err(AppError::Forbidden)));

    let cross_company = create_legacy_identity_mapping(
        state.clone(),
        actor(admin, company_a, true),
        Json(CreateLegacyIdentityMapping {
            legacy_user_id: "cross-company-target".to_string(),
            rust_user_id: other_company_target,
            legacy_role: "USER".to_string(),
            permission_overrides: Vec::new(),
        }),
    ).await;
    assert!(matches!(cross_company, Err(AppError::NotFound(_))));

    let role_mismatch = create_legacy_identity_mapping(
        state.clone(),
        actor(admin, company_a, true),
        Json(CreateLegacyIdentityMapping {
            legacy_user_id: "mismatched-role".to_string(),
            rust_user_id: target,
            legacy_role: "MANAGER".to_string(),
            permission_overrides: Vec::new(),
        }),
    ).await;
    assert!(matches!(role_mismatch, Err(AppError::Validation(_))));

    let other_company_list = list_legacy_identity_mappings(
        state,
        actor(other_company_admin, company_b, true),
    ).await.expect("other company mapping list");
    assert!(other_company_list.0.is_empty());

    sqlx::query("DELETE FROM core.legacy_identity_map WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup identity mappings");
    sqlx::query("DELETE FROM core.audit_event WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup audit");
    sqlx::query("DELETE FROM core.app_user WHERE id = ANY($1)")
        .bind(vec![admin, target, other_company_admin, other_company_target, duplicate_target]).execute(&pool).await.expect("cleanup users");
    sqlx::query("DELETE FROM core.role WHERE id = $1")
        .bind(user_role_id).execute(&pool).await.expect("cleanup role");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup companies");
}
