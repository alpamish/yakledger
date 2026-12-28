//! Management API for explicit employee-level attendance roster grants.

use axum::{extract::{Path, State}, Json};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    app::AppState,
    auth_ext::{
        lock_attendance_employee_access, require, require_attendance_employee_access,
        require_attendance_employee_access_tx, CurrentUser,
    },
};
use yl_core::errors::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AttendanceAccessGrant {
    pub id: Uuid,
    pub company_id: Uuid,
    pub employee_id: Uuid,
    pub user_id: Uuid,
    pub access_level: String,
    #[serde(rename = "accessType")]
    pub access_type: String,
    pub granted_by: Uuid,
    pub created_at: chrono::DateTime<chrono::Utc>,
}

#[derive(Debug, Deserialize)]
pub struct GrantAttendanceAccess {
    #[serde(alias = "userId")]
    pub user_id: Uuid,
    #[serde(alias = "accessLevel", alias = "access_type", alias = "accessType")]
    pub access_level: String,
}

fn normalize_record_access_type(value: &str) -> Option<&'static str> {
    match value.trim().to_ascii_lowercase().as_str() {
        "read" | "view" => Some("READ"),
        "manage" | "edit" => Some("MANAGE"),
        _ => None,
    }
}

fn require_attendance_grant_management(user: &CurrentUser) -> AppResult<()> {
    if require(&user.0, "employees:attendance:manage").is_ok() {
        Ok(())
    } else {
        require(&user.0, "employees:attendance:manage_all")
    }
}

/// List the explicit attendance grants for one employee.
pub async fn list_employee_access_grants(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(employee_id): Path<Uuid>,
) -> AppResult<Json<Vec<AttendanceAccessGrant>>> {
    require_attendance_grant_management(&user)?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM payroll.employee WHERE company_id = $1 AND id = $2)",
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .fetch_one(&state.pool)
    .await?;
    if !exists {
        return Err(AppError::NotFound(format!("employee {employee_id}")));
    }
    require_attendance_employee_access(&state.pool, &user.0, employee_id, true).await?;

    let grants = sqlx::query_as::<_, AttendanceAccessGrant>(
        r#"
        SELECT id, company_id, employee_id, user_id, access_level,
               CASE access_level WHEN 'READ' THEN 'view' ELSE 'edit' END AS access_type,
               granted_by, created_at
          FROM payroll.attendance_access_grant
         WHERE company_id = $1 AND employee_id = $2
         ORDER BY user_id
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(grants))
}

/// Grant or replace a user's view/READ or edit/MANAGE access to one employee's roster.
pub async fn grant_employee_access(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(employee_id): Path<Uuid>,
    Json(payload): Json<GrantAttendanceAccess>,
) -> AppResult<Json<AttendanceAccessGrant>> {
    require(&user.0, "employees:attendance:access:manage")?;
    // Match the Next.js RecordAccess contract: view -> READ and edit -> MANAGE.
    // Keep READ/MANAGE accepted for existing Rust clients.
    let access_level = normalize_record_access_type(&payload.access_level)
        .ok_or_else(|| {
            AppError::Validation(
                "accessType must be view or edit (READ/MANAGE are also accepted)".into(),
            )
        })?;

    let targets_exist: bool = sqlx::query_scalar(
        r#"
        SELECT
            EXISTS(SELECT 1 FROM payroll.employee WHERE company_id = $1 AND id = $2)
            AND EXISTS(
                SELECT 1 FROM core.app_user
                 WHERE company_id = $1 AND id = $3 AND status = 'ACTIVE'
            )
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(payload.user_id)
    .fetch_one(&state.pool)
    .await?;
    if !targets_exist {
        return Err(AppError::NotFound("employee or target user not found".into()));
    }

    let mut tx = state.pool.begin().await?;
    lock_attendance_employee_access(&mut tx, employee_id).await?;
    require_attendance_employee_access_tx(&mut tx, &user.0, employee_id, true).await?;
    let targets_still_exist: bool = sqlx::query_scalar(
        r#"
        SELECT
            EXISTS(SELECT 1 FROM payroll.employee WHERE company_id = $1 AND id = $2)
            AND EXISTS(
                SELECT 1 FROM core.app_user
                 WHERE company_id = $1 AND id = $3 AND status = 'ACTIVE'
            )
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(payload.user_id)
    .fetch_one(&mut *tx)
    .await?;
    if !targets_still_exist {
        return Err(AppError::NotFound("employee or target user not found".into()));
    }
    let previous: Option<String> = sqlx::query_scalar(
        "SELECT access_level FROM payroll.attendance_access_grant WHERE company_id = $1 AND employee_id = $2 AND user_id = $3 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(payload.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let grant = sqlx::query_as::<_, AttendanceAccessGrant>(
        r#"
        INSERT INTO payroll.attendance_access_grant
            (company_id, employee_id, user_id, access_level, granted_by)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (company_id, employee_id, user_id)
        DO UPDATE SET access_level = EXCLUDED.access_level, granted_by = EXCLUDED.granted_by
        RETURNING id, company_id, employee_id, user_id, access_level,
                  CASE access_level WHEN 'READ' THEN 'view' ELSE 'edit' END AS access_type,
                  granted_by, created_at
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(payload.user_id)
    .bind(access_level)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'ATTENDANCE_ACCESS_GRANTED', 'ATTENDANCE_ACCESS_GRANT', $3,
                jsonb_build_object(
                    'access_level', $4,
                    'access_type', CASE $4::text WHEN 'READ' THEN 'view' WHEN 'MANAGE' THEN 'edit' ELSE NULL END
                ),
                jsonb_build_object(
                    'employee_id', $5, 'user_id', $6,
                    'access_level', $7,
                    'access_type', CASE $7::text WHEN 'READ' THEN 'view' ELSE 'edit' END
                ))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(grant.id)
    .bind(previous)
    .bind(employee_id)
    .bind(payload.user_id)
    .bind(access_level)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(grant))
}

/// Revoke an explicit employee attendance grant.
pub async fn revoke_employee_access_grant(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(grant_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "employees:attendance:access:manage")?;
    let mut tx = state.pool.begin().await?;
    let grant = sqlx::query_as::<_, AttendanceAccessGrant>(
        r#"
        SELECT id, company_id, employee_id, user_id, access_level,
               CASE access_level WHEN 'READ' THEN 'view' ELSE 'edit' END AS access_type,
               granted_by, created_at
          FROM payroll.attendance_access_grant
         WHERE company_id = $1 AND id = $2
        "#,
    )
    .bind(user.0.company_id)
    .bind(grant_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("attendance access grant {grant_id}")))?;

    lock_attendance_employee_access(&mut tx, grant.employee_id).await?;
    require_attendance_employee_access_tx(&mut tx, &user.0, grant.employee_id, true).await?;

    let current_grant = sqlx::query_as::<_, AttendanceAccessGrant>(
        r#"
        SELECT id, company_id, employee_id, user_id, access_level,
               CASE access_level WHEN 'READ' THEN 'view' ELSE 'edit' END AS access_type,
               granted_by, created_at
          FROM payroll.attendance_access_grant
         WHERE company_id = $1 AND id = $2
         FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .bind(grant_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("attendance access grant {grant_id}")))?;

    let deleted = sqlx::query(
        "DELETE FROM payroll.attendance_access_grant WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(grant_id)
    .execute(&mut *tx)
    .await?;
    if deleted.rows_affected() != 1 {
        return Err(AppError::NotFound(format!("attendance access grant {grant_id}")));
    }

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'ATTENDANCE_ACCESS_REVOKED', 'ATTENDANCE_ACCESS_GRANT', $3,
                jsonb_build_object(
                    'employee_id', $4, 'user_id', $5,
                    'access_level', $6,
                    'access_type', CASE $6::text WHEN 'READ' THEN 'view' ELSE 'edit' END
                ),
                jsonb_build_object('revoked', true))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(current_grant.id)
    .bind(current_grant.employee_id)
    .bind(current_grant.user_id)
    .bind(&current_grant.access_level)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(serde_json::json!({ "revoked": true, "grant_id": grant_id })))
}
