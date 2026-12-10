//! HTTP-level integration tests for the domain settings routes.
//! Exercises the real Axum router, cookie authentication middleware and permission checks.

use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use chrono::Duration;
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use tower::ServiceExt;
use uuid::Uuid;
use yl_api::app::create_app;
use yl_core::{config::Config, session};

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
    else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").as_deref() == Ok("1") {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(PgPoolOptions::new().max_connections(8).connect(&url).await.expect("isolated test database"))
}

async fn seed_company(pool: &PgPool, suffix: &str) -> Uuid {
    sqlx::query_scalar("INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id")
        .bind(format!("SETTINGS-HTTP-{suffix}"))
        .bind(format!("Settings HTTP {suffix}"))
        .fetch_one(pool).await.expect("seed company")
}

async fn seed_user(pool: &PgPool, company_id: Uuid, suffix: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Settings HTTP Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("settings-http-{suffix}@test.invalid"))
    .fetch_one(pool).await.expect("seed user")
}

async fn seed_permission(pool: &PgPool, company_id: Uuid, user_id: Uuid, permission: &str) {
    let role_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.role (company_id, code, name, is_system) VALUES ($1, $2, 'Settings HTTP Test', true) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("SETTINGS_HTTP_{}", Uuid::now_v7().simple()))
    .fetch_one(pool).await.expect("seed role");
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2)")
        .bind(user_id).bind(role_id).execute(pool).await.expect("assign role");
    sqlx::query("INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, $2)")
        .bind(role_id).bind(permission).execute(pool).await.expect("grant permission");
}

async fn access_cookie(pool: &PgPool, company_id: Uuid, user_id: Uuid) -> String {
    let (_, access, _) = session::create_session(
        pool, user_id, company_id, Duration::minutes(15), Duration::days(7),
        None, None, None,
    ).await.expect("create real access session");
    access
}

async fn send(
    app: axum::Router,
    method: &str,
    path: &str,
    cookie: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(path);
    if let Some(cookie) = cookie {
        builder = builder.header(header::COOKIE, format!("yl_at={cookie}"));
    }
    if body.is_some() {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
    }
    let request = builder.body(body.map(|value| Body::from(value.to_string())).unwrap_or_else(Body::empty))
        .expect("build HTTP request");
    let response = app.oneshot(request).await.expect("dispatch Axum request");
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.expect("read response body");
    let value = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(Value::Null) };
    (status, value)
}

#[tokio::test]
async fn domain_settings_http_routes_enforce_cookie_auth_permissions_versions_and_tenant_scope() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let company_a = seed_company(&pool, &format!("{suffix}-A")).await;
    let company_b = seed_company(&pool, &format!("{suffix}-B")).await;
    let viewer = seed_user(&pool, company_a, &format!("{suffix}-viewer")).await;
    let editor = seed_user(&pool, company_a, &format!("{suffix}-editor")).await;
    let foreign_admin = seed_user(&pool, company_b, &format!("{suffix}-foreign")).await;

    seed_permission(&pool, company_a, viewer, "settings:finance:view").await;
    seed_permission(&pool, company_a, editor, "settings:finance:view").await;
    seed_permission(&pool, company_a, editor, "settings:finance:edit").await;
    seed_permission(&pool, company_b, foreign_admin, "settings:finance:view").await;

    let viewer_cookie = access_cookie(&pool, company_a, viewer).await;
    let editor_cookie = access_cookie(&pool, company_a, editor).await;
    let foreign_cookie = access_cookie(&pool, company_b, foreign_admin).await;
    let app = create_app(pool.clone(), Config::default());

    let (status, _) = send(app.clone(), "GET", "/api/v1/company/settings/domains/finance", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "missing cookie must be rejected");

    let (status, _) = send(app.clone(), "GET", "/api/v1/company/settings/domains/finance", Some(&viewer_cookie), None).await;
    assert_eq!(status, StatusCode::OK, "viewer with domain view grant can read");
    assert!(status.is_success());

    let (status, _) = send(
        app.clone(), "PUT", "/api/v1/company/settings/domains/finance", Some(&viewer_cookie),
        Some(json!({"expected_version": 0, "settings": {"baseCurrency": "AFN"}})),
    ).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "view-only user cannot write");

    let (status, created) = send(
        app.clone(), "PUT", "/api/v1/company/settings/domains/finance", Some(&editor_cookie),
        Some(json!({"expected_version": 0, "settings": {"baseCurrency": "AFN", "fiscalYearStartMonth": 1}})),
    ).await;
    assert_eq!(status, StatusCode::OK, "editor can create settings domain");
    assert_eq!(created["version"], 1);
    assert_eq!(created["settings"]["baseCurrency"], "AFN");

    let (status, read_back) = send(
        app.clone(), "GET", "/api/v1/company/settings/domains/finance", Some(&editor_cookie), None,
    ).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read_back["version"], 1, "HTTP GET must return the persisted version");

    let (status, _) = send(
        app.clone(), "PUT", "/api/v1/company/settings/domains/finance", Some(&editor_cookie),
        Some(json!({"expected_version": 0, "settings": {"baseCurrency": "USD"}})),
    ).await;
    assert_eq!(status, StatusCode::CONFLICT, "stale expected version must be rejected");

    let (status, _) = send(
        app.clone(), "PUT", "/api/v1/company/settings/domains/finance", Some(&editor_cookie),
        Some(json!({"expected_version": 1, "settings": {"apiToken": "must-not-be-stored"}})),
    ).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "unknown or secret-like settings keys must be rejected");

    let (status, foreign) = send(
        app.clone(), "GET", "/api/v1/company/settings/domains/finance", Some(&foreign_cookie), None,
    ).await;
    assert_eq!(status, StatusCode::OK, "a valid user in another tenant can read only their own settings row");
    assert_eq!(foreign, Value::Null, "tenant B must not see tenant A settings");

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.audit_event WHERE company_id = $1 AND actor_id = $2 AND action = 'COMPANY_SETTING_DOMAIN_UPDATED'",
    )
    .bind(company_a).bind(editor).fetch_one(&pool).await.expect("count HTTP settings audit events");
    assert_eq!(audit_count, 1, "only the successful HTTP write should create an audit event");

    let (status, _) = send(
        app.clone(), "GET", "/api/v1/company/settings/domains/not-a-domain", Some(&editor_cookie), None,
    ).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "unsupported domain must not resolve");

    // Explicit cleanup keeps this integration test safe to repeat on the disposable DB.
    sqlx::query("DELETE FROM core.audit_event WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup audit");
    sqlx::query("DELETE FROM core.company_setting_domain WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup domain settings");
    sqlx::query("DELETE FROM core.session WHERE user_id = ANY($1)")
        .bind(vec![viewer, editor, foreign_admin]).execute(&pool).await.expect("cleanup sessions");
    sqlx::query("DELETE FROM core.user_role WHERE user_id = ANY($1)")
        .bind(vec![viewer, editor, foreign_admin]).execute(&pool).await.expect("cleanup user roles");
    sqlx::query("DELETE FROM core.role_permission WHERE role_id IN (SELECT id FROM core.role WHERE company_id = ANY($1))")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup role permissions");
    sqlx::query("DELETE FROM core.role WHERE company_id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup roles");
    sqlx::query("DELETE FROM core.app_user WHERE id = ANY($1)")
        .bind(vec![viewer, editor, foreign_admin]).execute(&pool).await.expect("cleanup users");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(vec![company_a, company_b]).execute(&pool).await.expect("cleanup companies");
    pool.close().await;
}


#[tokio::test]
async fn legacy_app_settings_import_http_route_supports_preview_review_apply_and_replay() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id = seed_company(&pool, &format!("{suffix}-IMPORT")).await;
    let user_id = seed_user(&pool, company_id, &format!("{suffix}-importer")).await;
    seed_permission(&pool, company_id, user_id, "company:edit").await;
    seed_permission(&pool, company_id, user_id, "settings:edit").await;
    let cookie = access_cookie(&pool, company_id, user_id).await;
    let app = create_app(pool.clone(), Config::default());

    let source = json!({
        "companyName": "Sanitized Example Construction",
        "companyLogo": "/uploads/sanitized-logo.png",
        "address": "Sanitized Address, Afghanistan",
        "phone": "+93-700-000-000",
        "email": "fixture@example.invalid",
        "website": "https://example.invalid",
        "taxId": "AF-SANITIZED-HTTP-01",
        "allowSignup": false,
        "updatedAt": "2026-12-01T00:00:00Z",
        "lastSyncTimestamp": null
    });
    let preview_body = json!({
        "sourceKey": "prisma-appsettings:http-fixture",
        "mode": "dry_run",
        "expectedCompanyVersion": 1,
        "expectedSettingsUpdatedAt": null,
        "confirmOverwrite": false,
        "source": source
    });

    let (status, preview) = send(
        app.clone(), "POST", "/api/v1/company/settings/import", Some(&cookie), Some(preview_body.clone()),
    ).await;
    assert_eq!(status, StatusCode::OK, "authorized importer can preview through HTTP");
    assert_eq!(preview["status"], "dry_run");
    assert!(preview["conflicts"].as_array().is_some_and(|items| items.iter().any(|v| v == "company.name")));

    let blocked_apply = json!({
        "sourceKey": "prisma-appsettings:http-fixture",
        "mode": "apply",
        "expectedCompanyVersion": 1,
        "expectedSettingsUpdatedAt": null,
        "confirmOverwrite": false,
        "source": preview_body["source"].clone()
    });
    let (status, _) = send(
        app.clone(), "POST", "/api/v1/company/settings/import", Some(&cookie), Some(blocked_apply),
    ).await;
    assert_eq!(status, StatusCode::CONFLICT, "conflicting values require explicit overwrite confirmation");

    let apply_body = json!({
        "sourceKey": "prisma-appsettings:http-fixture",
        "mode": "apply",
        "expectedCompanyVersion": 1,
        "expectedSettingsUpdatedAt": null,
        "confirmOverwrite": true,
        "source": preview_body["source"].clone()
    });
    let (status, applied) = send(
        app.clone(), "POST", "/api/v1/company/settings/import", Some(&cookie), Some(apply_body.clone()),
    ).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(applied["status"], "applied");
    assert_eq!(applied["company_version"], 2);

    let imported_name: String = sqlx::query_scalar("SELECT name FROM core.company WHERE id = $1")
        .bind(company_id).fetch_one(&pool).await.expect("verify imported company name");
    let imported_tax_id: Option<String> = sqlx::query_scalar("SELECT tax_id FROM core.company WHERE id = $1")
        .bind(company_id).fetch_one(&pool).await.expect("verify imported tax ID");
    let imported_settings: Value = sqlx::query_scalar("SELECT settings FROM core.company_setting WHERE company_id = $1")
        .bind(company_id).fetch_one(&pool).await.expect("verify imported settings");
    assert_eq!(imported_name, "Sanitized Example Construction");
    assert_eq!(imported_tax_id.as_deref(), Some("AF-SANITIZED-HTTP-01"));
    assert_eq!(imported_settings["address"], "Sanitized Address, Afghanistan");
    assert_eq!(imported_settings["legacyCompatibility"]["allowSignup"], false);
    assert!(imported_settings.get("allowSignup").is_none());

    let (status, replay) = send(
        app.clone(), "POST", "/api/v1/company/settings/import", Some(&cookie), Some(apply_body),
    ).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(replay["status"], "already_applied", "exact source replay must be idempotent");

    let receipt_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.legacy_import_receipt WHERE company_id = $1 AND source_key = 'prisma-appsettings:http-fixture'",
    ).bind(company_id).fetch_one(&pool).await.expect("count import receipt");
    let audit_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.audit_event WHERE company_id = $1 AND action = 'LEGACY_APP_SETTINGS_IMPORTED'",
    ).bind(company_id).fetch_one(&pool).await.expect("count import audit");
    assert_eq!(receipt_count, 1);
    assert_eq!(audit_count, 1);

    sqlx::query("DELETE FROM core.audit_event WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup import audit");
    sqlx::query("DELETE FROM core.legacy_import_receipt WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup import receipt");
    sqlx::query("DELETE FROM core.company_setting WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup imported settings");
    sqlx::query("DELETE FROM core.session WHERE user_id = $1")
        .bind(user_id).execute(&pool).await.expect("cleanup import session");
    sqlx::query("DELETE FROM core.user_role WHERE user_id = $1")
        .bind(user_id).execute(&pool).await.expect("cleanup import user role");
    sqlx::query("DELETE FROM core.role_permission WHERE role_id IN (SELECT id FROM core.role WHERE company_id = $1)")
        .bind(company_id).execute(&pool).await.expect("cleanup import role permissions");
    sqlx::query("DELETE FROM core.role WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup import roles");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id).execute(&pool).await.expect("cleanup import user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup import company");
    pool.close().await;
}
