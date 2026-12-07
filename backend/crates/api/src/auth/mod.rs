//! Authentication handlers: login, logout, me.
//!
//! Cookies are HttpOnly + Secure + SameSite=Lax. Tokens are never exposed to
//! JavaScript.

pub mod permissions;
pub mod users;

use axum::{
    extract::{Path, State, Json, Extension},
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

use crate::app::AppState;
use yl_core::errors::{AppError, AppResult};
use yl_core::session;

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub company_code: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct LoginResponse {
    pub user_id: String,
    pub email: String,
    pub company_id: String,
    pub legacy_user_id: Option<String>,
    pub is_super_admin: bool,
    pub role_code: Option<String>,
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
    pub legacy_user_id: Option<String>,
    pub role_code: Option<String>,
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

#[derive(Debug, Deserialize)]
pub struct CreateLegacyIdentityMapping {
    pub legacy_user_id: String,
    pub rust_user_id: uuid::Uuid,
    pub legacy_role: String,
    #[serde(default)]
    pub permission_overrides: Vec<LegacyPermissionOverride>,
}

#[derive(Debug, Deserialize)]
pub struct LegacyPermissionOverride {
    pub permission_code: String,
    pub granted: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LegacyIdentityMapping {
    pub legacy_user_id: String,
    pub rust_user_id: uuid::Uuid,
    pub company_id: uuid::Uuid,
    pub mapped_by: uuid::Uuid,
    pub created_at: chrono::DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateCompanyUser {
    pub email: String,
    pub full_name: String,
    pub password: String,
    pub role_code: String,
    #[serde(default)]
    pub project_ids: Vec<uuid::Uuid>,
    #[serde(default)]
    pub project_role: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CreatedCompanyUser {
    pub id: uuid::Uuid,
    pub company_id: uuid::Uuid,
    pub email: String,
    pub full_name: String,
    pub role_code: String,
    pub created_at: chrono::DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CompanyUserSummary {
    pub id: uuid::Uuid,
    pub email: String,
    pub full_name: String,
    pub status: String,
    pub is_super_admin: bool,
    pub role_code: Option<String>,
    pub legacy_user_id: Option<String>,
    pub created_at: chrono::DateTime<Utc>,
}

pub async fn list_company_users(
    State(state): State<AppState>,
    actor: crate::auth_ext::CurrentUser,
) -> AppResult<Json<Vec<CompanyUserSummary>>> {
    crate::auth_ext::require(&actor.0, "users:view")?;

    let users = sqlx::query_as::<_, CompanyUserSummary>(
        r#"
        SELECT u.id, u.email::text AS email, u.full_name, u.status, u.is_super_admin,
               role.code AS role_code, lim.legacy_user_id, u.created_at
          FROM core.app_user u
          LEFT JOIN LATERAL (
              SELECT r.code
                FROM core.user_role ur
                JOIN core.role r ON r.id = ur.role_id AND r.company_id = u.company_id
               WHERE ur.user_id = u.id
               ORDER BY r.code
               LIMIT 1
          ) role ON true
          LEFT JOIN core.legacy_identity_map lim
            ON lim.rust_user_id = u.id AND lim.company_id = u.company_id
         WHERE u.company_id = $1
         ORDER BY u.created_at DESC
        "#,
    )
    .bind(actor.0.company_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(users))
}

#[derive(Debug, Deserialize)]
pub struct ClearLegacyPermissionOverride {
    pub permission_code: String,
}

/// Set a canonical GRANT/DENY override for an already mapped legacy principal.
/// The caller must hold users:managePermissions in the canonical Rust store.
pub async fn set_legacy_user_permission(
    State(state): State<AppState>,
    actor: crate::auth_ext::CurrentUser,
    Path(legacy_user_id): Path<String>,
    Json(payload): Json<LegacyPermissionOverride>,
) -> AppResult<StatusCode> {
    crate::auth_ext::require(&actor.0, "users:managePermissions")?;
    let permission_code = payload.permission_code.trim();
    if permission_code.is_empty() || permission_code.len() > 128 {
        return Err(AppError::Validation("permission_code must contain 1 to 128 characters".to_string()));
    }

    let mut tx = state.pool.begin().await?;
    let target_user_id: Option<uuid::Uuid> = sqlx::query_scalar(
        "SELECT rust_user_id FROM core.legacy_identity_map WHERE legacy_user_id = $1 AND company_id = $2",
    )
    .bind(&legacy_user_id)
    .bind(actor.0.company_id)
    .fetch_optional(&mut *tx)
    .await?;
    let target_user_id = target_user_id
        .ok_or_else(|| AppError::NotFound("mapped legacy user".to_string()))?;

    let permission_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM core.permission WHERE code = $1)",
    )
    .bind(permission_code)
    .fetch_one(&mut *tx)
    .await?;
    if !permission_exists {
        return Err(AppError::Validation("permission_code is not in the canonical catalogue".to_string()));
    }

    sqlx::query(
        r#"
        INSERT INTO core.user_permission_override (user_id, permission_code, effect)
        VALUES ($1, $2, CASE WHEN $3 THEN 'GRANT' ELSE 'DENY' END)
        ON CONFLICT (user_id, permission_code)
        DO UPDATE SET effect = EXCLUDED.effect
        "#,
    )
    .bind(target_user_id)
    .bind(permission_code)
    .bind(payload.granted)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, after)
        VALUES ($1, $2, 'PERMISSION_OVERRIDE_SET', 'USER_PERMISSION_OVERRIDE', $3,
                jsonb_build_object('permission_code', $4, 'effect', CASE WHEN $5 THEN 'GRANT' ELSE 'DENY' END))
        "#,
    )
    .bind(actor.0.company_id)
    .bind(actor.0.user_id)
    .bind(target_user_id)
    .bind(permission_code)
    .bind(payload.granted)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Remove a direct override so the user inherits the canonical role default.
pub async fn clear_legacy_user_permission(
    State(state): State<AppState>,
    actor: crate::auth_ext::CurrentUser,
    Path(legacy_user_id): Path<String>,
    Json(payload): Json<ClearLegacyPermissionOverride>,
) -> AppResult<StatusCode> {
    crate::auth_ext::require(&actor.0, "users:managePermissions")?;
    let permission_code = payload.permission_code.trim();
    if permission_code.is_empty() || permission_code.len() > 128 {
        return Err(AppError::Validation("permission_code must contain 1 to 128 characters".to_string()));
    }

    let mut tx = state.pool.begin().await?;
    let target_user_id: Option<uuid::Uuid> = sqlx::query_scalar(
        "SELECT rust_user_id FROM core.legacy_identity_map WHERE legacy_user_id = $1 AND company_id = $2",
    )
    .bind(&legacy_user_id)
    .bind(actor.0.company_id)
    .fetch_optional(&mut *tx)
    .await?;
    let target_user_id = target_user_id
        .ok_or_else(|| AppError::NotFound("mapped legacy user".to_string()))?;

    sqlx::query(
        "DELETE FROM core.user_permission_override WHERE user_id = $1 AND permission_code = $2",
    )
    .bind(target_user_id)
    .bind(permission_code)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, after)
        VALUES ($1, $2, 'PERMISSION_OVERRIDE_CLEARED', 'USER_PERMISSION_OVERRIDE', $3,
                jsonb_build_object('permission_code', $4, 'effect', 'INHERIT'))
        "#,
    )
    .bind(actor.0.company_id)
    .bind(actor.0.user_id)
    .bind(target_user_id)
    .bind(permission_code)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Create a tenant user through the canonical Rust identity store.
/// Provisioning is restricted to company super administrators; ADMIN and
/// super-admin grants cannot be assigned through this endpoint.
pub async fn create_company_user(
    State(state): State<AppState>,
    actor: crate::auth_ext::CurrentUser,
    Json(payload): Json<CreateCompanyUser>,
) -> AppResult<(StatusCode, Json<CreatedCompanyUser>)> {
    if !actor.0.is_super_admin {
        crate::auth_ext::require(&actor.0, "users:create")?;
    }

    let email = payload.email.trim().to_lowercase();
    let full_name = payload.full_name.trim();
    let role_code = payload.role_code.trim().to_uppercase();
    if email.is_empty()
        || email.len() > 320
        || !email.contains('@')
        || email.chars().any(char::is_whitespace)
    {
        return Err(AppError::Validation("a valid email address is required".to_string()));
    }
    if full_name.chars().count() < 2 || full_name.chars().count() > 128 {
        return Err(AppError::Validation("full_name must contain 2 to 128 characters".to_string()));
    }
    if payload.password.chars().count() < 12 || payload.password.len() > 1024 {
        return Err(AppError::Validation("password must contain at least 12 characters".to_string()));
    }
    if role_code.is_empty() || role_code == "ADMIN" {
        return Err(AppError::Validation("a non-admin company role is required".to_string()));
    }

    if payload.project_ids.len() > 100 {
        return Err(AppError::Validation("no more than 100 project memberships may be assigned at once".to_string()));
    }
    let mut unique_projects = std::collections::HashSet::new();
    if payload.project_ids.iter().any(|id| !unique_projects.insert(*id)) {
        return Err(AppError::Validation("project_ids must not contain duplicates".to_string()));
    }
    let project_role = payload.project_role.as_deref().unwrap_or("VIEWER");
    if !matches!(project_role, "MANAGER" | "ENGINEER" | "FINANCE" | "VIEWER") {
        return Err(AppError::Validation("project_role must be MANAGER, ENGINEER, FINANCE, or VIEWER".to_string()));
    }

    let password_hash = session::hash_password(&payload.password)?;
    let mut tx = state.pool.begin().await?;

    if !payload.project_ids.is_empty() {
        let matching_projects: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM projects.project WHERE company_id = $1 AND id = ANY($2)",
        )
        .bind(actor.0.company_id)
        .bind(&payload.project_ids)
        .fetch_one(&mut *tx)
        .await?;
        if matching_projects != payload.project_ids.len() as i64 {
            return Err(AppError::Validation("every project_id must belong to this company".to_string()));
        }
    }

    let role_id: Option<uuid::Uuid> = sqlx::query_scalar(
        "SELECT id FROM core.role WHERE company_id = $1 AND code = $2",
    )
    .bind(actor.0.company_id)
    .bind(&role_code)
    .fetch_optional(&mut *tx)
    .await?;
    let role_id = role_id.ok_or_else(|| AppError::Validation(
        "role_code is not configured for this company".to_string(),
    ))?;

    if !actor.0.is_super_admin {
        let assigned_permissions: Vec<String> = sqlx::query_scalar(
            "SELECT permission_code FROM core.role_permission WHERE role_id = $1",
        )
        .bind(role_id)
        .fetch_all(&mut *tx)
        .await?;
        if assigned_permissions.iter().any(|permission| {
            !actor.0.permissions.0.iter().any(|granted| granted == permission)
        }) {
            return Err(AppError::Forbidden);
        }
        if project_role != "VIEWER" {
            return Err(AppError::Forbidden);
        }
        if !actor.0.project_scope.all
            && payload.project_ids.iter().any(|project_id| !actor.0.project_scope.ids.contains(project_id))
        {
            return Err(AppError::Forbidden);
        }
    }

    let created = sqlx::query_as::<_, CreatedCompanyUser>(
        r#"
        INSERT INTO core.app_user
            (company_id, email, password_hash, full_name, status, is_super_admin)
        VALUES ($1, $2, $3, $4, 'ACTIVE', false)
        ON CONFLICT (company_id, email) DO NOTHING
        RETURNING id, company_id, email, full_name, created_at,
                  $5::text AS role_code
        "#,
    )
    .bind(actor.0.company_id)
    .bind(&email)
    .bind(password_hash)
    .bind(full_name)
    .bind(&role_code)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("a user with this email already exists in the company".to_string()))?;

    sqlx::query(
        "INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2)",
    )
    .bind(created.id)
    .bind(role_id)
    .execute(&mut *tx)
    .await?;

    for project_id in &payload.project_ids {
        sqlx::query(
            "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, $3)",
        )
        .bind(project_id)
        .bind(created.id)
        .bind(project_role)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, after)
        VALUES ($1, $2, 'USER_CREATED', 'APP_USER', $3,
                jsonb_build_object('email', $4, 'role_code', $5))
        "#,
    )
    .bind(actor.0.company_id)
    .bind(actor.0.user_id)
    .bind(created.id)
    .bind(&created.email)
    .bind(&role_code)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

/// List explicit legacy identity links for the authenticated company.
/// Only a Rust super administrator may inspect identity mappings.
pub async fn list_legacy_identity_mappings(
    State(state): State<AppState>,
    user: crate::auth_ext::CurrentUser,
) -> AppResult<Json<Vec<LegacyIdentityMapping>>> {
    if !user.0.is_super_admin {
        return Err(AppError::Forbidden);
    }

    let rows = sqlx::query_as::<_, LegacyIdentityMapping>(
        r#"
        SELECT legacy_user_id, rust_user_id, company_id, mapped_by, created_at
          FROM core.legacy_identity_map
         WHERE company_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(user.0.company_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

/// Create an explicit identity link. Email addresses are deliberately not
/// accepted as identifiers; both IDs must already exist in their own stores.
pub async fn create_legacy_identity_mapping(
    State(state): State<AppState>,
    user: crate::auth_ext::CurrentUser,
    Json(payload): Json<CreateLegacyIdentityMapping>,
) -> AppResult<(StatusCode, Json<LegacyIdentityMapping>)> {
    if !user.0.is_super_admin {
        return Err(AppError::Forbidden);
    }

    let legacy_user_id = payload.legacy_user_id.trim();
    if legacy_user_id.is_empty() || legacy_user_id.len() > 128 {
        return Err(AppError::Validation(
            "legacy_user_id must contain 1 to 128 characters".to_string(),
        ));
    }

    let legacy_role = payload.legacy_role.trim().to_uppercase();
    if !matches!(
        legacy_role.as_str(),
        "ADMIN" | "MANAGER" | "USER" | "WATCHER" | "TIMESHEET_USER" | "EXPENSE_USER" | "DATA_ENTRY"
    ) {
        return Err(AppError::Validation("legacy_role is not a supported canonical role".to_string()));
    }

    let mut tx = state.pool.begin().await?;
    let target: Option<bool> = sqlx::query_scalar(
        "SELECT is_super_admin FROM core.app_user WHERE id = $1 AND company_id = $2",
    )
    .bind(payload.rust_user_id)
    .bind(user.0.company_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(target_is_super_admin) = target else {
        return Err(AppError::NotFound("Rust user in this company".to_string()));
    };

    // A legacy principal is linked only when its role exactly matches the
    // canonical Rust role and the super-admin flag has the same semantics.
    let role_matches: bool = sqlx::query_scalar(
        r#"
        SELECT count(*) = 1 AND COALESCE(bool_or(r.code = $3), false)
          FROM core.user_role ur
          JOIN core.role r ON r.id = ur.role_id AND r.company_id = $2
         WHERE ur.user_id = $1
        "#,
    )
    .bind(payload.rust_user_id)
    .bind(user.0.company_id)
    .bind(&legacy_role)
    .fetch_one(&mut *tx)
    .await?;
    if !role_matches || target_is_super_admin != (legacy_role == "ADMIN") {
        return Err(AppError::Validation(
            "legacy and Rust roles must match exactly before linking identities".to_string(),
        ));
    }

    if payload.permission_overrides.len() > 200 {
        return Err(AppError::Validation("no more than 200 permission overrides may be migrated".to_string()));
    }
    let mut seen_permissions = std::collections::HashSet::new();
    for override_item in &payload.permission_overrides {
        let permission_code = override_item.permission_code.trim();
        if permission_code.is_empty() || !seen_permissions.insert(permission_code.to_string()) {
            return Err(AppError::Validation("permission overrides must have unique, non-empty permission codes".to_string()));
        }
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM core.permission WHERE code = $1)",
        )
        .bind(permission_code)
        .fetch_one(&mut *tx)
        .await?;
        if !exists {
            return Err(AppError::Validation(format!(
                "permission code is not present in the canonical Rust catalogue: {permission_code}"
            )));
        }
    }

    let mapping = sqlx::query_as::<_, LegacyIdentityMapping>(
        r#"
        INSERT INTO core.legacy_identity_map
            (legacy_user_id, rust_user_id, company_id, mapped_by)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT DO NOTHING
        RETURNING legacy_user_id, rust_user_id, company_id, mapped_by, created_at
        "#,
    )
    .bind(legacy_user_id)
    .bind(payload.rust_user_id)
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict(
        "legacy user or Rust user is already linked".to_string(),
    ))?;

    for override_item in &payload.permission_overrides {
        sqlx::query(
            r#"
            INSERT INTO core.user_permission_override (user_id, permission_code, effect)
            VALUES ($1, $2, CASE WHEN $3 THEN 'GRANT' ELSE 'DENY' END)
            ON CONFLICT (user_id, permission_code)
            DO UPDATE SET effect = EXCLUDED.effect
            "#,
        )
        .bind(payload.rust_user_id)
        .bind(override_item.permission_code.trim())
        .bind(override_item.granted)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, after)
        VALUES ($1, $2, 'IDENTITY_MAPPED', 'LEGACY_IDENTITY_MAPPING', $3,
                jsonb_build_object('legacy_user_id', $4, 'rust_user_id', $3, 'legacy_role', $5, 'permission_override_count', $6))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(payload.rust_user_id)
    .bind(legacy_user_id)
    .bind(&legacy_role)
    .bind(payload.permission_overrides.len() as i64)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(mapping)))
}

/// POST /api/v1/auth/login
pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> Result<impl IntoResponse, AppError> {
    // Emails are unique within a company, not globally. Refuse ambiguous
    // cross-company matches rather than selecting an arbitrary tenant identity.
    let company_code = payload.company_code.as_deref().map(str::trim).filter(|value| !value.is_empty());
    let mut matching_users = sqlx::query(
        r#"
        SELECT u.id, u.company_id, u.email, u.password_hash, u.status, u.is_super_admin
        FROM core.app_user u
        JOIN core.company c ON c.id = u.company_id
        WHERE u.email = $1
          AND ($2::text IS NULL OR c.code = $2)
        ORDER BY u.company_id
        LIMIT 2
        "#,
    )
    .bind(&payload.email)
    .bind(company_code)
    .fetch_all(&state.pool)
    .await?;

    if matching_users.len() != 1 {
        return Err(AppError::Unauthorized);
    }
    let user = matching_users.remove(0);

    let user_id: uuid::Uuid = user.try_get("id")?;
    let company_id: uuid::Uuid = user.try_get("company_id")?;
    let email: String = user.try_get("email")?;
    let is_super_admin: bool = user.try_get("is_super_admin")?;
    let role_code: Option<String> = sqlx::query_scalar(
        r#"
        SELECT r.code
          FROM core.user_role ur
          JOIN core.role r ON r.id = ur.role_id AND r.company_id = $2
         WHERE ur.user_id = $1
         ORDER BY r.code
         LIMIT 1
        "#,
    )
    .bind(user_id)
    .bind(company_id)
    .fetch_optional(&state.pool)
    .await?;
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

    let legacy_user_id: Option<String> = sqlx::query_scalar(
        "SELECT legacy_user_id FROM core.legacy_identity_map WHERE rust_user_id = $1 AND company_id = $2",
    )
    .bind(user_id)
    .bind(company_id)
    .fetch_optional(&state.pool)
    .await?;

    cookie_json_response(
        StatusCode::OK,
        &[access_cookie, refresh_cookie],
        &LoginResponse {
            user_id: user_id.to_string(),
            email,
            company_id: company_id.to_string(),
            legacy_user_id,
            is_super_admin,
            role_code,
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
pub async fn me(
    State(state): State<AppState>,
    user: crate::auth_ext::CurrentUser,
) -> AppResult<axum::Json<MeResponse>> {
    let auth_user = user.0;
    let legacy_user_id: Option<String> = sqlx::query_scalar(
        "SELECT legacy_user_id FROM core.legacy_identity_map WHERE rust_user_id = $1 AND company_id = $2",
    )
    .bind(auth_user.user_id)
    .bind(auth_user.company_id)
    .fetch_optional(&state.pool)
    .await?;
    let role_code: Option<String> = sqlx::query_scalar(
        r#"
        SELECT r.code
          FROM core.user_role ur
          JOIN core.role r ON r.id = ur.role_id AND r.company_id = $2
         WHERE ur.user_id = $1
         ORDER BY r.code
         LIMIT 1
        "#,
    )
    .bind(auth_user.user_id)
    .bind(auth_user.company_id)
    .fetch_optional(&state.pool)
    .await?;

    Ok(axum::Json(MeResponse {
        user_id: auth_user.user_id.to_string(),
        email: auth_user.email,
        company_id: auth_user.company_id.to_string(),
        is_super_admin: auth_user.is_super_admin,
        permissions: auth_user.permissions.0.clone(),
        projects_all: auth_user.project_scope.all,
        project_ids: auth_user.project_scope.ids.iter().map(|id| id.to_string()).collect(),
        legacy_user_id,
        role_code,
    }))
}

/// POST /api/v1/auth/refresh — rotate the refresh credential and issue
/// a new independent access + refresh cookie pair.
pub async fn refresh(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    let refresh_token = extract_refresh_token(&headers).ok_or(AppError::Unauthorized)?;
    let rotated = session::rotate_refresh_session(
        &state.pool,
        &refresh_token,
        state.config.session_ttl,
        state.config.refresh_token_ttl,
    )
    .await?;

    let secure = if state.config.cookie_secure { "Secure; " } else { "" };
    let access_cookie = format!(
        "{}={}; HttpOnly; {}SameSite=Lax; Path=/; Max-Age={}",
        state.config.session_cookie_name,
        rotated.access_token,
        secure,
        state.config.session_ttl.as_secs()
    );
    let refresh_cookie = format!(
        "yl_rt={}; HttpOnly; {}SameSite=Lax; Path=/api/bff; Max-Age={}",
        rotated.refresh_token,
        secure,
        state.config.refresh_token_ttl.as_secs()
    );

    debug!(user_id = %rotated.user_id, "refresh: token rotated");

    cookie_json_response(
        StatusCode::OK,
        &[access_cookie, refresh_cookie],
        &RefreshResponse {
            user_id: rotated.user_id.to_string(),
            company_id: rotated.company_id.to_string(),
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
