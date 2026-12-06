//! Financial statement endpoints. All figures come from posted GL lines.

use axum::extract::{Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{Datelike, NaiveDate, Utc};
use serde::Deserialize;
use uuid::Uuid;

use yl_accounting::model::{
    DashboardKpi, GeneralLedgerRow, ProjectPnl,
};
use yl_accounting::reconciliation::{
    reconcile_advances, reconcile_contractor_payable, reconcile_retention_payable,
    reconcile_salary_payable, reconcile_supplier_payable, reconcile_wallets, full_reconciliation,
    SubledgerReconciliationLine,
};
use yl_core::errors::AppResult;

use crate::app::AppState;
use crate::auth_ext::{require, require_company_wide_project_scope, CurrentUser};

#[derive(Debug, Deserialize)]
pub struct DateRangeQuery {
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub format: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AsOfQuery {
    pub as_of: Option<NaiveDate>,
    pub format: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GeneralLedgerQuery {
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub account_id: Option<Uuid>,
}

fn default_from() -> NaiveDate {
    let today = Utc::now().date_naive();
    NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap_or(today)
}

/// Return CSV or JSON based on the `format` query parameter. When `format=csv`
/// the body is the provided CSV string with `text/csv` content type and a
/// `Content-Disposition: attachment` header; otherwise the JSON value is
/// returned as `application/json`.
fn csv_or_json(format: Option<&str>, csv_body: String, json: Json<impl serde::Serialize>) -> Response {
    if format == Some("csv") {
        (
            [
                (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=\"report.csv\"",
                ),
            ],
            csv_body,
        )
            .into_response()
    } else {
        json.into_response()
    }
}

pub async fn trial_balance(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<DateRangeQuery>,
) -> AppResult<Response> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let from = query.from.unwrap_or_else(default_from);
    let to = query.to.unwrap_or_else(|| Utc::now().date_naive());

    let mut conn = state.pool.acquire().await?;
    let report =
        yl_accounting::reports::trial_balance(&mut conn, user.0.company_id, from, to).await?;
    Ok(csv_or_json(query.format.as_deref(), report.to_csv(), Json(report)))
}

pub async fn income_statement(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<DateRangeQuery>,
) -> AppResult<Response> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let from = query.from.unwrap_or_else(default_from);
    let to = query.to.unwrap_or_else(|| Utc::now().date_naive());

    let mut conn = state.pool.acquire().await?;
    let report =
        yl_accounting::reports::income_statement(&mut conn, user.0.company_id, from, to).await?;
    Ok(csv_or_json(query.format.as_deref(), report.to_csv(), Json(report)))
}

pub async fn balance_sheet(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<AsOfQuery>,
) -> AppResult<Response> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let as_of = query.as_of.unwrap_or_else(|| Utc::now().date_naive());

    let mut conn = state.pool.acquire().await?;
    let report = yl_accounting::reports::balance_sheet(&mut conn, user.0.company_id, as_of).await?;
    Ok(csv_or_json(query.format.as_deref(), report.to_csv(), Json(report)))
}

pub async fn project_pnl(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<DateRangeQuery>,
) -> AppResult<Json<ProjectPnl>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let from = query.from.unwrap_or_else(default_from);
    let to = query.to.unwrap_or_else(|| Utc::now().date_naive());

    let mut conn = state.pool.acquire().await?;
    let report =
        yl_accounting::reports::project_pnl(&mut conn, user.0.company_id, from, to).await?;
    Ok(Json(report))
}

pub async fn general_ledger(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<GeneralLedgerQuery>,
) -> AppResult<Json<Vec<GeneralLedgerRow>>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let from = query.from.unwrap_or_else(default_from);
    let to = query.to.unwrap_or_else(|| Utc::now().date_naive());

    let mut conn = state.pool.acquire().await?;
    let rows = yl_accounting::reports::general_ledger(
        &mut conn,
        user.0.company_id,
        from,
        to,
        query.account_id,
    )
    .await?;
    Ok(Json(rows))
}

/// ── Dashboard KPIs ──────────────────────────────────────────────────────────

pub async fn kpis(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<DateRangeQuery>,
) -> AppResult<Json<DashboardKpi>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let from = query.from.unwrap_or_else(default_from);
    let to = query.to.unwrap_or_else(|| Utc::now().date_naive());

    let mut conn = state.pool.acquire().await?;
    let kpis =
        yl_accounting::reports::dashboard_kpis(&mut conn, user.0.company_id, from, to).await?;
    Ok(Json(kpis))
}

// ── Subledger reconciliation ────────────────────────────────────────────────


pub async fn reconciliation_full(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<AsOfQuery>,
) -> AppResult<Response> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let as_of = query.as_of.unwrap_or_else(|| Utc::now().date_naive());

    let mut conn = state.pool.acquire().await?;
    let report = full_reconciliation(&mut conn, user.0.company_id, as_of).await?;

    if query.format.as_deref() == Some("csv") {
        Ok((
            [
                (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
                (
                    header::CONTENT_DISPOSITION,
                    &format!("attachment; filename=\"reconciliation-{as_of}.csv\"")[..],
                ),
            ],
            report.to_csv(),
        )
            .into_response())
    } else {
        Ok(Json(report).into_response())
    }
}

pub async fn reconciliation_supplier(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<SubledgerReconciliationLine>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        reconcile_supplier_payable(&mut conn, user.0.company_id).await?,
    ))
}

pub async fn reconciliation_contractor(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<SubledgerReconciliationLine>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        reconcile_contractor_payable(&mut conn, user.0.company_id).await?,
    ))
}

pub async fn reconciliation_retention(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<SubledgerReconciliationLine>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        reconcile_retention_payable(&mut conn, user.0.company_id).await?,
    ))
}

pub async fn reconciliation_salary(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<SubledgerReconciliationLine>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        reconcile_salary_payable(&mut conn, user.0.company_id).await?,
    ))
}

pub async fn reconciliation_advances(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<Vec<SubledgerReconciliationLine>>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(reconcile_advances(&mut conn, user.0.company_id).await?))
}

pub async fn reconciliation_wallets(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<Vec<SubledgerReconciliationLine>>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(reconcile_wallets(&mut conn, user.0.company_id).await?))
}
