//! Route-level PostgreSQL lifecycle tests for cost-center hierarchy invariants.

use axum::{extract::{Path, State}, Json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::projects,
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let url = std::env::var("YL_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty());
    let Some(url) = url else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").as_deref() == Ok("1") {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(PgPoolOptions::new().max_connections(8).connect(&url).await.expect("connect test database"))
}

#[tokio::test]
async fn cost_center_hierarchy_and_reference_lifecycle_is_enforced_by_routes() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("CC-LIFE-{suffix}"))
    .bind(format!("Cost center lifecycle {suffix}"))
    .fetch_one(&pool).await.expect("insert company");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Cost Center Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("cc-life-{suffix}@test.invalid"))
    .fetch_one(&pool).await.expect("insert user");

    let state = AppState { pool: pool.clone(), config: Config::default() };
    let auth = AuthUser {
        user_id,
        company_id,
        email: format!("cc-life-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "projects:view".to_string(),
            "projects:costCenters:create".to_string(),
            "projects:costCenters:edit".to_string(),
            "projects:costCenters:archive".to_string(),
        ]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };
    let actor = || CurrentUser(auth.clone());

    let (_, Json(root)) = projects::create_cost_center(
        State(state.clone()), actor(),
        Json(projects::CreateCostCenter {
            code: Some(format!("ROOT-{suffix}")),
            name: "Root group".to_string(),
            parent_id: None,
            is_group: Some(true),
        }),
    ).await.expect("create root group");

    let (_, Json(child_group)) = projects::create_cost_center(
        State(state.clone()), actor(),
        Json(projects::CreateCostCenter {
            code: Some(format!("GROUP-{suffix}")),
            name: "Nested group".to_string(),
            parent_id: Some(root.id),
            is_group: Some(true),
        }),
    ).await.expect("create nested group");

    let (_, Json(leaf)) = projects::create_cost_center(
        State(state.clone()), actor(),
        Json(projects::CreateCostCenter {
            code: Some(format!("LEAF-{suffix}")),
            name: "Leaf cost center".to_string(),
            parent_id: Some(child_group.id),
            is_group: Some(false),
        }),
    ).await.expect("create leaf cost center");

    let make_update = |id, expected_version, parent_id, is_group, status: &str| {
        projects::update_cost_center(
            State(state.clone()), actor(), Path(id),
            Json(projects::UpdateCostCenter {
                expected_version,
                name: "Updated cost center".to_string(),
                parent_id,
                is_group,
                status: status.to_string(),
            }),
        )
    };

    assert!(matches!(
        make_update(root.id, root.version, Some(child_group.id), true, "ACTIVE").await,
        Err(AppError::Validation(_))
    ), "reparenting a group beneath one of its descendants must be rejected");

    assert!(matches!(
        make_update(root.id, root.version, None, false, "ACTIVE").await,
        Err(AppError::Conflict(_))
    ), "a group with children must not be converted into a leaf");

    assert!(matches!(
        make_update(root.id, root.version, None, true, "INACTIVE").await,
        Err(AppError::Conflict(_))
    ), "a group with active children must not be deactivated");

    assert!(matches!(
        projects::archive_cost_center(
            State(state.clone()), actor(), Path(root.id),
            Json(projects::ArchiveCostCenter { expected_version: root.version }),
        ).await,
        Err(AppError::Conflict(_))
    ), "a group with children must not be archived");

    sqlx::query(
        "INSERT INTO projects.project (company_id, code, name, currency, status, default_cost_center_id) VALUES ($1, $2, 'Cost center reference project', 'AFN', 'ACTIVE', $3)",
    )
    .bind(company_id)
    .bind(format!("CC-PROJ-{suffix}"))
    .bind(leaf.id)
    .execute(&pool).await.expect("insert project referencing leaf");

    assert!(matches!(
        make_update(leaf.id, leaf.version, Some(child_group.id), false, "INACTIVE").await,
        Err(AppError::Conflict(_))
    ), "a leaf used as an active project default must not be deactivated");

    assert!(matches!(
        projects::archive_cost_center(
            State(state.clone()), actor(), Path(leaf.id),
            Json(projects::ArchiveCostCenter { expected_version: leaf.version }),
        ).await,
        Err(AppError::Conflict(_))
    ), "a referenced cost center must not be archived");

    sqlx::query("UPDATE projects.project SET default_cost_center_id = NULL WHERE company_id = $1 AND default_cost_center_id = $2")
        .bind(company_id).bind(leaf.id).execute(&pool).await.expect("remove project default reference");

    let archived = projects::archive_cost_center(
        State(state.clone()), actor(), Path(leaf.id),
        Json(projects::ArchiveCostCenter { expected_version: leaf.version }),
    ).await.expect("archive unreferenced leaf");
    assert_eq!(archived, axum::http::StatusCode::NO_CONTENT);

    let status: String = sqlx::query_scalar("SELECT status FROM projects.cost_center WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(leaf.id).fetch_one(&pool).await.expect("read archived leaf");
    assert_eq!(status, "ARCHIVED");

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM core.audit_event WHERE company_id = $1 AND entity_type = 'COST_CENTER' AND entity_id = $2 AND action = 'COST_CENTER_ARCHIVED'",
    )
    .bind(company_id).bind(leaf.id).fetch_one(&pool).await.expect("count archive audit event");
    assert_eq!(audit_count, 1, "successful archive must be audited");

    pool.close().await;
}
