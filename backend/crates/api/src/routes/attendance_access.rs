//! Management API for explicit employee-level attendance roster grants.

use axum::{extract::{Path, State}, Json};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    app::AppState,
    auth_ext::{lock_attendance_employee_access, require, CurrentUser},
};
use yl_core::errors::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AttendanceAccessGrant {
    pub id: Uuid,
    pub company_id: Uuid,
    pub employee_id: Uuid,
    pub user_id: Uuid,
    pub access_level: String,
    pub granted_by: Uuid,
    pub created_at: chrono::DateTime<chrono::Utc>,
}

#[derive(Debug, Deserialize)]
pub struct GrantAttendanceAccess {
    pub user_id: Uuid,
    pub access_level: String,
}

/// List the explicit attendance grants for one employee.
pub async fn list_employee_access_grants(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(employee_id): Path<Uuid>,
) -> AppResult<Json<Vec<AttendanceAccessGrant>>> {
    require(&user.0, "employees:attendance:access:manage")?;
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

    let grants = sqlx::query_as::<_, AttendanceAccessGrant>(
        r#"
        SELECT id, company_id, employee_id, user_id, access_level, granted_by, created_at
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

/// Grant or replace a user's READ or MANAGE access to one employee's roster.
pub async fn grant_employee_access(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(employee_id): Path<Uuid>,
    Json(payload): Json<GrantAttendanceAccess>,
) -> AppResult<Json<AttendanceAccessGrant>> {
    require(&user.0, "employees:attendance:access:manage")?;
    let access_level = payload.access_level.trim().to_ascii_uppercase();
    if access_level != "READ" && access_level != "MANAGE" {
        return Err(AppError::Validation("access_level must be READ or MANAGE".into()));
    }

    let targets_exist: bool = sqlx::query_scalar(
        r#"
        SELECT
            EXISTS(SELECT 1 FROM payroll.employee WHERE company_id = $1 AND id = $2)
            AND EXISTS(SELECT 1 FROM core.app_user WHERE company_id = $1 AND id = $3)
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
    let targets_still_exist: bool = sqlx::query_scalar(
        r#"
        SELECT
            EXISTS(SELECT 1 FROM payroll.employee WHERE company_id = $1 AND id = $2)
            AND EXISTS(SELECT 1 FROM core.app_user WHERE company_id = $1 AND id = $3)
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
        RETURNING id, company_id, employee_id, user_id, access_level, granted_by, created_at
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(payload.user_id)
    .bind(&access_level)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'ATTENDANCE_ACCESS_GRANTED', 'ATTENDANCE_ACCESS_GRANT', $3,
                jsonb_build_object('access_level', $4),
                jsonb_build_object('employee_id', $5, 'user_id', $6, 'access_level', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(grant.id)
    .bind(previous)
    .bind(employee_id)
    .bind(payload.user_id)
    .bind(&access_level)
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
        SELECT id, company_id, employee_id, user_id, access_level, granted_by, created_at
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

    let current_grant = sqlx::query_as::<_, AttendanceAccessGrant>(
        r#"
        SELECT id, company_id, employee_id, user_id, access_level, granted_by, created_at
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
                jsonb_build_object('employee_id', $4, 'user_id', $5, 'access_level', $6),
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
