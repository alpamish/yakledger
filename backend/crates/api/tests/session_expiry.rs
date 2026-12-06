//! PostgreSQL regression tests for refresh-token rotation and access expiry.

use chrono::{Duration as ChronoDuration, Utc};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_core::{errors::AppError, session};

fn test_database_url() -> Option<String> {
    std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| std::env::var("DATABASE_URL").ok().filter(|value| !value.trim().is_empty()))
}

async fn test_pool() -> Option<PgPool> {
    let Some(database_url) = test_database_url() else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED")
            .map(|value| value == "1")
            .unwrap_or(false)
        {
            panic!("YL_TEST_DATABASE_REQUIRED is set but no test database URL is configured");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };

    Some(
        PgPoolOptions::new()
            .max_connections(8)
            .connect(&database_url)
            .await
            .expect("connect to isolated PostgreSQL test database"),
    )
}

async fn seed_user(pool: &PgPool) -> (Uuid, Uuid) {
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("AUTH-{suffix}"))
    .bind(format!("Auth rotation test {suffix}"))
    .fetch_one(pool)
    .await
    .expect("insert isolated company");

    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user (company_id, email, password_hash, full_name, is_super_admin)
        VALUES ($1, $2, 'test-hash', 'Auth Rotation Test', true)
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("auth-rotation-{suffix}@test.invalid"))
    .fetch_one(pool)
    .await
    .expect("insert isolated user");

    (company_id, user_id)
}

async fn cleanup_user(pool: &PgPool, company_id: Uuid, user_id: Uuid) {
    sqlx::query("DELETE FROM core.session WHERE user_id = $1")
        .bind(user_id)
        .execute(pool)
        .await
        .expect("remove test sessions");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id)
        .execute(pool)
        .await
        .expect("remove test user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id)
        .execute(pool)
        .await
        .expect("remove test company");
}

async fn create_test_session(
    pool: &PgPool,
    company_id: Uuid,
    user_id: Uuid,
    access_ttl: ChronoDuration,
) -> (Uuid, String, String) {
    session::create_session(
        pool,
        user_id,
        company_id,
        access_ttl,
        ChronoDuration::days(7),
        None,
        None,
        None,
    )
    .await
    .expect("create test session")
}

#[tokio::test]
async fn access_and_refresh_credentials_are_distinct_and_only_access_authenticates() {
    let Some(pool) = test_pool().await else { return };
    let (company_id, user_id) = seed_user(&pool).await;
    let (_session_id, access_token, refresh_token) =
        create_test_session(&pool, company_id, user_id, ChronoDuration::minutes(15)).await;

    assert_ne!(access_token, refresh_token, "access and refresh tokens must be independent");
    assert!(
        session::validate_session(&pool, &access_token)
            .await
            .expect("validate access token")
            .is_some(),
        "unexpired access token must authenticate"
    );
    assert!(
        session::validate_session(&pool, &refresh_token)
            .await
            .expect("try refresh token as access")
            .is_none(),
        "refresh token must never authenticate as an access token"
    );

    cleanup_user(&pool, company_id, user_id).await;
    pool.close().await;
}

#[tokio::test]
async fn expired_access_is_rejected_while_refresh_session_remains_unexpired() {
    let Some(pool) = test_pool().await else { return };
    let (company_id, user_id) = seed_user(&pool).await;
    let (session_id, access_token, _refresh_token) =
        create_test_session(&pool, company_id, user_id, ChronoDuration::minutes(-5)).await;

    assert!(
        session::validate_session(&pool, &access_token)
            .await
            .expect("validate expired access token")
            .is_none(),
        "server-side access expiry must reject an expired access credential"
    );

    let refresh_is_still_valid: bool = sqlx::query_scalar(
        "SELECT expires_at > now() AND revoked_at IS NULL FROM core.session WHERE id = $1",
    )
    .bind(session_id)
    .fetch_one(&pool)
    .await
    .expect("check refresh session remains live");
    assert!(refresh_is_still_valid, "access expiry must not expire refresh lifetime");

    cleanup_user(&pool, company_id, user_id).await;
    pool.close().await;
}

#[tokio::test]
async fn disabled_user_cannot_continue_using_an_unexpired_access_token() {
    let Some(pool) = test_pool().await else { return };
    let (company_id, user_id) = seed_user(&pool).await;
    let (_session_id, access_token, _refresh_token) =
        create_test_session(&pool, company_id, user_id, ChronoDuration::minutes(15)).await;

    sqlx::query("UPDATE core.app_user SET status = 'DISABLED' WHERE id = $1")
        .bind(user_id)
        .execute(&pool)
        .await
        .expect("disable test user");

    assert!(
        session::validate_session(&pool, &access_token)
            .await
            .expect("validate disabled user's access token")
            .is_none(),
        "disabling a user must immediately invalidate active access credentials"
    );

    cleanup_user(&pool, company_id, user_id).await;
    pool.close().await;
}

#[tokio::test]
async fn concurrent_refresh_replay_revokes_the_entire_family() {
    let Some(pool) = test_pool().await else { return };
    let (company_id, user_id) = seed_user(&pool).await;
    let (session_id, _access_token, refresh_token) =
        create_test_session(&pool, company_id, user_id, ChronoDuration::minutes(15)).await;
    let family_id: Uuid = sqlx::query_scalar("SELECT family_id FROM core.session WHERE id = $1")
        .bind(session_id)
        .fetch_one(&pool)
        .await
        .expect("read refresh family");

    let first = session::rotate_refresh_session(
        &pool,
        &refresh_token,
        std::time::Duration::from_secs(900),
        std::time::Duration::from_secs(7 * 24 * 60 * 60),
    );
    let second = session::rotate_refresh_session(
        &pool,
        &refresh_token,
        std::time::Duration::from_secs(900),
        std::time::Duration::from_secs(7 * 24 * 60 * 60),
    );
    let (first, second) = tokio::join!(first, second);

    let rotated = match (first, second) {
        (Ok(rotated), Err(AppError::Unauthorized))
        | (Err(AppError::Unauthorized), Ok(rotated)) => rotated,
        other => panic!("expected exactly one successful rotation and one replay rejection, got {other:?}"),
    };

    let active_sessions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM core.session WHERE family_id = $1 AND revoked_at IS NULL",
    )
    .bind(family_id)
    .fetch_one(&pool)
    .await
    .expect("count active family sessions");
    assert_eq!(active_sessions, 0, "concurrent replay must revoke the replacement session too");
    assert!(
        session::validate_session(&pool, &rotated.access_token)
            .await
            .expect("validate rotated access token")
            .is_none(),
        "access token from a compromised family must be invalidated"
    );

    cleanup_user(&pool, company_id, user_id).await;
    pool.close().await;
}

#[tokio::test]
async fn sequential_refresh_token_reuse_revokes_the_family() {
    let Some(pool) = test_pool().await else { return };
    let (company_id, user_id) = seed_user(&pool).await;
    let (session_id, _access_token, refresh_token) =
        create_test_session(&pool, company_id, user_id, ChronoDuration::minutes(15)).await;
    let family_id: Uuid = sqlx::query_scalar("SELECT family_id FROM core.session WHERE id = $1")
        .bind(session_id)
        .fetch_one(&pool)
        .await
        .expect("read refresh family");

    let rotated = session::rotate_refresh_session(
        &pool,
        &refresh_token,
        std::time::Duration::from_secs(900),
        std::time::Duration::from_secs(7 * 24 * 60 * 60),
    )
    .await
    .expect("first refresh succeeds");
    let replay = session::rotate_refresh_session(
        &pool,
        &refresh_token,
        std::time::Duration::from_secs(900),
        std::time::Duration::from_secs(7 * 24 * 60 * 60),
    )
    .await;
    assert!(matches!(replay, Err(AppError::Unauthorized)), "replayed refresh token must be rejected");

    let active_sessions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM core.session WHERE family_id = $1 AND revoked_at IS NULL",
    )
    .bind(family_id)
    .fetch_one(&pool)
    .await
    .expect("count active family sessions");
    assert_eq!(active_sessions, 0, "reuse must revoke all active sessions in the family");
    assert!(
        session::validate_session(&pool, &rotated.access_token)
            .await
            .expect("validate rotated access token")
            .is_none(),
        "replay must invalidate the access credential issued by the first rotation"
    );

    cleanup_user(&pool, company_id, user_id).await;
    pool.close().await;
}

#[tokio::test]
async fn failed_replacement_insert_rolls_back_old_token_revocation() {
    let Some(pool) = test_pool().await else { return };
    let (company_id, user_id) = seed_user(&pool).await;
    let (session_id, _access_token, refresh_token) =
        create_test_session(&pool, company_id, user_id, ChronoDuration::minutes(15)).await;

    let result = session::rotate_refresh_session(
        &pool,
        &refresh_token,
        std::time::Duration::from_secs(8 * 24 * 60 * 60),
        std::time::Duration::from_secs(7 * 24 * 60 * 60),
    )
    .await;
    assert!(result.is_err(), "access lifetime beyond refresh expiry must fail the replacement insert");

    let old_token_still_active: bool = sqlx::query_scalar(
        "SELECT revoked_at IS NULL AND expires_at > now() FROM core.session WHERE id = $1",
    )
    .bind(session_id)
    .fetch_one(&pool)
    .await
    .expect("check original refresh token after rollback");
    assert!(
        old_token_still_active,
        "failed replacement creation must roll back the old token revocation"
    );

    let session_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM core.session WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("count sessions after failed rotation");
    assert_eq!(session_count, 1, "failed rotation must not leave a replacement row");

    cleanup_user(&pool, company_id, user_id).await;
    pool.close().await;
}
