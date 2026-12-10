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

    let Json(updated) = company::update_company(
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
    .expect("update company profile");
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


#[tokio::test]
async fn legacy_app_settings_import_is_dry_run_conflict_checked_and_idempotent() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("LEGACY-IMPORT-{suffix}"))
    .bind("Existing Company")
    .fetch_one(&pool)
    .await
    .expect("insert legacy import company");
    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user (company_id, email, password_hash, full_name)
        VALUES ($1, $2, 'test-hash', 'Legacy Import Test')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("legacy-import-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .expect("insert legacy import user");
    sqlx::query(
        "INSERT INTO core.company_setting (company_id, settings) VALUES ($1, $2)",
    )
    .bind(company_id)
    .bind(json!({ "customPreference": "preserve-me" }))
    .execute(&pool)
    .await
    .expect("insert existing settings");

    let state = AppState { pool: pool.clone(), config: Config::default() };
    let auth = user(
        company_id,
        user_id,
        &["company:edit", "settings:edit"],
    );
    let settings_updated_at: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "SELECT updated_at FROM core.company_setting WHERE company_id = $1",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("read settings version");

    // This sanitized export fixture was generated from the legacy AppSettings schema.
    // It contains synthetic values only; the source custom.db contains no AppSettings rows.
    let source: company::LegacyAppSettings = serde_json::from_str(include_str!(
        "fixtures/legacy_app_settings_sanitized.json"
    ))
    .expect("parse sanitized legacy AppSettings export fixture");

    let Json(preview) = company::import_legacy_app_settings(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Json(company::ImportLegacyAppSettings {
            source_key: "prisma-appsettings:default".to_string(),
            mode: company::LegacyImportMode::DryRun,
            expected_company_version: 1,
            expected_settings_updated_at: Some(settings_updated_at),
            confirm_overwrite: false,
            source: source.clone(),
        }),
    )
    .await
    .expect("dry-run legacy settings import");
    assert_eq!(preview.status, "dry_run");
    assert!(preview.conflicts.contains(&"company.name".to_string()));
    assert_eq!(preview.company_version, 1);

    assert!(matches!(
        company::import_legacy_app_settings(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(company::ImportLegacyAppSettings {
                source_key: "prisma-appsettings:default".to_string(),
                mode: company::LegacyImportMode::Apply,
                expected_company_version: 1,
                expected_settings_updated_at: Some(settings_updated_at),
                confirm_overwrite: false,
                source: source.clone(),
            }),
        )
        .await,
        Err(AppError::Conflict(_))
    ), "conflicting values must require explicit overwrite confirmation");

    assert!(matches!(
        company::import_legacy_app_settings(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(company::ImportLegacyAppSettings {
                source_key: "prisma-appsettings:default".to_string(),
                mode: company::LegacyImportMode::Apply,
                expected_company_version: 2,
                expected_settings_updated_at: Some(settings_updated_at),
                confirm_overwrite: true,
                source: source.clone(),
            }),
        )
        .await,
        Err(AppError::Conflict(_))
    ), "stale company versions must be rejected even when overwrite is confirmed");

    let stale_settings_updated_at = settings_updated_at + chrono::Duration::seconds(1);
    assert!(matches!(
        company::import_legacy_app_settings(
            State(state.clone()),
            CurrentUser(auth.clone()),
            Json(company::ImportLegacyAppSettings {
                source_key: "prisma-appsettings:default".to_string(),
                mode: company::LegacyImportMode::Apply,
                expected_company_version: 1,
                expected_settings_updated_at: Some(stale_settings_updated_at),
                confirm_overwrite: true,
                source: source.clone(),
            }),
        )
        .await,
        Err(AppError::Conflict(_))
    ), "stale settings timestamps must be rejected even when overwrite is confirmed");

    let unchanged_company_name: String =
        sqlx::query_scalar("SELECT name FROM core.company WHERE id = $1")
            .bind(company_id)
            .fetch_one(&pool)
            .await
            .expect("verify stale imports did not change company");
    let unchanged_settings: serde_json::Value =
        sqlx::query_scalar("SELECT settings FROM core.company_setting WHERE company_id = $1")
            .bind(company_id)
            .fetch_one(&pool)
            .await
            .expect("verify stale imports did not change settings");
    let receipt_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.legacy_import_receipt WHERE company_id = $1",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("verify stale imports did not create a receipt");
    let import_audit_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.audit_event WHERE company_id = $1 AND action = 'LEGACY_APP_SETTINGS_IMPORTED'",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("verify stale imports did not create an audit event");
    assert_eq!(unchanged_company_name, "Existing Company");
    assert_eq!(unchanged_settings, json!({ "customPreference": "preserve-me" }));
    assert_eq!(receipt_count, 0);
    assert_eq!(import_audit_count, 0);

    let Json(applied) = company::import_legacy_app_settings(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Json(company::ImportLegacyAppSettings {
            source_key: "prisma-appsettings:default".to_string(),
            mode: company::LegacyImportMode::Apply,
            expected_company_version: 1,
            expected_settings_updated_at: Some(settings_updated_at),
            confirm_overwrite: true,
            source: source.clone(),
        }),
    )
    .await
    .expect("apply legacy settings import");
    assert_eq!(applied.status, "applied");
    assert_eq!(applied.company_version, 2);

    let company_name: String = sqlx::query_scalar(
        "SELECT name FROM core.company WHERE id = $1",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("verify imported company name");
    assert_eq!(company_name, "Example Construction Company");
    let imported_tax_id: Option<String> = sqlx::query_scalar(
        "SELECT tax_id FROM core.company WHERE id = $1",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("verify imported tax ID");
    assert_eq!(imported_tax_id.as_deref(), Some("AF-SANITIZED-001"));

    let settings: serde_json::Value = sqlx::query_scalar(
        "SELECT settings FROM core.company_setting WHERE company_id = $1",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("verify imported settings");
    assert_eq!(settings["customPreference"], "preserve-me");
    assert_eq!(settings["companyLogo"], "/uploads/example-logo.png");
    assert_eq!(settings["address"], "Sanitized Sample Address, Afghanistan");
    assert_eq!(settings["phone"], "+93-700-000-000");
    assert_eq!(settings["email"], "migration-fixture@example.invalid");
    assert_eq!(settings["website"], "https://example.invalid");
    assert_eq!(settings["legacyCompatibility"]["allowSignup"], false);
    assert!(settings.get("allowSignup").is_none(), "legacy allowSignup must not become a runtime setting");

    let Json(replayed) = company::import_legacy_app_settings(
        State(state.clone()),
        CurrentUser(auth.clone()),
        Json(company::ImportLegacyAppSettings {
            source_key: "prisma-appsettings:default".to_string(),
            mode: company::LegacyImportMode::Apply,
            expected_company_version: 1,
            expected_settings_updated_at: Some(settings_updated_at),
            confirm_overwrite: true,
            source: source.clone(),
        }),
    )
    .await
    .expect("repeat legacy import");
    assert_eq!(replayed.status, "already_applied");
    assert_eq!(replayed.source_hash, applied.source_hash);

    let mut changed_source = source;
    changed_source.company_name = "Changed Company".to_string();
    assert!(matches!(
        company::import_legacy_app_settings(
            State(state.clone()),
            CurrentUser(auth),
            Json(company::ImportLegacyAppSettings {
                source_key: "prisma-appsettings:default".to_string(),
                mode: company::LegacyImportMode::Apply,
                expected_company_version: 2,
                expected_settings_updated_at: applied.settings_updated_at,
                confirm_overwrite: true,
                source: changed_source,
            }),
        )
        .await,
        Err(AppError::Conflict(_))
    ), "a changed source must not silently reuse an already consumed source key");

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup import audit events");
    sqlx::query("DELETE FROM core.legacy_import_receipt WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup import receipt");
    sqlx::query("DELETE FROM core.company_setting WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup imported settings");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id)
        .execute(&pool)
        .await
        .expect("cleanup import user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup import company");
}


#[tokio::test]
async fn domain_settings_are_tenant_scoped_permission_checked_versioned_and_audited() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let company_a: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("DOMAIN-SETTINGS-A-{suffix}"))
    .bind("Domain Settings A")
    .fetch_one(&pool).await.expect("insert company A");
    let company_b: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("DOMAIN-SETTINGS-B-{suffix}"))
    .bind("Domain Settings B")
    .fetch_one(&pool).await.expect("insert company B");
    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user (company_id, email, password_hash, full_name)
        VALUES ($1, $2, 'test-hash', 'Domain Settings Test')
        RETURNING id
        "#,
    )
    .bind(company_a)
    .bind(format!("domain-settings-{suffix}@test.invalid"))
    .fetch_one(&pool).await.expect("insert domain settings user");

    let state = AppState { pool: pool.clone(), config: Config::default() };
    let editor = user(company_a, user_id, &[
        "settings:finance:view", "settings:finance:edit",
        "settings:integrations:view", "settings:integrations:edit",
    ]);

    let Json(missing) = company::get_company_setting_domain(
        State(state.clone()), CurrentUser(editor.clone()),
        axum::extract::Path("finance".to_string()),
    ).await.expect("read missing domain settings");
    assert!(missing.is_none());

    let Json(created) = company::put_company_setting_domain(
        State(state.clone()), CurrentUser(editor.clone()),
        axum::extract::Path("finance".to_string()),
        Json(company::PutCompanySettingDomain {
            expected_version: 0,
            settings: json!({ "fiscalYearStartMonth": 1, "baseCurrency": "AFN" }),
        }),
    ).await.expect("create finance settings");
    assert_eq!(created.version, 1);
    assert_eq!(created.settings.0["baseCurrency"], "AFN");

    assert!(matches!(
        company::put_company_setting_domain(
            State(state.clone()), CurrentUser(editor.clone()),
            axum::extract::Path("finance".to_string()),
            Json(company::PutCompanySettingDomain {
                expected_version: 0,
                settings: json!({ "baseCurrency": "USD" }),
            }),
        ).await,
        Err(AppError::Conflict(_))
    ), "stale settings writes must be rejected");

    let Json(updated) = company::put_company_setting_domain(
        State(state.clone()), CurrentUser(editor.clone()),
        axum::extract::Path("finance".to_string()),
        Json(company::PutCompanySettingDomain {
            expected_version: 1,
            settings: json!({ "fiscalYearStartMonth": 1, "baseCurrency": "AFN", "roundingMode": "HALF_UP" }),
        }),
    ).await.expect("update finance settings");
    assert_eq!(updated.version, 2);

    let Json(read_back) = company::get_company_setting_domain(
        State(state.clone()), CurrentUser(editor.clone()),
        axum::extract::Path("finance".to_string()),
    ).await.expect("read finance settings");
    assert_eq!(read_back.expect("finance settings exist").version, 2);

    let viewer_only = user(company_a, user_id, &["settings:finance:view"]);
    assert!(matches!(
        company::put_company_setting_domain(
            State(state.clone()), CurrentUser(viewer_only),
            axum::extract::Path("finance".to_string()),
            Json(company::PutCompanySettingDomain {
                expected_version: 2,
                settings: json!({ "baseCurrency": "USD" }),
            }),
        ).await,
        Err(AppError::Forbidden)
    ), "view-only settings users cannot write");

    assert!(matches!(
        company::put_company_setting_domain(
            State(state.clone()), CurrentUser(editor.clone()),
            axum::extract::Path("integrations".to_string()),
            Json(company::PutCompanySettingDomain {
                expected_version: 0,
                settings: json!({ "apiToken": "must-not-be-stored" }),
            }),
        ).await,
        Err(AppError::Validation(_))
    ), "integration secrets must not be stored in generic settings");

    let other_tenant = user(company_b, user_id, &["settings:finance:view"]);
    let Json(other_tenant_settings) = company::get_company_setting_domain(
        State(state.clone()), CurrentUser(other_tenant),
        axum::extract::Path("finance".to_string()),
    ).await.expect("other tenant reads only its own settings");
    assert!(other_tenant_settings.is_none(), "settings must never cross tenant boundaries");

    let audit_count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint FROM core.audit_event
        WHERE company_id = $1 AND action = 'COMPANY_SETTING_DOMAIN_UPDATED'
        "#,
    ).bind(company_a).fetch_one(&pool).await.expect("count domain settings audit");
    assert_eq!(audit_count, 2);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id IN ($1, $2)")
        .bind(company_a).bind(company_b).execute(&pool).await.expect("cleanup audit");
    sqlx::query("DELETE FROM core.company_setting_domain WHERE company_id IN ($1, $2)")
        .bind(company_a).bind(company_b).execute(&pool).await.expect("cleanup domain settings");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id).execute(&pool).await.expect("cleanup user");
    sqlx::query("DELETE FROM core.company WHERE id IN ($1, $2)")
        .bind(company_a).bind(company_b).execute(&pool).await.expect("cleanup companies");
}
