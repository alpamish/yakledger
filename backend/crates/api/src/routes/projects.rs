//! Projects, cost centers, and budgets (Phase 2 dimensions).

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use yl_core::errors::{AppError, AppResult};
use yl_core::session::AuthUser;

use crate::app::AppState;
use crate::auth_ext::{require, require_company_wide_project_scope, require_cost_center_in_company, require_active_leaf_cost_center, CurrentUser};

// ── Models ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Project {
    pub id: Uuid,
    pub company_id: Uuid,
    pub code: String,
    pub name: String,
    pub client_id: Option<Uuid>,
    pub status: String,
    pub start_date: Option<NaiveDate>,
    pub end_date: Option<NaiveDate>,
    pub manager_id: Option<Uuid>,
    pub contract_value_minor: i64,
    pub currency: String,
    pub default_cost_center_id: Option<Uuid>,
    pub description: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ProjectMember {
    pub project_id: Uuid,
    pub user_id: Uuid,
    pub full_name: String,
    pub email: String,
    pub user_status: String,
    pub role: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct CostCenter {
    pub id: Uuid,
    pub company_id: Uuid,
    pub parent_id: Option<Uuid>,
    pub code: String,
    pub name: String,
    pub is_group: bool,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Budget {
    pub id: Uuid,
    pub company_id: Uuid,
    pub project_id: Uuid,
    pub version_no: i32,
    pub status: String,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub approved_by: Option<Uuid>,
    pub approved_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct BudgetLine {
    pub id: Uuid,
    pub budget_id: Uuid,
    pub account_id: Uuid,
    pub cost_center_id: Option<Uuid>,
    pub amount_minor: i64,
    pub control_action: String,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct BudgetVarianceLine {
    pub budget_id: Uuid,
    pub version_no: i32,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub currency: String,
    pub account_id: Uuid,
    pub cost_center_id: Option<Uuid>,
    pub control_action: String,
    pub budget_amount_minor: i64,
    pub actual_minor: i64,
    pub remaining_minor: i64,
    pub variance_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BudgetWithLines {
    #[serde(flatten)]
    pub budget: Budget,
    pub lines: Vec<BudgetLine>,
}

// ── Requests ────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct ProjectQuery {
    pub status: Option<String>,
    pub search: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateProject {
    pub code: Option<String>,
    pub name: String,
    pub client_id: Option<Uuid>,
    pub status: Option<String>,
    pub start_date: Option<NaiveDate>,
    pub end_date: Option<NaiveDate>,
    pub manager_id: Option<Uuid>,
    pub contract_value_minor: Option<i64>,
    pub currency: Option<String>,
    pub default_cost_center_id: Option<Uuid>,
    pub description: Option<String>,
}

fn deserialize_patch_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    // Missing fields use serde(default) => None. Present null becomes
    // Some(None), while a concrete value becomes Some(Some(value)).
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize)]
pub struct UpdateProject {
    pub name: Option<String>,
    pub status: Option<String>,
    #[serde(default, deserialize_with = "deserialize_patch_option")]
    pub start_date: Option<Option<NaiveDate>>,
    #[serde(default, deserialize_with = "deserialize_patch_option")]
    pub end_date: Option<Option<NaiveDate>>,
    #[serde(default, deserialize_with = "deserialize_patch_option")]
    pub manager_id: Option<Option<Uuid>>,
    pub contract_value_minor: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_patch_option")]
    pub default_cost_center_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "deserialize_patch_option")]
    pub description: Option<Option<String>>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertProjectMember {
    pub user_id: Uuid,
    pub role: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateCostCenter {
    pub code: Option<String>,
    pub name: String,
    pub parent_id: Option<Uuid>,
    pub is_group: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct BudgetLineRequest {
    pub account_id: Uuid,
    pub cost_center_id: Option<Uuid>,
    pub amount_minor: i64,
    pub control_action: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateBudget {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub lines: Vec<BudgetLineRequest>,
}

// ── Helpers ─────────────────────────────────────────────────────────────

async fn scoped_project(
    conn: &mut PgConnection,
    user: &AuthUser,
    project_id: Uuid,
) -> AppResult<Project> {
    let project = sqlx::query_as::<_, Project>(
        r#"
        SELECT id, company_id, code, name, client_id, status, start_date, end_date,
               manager_id, contract_value_minor, currency, default_cost_center_id,
               description, created_at, updated_at, version
        FROM projects.project
        WHERE company_id = $1 AND id = $2
        "#,
    )
    .bind(user.company_id)
    .bind(project_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("project {project_id}")))?;

    if !user.project_scope.allows(project_id) {
        // Out-of-scope projects are indistinguishable from missing ones.
        return Err(AppError::NotFound(format!("project {project_id}")));
    }
    Ok(project)
}

const PROJECT_COLUMNS: &str = "id, company_id, code, name, client_id, status, start_date, end_date, \
     manager_id, contract_value_minor, currency, default_cost_center_id, description, \
     created_at, updated_at, version";

async fn require_active_company_user(
    conn: &mut PgConnection,
    company_id: Uuid,
    user_id: Option<Uuid>,
) -> AppResult<()> {
    let Some(user_id) = user_id else { return Ok(()) };
    let status: Option<String> = sqlx::query_scalar(
        "SELECT status FROM core.app_user WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    match status.as_deref() {
        None => Err(AppError::NotFound("company user".to_string())),
        Some("ACTIVE") => Ok(()),
        Some(_) => Err(AppError::Conflict("project manager must be an active company user".to_string())),
    }
}

fn valid_project_status(status: &str) -> bool {
    matches!(status, "PLANNED" | "ACTIVE" | "SUSPENDED" | "COMPLETED" | "CLOSED" | "CANCELLED")
}

fn project_status_transition_allowed(from: &str, to: &str) -> bool {
    if from == to {
        return true;
    }
    matches!(
        (from, to),
        ("PLANNED", "ACTIVE" | "CANCELLED")
            | ("ACTIVE", "SUSPENDED" | "COMPLETED" | "CANCELLED")
            | ("SUSPENDED", "ACTIVE" | "CANCELLED")
            | ("COMPLETED", "CLOSED")
    )
}

fn validate_project_currency(currency: &str) -> AppResult<()> {
    if currency.len() != 3 || !currency.bytes().all(|byte| byte.is_ascii_alphabetic()) {
        return Err(AppError::Validation("currency must be a three-letter ISO code".to_string()));
    }
    Ok(())
}

// ── Project handlers ────────────────────────────────────────────────────

pub async fn list_projects(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ProjectQuery>,
) -> AppResult<Json<Vec<Project>>> {
    require(&user.0, "projects:view")?;

    let status = query.status.unwrap_or_default();
    let search = query.search.unwrap_or_default();
    let pattern = format!("%{}%", search.trim());

    let rows = if user.0.project_scope.all {
        sqlx::query_as::<_, Project>(&format!(
            "SELECT {PROJECT_COLUMNS} FROM projects.project \
             WHERE company_id = $1 \
               AND ($2 = '' OR status = $2) \
               AND ($3 = '%%' OR name ILIKE $3 OR code ILIKE $3) \
             ORDER BY code"
        ))
        .bind(user.0.company_id)
        .bind(&status)
        .bind(&pattern)
        .fetch_all(&state.pool)
        .await?
    } else {
        sqlx::query_as::<_, Project>(&format!(
            "SELECT {PROJECT_COLUMNS} FROM projects.project \
             WHERE company_id = $1 \
               AND id = ANY($2) \
               AND ($3 = '' OR status = $3) \
               AND ($4 = '%%' OR name ILIKE $4 OR code ILIKE $4) \
             ORDER BY code"
        ))
        .bind(user.0.company_id)
        .bind(&user.0.project_scope.ids)
        .bind(&status)
        .bind(&pattern)
        .fetch_all(&state.pool)
        .await?
    };

    Ok(Json(rows))
}

pub async fn get_project(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(project_id): Path<Uuid>,
) -> AppResult<Json<Project>> {
    require(&user.0, "projects:view")?;
    let mut conn = state.pool.acquire().await?;
    let project = scoped_project(&mut conn, &user.0, project_id).await?;
    Ok(Json(project))
}

pub async fn create_project(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateProject>,
) -> AppResult<(StatusCode, Json<Project>)> {
    require(&user.0, "projects:create")?;
    require_company_wide_project_scope(&user.0)?;

    if payload.name.trim().is_empty() {
        return Err(AppError::Validation("name is required".to_string()));
    }
    if let (Some(start), Some(end)) = (payload.start_date, payload.end_date) {
        if end < start {
            return Err(AppError::Validation("end_date must be on/after start_date".to_string()));
        }
    }
    if payload.contract_value_minor.unwrap_or(0) < 0 {
        return Err(AppError::Validation("contract_value_minor cannot be negative".to_string()));
    }
    let status = payload.status.as_deref().unwrap_or("PLANNED");
    if !valid_project_status(status) {
        return Err(AppError::Validation("invalid project status".to_string()));
    }
    let currency = payload.currency.as_deref().unwrap_or("AFN").trim().to_ascii_uppercase();
    validate_project_currency(&currency)?;

    let mut tx = state.pool.begin().await?;
    require_active_leaf_cost_center(&mut tx, user.0.company_id, payload.default_cost_center_id).await?;
    require_active_company_user(&mut tx, user.0.company_id, payload.manager_id).await?;
    if status == "ACTIVE" && (payload.manager_id.is_none() || payload.default_cost_center_id.is_none()) {
        return Err(AppError::Validation(
            "an ACTIVE project requires a manager and default cost center".to_string(),
        ));
    }

    let code = match payload.code.filter(|c| !c.trim().is_empty()) {
        Some(code) => {
            let code = code.trim().to_string();
            if code.len() > 64 {
                return Err(AppError::Validation("project code cannot exceed 64 characters".to_string()));
            }
            code
        }
        None => {
            yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "project", "PRJ-", 5)
                .await?
        }
    };

    let project = sqlx::query_as::<_, Project>(&format!(
        "INSERT INTO projects.project \
            (company_id, code, name, client_id, status, start_date, end_date, manager_id, \
             contract_value_minor, currency, default_cost_center_id, description) \
         VALUES ($1, $2, $3, $4, COALESCE($5, 'PLANNED'), $6, $7, $8, $9, \
                 COALESCE($10, 'AFN'), $11, $12) \
         RETURNING {PROJECT_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&code)
    .bind(payload.name.trim())
    .bind(payload.client_id)
    .bind(Some(status))
    .bind(payload.start_date)
    .bind(payload.end_date)
    .bind(payload.manager_id)
    .bind(payload.contract_value_minor.unwrap_or(0))
    .bind(&currency)
    .bind(payload.default_cost_center_id)
    .bind(payload.description)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, after)
        VALUES ($1, $2, 'PROJECT_CREATED', 'PROJECT', $3,
                jsonb_build_object(
                    'code', $4::text, 'name', $5::text, 'status', $6::text, 'manager_id', to_jsonb($7::uuid),
                    'contract_value_minor', $8::bigint, 'currency', $9::text, 'default_cost_center_id', to_jsonb($10::uuid)
                ))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(project.id)
    .bind(&project.code)
    .bind(&project.name)
    .bind(&project.status)
    .bind(project.manager_id)
    .bind(project.contract_value_minor)
    .bind(&project.currency)
    .bind(project.default_cost_center_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(project)))
}

pub async fn update_project(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(project_id): Path<Uuid>,
    Json(payload): Json<UpdateProject>,
) -> AppResult<Json<Project>> {
    require(&user.0, "projects:edit")?;

    let mut tx = state.pool.begin().await?;
    scoped_project(&mut tx, &user.0, project_id).await?;
    sqlx::query("SELECT id FROM projects.project WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(user.0.company_id)
        .bind(project_id)
        .fetch_one(&mut *tx)
        .await?;
    // Re-read after acquiring the row lock so status transitions and nullable
    // field updates are evaluated against the latest committed project state.
    let current = scoped_project(&mut tx, &user.0, project_id).await?;

    if payload.name.as_ref().is_some_and(|name| name.trim().is_empty()) {
        return Err(AppError::Validation("name cannot be empty".to_string()));
    }
    let name = payload.name.as_ref().map(|value| value.trim()).unwrap_or(&current.name);
    let status = payload.status.as_deref().unwrap_or(&current.status);
    if !valid_project_status(status) || !project_status_transition_allowed(&current.status, status) {
        return Err(AppError::Validation(format!(
            "project status transition {} -> {} is not allowed",
            current.status, status
        )));
    }

    let start_date = payload.start_date.unwrap_or(current.start_date);
    let end_date = payload.end_date.unwrap_or(current.end_date);
    if let (Some(start), Some(end)) = (start_date, end_date) {
        if end < start {
            return Err(AppError::Validation("end_date must be on/after start_date".to_string()));
        }
    }

    let manager_id = payload.manager_id.unwrap_or(current.manager_id);
    let default_cost_center_id = payload.default_cost_center_id.unwrap_or(current.default_cost_center_id);
    require_active_company_user(&mut tx, user.0.company_id, manager_id).await?;
    require_active_leaf_cost_center(&mut tx, user.0.company_id, default_cost_center_id).await?;

    if status == "ACTIVE" && (manager_id.is_none() || default_cost_center_id.is_none()) {
        return Err(AppError::Validation(
            "an ACTIVE project requires a manager and default cost center".to_string(),
        ));
    }

    let contract_value_minor = payload.contract_value_minor.unwrap_or(current.contract_value_minor);
    if contract_value_minor < 0 {
        return Err(AppError::Validation("contract_value_minor cannot be negative".to_string()));
    }
    let description = payload.description.unwrap_or(current.description.clone());

    let project = sqlx::query_as::<_, Project>(&format!(
        "UPDATE projects.project SET \
            name = $3, status = $4, start_date = $5, end_date = $6, \
            manager_id = $7, contract_value_minor = $8, default_cost_center_id = $9, \
            description = $10, updated_at = now(), version = version + 1 \
         WHERE company_id = $1 AND id = $2 \
         RETURNING {PROJECT_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(project_id)
    .bind(name)
    .bind(status)
    .bind(start_date)
    .bind(end_date)
    .bind(manager_id)
    .bind(contract_value_minor)
    .bind(default_cost_center_id)
    .bind(&description)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES (
            $1, $2, 'PROJECT_UPDATED', 'PROJECT', $3,
            jsonb_build_object(
                'name', $4::text, 'status', $5::text, 'manager_id', to_jsonb($6::uuid),
                'contract_value_minor', $7::bigint, 'default_cost_center_id', to_jsonb($8::uuid),
                'start_date', to_jsonb($9::date), 'end_date', to_jsonb($10::date), 'description', $11::text
            ),
            jsonb_build_object(
                'name', $12::text, 'status', $13::text, 'manager_id', to_jsonb($14::uuid),
                'contract_value_minor', $15::bigint, 'default_cost_center_id', to_jsonb($16::uuid),
                'start_date', to_jsonb($17::date), 'end_date', to_jsonb($18::date), 'description', $19::text
            )
        )
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(project_id)
    .bind(&current.name)
    .bind(&current.status)
    .bind(current.manager_id)
    .bind(current.contract_value_minor)
    .bind(current.default_cost_center_id)
    .bind(current.start_date)
    .bind(current.end_date)
    .bind(&current.description)
    .bind(&project.name)
    .bind(&project.status)
    .bind(project.manager_id)
    .bind(project.contract_value_minor)
    .bind(project.default_cost_center_id)
    .bind(project.start_date)
    .bind(project.end_date)
    .bind(&project.description)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(project))
}

// ── Project membership ─────────────────────────────────────────────────

const PROJECT_MEMBER_ROLES: &[&str] = &["MANAGER", "ENGINEER", "FINANCE", "VIEWER"];

pub async fn list_project_members(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(project_id): Path<Uuid>,
) -> AppResult<Json<Vec<ProjectMember>>> {
    require(&user.0, "projects:view")?;
    let mut conn = state.pool.acquire().await?;
    scoped_project(&mut conn, &user.0, project_id).await?;

    let rows = sqlx::query_as::<_, ProjectMember>(
        r#"
        SELECT pm.project_id, pm.user_id, u.full_name, u.email::text AS email,
               u.status AS user_status, pm.role, pm.created_at
        FROM projects.project_member pm
        JOIN core.app_user u
          ON u.id = pm.user_id
         AND u.company_id = $1
        WHERE pm.project_id = $2
        ORDER BY CASE pm.role
                   WHEN 'MANAGER' THEN 1
                   WHEN 'FINANCE' THEN 2
                   WHEN 'ENGINEER' THEN 3
                   ELSE 4
                 END,
                 u.full_name, pm.user_id
        "#,
    )
    .bind(user.0.company_id)
    .bind(project_id)
    .fetch_all(&mut *conn)
    .await?;

    Ok(Json(rows))
}

pub async fn upsert_project_member(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(project_id): Path<Uuid>,
    Json(payload): Json<UpsertProjectMember>,
) -> AppResult<(StatusCode, Json<ProjectMember>)> {
    require(&user.0, "projects:members:manage")?;
    let role = payload.role.trim().to_ascii_uppercase();
    if !PROJECT_MEMBER_ROLES.contains(&role.as_str()) {
        return Err(AppError::Validation(
            "role must be MANAGER, ENGINEER, FINANCE, or VIEWER".to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;
    scoped_project(&mut tx, &user.0, project_id).await?;

    let target_status: Option<String> = sqlx::query_scalar(
        "SELECT status FROM core.app_user WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(payload.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    match target_status {
        None => return Err(AppError::NotFound("company user".to_string())),
        Some(status) if status != "ACTIVE" => {
            return Err(AppError::Conflict("only active company users can be assigned to a project".to_string()));
        }
        Some(_) => {}
    }

    let previous_role: Option<String> = sqlx::query_scalar(
        "SELECT role FROM projects.project_member WHERE project_id = $1 AND user_id = $2 FOR UPDATE",
    )
    .bind(project_id)
    .bind(payload.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let was_existing = previous_role.is_some();

    sqlx::query(
        r#"
        INSERT INTO projects.project_member (project_id, user_id, role)
        VALUES ($1, $2, $3)
        ON CONFLICT (project_id, user_id)
        DO UPDATE SET role = EXCLUDED.role
        "#,
    )
    .bind(project_id)
    .bind(payload.user_id)
    .bind(&role)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES (
            $1, $2, 'PROJECT_MEMBER_UPSERTED', 'PROJECT', $3,
            CASE WHEN $5::text IS NULL THEN NULL
                 ELSE jsonb_build_object('user_id', to_jsonb($4::uuid), 'role', $5::text) END,
            jsonb_build_object('user_id', to_jsonb($4::uuid), 'role', $6::text)
        )
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(project_id)
    .bind(payload.user_id)
    .bind(previous_role)
    .bind(&role)
    .execute(&mut *tx)
    .await?;

    let member = sqlx::query_as::<_, ProjectMember>(
        r#"
        SELECT pm.project_id, pm.user_id, u.full_name, u.email::text AS email,
               u.status AS user_status, pm.role, pm.created_at
        FROM projects.project_member pm
        JOIN core.app_user u ON u.id = pm.user_id AND u.company_id = $1
        WHERE pm.project_id = $2 AND pm.user_id = $3
        "#,
    )
    .bind(user.0.company_id)
    .bind(project_id)
    .bind(payload.user_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    let status = if was_existing { StatusCode::OK } else { StatusCode::CREATED };
    Ok((status, Json(member)))
}

pub async fn remove_project_member(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((project_id, member_user_id)): Path<(Uuid, Uuid)>,
) -> AppResult<StatusCode> {
    require(&user.0, "projects:members:manage")?;
    let mut tx = state.pool.begin().await?;
    scoped_project(&mut tx, &user.0, project_id).await?;

    let previous_role: Option<String> = sqlx::query_scalar(
        r#"
        DELETE FROM projects.project_member
        WHERE project_id = $1
          AND user_id = $2
          AND EXISTS (
              SELECT 1 FROM core.app_user
              WHERE id = $2 AND company_id = $3
          )
        RETURNING role
        "#,
    )
    .bind(project_id)
    .bind(member_user_id)
    .bind(user.0.company_id)
    .fetch_optional(&mut *tx)
    .await?;
    let previous_role = previous_role
        .ok_or_else(|| AppError::NotFound("project member".to_string()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'PROJECT_MEMBER_REMOVED', 'PROJECT', $3,
                jsonb_build_object('user_id', to_jsonb($4::uuid), 'role', $5::text), NULL)
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(project_id)
    .bind(member_user_id)
    .bind(previous_role)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Cost centers ────────────────────────────────────────────────────────

pub async fn list_cost_centers(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<Vec<CostCenter>>> {
    require(&user.0, "projects:view")?;
    // Cost centers are company-wide dimensions and are not project-filtered.
    // Do not expose the full dimension catalogue to a project-scoped user.
    require_company_wide_project_scope(&user.0)?;
    let rows = sqlx::query_as::<_, CostCenter>(
        r#"
        SELECT id, company_id, parent_id, code, name, is_group, status,
               created_at, updated_at, version
        FROM projects.cost_center
        WHERE company_id = $1
        ORDER BY code
        "#,
    )
    .bind(user.0.company_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_cost_center(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateCostCenter>,
) -> AppResult<(StatusCode, Json<CostCenter>)> {
    require(&user.0, "projects:costCenters:create")?;
    require_company_wide_project_scope(&user.0)?;
    if payload.name.trim().is_empty() {
        return Err(AppError::Validation("name is required".to_string()));
    }

    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))").bind(user.0.company_id).execute(&mut *tx).await?;
    if let Some(parent_id) = payload.parent_id {
        let parent = sqlx::query_as::<_, (bool, String)>(
            "SELECT is_group, status FROM projects.cost_center WHERE company_id = $1 AND id = $2 FOR UPDATE",
        ).bind(user.0.company_id).bind(parent_id).fetch_optional(&mut *tx).await?
            .ok_or_else(|| AppError::NotFound(format!("parent cost center {parent_id}")))?;
        if !parent.0 || parent.1 != "ACTIVE" {
            return Err(AppError::Validation("parent cost center must be an active group".to_string()));
        }
    }
    let code = match payload.code.filter(|c| !c.trim().is_empty()) {
        Some(code) => code,
        None => {
            yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "cost_center", "CC-", 5)
                .await?
        }
    };
    let row = sqlx::query_as::<_, CostCenter>(
        r#"
        INSERT INTO projects.cost_center (company_id, parent_id, code, name, is_group)
        VALUES ($1, $2, $3, $4, COALESCE($5, false))
        RETURNING id, company_id, parent_id, code, name, is_group, status,
                  created_at, updated_at, version
        "#,
    )
    .bind(user.0.company_id)
    .bind(payload.parent_id)
    .bind(&code)
    .bind(payload.name.trim())
    .bind(payload.is_group)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO core.audit_event (company_id, actor_id, action, entity_type, entity_id, after) VALUES ($1, $2, 'COST_CENTER_CREATED', 'COST_CENTER', $3, jsonb_build_object('code', $4::text, 'name', $5::text, 'parent_id', to_jsonb($6::uuid), 'is_group', $7::boolean))",
    ).bind(user.0.company_id).bind(user.0.user_id).bind(row.id).bind(&row.code).bind(&row.name).bind(row.parent_id).bind(row.is_group).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

#[derive(Debug, Deserialize)]
pub struct UpdateCostCenter {
    pub expected_version: i32,
    pub name: String,
    pub parent_id: Option<Uuid>,
    pub is_group: bool,
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct ArchiveCostCenter {
    pub expected_version: i32,
}

pub async fn get_cost_center(
    State(state): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>,
) -> AppResult<Json<CostCenter>> {
    require(&user.0, "projects:view")?;
    require_company_wide_project_scope(&user.0)?;
    let row = sqlx::query_as::<_, CostCenter>(
        "SELECT id, company_id, parent_id, code, name, is_group, status, created_at, updated_at, version FROM projects.cost_center WHERE company_id = $1 AND id = $2",
    ).bind(user.0.company_id).bind(id).fetch_optional(&state.pool).await?
        .ok_or_else(|| AppError::NotFound(format!("cost center {id}")))?;
    Ok(Json(row))
}

pub async fn update_cost_center(
    State(state): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>, Json(payload): Json<UpdateCostCenter>,
) -> AppResult<Json<CostCenter>> {
    require(&user.0, "projects:costCenters:edit")?;
    require_company_wide_project_scope(&user.0)?;
    if payload.name.trim().is_empty() { return Err(AppError::Validation("name is required".to_string())); }
    if !matches!(payload.status.as_str(), "ACTIVE" | "INACTIVE") {
        return Err(AppError::Validation("status must be ACTIVE or INACTIVE; use archive endpoint to archive".to_string()));
    }
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))").bind(user.0.company_id).execute(&mut *tx).await?;
    let current = sqlx::query_as::<_, CostCenter>(
        "SELECT id, company_id, parent_id, code, name, is_group, status, created_at, updated_at, version FROM projects.cost_center WHERE company_id = $1 AND id = $2 FOR UPDATE",
    ).bind(user.0.company_id).bind(id).fetch_optional(&mut *tx).await?
        .ok_or_else(|| AppError::NotFound(format!("cost center {id}")))?;
    if current.version != payload.expected_version {
        return Err(AppError::Conflict(format!("stale cost center version: expected {}, current {}", payload.expected_version, current.version)));
    }
    if let Some(parent_id) = payload.parent_id {
        let parent = sqlx::query_as::<_, (bool, String)>(
            "SELECT is_group, status FROM projects.cost_center WHERE company_id = $1 AND id = $2 FOR UPDATE",
        ).bind(user.0.company_id).bind(parent_id).fetch_optional(&mut *tx).await?
            .ok_or_else(|| AppError::NotFound(format!("parent cost center {parent_id}")))?;
        if !parent.0 || parent.1 != "ACTIVE" { return Err(AppError::Validation("parent cost center must be an active group".to_string())); }
        let cycle: bool = sqlx::query_scalar(
            "WITH RECURSIVE descendants(id) AS (SELECT id FROM projects.cost_center WHERE company_id = $1 AND id = $2 UNION ALL SELECT c.id FROM projects.cost_center c JOIN descendants d ON c.parent_id = d.id WHERE c.company_id = $1) SELECT EXISTS(SELECT 1 FROM descendants WHERE id = $3)",
        ).bind(user.0.company_id).bind(id).bind(parent_id).fetch_one(&mut *tx).await?;
        if cycle { return Err(AppError::Validation("cost center hierarchy cannot contain cycles".to_string())); }
    }
    if !payload.is_group {
        let has_children: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM projects.cost_center WHERE company_id = $1 AND parent_id = $2)")
            .bind(user.0.company_id).bind(id).fetch_one(&mut *tx).await?;
        if has_children { return Err(AppError::Conflict("a cost center with children must remain a group".to_string())); }
    }
    if payload.status != "ACTIVE" {
        let has_active_children: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM projects.cost_center WHERE company_id = $1 AND parent_id = $2 AND status = 'ACTIVE')")
            .bind(user.0.company_id).bind(id).fetch_one(&mut *tx).await?;
        if has_active_children { return Err(AppError::Conflict("deactivate or reassign active child cost centers first".to_string())); }
    }
    if payload.status != "ACTIVE" {
        let used_as_default: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM projects.project WHERE company_id = $1 AND default_cost_center_id = $2 AND status = 'ACTIVE')")
            .bind(user.0.company_id).bind(id).fetch_one(&mut *tx).await?;
        if used_as_default { return Err(AppError::Conflict("reassign active project default cost centers before deactivating this cost center".to_string())); }
    }
    let updated = sqlx::query_as::<_, CostCenter>(
        "UPDATE projects.cost_center SET name = $3, parent_id = $4, is_group = $5, status = $6, updated_at = now(), version = version + 1 WHERE company_id = $1 AND id = $2 RETURNING id, company_id, parent_id, code, name, is_group, status, created_at, updated_at, version",
    ).bind(user.0.company_id).bind(id).bind(payload.name.trim()).bind(payload.parent_id).bind(payload.is_group).bind(&payload.status).fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO core.audit_event (company_id, actor_id, action, entity_type, entity_id, before, after) VALUES ($1, $2, 'COST_CENTER_UPDATED', 'COST_CENTER', $3, to_jsonb($4::text), jsonb_build_object('name', $5::text, 'parent_id', to_jsonb($6::uuid), 'is_group', $7::boolean, 'status', $8::text, 'version', $9::integer))")
        .bind(user.0.company_id).bind(user.0.user_id).bind(id).bind(format!("{}|{}|{}|{}",current.name,current.parent_id.map(|v|v.to_string()).unwrap_or_default(),current.is_group,current.status)).bind(&updated.name).bind(updated.parent_id).bind(updated.is_group).bind(&updated.status).bind(updated.version).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(updated))
}

pub async fn archive_cost_center(
    State(state): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>, Json(payload): Json<ArchiveCostCenter>,
) -> AppResult<StatusCode> {
    require(&user.0, "projects:costCenters:archive")?;
    require_company_wide_project_scope(&user.0)?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))").bind(user.0.company_id).execute(&mut *tx).await?;
    let current = sqlx::query_as::<_, CostCenter>(
        "SELECT id, company_id, parent_id, code, name, is_group, status, created_at, updated_at, version FROM projects.cost_center WHERE company_id = $1 AND id = $2 FOR UPDATE",
    ).bind(user.0.company_id).bind(id).fetch_optional(&mut *tx).await?
        .ok_or_else(|| AppError::NotFound(format!("cost center {id}")))?;
    if current.version != payload.expected_version {
        return Err(AppError::Conflict(format!("stale cost center version: expected {}, current {}", payload.expected_version, current.version)));
    }
    if current.status == "ARCHIVED" { return Err(AppError::Conflict("cost center is already archived".to_string())); }
    let has_children: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM projects.cost_center WHERE company_id = $1 AND parent_id = $2 AND status <> 'ARCHIVED')")
        .bind(user.0.company_id).bind(id).fetch_one(&mut *tx).await?;
    let referenced: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM projects.project WHERE company_id = $1 AND default_cost_center_id = $2) OR EXISTS(SELECT 1 FROM projects.budget_line bl JOIN projects.project_budget b ON b.id = bl.budget_id WHERE b.company_id = $1 AND bl.cost_center_id = $2)",
    ).bind(user.0.company_id).bind(id).fetch_one(&mut *tx).await?;
    if has_children { return Err(AppError::Conflict("archive or reassign child cost centers first".to_string())); }
    if referenced { return Err(AppError::Conflict("reassign project defaults and budget lines before archiving this cost center".to_string())); }
    sqlx::query("UPDATE projects.cost_center SET status = 'ARCHIVED', updated_at = now(), version = version + 1 WHERE company_id = $1 AND id = $2")
        .bind(user.0.company_id).bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO core.audit_event (company_id, actor_id, action, entity_type, entity_id, before, after) VALUES ($1, $2, 'COST_CENTER_ARCHIVED', 'COST_CENTER', $3, jsonb_build_object('status', $4::text, 'version', $5::integer), jsonb_build_object('status', 'ARCHIVED', 'version', $6::integer))")
        .bind(user.0.company_id).bind(user.0.user_id).bind(id).bind(&current.status).bind(current.version).bind(current.version + 1).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── Budgets ─────────────────────────────────────────────────────────────

async fn budget_with_lines(
    conn: &mut PgConnection,
    company_id: Uuid,
    project_id: Uuid,
    budget_id: Uuid,
) -> AppResult<BudgetWithLines> {
    let budget = sqlx::query_as::<_, Budget>(
        r#"
        SELECT id, company_id, project_id, version_no, status, period_start,
               period_end, approved_by, approved_at, created_at
        FROM projects.project_budget
        WHERE company_id = $1 AND project_id = $2 AND id = $3
        "#,
    )
    .bind(company_id)
    .bind(project_id)
    .bind(budget_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("budget {budget_id}")))?;

    let lines = sqlx::query_as::<_, BudgetLine>(
        r#"
        SELECT id, budget_id, account_id, cost_center_id, amount_minor, control_action
        FROM projects.budget_line
        WHERE budget_id = $1
        ORDER BY id
        "#,
    )
    .bind(budget_id)
    .fetch_all(&mut *conn)
    .await?;

    Ok(BudgetWithLines { budget, lines })
}

pub async fn list_budgets(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(project_id): Path<Uuid>,
) -> AppResult<Json<Vec<Budget>>> {
    require(&user.0, "projects:view")?;
    let mut tx = state.pool.begin().await?;
    scoped_project(&mut tx, &user.0, project_id).await?;

    let rows = sqlx::query_as::<_, Budget>(
        r#"
        SELECT id, company_id, project_id, version_no, status, period_start,
               period_end, approved_by, approved_at, created_at
        FROM projects.project_budget
        WHERE company_id = $1 AND project_id = $2
        ORDER BY version_no DESC
        "#,
    )
    .bind(user.0.company_id)
    .bind(project_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn get_budget(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((project_id, budget_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<BudgetWithLines>> {
    require(&user.0, "projects:view")?;
    let mut tx = state.pool.begin().await?;
    scoped_project(&mut tx, &user.0, project_id).await?;
    let budget = budget_with_lines(&mut tx, user.0.company_id, project_id, budget_id).await?;
    tx.commit().await?;
    Ok(Json(budget))
}

/// Return approved budget lines with actual posted expenses for the same
/// project, period, account, and exact nullable cost-center dimension.
pub async fn project_budget_variance(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(project_id): Path<Uuid>,
) -> AppResult<Json<Vec<BudgetVarianceLine>>> {
    require(&user.0, "projects:view")?;
    let mut tx = state.pool.begin().await?;
    scoped_project(&mut tx, &user.0, project_id).await?;
    let rows = sqlx::query_as::<_, BudgetVarianceLine>(
        r#"
        SELECT b.id AS budget_id,
               b.version_no,
               b.period_start,
               b.period_end,
               p.currency,
               bl.account_id,
               bl.cost_center_id,
               bl.control_action,
               bl.amount_minor AS budget_amount_minor,
               COALESCE((
                   SELECT SUM(e.amount_minor)::bigint
                   FROM expenses.expense e
                   WHERE e.company_id = b.company_id
                     AND e.project_id = b.project_id
                     AND e.expense_account_id = bl.account_id
                     AND e.cost_center_id IS NOT DISTINCT FROM bl.cost_center_id
                     AND e.expense_date BETWEEN b.period_start AND b.period_end
                     AND e.status = 'POSTED'
               ), 0)::bigint AS actual_minor,
               (bl.amount_minor - COALESCE((
                   SELECT SUM(e.amount_minor)::bigint
                   FROM expenses.expense e
                   WHERE e.company_id = b.company_id
                     AND e.project_id = b.project_id
                     AND e.expense_account_id = bl.account_id
                     AND e.cost_center_id IS NOT DISTINCT FROM bl.cost_center_id
                     AND e.expense_date BETWEEN b.period_start AND b.period_end
                     AND e.status = 'POSTED'
               ), 0))::bigint AS remaining_minor,
               (COALESCE((
                   SELECT SUM(e.amount_minor)::bigint
                   FROM expenses.expense e
                   WHERE e.company_id = b.company_id
                     AND e.project_id = b.project_id
                     AND e.expense_account_id = bl.account_id
                     AND e.cost_center_id IS NOT DISTINCT FROM bl.cost_center_id
                     AND e.expense_date BETWEEN b.period_start AND b.period_end
                     AND e.status = 'POSTED'
               ), 0) - bl.amount_minor)::bigint AS variance_minor
        FROM projects.project_budget b
        JOIN projects.budget_line bl ON bl.budget_id = b.id
        JOIN projects.project p ON p.company_id = b.company_id AND p.id = b.project_id
        WHERE b.company_id = $1
          AND b.project_id = $2
          AND b.status = 'APPROVED'
        ORDER BY b.period_start, b.period_end, b.version_no DESC, bl.account_id, bl.cost_center_id
        "#,
    )
    .bind(user.0.company_id)
    .bind(project_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn create_budget(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(project_id): Path<Uuid>,
    Json(payload): Json<CreateBudget>,
) -> AppResult<(StatusCode, Json<BudgetWithLines>)> {
    require(&user.0, "projects:budgets:create")?;
    if payload.lines.is_empty() {
        return Err(AppError::Validation("budget requires at least one line".to_string()));
    }
    if payload.period_end < payload.period_start {
        return Err(AppError::Validation("period_end must be on/after period_start".to_string()));
    }

    let mut tx = state.pool.begin().await?;
    scoped_project(&mut tx, &user.0, project_id).await?;
    // Serialize budget version allocation per project.
    sqlx::query("SELECT id FROM projects.project WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(user.0.company_id)
        .bind(project_id)
        .fetch_one(&mut *tx)
        .await?;

    for line in &payload.lines {
        require_cost_center_in_company(&mut tx, user.0.company_id, line.cost_center_id).await?;
        if line.amount_minor < 0 {
            return Err(AppError::Validation("budget amounts cannot be negative".to_string()));
        }
        if line.control_action.as_deref().is_some_and(|action| !matches!(action, "STOP" | "WARN" | "IGNORE")) {
            return Err(AppError::Validation(
                "budget control_action must be STOP, WARN, or IGNORE".to_string(),
            ));
        }
        let account = yl_accounting::accounts::by_id(
            &mut tx,
            user.0.company_id,
            line.account_id,
        )
        .await?;
        if account.is_group {
            return Err(AppError::Validation(format!(
                "budget line account {} is a group",
                account.code
            )));
        }
    }

    let next_version = sqlx::query_scalar::<_, i64>(
        "SELECT COALESCE(MAX(version_no), 0)::bigint + 1 FROM projects.project_budget WHERE project_id = $1",
    )
    .bind(project_id)
    .fetch_one(&mut *tx)
    .await?;
    let version_no = i32::try_from(next_version)
        .map_err(|_| AppError::Validation("project budget version exceeds supported range".to_string()))?;

    let budget = sqlx::query_as::<_, Budget>(
        r#"
        INSERT INTO projects.project_budget
            (company_id, project_id, version_no, status, period_start, period_end)
        VALUES ($1, $2, $3, 'DRAFT', $4, $5)
        RETURNING id, company_id, project_id, version_no, status, period_start,
                  period_end, approved_by, approved_at, created_at
        "#,
    )
    .bind(user.0.company_id)
    .bind(project_id)
    .bind(version_no)
    .bind(payload.period_start)
    .bind(payload.period_end)
    .fetch_one(&mut *tx)
    .await?;

    for line in payload.lines {
        sqlx::query(
            r#"
            INSERT INTO projects.budget_line
                (budget_id, account_id, cost_center_id, amount_minor, control_action)
            VALUES ($1, $2, $3, $4, COALESCE($5, 'WARN'))
            "#,
        )
        .bind(budget.id)
        .bind(line.account_id)
        .bind(line.cost_center_id)
        .bind(line.amount_minor)
        .bind(line.control_action)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, after)
        VALUES ($1, $2, 'PROJECT_BUDGET_CREATED', 'PROJECT_BUDGET', $3,
                jsonb_build_object(
                    'project_id', to_jsonb($4::uuid), 'version_no', $5::integer,
                    'period_start', to_jsonb($6::date), 'period_end', to_jsonb($7::date), 'status', 'DRAFT'
                ))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(budget.id)
    .bind(project_id)
    .bind(version_no)
    .bind(payload.period_start)
    .bind(payload.period_end)
    .execute(&mut *tx)
    .await?;

    let result = budget_with_lines(&mut tx, user.0.company_id, project_id, budget.id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

pub async fn approve_budget(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((project_id, budget_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<BudgetWithLines>> {
    require(&user.0, "projects:approve")?;
    let mut tx = state.pool.begin().await?;
    scoped_project(&mut tx, &user.0, project_id).await?;

    // Project-level locking serializes approvals for the same project/period.
    sqlx::query("SELECT id FROM projects.project WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(user.0.company_id)
        .bind(project_id)
        .fetch_one(&mut *tx)
        .await?;

    let target = sqlx::query_as::<_, Budget>(
        r#"
        SELECT id, company_id, project_id, version_no, status, period_start,
               period_end, approved_by, approved_at, created_at
        FROM projects.project_budget
        WHERE company_id = $1 AND project_id = $2 AND id = $3
        FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .bind(project_id)
    .bind(budget_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("budget {budget_id}")))?;

    if target.status != "DRAFT" {
        return Err(AppError::Conflict(
            "only a DRAFT budget can be approved".to_string(),
        ));
    }

    // A new approved version supersedes the previous approved version for
    // exactly the same project and accounting period.
    let superseded = sqlx::query_as::<_, (Uuid, i32)>(
        r#"
        UPDATE projects.project_budget
        SET status = 'SUPERSEDED'
        WHERE company_id = $1
          AND project_id = $2
          AND period_start = $3
          AND period_end = $4
          AND status = 'APPROVED'
          AND id <> $5
        RETURNING id, version_no
        "#,
    )
    .bind(user.0.company_id)
    .bind(project_id)
    .bind(target.period_start)
    .bind(target.period_end)
    .bind(budget_id)
    .fetch_all(&mut *tx)
    .await?;

    for (superseded_id, superseded_version) in superseded {
        sqlx::query(
            r#"
            INSERT INTO core.audit_event
                (company_id, actor_id, action, entity_type, entity_id, before, after)
            VALUES ($1, $2, 'PROJECT_BUDGET_SUPERSEDED', 'PROJECT_BUDGET', $3,
                    jsonb_build_object('status', 'APPROVED', 'version_no', $4::integer),
                    jsonb_build_object('status', 'SUPERSEDED', 'version_no', $4::integer))
            "#,
        )
        .bind(user.0.company_id)
        .bind(user.0.user_id)
        .bind(superseded_id)
        .bind(superseded_version)
        .execute(&mut *tx)
        .await?;
    }

    let updated = sqlx::query(
        r#"
        UPDATE projects.project_budget
        SET status = 'APPROVED', approved_by = $4, approved_at = now()
        WHERE company_id = $1 AND project_id = $2 AND id = $3 AND status = 'DRAFT'
        "#,
    )
    .bind(user.0.company_id)
    .bind(project_id)
    .bind(budget_id)
    .bind(user.0.user_id)
    .execute(&mut *tx)
    .await?;

    if updated.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "budget is no longer in DRAFT status".to_string(),
        ));
    }

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'PROJECT_BUDGET_APPROVED', 'PROJECT_BUDGET', $3,
                jsonb_build_object('status', 'DRAFT', 'version_no', $4::integer,
                                   'period_start', to_jsonb($5::date), 'period_end', to_jsonb($6::date)),
                jsonb_build_object('status', 'APPROVED', 'version_no', $4,
                                   'period_start', $5, 'period_end', $6))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(budget_id)
    .bind(target.version_no)
    .bind(target.period_start)
    .bind(target.period_end)
    .execute(&mut *tx)
    .await?;

    let result = budget_with_lines(&mut tx, user.0.company_id, project_id, budget_id).await?;
    tx.commit().await?;
    Ok(Json(result))
}
#[cfg(test)]
mod project_patch_tests {
    use super::UpdateProject;

    #[test]
    fn nullable_project_patch_fields_distinguish_omitted_null_and_value() {
        let omitted: UpdateProject = serde_json::from_str("{}").expect("empty patch");
        assert!(omitted.manager_id.is_none());
        assert!(omitted.description.is_none());

        let cleared: UpdateProject = serde_json::from_str(
            r#"{"manager_id":null,"description":null}"#,
        )
        .expect("explicit null patch");
        assert!(matches!(cleared.manager_id, Some(None)));
        assert!(matches!(cleared.description, Some(None)));

        let set: UpdateProject = serde_json::from_str(
            r#"{"manager_id":"00000000-0000-0000-0000-000000000001","description":"site project"}"#,
        )
        .expect("value patch");
        assert!(matches!(set.manager_id, Some(Some(_))));
        assert!(matches!(set.description, Some(Some(value)) if value == "site project"));
    }
}
