//! Authentication handlers: login, logout, me.
//!
//! Cookies are HttpOnly + Secure + SameSite=Lax. Tokens are never exposed to
//! JavaScript.

use axum::{
    extract::{State, Json, Extension},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use axum::body::Body;
use blake3;
use chrono::{Duration as ChronoDuration, Utc};
use hex;
use http::HeaderValue;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use sqlx;
use tracing::{debug, warn};
use uuid::Uuid;

use crate::app::AppState;
use yl_core::errors::{AppError, AppResult};
use yl_core::session;

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Serialize)]
pub struct LoginResponse {
    pub user_id: String,
    pub email: String,
    pub company_id: String,
}

#[derive(Debug, Serialize)]
pub struct MeResponse {
    pub user_id: String,
    pub email: String,
    pub company_id: String,
    pub is_super_admin: bool,
    pub permissions: Vec<String>,
    pub projects_all: bool,
    pub project_ids: Vec<String>,
}

/// Build a JSON response carrying multiple `Set-Cookie` headers.
///
/// axum collapses duplicate header names in its response tuples, so every
/// cookie is emitted via `headers_mut().append()` to guarantee each cookie
/// lands as its own `Set-Cookie` line.
fn cookie_json_response(
    status: StatusCode,
    cookies: &[String],
    json: &impl serde::Serialize,
) -> AppResult<Response> {
    let body = Body::from(
        serde_json::to_string(json).map_err(|e| AppError::Internal(e.into()))?,
    );
    let mut response = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body)
        .map_err(|e| AppError::Internal(e.into()))?;
    for cookie in cookies {
        response
            .headers_mut()
            .append(header::SET_COOKIE, HeaderValue::from_str(cookie).expect("cookie value"));
    }
    Ok(response)
}

/// POST /api/v1/auth/login
pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> Result<impl IntoResponse, AppError> {
    let user = sqlx::query(
        r#"
        SELECT u.id, u.company_id, u.email, u.password_hash, u.status
        FROM core.app_user u
        WHERE u.email = $1
        "#,
    )
    .bind(&payload.email)
    .fetch_optional(&state.pool)
    .await?
    .ok_or(AppError::Unauthorized)?;

    let user_id: uuid::Uuid = user.try_get("id")?;
    let company_id: uuid::Uuid = user.try_get("company_id")?;
    let email: String = user.try_get("email")?;
    let status: String = user.try_get("status").unwrap_or_default();
    if status != "ACTIVE" {
        warn!(user_id = %user_id, "login: user not active");
        return Err(AppError::Unauthorized);
    }

    let password_hash: String = user.try_get("password_hash").unwrap_or_default();
    let valid = session::verify_password(&payload.password, &password_hash)?;

    if !valid {
        warn!(user_id = %user_id, "login: invalid password");
        return Err(AppError::Unauthorized);
    }

    sqlx::query("UPDATE core.app_user SET last_login_at = now() WHERE id = $1")
        .bind(user_id)
        .execute(&state.pool)
        .await?;

    let ip = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok());
    let user_agent = headers
        .get("user-agent")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let (_session_id, access_token, refresh_token) = session::create_session(
        &state.pool,
        user_id,
        company_id,
        ChronoDuration::from_std(state.config.session_ttl)
            .map_err(|e| AppError::Internal(e.into()))?,
        ChronoDuration::from_std(state.config.refresh_token_ttl)
            .map_err(|e| AppError::Internal(e.into()))?,
        None,
        ip,
        user_agent,
    )
    .await?;

    debug!(user_id = %user_id, company_id = %company_id, "login success");

    let secure = if state.config.cookie_secure { "Secure; " } else { "" };
    let access_cookie = format!(
        "{}={}; HttpOnly; {}SameSite=Lax; Path=/; Max-Age={}",
        state.config.session_cookie_name,
        access_token,
        secure,
        state.config.session_ttl.as_secs()
    );
    let refresh_cookie = format!(
        "yl_rt={}; HttpOnly; {}SameSite=Lax; Path=/api/bff; Max-Age={}",
        refresh_token,
        secure,
        state.config.refresh_token_ttl.as_secs()
    );

    cookie_json_response(
        StatusCode::OK,
        &[access_cookie, refresh_cookie],
        &LoginResponse {
            user_id: user_id.to_string(),
            email,
            company_id: company_id.to_string(),
        },
    )
}

/// POST /api/v1/auth/logout
pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
    auth_user: Option<Extension<crate::middleware::AuthUser>>,
) -> impl IntoResponse {
    // Revoke by the refresh credential as well as the access-session
    // extension. This still logs out correctly after the access lifetime has
    // elapsed, when middleware intentionally no longer authenticates it.
    let refresh_token = extract_refresh_token(&headers);
    if let Some(Extension(user)) = auth_user {
        let _ = session::revoke_session(&state.pool, user.session_id).await;
    }
    if let Some(token) = refresh_token {
        if let Ok(token_bytes) = hex::decode(token) {
            let token_hash = blake3::hash(&token_bytes).as_bytes().to_vec();
            let _ = sqlx::query(
                "UPDATE core.session SET revoked_at = $1 WHERE token_hash = $2 AND revoked_at IS NULL",
            )
            .bind(Utc::now())
            .bind(token_hash)
            .execute(&state.pool)
            .await;
        }
    }

    let clear_access = format!(
        "{}={}; HttpOnly; {}SameSite=Lax; Path=/; Max-Age=0",
        state.config.session_cookie_name,
        "",
        if state.config.cookie_secure { "Secure; " } else { "" }
    );
    let clear_refresh = format!(
        "yl_rt=; HttpOnly; {}SameSite=Lax; Path=/api/bff; Max-Age=0",
        if state.config.cookie_secure { "Secure; " } else { "" }
    );

    cookie_json_response(
        StatusCode::NO_CONTENT,
        &[clear_access, clear_refresh],
        &(),
    )
}

/// GET /api/v1/auth/me
pub async fn me(user: crate::auth_ext::CurrentUser) -> axum::Json<MeResponse> {
    let auth_user = user.0;
    axum::Json(MeResponse {
        user_id: auth_user.user_id.to_string(),
        email: auth_user.email,
        company_id: auth_user.company_id.to_string(),
        is_super_admin: auth_user.is_super_admin,
        permissions: auth_user.permissions.0.clone(),
        projects_all: auth_user.project_scope.all,
        project_ids: auth_user.project_scope.ids.iter().map(|id| id.to_string()).collect(),
    })
}

/// POST /api/v1/auth/refresh — rotate the refresh token and issue a new
/// access + refresh cookie pair. The presented refresh token (`yl_rt`) must
/// belong to a non-revoked, non-expired session. On success the old session is
/// revoked and a new session is created in the same refresh family (rotation).
/// Reuse of an already-revoked refresh token revokes the entire family.
pub async fn refresh(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    let refresh_token = extract_refresh_token(&headers).ok_or(AppError::Unauthorized)?;

    let token_bytes = hex::decode(&refresh_token).map_err(|_| AppError::Unauthorized)?;
    let token_hash = blake3::hash(&token_bytes).as_bytes().to_vec();

    // Serialize refresh attempts for this token. A concurrent request waits
    // here and then observes the revoked row, triggering family-wide reuse
    // revocation instead of creating a second active child token.
    let mut tx = state.pool.begin().await?;
    // Discover the immutable family identifier, then serialize all rotations
    // and reuse handling within that family before locking the session row.
    let family_id: Uuid = sqlx::query_scalar(
        "SELECT family_id FROM core.session WHERE token_hash = $1",
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::Unauthorized)?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(family_id.to_string())
        .execute(&mut *tx)
        .await?;

    let row = sqlx::query(
        r#"
        SELECT s.id, s.user_id, s.company_id, s.family_id, s.expires_at, s.revoked_at,
               u.status
        FROM core.session s
        JOIN core.app_user u ON u.id = s.user_id
        WHERE s.token_hash = $1
        FOR UPDATE OF s
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::Unauthorized)?;

    let row_family_id: Uuid = row.try_get("family_id")?;
    if row_family_id != family_id {
        return Err(AppError::Unauthorized);
    }
    let revoked_at: Option<chrono::DateTime<Utc>> = row.try_get("revoked_at")?;
    if revoked_at.is_some() {
        // The row lock makes reuse detection and family revocation atomic
        // with respect to other refresh attempts for this token.
        sqlx::query(
            "UPDATE core.session SET revoked_at = $1 WHERE family_id = $2 AND revoked_at IS NULL",
        )
        .bind(Utc::now())
        .bind(family_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        warn!(family_id = %family_id, "refresh: token reuse detected, family revoked");
        return Err(AppError::Unauthorized);
    }

    let expires_at: chrono::DateTime<Utc> = row.try_get("expires_at")?;
    if expires_at <= Utc::now() {
        return Err(AppError::Unauthorized);
    }
    let status: String = row.try_get("status").unwrap_or_default();
    if status != "ACTIVE" {
        return Err(AppError::Unauthorized);
    }

    let user_id: Uuid = row.try_get("user_id")?;
    let company_id: Uuid = row.try_get("company_id")?;
    let old_session_id: Uuid = row.try_get("id")?;

    let revoked = sqlx::query(
        "UPDATE core.session SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL",
    )
    .bind(Utc::now())
    .bind(old_session_id)
    .execute(&mut *tx)
    .await?;
    if revoked.rows_affected() != 1 {
        return Err(AppError::Unauthorized);
    }

    // Create the replacement session in the same transaction as revocation.
    let access_token_bytes = session::generate_session_token();
    let refresh_token_bytes = session::generate_session_token();
    let new_access_token = hex::encode(access_token_bytes);
    let new_refresh_token = hex::encode(refresh_token_bytes);
    let new_access_token_hash = blake3::hash(&access_token_bytes).as_bytes().to_vec();
    let new_token_hash = blake3::hash(&refresh_token_bytes).as_bytes().to_vec();
    let new_session_id = Uuid::now_v7();
    let access_ttl = ChronoDuration::from_std(state.config.session_ttl)
        .map_err(|e| AppError::Internal(e.into()))?;
    let refresh_ttl = ChronoDuration::from_std(state.config.refresh_token_ttl)
        .map_err(|e| AppError::Internal(e.into()))?;
    let now = Utc::now();
    sqlx::query(
        r#"
        INSERT INTO core.session
            (id, user_id, company_id, token_hash, access_token_hash, family_id, created_at, access_expires_at, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        "#,
    )
    .bind(new_session_id)
    .bind(user_id)
    .bind(company_id)
    .bind(new_token_hash)
    .bind(new_access_token_hash)
    .bind(family_id)
    .bind(now)
    .bind(now + access_ttl)
    .bind(now + refresh_ttl)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let secure = if state.config.cookie_secure { "Secure; " } else { "" };
    let access_cookie = format!(
        "{}={}; HttpOnly; {}SameSite=Lax; Path=/; Max-Age={}",
        state.config.session_cookie_name,
        new_access_token,
        secure,
        state.config.session_ttl.as_secs()
    );
    let refresh_cookie = format!(
        "yl_rt={}; HttpOnly; {}SameSite=Lax; Path=/api/bff; Max-Age={}",
        new_refresh_token,
        secure,
        state.config.refresh_token_ttl.as_secs()
    );

    debug!(user_id = %user_id, "refresh: token rotated");

    cookie_json_response(
        StatusCode::OK,
        &[access_cookie, refresh_cookie],
        &RefreshResponse {
            user_id: user_id.to_string(),
            company_id: company_id.to_string(),
        },
    )
}

#[derive(Debug, Serialize)]
pub struct RefreshResponse {
    pub user_id: String,
    pub company_id: String,
}

/// Extract the `yl_rt` refresh token from the `Cookie` header.
fn extract_refresh_token(headers: &HeaderMap) -> Option<String> {
    let cookie = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in cookie.split(';') {
        let part = part.trim();
        if let Some(rest) = part.strip_prefix("yl_rt=") {
            return Some(rest.to_string());
        }
    }
    None
}
