//! PostgreSQL regression tests for the independent access and refresh lifetimes.

use chrono::{Duration, Utc};
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;
use yl_core::session;

fn test_database_url() -> Option<String> {
    std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| std::env::var("DATABASE_URL").ok().filter(|value| !value.trim().is_empty()))
}

#[tokio::test]
async fn expired_access_session_is_rejected_while_refresh_session_remains_unexpired() {
    let Some(database_url) = test_database_url() else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|value| value == "1").unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but no test database URL is configured");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return;
    };

    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&database_url)
        .await
        .expect("connect to isolated PostgreSQL test database");

    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("AUTH-{suffix}"))
    .bind(format!("Auth expiry test {suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert isolated company");

    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user (company_id, email, password_hash, full_name, is_super_admin)
        VALUES ($1, $2, 'test-hash', 'Auth Expiry Test', true)
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("auth-expiry-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .expect("insert isolated user");

    let access_token_bytes = session::generate_session_token();
    let refresh_token_bytes = session::generate_session_token();
    let access_token = hex::encode(access_token_bytes);
    let access_token_hash = blake3::hash(&access_token_bytes).as_bytes().to_vec();
    let token_hash = blake3::hash(&refresh_token_bytes).as_bytes().to_vec();
    let now = Utc::now();
    let session_id = Uuid::now_v7();

    sqlx::query(
        r#"
        INSERT INTO core.session
            (id, user_id, company_id, token_hash, access_token_hash, family_id, created_at, access_expires_at, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        "#,
    )
    .bind(session_id)
    .bind(user_id)
    .bind(company_id)
    .bind(token_hash)
    .bind(access_token_hash)
    .bind(Uuid::now_v7())
    .bind(now - Duration::minutes(20))
    .bind(now - Duration::minutes(5))
    .bind(now + Duration::days(7))
    .execute(&pool)
    .await
    .expect("insert expired-access, live-refresh session");

    let validation = session::validate_session(&pool, &access_token)
        .await
        .expect("validate access token");
    assert!(
        validation.is_none(),
        "server-side access expiry must reject the session even while refresh expiry is in the future"
    );

    let refresh_is_still_valid: bool = sqlx::query_scalar(
        "SELECT expires_at > now() AND revoked_at IS NULL FROM core.session WHERE id = $1",
    )
    .bind(session_id)
    .fetch_one(&pool)
    .await
    .expect("check refresh session remains live");
    assert!(
        refresh_is_still_valid,
        "access expiry must not prematurely expire the refresh session"
    );

    sqlx::query("DELETE FROM core.session WHERE id = $1")
        .bind(session_id)
        .execute(&pool)
        .await
        .expect("remove test session");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id)
        .execute(&pool)
        .await
        .expect("remove test user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("remove test company");

    pool.close().await;
}
