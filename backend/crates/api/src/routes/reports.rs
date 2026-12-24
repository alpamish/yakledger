//! Financial statement endpoints. All figures come from posted GL lines.

use axum::extract::{Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use yl_accounting::model::{
    DashboardKpi, GeneralLedgerRow, ProjectPnl,
};
use yl_accounting::reconciliation::{
    reconcile_advances, reconcile_contractor_payable, reconcile_retention_payable,
    reconcile_salary_payable, reconcile_supplier_payable, reconcile_wallets, reconcile_employee_loans, full_reconciliation,
    SubledgerReconciliationLine,
};
use yl_core::errors::{AppError, AppResult};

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

#[derive(Debug, Clone, Serialize)]
pub struct ContractorReceivableSettlement {
    /// Raw contractor-level receivables aggregated before applying the rule.
    pub raw_receivable_minor: i64,
    /// Sum of each contractor's balance after the AFN 1,000 threshold.
    pub adjusted_receivable_minor: i64,
    pub adjustment_minor: i64,
}

async fn contractor_receivable_settlement(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
) -> AppResult<ContractorReceivableSettlement> {
    let (raw, adjusted) = sqlx::query_as::<_, (i64, i64)>(
        r#"
        SELECT
            COALESCE(SUM(contractor_total_minor), 0)::bigint AS raw_total,
            COALESCE(SUM(CASE WHEN contractor_total_minor < 100000
                              THEN 0 ELSE contractor_total_minor END), 0)::bigint AS adjusted_total
        FROM (
            SELECT contractor_id,
                   SUM(net_minor - paid_minor)::bigint AS contractor_total_minor
            FROM contractors.claim
            WHERE company_id = $1 AND status = 'POSTED'
            GROUP BY contractor_id
        ) contractor_balances
        "#,
    )
    .bind(company_id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(ContractorReceivableSettlement {
        raw_receivable_minor: raw,
        adjusted_receivable_minor: adjusted,
        adjustment_minor: raw - adjusted,
    })
}

fn default_from() -> NaiveDate {
    let today = Utc::now().date_naive();
    NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap_or(today)
}

fn reconciliation_snapshot_date(requested: Option<NaiveDate>, today: NaiveDate) -> AppResult<NaiveDate> {
    if requested.is_some_and(|date| date != today) {
        return Err(AppError::Validation(
            "historical reconciliation snapshots are not supported; this endpoint reports current subledger state".into(),
        ));
    }
    Ok(today)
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
    // Reconciliation currently compares live subledger balances with the
    // current posted GL. Do not label that live snapshot with an arbitrary
    // historical date until all subledgers support event-based as-of queries.
    let as_of = reconciliation_snapshot_date(query.as_of, Utc::now().date_naive())?;

    // Every subledger and GL query must describe the same committed database
    // state. Under READ COMMITTED, each SELECT can see a different snapshot if
    // payroll, payments, inventory, or journals commit during report generation.
    // A read-only REPEATABLE READ transaction gives the entire report one snapshot.
    let mut tx = state.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let report = full_reconciliation(&mut tx, user.0.company_id, as_of).await?;
    let contractor_settlement =
        contractor_receivable_settlement(&mut tx, user.0.company_id).await?;
    tx.commit().await?;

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
        Ok(Json(serde_json::json!({
            "as_of": report.as_of,
            "snapshot_basis": "current_posted_subledger_state",
            "lines": report.lines,
            "reconciled": report.reconciled,
            "contractor_receivable_settlement": contractor_settlement,
        })).into_response())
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
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let line = reconcile_contractor_payable(&mut conn, user.0.company_id).await?;
    let settlement = contractor_receivable_settlement(&mut conn, user.0.company_id).await?;
    let mut response = serde_json::to_value(line)?;
    response["contractor_receivable_settlement"] = serde_json::to_value(settlement)?;
    Ok(Json(response))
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

pub async fn reconciliation_employee_loans(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<SubledgerReconciliationLine>> {
    require(&user.0, "reports:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(reconcile_employee_loans(&mut conn, user.0.company_id).await?))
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

#[cfg(test)]
mod reconciliation_snapshot_tests {
    use super::reconciliation_snapshot_date;
    use chrono::NaiveDate;

    #[test]
    fn current_reconciliation_rejects_historical_as_of_labels() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        assert_eq!(reconciliation_snapshot_date(None, today).unwrap(), today);
        assert_eq!(reconciliation_snapshot_date(Some(today), today).unwrap(), today);
        let yesterday = NaiveDate::from_ymd_opt(2026, 12, 6).unwrap();
        assert!(reconciliation_snapshot_date(Some(yesterday), today).is_err());
    }
}
