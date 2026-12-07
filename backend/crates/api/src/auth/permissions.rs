//! Canonical per-user permission override administration for Rust identities.

use axum::{
    extract::{Path, State, Json},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    app::AppState,
    auth_ext::{CurrentUser, require},
};
use yl_core::errors::{AppError, AppResult};

#[derive(Debug, Serialize, FromRow)]
pub struct UserPermissionView {
    pub code: String,
    pub module: String,
    pub label: String,
    pub granted: bool,
    pub role_granted: bool,
    pub override_effect: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SetPermissionOverride {
    pub permission_code: String,
    pub granted: bool,
}

#[derive(Debug, Deserialize)]
pub struct ClearPermissionOverride {
    pub permission_code: String,
}

async fn ensure_manageable_user(
    state: &AppState,
    actor: &CurrentUser,
    target_id: Uuid,
) -> AppResult<bool> {
    require(&actor.0, "users:managePermissions")?;
    let is_super_admin: Option<bool> = sqlx::query_scalar(
        "SELECT is_super_admin FROM core.app_user WHERE id = $1 AND company_id = $2",
    )
    .bind(target_id)
    .bind(actor.0.company_id)
    .fetch_optional(&state.pool)
    .await?;
    is_super_admin.ok_or_else(|| AppError::NotFound("company user".to_string()))
}

pub async fn list_user_permissions(
    State(state): State<AppState>,
    actor: CurrentUser,
    Path(user_id): Path<Uuid>,
) -> AppResult<Json<Vec<UserPermissionView>>> {
    let target_is_super_admin = ensure_manageable_user(&state, &actor, user_id).await?;

    let rows = sqlx::query_as::<_, UserPermissionView>(
        r#"
        SELECT p.code, p.module, p.description AS label,
               CASE
                 WHEN $3::boolean THEN true
                 WHEN uo.effect = 'GRANT' THEN true
                 WHEN uo.effect = 'DENY' THEN false
                 ELSE EXISTS (
                     SELECT 1
                       FROM core.user_role ur
                       JOIN core.role_permission rp ON rp.role_id = ur.role_id
                      WHERE ur.user_id = $1 AND rp.permission_code = p.code
                 )
               END AS granted,
               CASE
                 WHEN $3::boolean THEN true
                 ELSE EXISTS (
                     SELECT 1
                       FROM core.user_role ur
                       JOIN core.role_permission rp ON rp.role_id = ur.role_id
                      WHERE ur.user_id = $1 AND rp.permission_code = p.code
                 )
               END AS role_granted,
               uo.effect AS override_effect
          FROM core.permission p
          LEFT JOIN core.user_permission_override uo
            ON uo.user_id = $1 AND uo.permission_code = p.code
         ORDER BY p.module, p.code
        "#,
    )
    .bind(user_id)
    .bind(actor.0.company_id)
    .bind(target_is_super_admin)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn set_user_permission(
    State(state): State<AppState>,
    actor: CurrentUser,
    Path(user_id): Path<Uuid>,
    Json(payload): Json<SetPermissionOverride>,
) -> AppResult<StatusCode> {
    let target_is_super_admin = ensure_manageable_user(&state, &actor, user_id).await?;
    if target_is_super_admin {
        return Err(AppError::Validation(
            "super-administrator permissions cannot be overridden".to_string(),
        ));
    }

    let permission_code = payload.permission_code.trim();
    if permission_code.is_empty() || permission_code.len() > 128 {
        return Err(AppError::Validation(
            "permission_code must contain 1 to 128 characters".to_string(),
        ));
    }

    if payload.granted && !actor.0.is_super_admin && !actor.0.has_permission(permission_code) {
        return Err(AppError::Forbidden);
    }

    let mut tx = state.pool.begin().await?;
    let permission_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM core.permission WHERE code = $1)",
    )
    .bind(permission_code)
    .fetch_one(&mut *tx)
    .await?;
    if !permission_exists {
        return Err(AppError::Validation(
            "permission_code is not in the canonical catalogue".to_string(),
        ));
    }

    let previous: Option<String> = sqlx::query_scalar(
        "SELECT effect FROM core.user_permission_override WHERE user_id = $1 AND permission_code = $2",
    )
    .bind(user_id)
    .bind(permission_code)
    .fetch_optional(&mut *tx)
    .await?;

    let effect = if payload.granted { "GRANT" } else { "DENY" };
    sqlx::query(
        r#"
        INSERT INTO core.user_permission_override (user_id, permission_code, effect)
        VALUES ($1, $2, $3)
        ON CONFLICT (user_id, permission_code)
        DO UPDATE SET effect = EXCLUDED.effect
        "#,
    )
    .bind(user_id)
    .bind(permission_code)
    .bind(effect)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'USER_PERMISSION_OVERRIDE_SET', 'APP_USER', $3,
                jsonb_build_object('permission_code', $4, 'effect', $5),
                jsonb_build_object('permission_code', $4, 'effect', $6))
        "#,
    )
    .bind(actor.0.company_id)
    .bind(actor.0.user_id)
    .bind(user_id)
    .bind(permission_code)
    .bind(previous)
    .bind(effect)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn clear_user_permission(
    State(state): State<AppState>,
    actor: CurrentUser,
    Path(user_id): Path<Uuid>,
    Json(payload): Json<ClearPermissionOverride>,
) -> AppResult<StatusCode> {
    let target_is_super_admin = ensure_manageable_user(&state, &actor, user_id).await?;
    if target_is_super_admin {
        return Err(AppError::Validation(
            "super-administrator permissions cannot be overridden".to_string(),
        ));
    }

    let permission_code = payload.permission_code.trim();
    if permission_code.is_empty() || permission_code.len() > 128 {
        return Err(AppError::Validation(
            "permission_code must contain 1 to 128 characters".to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;
    let permission_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM core.permission WHERE code = $1)",
    )
    .bind(permission_code)
    .fetch_one(&mut *tx)
    .await?;
    if !permission_exists {
        return Err(AppError::Validation(
            "permission_code is not in the canonical catalogue".to_string(),
        ));
    }

    let previous: Option<String> = sqlx::query_scalar(
        "SELECT effect FROM core.user_permission_override WHERE user_id = $1 AND permission_code = $2",
    )
    .bind(user_id)
    .bind(permission_code)
    .fetch_optional(&mut *tx)
    .await?;

    let role_granted: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
              FROM core.user_role ur
              JOIN core.role_permission rp ON rp.role_id = ur.role_id
             WHERE ur.user_id = $1 AND rp.permission_code = $2
        )
        "#,
    )
    .bind(user_id)
    .bind(permission_code)
    .fetch_one(&mut *tx)
    .await?;

    // Clearing a DENY can restore a role grant. Do not let a delegated
    // permission manager grant a capability they do not personally hold.
    if role_granted && !actor.0.is_super_admin && !actor.0.has_permission(permission_code) {
        return Err(AppError::Forbidden);
    }

    sqlx::query(
        "DELETE FROM core.user_permission_override WHERE user_id = $1 AND permission_code = $2",
    )
    .bind(user_id)
    .bind(permission_code)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'USER_PERMISSION_OVERRIDE_CLEARED', 'APP_USER', $3,
                jsonb_build_object('permission_code', $4, 'effect', $5),
                jsonb_build_object('permission_code', $4, 'effect', 'INHERIT'))
        "#,
    )
    .bind(actor.0.company_id)
    .bind(actor.0.user_id)
    .bind(user_id)
    .bind(permission_code)
    .bind(previous)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
