//! Chart of accounts, role mappings, fiscal years, and periods.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{Datelike, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use yl_accounting::model::{AccountingPeriod, Account, FiscalYear};
use yl_core::account_role::AccountRole;
use yl_core::errors::AppResult;

use crate::app::AppState;
use crate::auth_ext::{require, require_company_wide_project_scope, CurrentUser};

#[derive(Debug, Deserialize)]
pub struct CreateAccount {
    pub code: String,
    pub name: String,
    pub root_type: String,
    pub account_type: Option<String>,
    pub parent_id: Option<Uuid>,
    pub is_group: Option<bool>,
    pub currency: Option<String>,
}

pub async fn list_accounts(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<Vec<Account>>> {
    require(&user.0, "accounting:view")?;
    let mut conn = state.pool.acquire().await?;
    let rows = yl_accounting::accounts::list(&mut conn, user.0.company_id).await?;
    Ok(Json(rows))
}

pub async fn create_account(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateAccount>,
) -> AppResult<(StatusCode, Json<Account>)> {
    require(&user.0, "accounting:accounts:create")?;
    require_company_wide_project_scope(&user.0)?;

    let account_type = payload.account_type.unwrap_or_else(|| "GENERAL".to_string());
    let account = {
        let mut conn = state.pool.acquire().await?;
        yl_accounting::accounts::create(
            &mut conn,
            user.0.company_id,
            yl_accounting::accounts::NewAccount {
                code: payload.code.trim(),
                name: payload.name.trim(),
                root_type: payload.root_type.trim(),
                account_type: &account_type,
                parent_id: payload.parent_id,
                is_group: payload.is_group.unwrap_or(false),
                currency: payload.currency.as_deref(),
            },
        )
        .await?
    };

    Ok((StatusCode::CREATED, Json(account)))
}

#[derive(Debug, Clone, Serialize)]
pub struct RoleMapping {
    pub role: String,
    pub account_id: Uuid,
    pub account_code: String,
    pub account_name: String,
}

pub async fn role_mappings(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<Vec<RoleMapping>>> {
    require(&user.0, "accounting:view")?;
    let mut conn = state.pool.acquire().await?;
    let mut mappings = Vec::with_capacity(AccountRole::ALL.len());
    for role in AccountRole::ALL {
        let account =
            yl_accounting::accounts::resolve_role(&mut conn, user.0.company_id, *role).await?;
        mappings.push(RoleMapping {
            role: role.as_str().to_string(),
            account_id: account.id,
            account_code: account.code,
            account_name: account.name,
        });
    }
    Ok(Json(mappings))
}

// ── Fiscal years and periods ────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateFiscalYear {
    pub year: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct PeriodQuery {
    pub fiscal_year_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct PeriodStatusRequest {
    pub status: String,
}

pub async fn list_fiscal_years(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<Vec<FiscalYear>>> {
    require(&user.0, "accounting:view")?;
    let mut conn = state.pool.acquire().await?;
    let rows = yl_accounting::periods::list_years(&mut conn, user.0.company_id).await?;
    Ok(Json(rows))
}

pub async fn create_fiscal_year(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateFiscalYear>,
) -> AppResult<(StatusCode, Json<FiscalYear>)> {
    require(&user.0, "accounting:accounts:create")?;
    require_company_wide_project_scope(&user.0)?;
    let year = payload.year.unwrap_or_else(|| Utc::now().year());
    let mut conn = state.pool.acquire().await?;
    let fiscal_year = yl_accounting::periods::ensure_year(&mut conn, user.0.company_id, year).await?;
    Ok((StatusCode::CREATED, Json(fiscal_year)))
}

pub async fn list_periods(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<PeriodQuery>,
) -> AppResult<Json<Vec<AccountingPeriod>>> {
    require(&user.0, "accounting:view")?;
    let mut conn = state.pool.acquire().await?;
    let rows = yl_accounting::periods::list_periods(
        &mut conn,
        user.0.company_id,
        query.fiscal_year_id,
    )
    .await?;
    Ok(Json(rows))
}

pub async fn set_period_status(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(period_id): Path<Uuid>,
    Json(payload): Json<PeriodStatusRequest>,
) -> AppResult<Json<AccountingPeriod>> {
    require(&user.0, "accounting:periods:manage")?;
    require_company_wide_project_scope(&user.0)?;
    let mut tx = state.pool.begin().await?;
    let period = yl_accounting::periods::set_status(
        &mut tx,
        user.0.company_id,
        period_id,
        &payload.status.to_ascii_uppercase(),
        user.0.user_id,
    )
    .await?;

    let audit = yl_core::audit::AuditEvent::new("period.status_changed", "accounting_period")
        .entity(period.id)
        .before_after(None, Some(serde_json::json!({ "status": period.status })));
    yl_core::audit::record(&mut *tx, user.0.company_id, Some(user.0.user_id), audit).await?;

    tx.commit().await?;
    Ok(Json(period))
}
