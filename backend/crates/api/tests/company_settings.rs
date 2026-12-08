//! PostgreSQL-backed tests for company profile and settings management.

use axum::{extract::State, Json};
use serde_json::json;
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::company,
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let database_url = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty());
    let Some(database_url) = database_url else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|value| value == "1").unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but no test database URL is configured");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(
        PgPoolOptions::new()
            .max_connections(4)
            .connect(&database_url)
            .await
            .expect("connect to isolated PostgreSQL test database"),
    )
}

fn user(company_id: Uuid, user_id: Uuid, permissions: &[&str]) -> AuthUser {
    AuthUser {
        user_id,
        company_id,
        email: "company-settings@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(permissions.iter().map(|p| (*p).to_string()).collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    }
}

#[tokio::test]
async fn company_profile_and_settings_are_tenant_scoped_versioned_and_audited() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("COMPANY-SETTINGS-{suffix}"))
    .bind("Initial Company")
    .fetch_one(&pool)
    .await
    .expect("insert test company");
    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user (company_id, email, password_hash, full_name)
        VALUES ($1, $2, 'test-hash', 'Company Settings Test')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("company-settings-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .expect("insert test user");

    let state = AppState { pool: pool.clone(), config: Config::default() };
    let auth = user(
        company_id,
        user_id,
        &["company:view", "company:edit", "settings:view", "settings:edit"],
    );

    let Json(initial) = company::get_company(State(state.clone()), CurrentUser(auth.clone()))
        .await
        .expect("get company profile");
    assert_eq!(initial.version, 1);

    let (status, Json(updated)) = (
        axum::http::StatusCode::OK,
        company::update_company(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(company::UpdateCompany {
                expected_version: 1,
                name: "ARIA KHAN".to_string(),
                legal_name: Some("Aria Khan Construction".to_string()),
                tax_id: Some("TAX-001".to_string()),
                base_currency: "afn".to_string(),
                country_code: "af".to_string(),
                timezone: "Asia/Kabul".to_string(),
            }),
        )
        .await
        .expect("update company profile"),
    );
    assert_eq!(status, axum::http::StatusCode::OK);
    assert_eq!(updated.name, "ARIA KHAN");
    assert_eq!(updated.base_currency, "AFN");
    assert_eq!(updated.country_code, "AF");
    assert_eq!(updated.version, 2);

    assert!(matches!(
        company::update_company(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(company::UpdateCompany {
                expected_version: 1,
                name: "Stale Update".to_string(),
                legal_name: None,
                tax_id: None,
                base_currency: "AFN".to_string(),
                country_code: "AF".to_string(),
                timezone: "Asia/Kabul".to_string(),
            }),
        )
        .await,
        Err(AppError::Conflict(_))
    ), "stale profile writes must be rejected");

    let Json(first_settings) = company::patch_company_settings(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Json(company::PatchCompanySettings {
            settings: json!({
                "companyLogo": "/legacy/logo.png",
                "legacyCompatibility": { "allowSignup": true }
            }),
            expected_updated_at: None,
        }),
    )
    .await
    .expect("write company settings");
    assert_eq!(first_settings.settings.0["companyLogo"], "/legacy/logo.png");
    assert_eq!(first_settings.settings.0["legacyCompatibility"]["allowSignup"], true);

    let Json(merged_settings) = company::patch_company_settings(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Json(company::PatchCompanySettings {
            settings: json!({ "phone": "+93-700-000-000" }),
            expected_updated_at: Some(first_settings.updated_at.expect("settings update timestamp")),
        }),
    )
    .await
    .expect("merge company settings");
    assert_eq!(merged_settings.settings.0["companyLogo"], "/legacy/logo.png");
    assert_eq!(merged_settings.settings.0["phone"], "+93-700-000-000");

    assert!(matches!(
        company::patch_company_settings(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(company::PatchCompanySettings {
                settings: json!({ "allowSignup": true }),
                expected_updated_at: None,
            }),
        )
        .await,
        Err(AppError::Validation(_))
    ), "legacy allowSignup must not be written as a top-level runtime setting");

    let Json(read_back) = company::get_company_settings(
        State(state.clone()),
        CurrentUser(auth.clone()),
    )
    .await
    .expect("read company settings");
    assert_eq!(read_back.settings.0["phone"], "+93-700-000-000");

    let denied = user(company_id, user_id, &["company:view"]);
    assert!(matches!(
        company::update_company(
            State(state.clone()),
            CurrentUser(denied),
            Json(company::UpdateCompany {
                expected_version: 2,
                name: "Unauthorized".to_string(),
                legal_name: None,
                tax_id: None,
                base_currency: "AFN".to_string(),
                country_code: "AF".to_string(),
                timezone: "Asia/Kabul".to_string(),
            }),
        )
        .await,
        Err(AppError::Forbidden)
    ));

    let audit_count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
        FROM core.audit_event
        WHERE company_id = $1
          AND action IN ('COMPANY_PROFILE_UPDATED', 'COMPANY_SETTINGS_UPDATED')
        "#,
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("count company audit events");
    assert_eq!(audit_count, 3);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup company audit events");
    sqlx::query("DELETE FROM core.company_setting WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup company settings");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id)
        .execute(&pool)
        .await
        .expect("cleanup company test user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup company test row");
}
