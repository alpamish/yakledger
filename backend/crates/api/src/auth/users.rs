//! Canonical company-user profile, role, and account-status lifecycle.

use axum::{
    extract::{Path, State, Json},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Row};
use uuid::Uuid;

use crate::{
    app::AppState,
    auth_ext::{CurrentUser, require},
};
use yl_core::errors::{AppError, AppResult};

#[derive(Debug, Deserialize)]
pub struct UpdateCompanyUser {
    pub full_name: Option<String>,
    pub role_code: Option<String>,
    pub status: Option<String>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct UpdatedCompanyUser {
    pub id: Uuid,
    pub email: String,
    pub full_name: String,
    pub status: String,
    pub is_super_admin: bool,
    pub role_code: Option<String>,
    pub legacy_user_id: Option<String>,
}

pub async fn update_company_user(
    State(state): State<AppState>,
    actor: CurrentUser,
    Path(target_id): Path<Uuid>,
    Json(payload): Json<UpdateCompanyUser>,
) -> AppResult<(StatusCode, Json<UpdatedCompanyUser>)> {
    if !actor.0.is_super_admin {
        require(&actor.0, "users:edit")?;
    }

    let full_name = payload.full_name.as_deref().map(str::trim);
    if let Some(name) = full_name {
        if name.chars().count() < 2 || name.chars().count() > 128 {
            return Err(AppError::Validation(
                "full_name must contain 2 to 128 characters".to_string(),
            ));
        }
    }

    let role_code = payload.role_code.as_deref().map(|value| value.trim().to_uppercase());
    if let Some(role) = role_code.as_deref() {
        if role.is_empty() || role == "ADMIN" {
            return Err(AppError::Validation(
                "a non-admin company role is required".to_string(),
            ));
        }
    }

    let status = payload.status.as_deref().map(|value| value.trim().to_uppercase());
    if let Some(status) = status.as_deref() {
        if !matches!(status, "ACTIVE" | "DISABLED") {
            return Err(AppError::Validation(
                "status must be ACTIVE or DISABLED".to_string(),
            ));
        }
        if target_id == actor.0.user_id && status == "DISABLED" {
            return Err(AppError::Validation(
                "you cannot disable your own account".to_string(),
            ));
        }
    }

    if full_name.is_none() && role_code.is_none() && status.is_none() {
        return Err(AppError::Validation(
            "at least one user field must be provided".to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;
    let target = sqlx::query(
        r#"
        SELECT id, email::text AS email, full_name, status, is_super_admin
          FROM core.app_user
         WHERE id = $1 AND company_id = $2
         FOR UPDATE
        "#,
    )
    .bind(target_id)
    .bind(actor.0.company_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound("company user".to_string()))?;

    let target_is_super_admin: bool = target.try_get("is_super_admin")?;
    if target_is_super_admin {
        return Err(AppError::Forbidden);
    }

    let mut new_role_id = None;
    if let Some(role_code) = role_code.as_deref() {
        let role_id: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM core.role WHERE company_id = $1 AND code = $2",
        )
        .bind(actor.0.company_id)
        .bind(role_code)
        .fetch_optional(&mut *tx)
        .await?;
        let role_id = role_id.ok_or_else(|| {
            AppError::Validation("role_code is not configured for this company".to_string())
        })?;

        if !actor.0.is_super_admin {
            let assigned_permissions: Vec<String> = sqlx::query_scalar(
                r#"
                (SELECT permission_code
                   FROM core.role_permission
                  WHERE role_id = $1
                 UNION
                 SELECT permission_code
                   FROM core.user_permission_override
                  WHERE user_id = $2 AND effect = 'GRANT')
                EXCEPT
                SELECT permission_code
                  FROM core.user_permission_override
                 WHERE user_id = $2 AND effect = 'DENY'
                "#,
            )
            .bind(role_id)
            .bind(target_id)
            .fetch_all(&mut *tx)
            .await?;
            if assigned_permissions.iter().any(|permission| {
                !actor.0.permissions.0.iter().any(|granted| granted == permission)
            }) {
                return Err(AppError::Forbidden);
            }
        }
        new_role_id = Some(role_id);
    }

    let before = sqlx::query(
        r#"
        SELECT u.full_name, u.status,
               (SELECT r.code FROM core.user_role ur
                 JOIN core.role r ON r.id = ur.role_id AND r.company_id = u.company_id
                WHERE ur.user_id = u.id ORDER BY r.code LIMIT 1) AS role_code
          FROM core.app_user u
         WHERE u.id = $1
        "#,
    )
    .bind(target_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        UPDATE core.app_user
           SET full_name = COALESCE($1, full_name),
               status = COALESCE($2, status),
               version = version + 1
         WHERE id = $3 AND company_id = $4
        "#,
    )
    .bind(full_name)
    .bind(status.as_deref())
    .bind(target_id)
    .bind(actor.0.company_id)
    .execute(&mut *tx)
    .await?;

    if let Some(role_id) = new_role_id {
        sqlx::query("DELETE FROM core.user_role WHERE user_id = $1")
            .bind(target_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2)")
            .bind(target_id)
            .bind(role_id)
            .execute(&mut *tx)
            .await?;
    }

    if status.as_deref() == Some("DISABLED") {
        sqlx::query(
            "UPDATE core.session SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
        )
        .bind(target_id)
        .execute(&mut *tx)
        .await?;
    }

    let updated = sqlx::query_as::<_, UpdatedCompanyUser>(
        r#"
        SELECT u.id, u.email::text AS email, u.full_name, u.status, u.is_super_admin,
               (SELECT r.code FROM core.user_role ur
                 JOIN core.role r ON r.id = ur.role_id AND r.company_id = u.company_id
                WHERE ur.user_id = u.id ORDER BY r.code LIMIT 1) AS role_code,
               lim.legacy_user_id
          FROM core.app_user u
          LEFT JOIN core.legacy_identity_map lim
            ON lim.rust_user_id = u.id AND lim.company_id = u.company_id
         WHERE u.id = $1 AND u.company_id = $2
        "#,
    )
    .bind(target_id)
    .bind(actor.0.company_id)
    .fetch_one(&mut *tx)
    .await?;

    let before_json = serde_json::json!({
        "full_name": before.try_get::<String, _>("full_name")?,
        "status": before.try_get::<String, _>("status")?,
        "role_code": before.try_get::<Option<String>, _>("role_code")?,
    });
    let after_json = serde_json::json!({
        "full_name": updated.full_name.clone(),
        "status": updated.status.clone(),
        "role_code": updated.role_code.clone(),
    });

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'USER_UPDATED', 'APP_USER', $3, $4, $5)
        "#,
    )
    .bind(actor.0.company_id)
    .bind(actor.0.user_id)
    .bind(target_id)
    .bind(before_json)
    .bind(after_json)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::OK, Json(updated)))
}
