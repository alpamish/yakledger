//! Contractor claims: lifecycle DRAFT→SUBMITTED→VERIFIED→FINANCE_REVIEW→POSTED,
//! retention, advance recovery, deductions, and wallet/cash settlement.
//! Posting follows docs/architecture/09_ACCOUNTING_ENGINE_DESIGN.md section 6.3.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};
use yl_core::{percent_of_minor, Currency, MoneyMinor};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType, PartyRef};

use crate::app::AppState;
use crate::auth_ext::{require, require_project_dimensions, validate_project_dimensions_in_company, CurrentUser};
use crate::routes::contractors::{compliance_blockers, fetch_contractor};
use crate::routes::journals::ReverseJournal;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Claim {
    pub id: Uuid,
    pub company_id: Uuid,
    pub claim_no: String,
    pub contract_id: Uuid,
    pub contractor_id: Uuid,
    pub project_id: Uuid,
    pub cost_center_id: Option<Uuid>,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub status: String,
    pub gross_minor: i64,
    pub retention_percent: rust_decimal::Decimal,
    pub retention_minor: i64,
    pub advance_recovery_minor: i64,
    pub deductions_minor: i64,
    pub net_minor: i64,
    pub paid_minor: i64,
    pub retention_released_minor: i64,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ClaimLine {
    pub id: Uuid,
    pub claim_id: Uuid,
    pub line_no: i32,
    pub account_id: Uuid,
    pub account_code: String,
    pub account_name: String,
    pub description: Option<String>,
    pub amount_minor: i64,
    pub cost_center_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ClaimDeduction {
    pub id: Uuid,
    pub claim_id: Uuid,
    pub line_no: i32,
    pub account_id: Uuid,
    pub account_code: String,
    pub account_name: String,
    pub description: Option<String>,
    pub amount_minor: i64,
    pub cost_center_id: Option<Uuid>,
    pub equipment_issue_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct ClaimLineRequest {
    pub line_no: i32,
    pub account_id: Uuid,
    pub description: Option<String>,
    pub amount_minor: i64,
    pub cost_center_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct ClaimDeductionRequest {
    pub line_no: i32,
    pub account_id: Uuid,
    pub description: Option<String>,
    pub amount_minor: i64,
    pub cost_center_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct CreateClaim {
    pub contract_id: Uuid,
    pub project_id: Uuid,
    pub cost_center_id: Option<Uuid>,
    pub claim_no: Option<String>,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub retention_percent: Option<rust_decimal::Decimal>,
    pub retention_minor: Option<i64>,
    pub advance_recovery_percent: Option<rust_decimal::Decimal>,
    pub lines: Vec<ClaimLineRequest>,
    pub deductions: Vec<ClaimDeductionRequest>,
    #[serde(default)]
    pub equipment_issue_ids: Vec<Uuid>,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ClaimQuery {
    pub status: Option<String>,
    pub contractor_id: Option<Uuid>,
    pub project_id: Option<Uuid>,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ClaimAction {
    pub action_date: Option<NaiveDate>,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PayClaim {
    pub claim_id: Uuid,
    pub payment_date: Option<NaiveDate>,
    /// Amount to settle now. Defaults to the outstanding balance.
    pub amount_minor: Option<i64>,
    /// Exactly one funding source for the payment.
    pub cash_account_code: Option<String>,
    pub wallet_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReleaseRetention {
    pub release_date: Option<NaiveDate>,
    pub amount_minor: i64,
    pub reason: Option<String>,
    pub idempotency_key: String,
}

#[derive(Debug, sqlx::FromRow)]
struct AdvanceRow {
    id: Uuid,
    amount_minor: i64,
    recovered_minor: i64,
    status: String,
}

fn validate_open_advance(advance: &AdvanceRow) -> AppResult<()> {
    let valid = advance.amount_minor > 0
        && match advance.status.as_str() {
            "OPEN" => advance.recovered_minor == 0,
            "PARTIALLY_RECOVERED" => {
                advance.recovered_minor > 0 && advance.recovered_minor < advance.amount_minor
            }
            _ => false,
        };
    if !valid {
        return Err(AppError::Conflict(
            "contractor advance balance and status disagree; reconcile before claim posting".into(),
        ));
    }
    Ok(())
}

/// Fetch only advances belonging to the claim's project and, when assigned,
/// its contract. Unassigned advances remain eligible for that project's claims.
async fn open_advances_for_claim(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    contractor_id: Uuid,
    project_id: Uuid,
    contract_id: Option<Uuid>,
) -> AppResult<Vec<AdvanceRow>> {
    Ok(sqlx::query_as::<_, AdvanceRow>(
        r#"
        SELECT id, amount_minor, recovered_minor, status
        FROM contractors.contractor_advance
        WHERE company_id = $1
          AND contractor_id = $2
          AND project_id = $3
          AND (contract_id IS NULL OR contract_id = $4)
          AND status IN ('OPEN','PARTIALLY_RECOVERED')
        ORDER BY advance_date ASC, id ASC
        FOR UPDATE
        "#,
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(project_id)
    .bind(contract_id)
    .fetch_all(&mut *conn)
    .await?)
}

async fn claim_by_id(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<Claim> {
    sqlx::query_as::<_, Claim>(
        "SELECT * FROM contractors.claim WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("claim {id}")))
}

/// Serialize claim state transitions for a single claim row.
async fn lock_claim(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<()> {
    sqlx::query("SELECT 1 FROM contractors.claim WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(company_id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("claim {id}")))?;
    Ok(())
}

async fn claim_lines(conn: &mut sqlx::PgConnection, claim_id: Uuid) -> AppResult<Vec<ClaimLine>> {
    let rows = sqlx::query_as::<_, ClaimLine>(
        r#"
        SELECT jl.id, jl.claim_id, jl.line_no, jl.account_id,
               a.code AS account_code, a.name AS account_name,
               jl.description, jl.amount_minor, jl.cost_center_id
        FROM contractors.claim_line jl
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE jl.claim_id = $1
        ORDER BY jl.line_no
        "#,
    )
    .bind(claim_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

async fn claim_deductions(
    conn: &mut sqlx::PgConnection,
    claim_id: Uuid,
) -> AppResult<Vec<ClaimDeduction>> {
    let rows = sqlx::query_as::<_, ClaimDeduction>(
        r#"
        SELECT jd.id, jd.claim_id, jd.line_no, jd.account_id,
               a.code AS account_code, a.name AS account_name,
               jd.description, jd.amount_minor, jd.cost_center_id,
               jd.equipment_issue_id
        FROM contractors.claim_deduction jd
        JOIN accounting.account a ON a.id = jd.account_id
        WHERE jd.claim_id = $1
        ORDER BY jd.line_no
        "#,
    )
    .bind(claim_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

fn ordered_unique_equipment_issue_ids(mut issue_ids: Vec<Uuid>) -> AppResult<Vec<Uuid>> {
    issue_ids.sort_unstable();
    if issue_ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(AppError::Validation(
            "claim contains a duplicate equipment issue".into(),
        ));
    }
    Ok(issue_ids)
}

pub async fn create_claim(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateClaim>,
) -> AppResult<(StatusCode, Json<Claim>)> {
    require(&user.0, "contractors:claims:create")?;

    if payload.period_end < payload.period_start {
        return Err(AppError::Validation("period_end must be >= period_start".into()));
    }
    if payload.lines.is_empty() {
        return Err(AppError::Validation("claim requires at least one line".into()));
    }

    let mut tx = state.pool.begin().await?;
    require_project_dimensions(&mut tx, &user.0, Some(payload.project_id), payload.cost_center_id).await?;
    for line in &payload.lines {
        validate_project_dimensions_in_company(&mut tx, user.0.company_id, Some(payload.project_id), line.cost_center_id).await?;
    }
    for deduction in &payload.deductions {
        validate_project_dimensions_in_company(&mut tx, user.0.company_id, Some(payload.project_id), deduction.cost_center_id).await?;
    }

    #[derive(sqlx::FromRow)]
    struct ContractRow {
        contractor_id: Uuid,
        project_id: Uuid,
        retention_percent: rust_decimal::Decimal,
    }

    let contract = sqlx::query_as::<_, ContractRow>(
        "SELECT contractor_id, project_id, retention_percent FROM contractors.contract WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(payload.contract_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("contract {}", payload.contract_id)))?;

    if contract.project_id != payload.project_id {
        return Err(AppError::Validation("claim project must match its contract project".into()));
    }
    let contractor_id = contract.contractor_id;
    let _contractor = fetch_contractor(&mut tx, user.0.company_id, contractor_id).await?;

    let claim_no = match payload.claim_no.as_deref() {
        Some(n) => n.to_string(),
        None => {
            yl_accounting::posting::next_sequence(
                &mut *tx,
                user.0.company_id,
                "claim",
                "CLM-",
                6,
            )
            .await?
        }
    };

    let gross_minor = payload.gross_from_lines()?;
    let retention_percent = payload.retention_percent.unwrap_or(contract.retention_percent);
    if retention_percent < rust_decimal::Decimal::ZERO
        || retention_percent > rust_decimal::Decimal::ONE_HUNDRED
    {
        return Err(AppError::Validation("retention_percent must be between 0 and 100".into()));
    }
    let retention_minor = match payload.retention_minor {
        Some(value) => value,
        None => percent_of_minor(gross_minor, retention_percent)
            .map_err(|error| AppError::Validation(format!("retention calculation failed: {error}")))?,
    };
    if retention_minor < 0 || retention_minor > gross_minor {
        return Err(AppError::Validation("retention_minor must be between zero and claim gross".into()));
    }

    let claim = sqlx::query_as::<_, Claim>(
        r#"
        INSERT INTO contractors.claim
            (company_id, claim_no, contract_id, contractor_id, project_id,
             cost_center_id, period_start, period_end, status, gross_minor,
             retention_percent, retention_minor, advance_recovery_minor,
             deductions_minor, net_minor, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'DRAFT', $9, $10, $11, 0, 0, 0, $12)
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(&claim_no)
    .bind(payload.contract_id)
    .bind(contractor_id)
    .bind(payload.project_id)
    .bind(payload.cost_center_id)
    .bind(payload.period_start)
    .bind(payload.period_end)
    .bind(gross_minor)
    .bind(retention_percent)
    .bind(retention_minor)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    for line in payload.lines {
        yl_accounting::accounts::by_id(&mut *tx, user.0.company_id, line.account_id).await?;
        sqlx::query(
            r#"
            INSERT INTO contractors.claim_line
                (company_id, claim_id, line_no, account_id, description, amount_minor, cost_center_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            "#,
        )
        .bind(user.0.company_id)
        .bind(claim.id)
        .bind(line.line_no)
        .bind(line.account_id)
        .bind(&line.description)
        .bind(line.amount_minor)
        .bind(line.cost_center_id)
        .execute(&mut *tx)
        .await?;
    }

    for deduction in payload.deductions {
        yl_accounting::accounts::by_id(&mut *tx, user.0.company_id, deduction.account_id).await?;
        sqlx::query(
            r#"
            INSERT INTO contractors.claim_deduction
                (company_id, claim_id, line_no, account_id, description, amount_minor, cost_center_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            "#,
        )
        .bind(user.0.company_id)
        .bind(claim.id)
        .bind(deduction.line_no)
        .bind(deduction.account_id)
        .bind(&deduction.description)
        .bind(deduction.amount_minor)
        .bind(deduction.cost_center_id)
        .execute(&mut *tx)
        .await?;
    }

    // Attach equipment issues as auditable contractor deductions. The stock
    // issue already posted its inventory credit and expense debit; this claim
    // entry offsets that original expense account and reduces contractor AP.
    let mut next_deduction_line: i32 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(line_no), 0)::int + 1 FROM contractors.claim_deduction WHERE company_id = $1 AND claim_id = $2",
    )
    .bind(user.0.company_id)
    .bind(claim.id)
    .fetch_one(&mut *tx)
    .await?;

    #[derive(sqlx::FromRow)]
    struct EquipmentIssueForClaim {
        id: Uuid,
        contractor_id: Option<Uuid>,
        issue_date: NaiveDate,
        recoverable_minor: i64,
        project_id: Option<Uuid>,
        cost_center_id: Option<Uuid>,
        account_id: Option<Uuid>,
        debit_line_count: i64,
        stock_journal_id: Option<Uuid>,
        stock_value_minor: Option<i64>,
        source_valid: bool,
    }

    // Claims can attach issues from different contracts. Sort before acquiring
    // issue row locks so concurrent claims cannot deadlock by supplying the same
    // issue set in opposite request order.
    let equipment_issue_ids = ordered_unique_equipment_issue_ids(payload.equipment_issue_ids)?;
    for issue_id in equipment_issue_ids {
        let issue = sqlx::query_as::<_, EquipmentIssueForClaim>(
            r#"
            SELECT ei.id, ei.contractor_id, ei.issue_date, ei.recoverable_minor,
                   sm.project_id, sm.cost_center_id,
                   (SELECT jl.account_id
                      FROM accounting.journal_line jl
                     WHERE jl.company_id = sm.company_id
                       AND jl.journal_id = sm.journal_id
                       AND jl.debit_minor > 0
                     ORDER BY jl.line_no
                     LIMIT 1) AS account_id,
                   (SELECT COUNT(*)::bigint
                      FROM accounting.journal_line jl
                     WHERE jl.company_id = sm.company_id
                       AND jl.journal_id = sm.journal_id
                       AND jl.debit_minor > 0) AS debit_line_count,
                   sm.journal_id AS stock_journal_id,
                   sm.value_minor AS stock_value_minor,
                   COALESCE(
                       ei.settlement_mode = 'CONTRACTOR_DEDUCTION'
                       AND ei.reversed_at IS NULL
                       AND sm.movement_type = 'ISSUE'
                       AND sm.quantity < 0
                       AND sm.value_minor < 0
                       AND sm.source_type = 'STOCK_ISSUE'
                       AND je.source_type = 'STOCK_ISSUE'
                       AND je.source_id = sm.source_id
                       AND je.status = 'POSTED'
                       AND je.posted_at IS NOT NULL,
                       FALSE
                   ) AS source_valid
            FROM inventory.equipment_issue ei
            JOIN inventory.stock_move sm
              ON sm.company_id = ei.company_id AND sm.id = ei.stock_move_id
            LEFT JOIN accounting.journal_entry je
              ON je.company_id = sm.company_id AND je.id = sm.journal_id
            WHERE ei.company_id = $1 AND ei.id = $2
              AND ei.settlement_mode = 'CONTRACTOR_DEDUCTION'
              AND ei.settled_claim_id IS NULL
              AND ei.reversed_at IS NULL
            FOR UPDATE OF ei
            "#,
        )
        .bind(user.0.company_id)
        .bind(issue_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::Conflict(format!("equipment issue {issue_id} is unavailable or already settled")))?;

        if issue.contractor_id != Some(contractor_id)
            || issue.project_id != Some(payload.project_id)
            || issue.issue_date < payload.period_start
            || issue.issue_date > payload.period_end
            || issue.recoverable_minor <= 0
        {
            return Err(AppError::Validation(format!(
                "equipment issue {issue_id} does not match this claim's contractor, project, or period"
            )));
        }
        if !issue.source_valid {
            return Err(AppError::Conflict(format!(
                "equipment issue {issue_id} does not match an active contractor source and posted STOCK_ISSUE journal; manual reconciliation required"
            )));
        }
        if issue.debit_line_count != 1 {
            return Err(AppError::Conflict(format!(
                "equipment issue {issue_id} has no unambiguous stock issue debit account; manual reconciliation required"
            )));
        }
        let account_id = issue.account_id.ok_or_else(|| AppError::Conflict(format!(
            "equipment issue {issue_id} has no stock issue debit account; manual reconciliation required"
        )))?;
        let stock_journal_id = issue.stock_journal_id.ok_or_else(|| AppError::Conflict(format!(
            "equipment issue {issue_id} stock movement has no journal; manual reconciliation required"
        )))?;
        let stock_value_minor = issue.stock_value_minor.ok_or_else(|| AppError::Conflict(format!(
            "equipment issue {issue_id} stock movement has no value; manual reconciliation required"
        )))?;
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx,
            user.0.company_id,
            stock_journal_id,
            stock_value_minor,
        )
        .await?;
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            issue.project_id,
            issue.cost_center_id,
        )
        .await?;

        let updated = sqlx::query(
            r#"
            UPDATE inventory.equipment_issue
            SET settled_claim_id = $1, version = version + 1
            WHERE company_id = $2 AND id = $3 AND settled_claim_id IS NULL
            "#,
        )
        .bind(claim.id)
        .bind(user.0.company_id)
        .bind(issue.id)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() != 1 {
            return Err(AppError::Conflict("equipment issue was settled concurrently".into()));
        }

        sqlx::query(
            r#"
            INSERT INTO contractors.claim_deduction
                (company_id, claim_id, line_no, account_id, description,
                 amount_minor, cost_center_id, equipment_issue_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            "#,
        )
        .bind(user.0.company_id)
        .bind(claim.id)
        .bind(next_deduction_line)
        .bind(account_id)
        .bind(format!("Equipment consumption recovery — issue {}", issue.id))
        .bind(issue.recoverable_minor)
        .bind(issue.cost_center_id)
        .bind(issue.id)
        .execute(&mut *tx)
        .await?;
        next_deduction_line += 1;
    }

    let _ = claim_lines(&mut tx, claim.id).await?;
    tx.commit().await?;

    let mut conn = state.pool.acquire().await?;
    let claim = claim_by_id(&mut conn, user.0.company_id, claim.id).await?;
    Ok((StatusCode::CREATED, Json(claim)))
}

pub async fn list_claims(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ClaimQuery>,
) -> AppResult<Json<Vec<Claim>>> {
    require(&user.0, "contractors:claims:view")?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, Claim>(
        r#"
        SELECT * FROM contractors.claim
        WHERE company_id = $1
          AND EXISTS (
                SELECT 1 FROM projects.project p
                WHERE p.company_id = contractors.claim.company_id AND p.id = contractors.claim.project_id
          )
          AND (cost_center_id IS NULL OR EXISTS (
                SELECT 1 FROM projects.cost_center cc
                WHERE cc.company_id = contractors.claim.company_id AND cc.id = contractors.claim.cost_center_id
          ))
          AND ($2::text IS NULL OR status = $3)
          AND ($4::uuid IS NULL OR contractor_id = $5)
          AND ($6::uuid IS NULL OR project_id = $7)
          AND ($8::date IS NULL OR period_end >= $9)
          AND ($10::date IS NULL OR period_start <= $11)
          AND ($13::boolean OR project_id = ANY($14))
        ORDER BY period_end DESC, claim_no DESC LIMIT $12
        "#,
    )
    .bind(user.0.company_id)
    .bind(query.status.clone())
    .bind(query.status.clone())
    .bind(query.contractor_id)
    .bind(query.contractor_id)
    .bind(query.project_id)
    .bind(query.project_id)
    .bind(query.from)
    .bind(query.from)
    .bind(query.to)
    .bind(query.to)
    .bind(limit)
    .bind(user.0.project_scope.all)
    .bind(&user.0.project_scope.ids)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn get_claim(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "contractors:claims:view")?;
    let mut conn = state.pool.acquire().await?;
    let claim = claim_by_id(&mut conn, user.0.company_id, id).await?;
    require_project_dimensions(&mut conn, &user.0, Some(claim.project_id), claim.cost_center_id).await?;
    let lines = claim_lines(&mut conn, id).await?;
    let deductions = claim_deductions(&mut conn, id).await?;
    for line in &lines {
        validate_project_dimensions_in_company(&mut conn, user.0.company_id, Some(claim.project_id), line.cost_center_id).await?;
    }
    for deduction in &deductions {
        validate_project_dimensions_in_company(&mut conn, user.0.company_id, Some(claim.project_id), deduction.cost_center_id).await?;
    }
    Ok(Json(serde_json::json!({
        "claim": claim,
        "lines": lines,
        "deductions": deductions,
    })))
}

pub async fn submit_claim(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ClaimAction>,
) -> AppResult<Json<Claim>> {
    require(&user.0, "contractors:claims:approve")?;
    claim_action(&state, user, id, "SUBMITTED", payload.action_date, payload.reason).await
}

pub async fn verify_claim(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ClaimAction>,
) -> AppResult<Json<Claim>> {
    require(&user.0, "contractors:claims:approve")?;
    claim_action(&state, user, id, "VERIFIED", payload.action_date, payload.reason).await
}

pub async fn finance_review_claim(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ClaimAction>,
) -> AppResult<Json<Claim>> {
    require(&user.0, "contractors:claims:approve")?;
    claim_action(&state, user, id, "FINANCE_REVIEW", payload.action_date, payload.reason).await
}

async fn claim_action(
    state: &AppState,
    user: CurrentUser,
    id: Uuid,
    target_status: &'static str,
    action_date: Option<NaiveDate>,
    _reason: Option<String>,
) -> AppResult<Json<Claim>> {
    let date = action_date.unwrap_or_else(|| Utc::now().date_naive());
    let mut tx = state.pool.begin().await?;

    let claim = claim_by_id(&mut tx, user.0.company_id, id).await?;
    require_project_dimensions(&mut tx, &user.0, Some(claim.project_id), claim.cost_center_id).await?;
    let allowed = match claim.status.as_str() {
        "DRAFT" => target_status == "SUBMITTED",
        "SUBMITTED" => target_status == "VERIFIED",
        "VERIFIED" => target_status == "FINANCE_REVIEW",
        "FINANCE_REVIEW" => target_status == "FINANCE_REVIEW",
        _ => false,
    };
    if !allowed {
        return Err(AppError::Conflict(format!(
            "claim {} cannot move from {} to {}",
            claim.claim_no, claim.status, target_status
        )));
    }

    let timestamp_col = match target_status {
        "SUBMITTED" => "submitted_at",
        "VERIFIED" => "verified_at",
        "FINANCE_REVIEW" => "finance_reviewed_at",
        _ => "updated_at",
    };

    let claim = sqlx::query_as::<_, Claim>(
        &format!(
            "UPDATE contractors.claim SET status = $3, {ts} = $4, updated_at = now(), version = version + 1 \
             WHERE company_id = $1 AND id = $2 RETURNING *",
            ts = timestamp_col
        ),
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(target_status)
    .bind(date)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(claim))
}

pub async fn post_claim(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ClaimAction>,
) -> AppResult<Json<Claim>> {
    require(&user.0, "contractors:claims:approve")?;

    let date = payload.action_date.unwrap_or_else(|| Utc::now().date_naive());
    let currency = Currency::AFN;

    let mut tx = state.pool.begin().await?;

    lock_claim(&mut tx, user.0.company_id, id).await?;
    let claim = claim_by_id(&mut tx, user.0.company_id, id).await?;
    if claim.reversal_journal_id.is_some() || claim.reversed_at.is_some() || claim.reversal_reason.is_some() {
        return Err(AppError::Conflict("claim already has reversal identity".into()));
    }
    require_project_dimensions(&mut tx, &user.0, Some(claim.project_id), claim.cost_center_id).await?;
    if claim.status != "FINANCE_REVIEW" {
        return Err(AppError::Conflict(format!(
            "claim {} must be in FINANCE_REVIEW before posting (current {})",
            claim.claim_no, claim.status
        )));
    }
    let contractor = fetch_contractor(&mut tx, user.0.company_id, claim.contractor_id).await?;
    if contractor.status != "ACTIVE" {
        return Err(AppError::Conflict(format!(
            "contractor {} is {}",
            contractor.name, contractor.status
        )));
    }
    let blockers = compliance_blockers(&mut tx, user.0.company_id, claim.contractor_id, date).await?;
    if !blockers.is_empty() {
        let types: Vec<&str> = blockers.iter().map(|d| d.doc_type.as_str()).collect();
        return Err(AppError::Conflict(format!(
            "compliance blocked: expired {} documents",
            types.join(", ")
        )));
    }


    // Load the persisted claim detail inside the posting transaction and
    // revalidate every line dimension; never trust a prior read or payload.
    let lines = claim_lines(&mut tx, claim.id).await?;
    let deductions = claim_deductions(&mut tx, claim.id).await?;
    let (foreign_claim_lines, foreign_claim_deductions): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*)::bigint FROM contractors.claim_line WHERE claim_id = $1 AND company_id <> $2),
            (SELECT COUNT(*)::bigint FROM contractors.claim_deduction WHERE claim_id = $1 AND company_id <> $2)
        "#,
    )
    .bind(claim.id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_claim_lines > 0 || foreign_claim_deductions > 0 {
        return Err(AppError::Conflict(
            "claim contains cross-company source lines or deductions; manual reconciliation required".into(),
        ));
    }
    for line in &lines {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            Some(claim.project_id),
            line.cost_center_id,
        )
        .await?;
    }
    for deduction in &deductions {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            Some(claim.project_id),
            deduction.cost_center_id,
        )
        .await?;
    }

    let gross = checked_sum_minor(lines.iter().map(|line| line.amount_minor), "claim gross")?;
    let deductions_total = checked_sum_minor(
        deductions.iter().map(|line| line.amount_minor),
        "claim deductions",
    )?;
    let retention = claim.retention_minor;
    if retention < 0 || retention > gross {
        return Err(AppError::Validation("claim retention is outside the gross amount".into()));
    }

    // Advance recovery: FIFO within this claim's project only. The query locks
    // all eligible advance rows in FIFO order before calculating outstanding
    // amounts, serializing different claims that share the same advances.
    #[derive(sqlx::FromRow)]
    struct ContractRow2 {
        advance_recovery_percent: rust_decimal::Decimal,
    }

    let contract2 = sqlx::query_as::<_, ContractRow2>(
        "SELECT advance_recovery_percent FROM contractors.contract WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(claim.contract_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("contract {}", claim.contract_id)))?;
    if contract2.advance_recovery_percent < rust_decimal::Decimal::ZERO
        || contract2.advance_recovery_percent > rust_decimal::Decimal::ONE_HUNDRED
    {
        return Err(AppError::Validation("advance_recovery_percent must be between 0 and 100".into()));
    }
    let recovery_limit = percent_of_minor(gross, contract2.advance_recovery_percent)
        .map_err(|error| AppError::Validation(format!("advance recovery calculation failed: {error}")))?;

    let advances = open_advances_for_claim(
        &mut tx,
        user.0.company_id,
        claim.contractor_id,
        claim.project_id,
        Some(claim.contract_id),
    )
    .await?;
    let mut open_recovery: i64 = 0;
    let mut recoveries: Vec<(Uuid, i64)> = Vec::new();
    let mut remaining = recovery_limit;
    for advance in advances {
        validate_open_advance(&advance)?;
        let outstanding = advance
            .amount_minor
            .checked_sub(advance.recovered_minor)
            .ok_or_else(|| AppError::Validation("advance outstanding balance overflow".into()))?;
        if outstanding <= 0 || remaining <= 0 {
            continue;
        }
        let take = remaining.min(outstanding);
        if take > 0 {
            recoveries.push((advance.id, take));
            remaining = remaining
                .checked_sub(take)
                .ok_or_else(|| AppError::Validation("advance recovery allocation overflow".into()))?;
            open_recovery = open_recovery
                .checked_add(take)
                .ok_or_else(|| AppError::Validation("advance recovery total overflow".into()))?;
        }
    }
    let net = checked_claim_net(gross, retention, open_recovery, deductions_total)?;

    // Claim journal per design doc 6.3.
    let mut journal_lines: Vec<yl_domain::JournalLineCommand> = Vec::new();
    let dims = (Some(claim.project_id), claim.cost_center_id);
    let contractor_party = PartyRef::Contractor(contractor.id);

    // 1 Dr construction cost gross / Cr contractor payable gross
    for line in &lines {
        let acct = yl_accounting::accounts::by_id(&mut tx, user.0.company_id, line.account_id).await?;
        journal_lines.push(
            JournalLineCommand::debit_account(acct.id, MoneyMinor(line.amount_minor))
                .with_dimensions(Some(claim.project_id), line.cost_center_id)
                .with_party(Some(contractor_party.clone()))
                .with_description(format!("Claim {} — {}", claim.claim_no, line.description.as_deref().unwrap_or(""))),
        );
    }
    journal_lines.push(
        JournalLineCommand::credit(AccountRole::AccountsPayableContractor, MoneyMinor(gross))
            .with_dimensions(dims.0, dims.1)
            .with_party(Some(contractor_party.clone()))
            .with_description(format!("Claim {} payable", claim.claim_no)),
    );
    // 3 Dr contractor payable retention / Cr retention payable
    if retention > 0 {
        journal_lines.push(
            JournalLineCommand::debit_account(
                yl_accounting::accounts::resolve_role(&mut tx, user.0.company_id, AccountRole::AccountsPayableContractor).await?.id,
                MoneyMinor(retention),
            )
            .with_dimensions(dims.0, dims.1)
            .with_party(Some(contractor_party.clone()))
            .with_description(format!("Claim {} retention held", claim.claim_no)),
        );
        journal_lines.push(
            JournalLineCommand::credit(AccountRole::RetentionPayable, MoneyMinor(retention))
                .with_dimensions(dims.0, dims.1)
                .with_party(Some(contractor_party.clone()))
                .with_description(format!("Claim {} retention payable", claim.claim_no)),
        );
    }
    // 5 Dr contractor payable recovery / Cr contractor advance
    if open_recovery > 0 {
        journal_lines.push(
            JournalLineCommand::debit_account(
                yl_accounting::accounts::resolve_role(&mut tx, user.0.company_id, AccountRole::AccountsPayableContractor).await?.id,
                MoneyMinor(open_recovery),
            )
            .with_dimensions(dims.0, dims.1)
            .with_party(Some(contractor_party.clone()))
            .with_description(format!("Claim {} advance recovery", claim.claim_no)),
        );
        journal_lines.push(
            JournalLineCommand::credit(AccountRole::ContractorAdvance, MoneyMinor(open_recovery))
                .with_dimensions(dims.0, dims.1)
                .with_party(Some(contractor_party.clone()))
                .with_description(format!("Claim {} advance recovered", claim.claim_no)),
        );
    }
    // 7 Dr contractor payable deductions / Cr deduction accounts
    for deduction in &deductions {
        let acct = yl_accounting::accounts::by_id(&mut tx, user.0.company_id, deduction.account_id).await?;
        journal_lines.push(
            JournalLineCommand::debit_account(
                yl_accounting::accounts::resolve_role(&mut tx, user.0.company_id, AccountRole::AccountsPayableContractor).await?.id,
                MoneyMinor(deduction.amount_minor),
            )
            .with_dimensions(Some(claim.project_id), deduction.cost_center_id)
            .with_party(Some(contractor_party.clone()))
            .with_description(format!("Claim {} deduction", claim.claim_no)),
        );
        journal_lines.push(
            JournalLineCommand::credit_account(acct.id, MoneyMinor(deduction.amount_minor))
                .with_dimensions(Some(claim.project_id), deduction.cost_center_id)
                .with_party(Some(contractor_party.clone()))
                .with_description(format!("Claim {} deduction recovery", claim.claim_no)),
        );
    }

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Claim,
        posting_date: date,
        source_type: "CLAIM".to_string(),
        source_id: claim.id,
        reversal_of_id: None,
        description: payload.reason.clone().unwrap_or_else(|| format!("Claim {} posting", claim.claim_no)),
        currency,
        lines: journal_lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    // Record each recovery and apply it only if the locked advance still has
    // enough outstanding balance. Any mismatch aborts the entire posting tx.
    for (advance_id, amount) in &recoveries {
        sqlx::query(
            r#"
            INSERT INTO contractors.claim_advance_recovery
                (company_id, claim_id, advance_id, amount_minor)
            VALUES ($1, $2, $3, $4)
            "#,
        )
        .bind(user.0.company_id)
        .bind(claim.id)
        .bind(advance_id)
        .bind(amount)
        .execute(&mut *tx)
        .await?;

        let updated = sqlx::query(
            r#"
            UPDATE contractors.contractor_advance
            SET recovered_minor = recovered_minor + $1,
                status = CASE
                    WHEN recovered_minor + $1 = amount_minor THEN 'RECOVERED'
                    ELSE 'PARTIALLY_RECOVERED'
                END,
                version = version + 1
            WHERE id = $2
              AND company_id = $3
              AND project_id = $4
              AND status IN ('OPEN','PARTIALLY_RECOVERED')
              AND amount_minor >= $1
              AND recovered_minor <= amount_minor - $1
            "#,
        )
        .bind(amount)
        .bind(advance_id)
        .bind(user.0.company_id)
        .bind(claim.project_id)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() != 1 {
            return Err(AppError::Conflict(
                "contractor advance balance changed during claim recovery; retry posting".into(),
            ));
        }
    }

    let claim = sqlx::query_as::<_, Claim>(
        r#"
        UPDATE contractors.claim
        SET status = 'POSTED', gross_minor = $2, retention_minor = $3,
            advance_recovery_minor = $4, deductions_minor = $5, net_minor = $6,
            journal_id = $7, posted_at = now(), posted_by = $8,
            updated_at = now(), version = version + 1
        WHERE company_id = $1 AND id = $9
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(gross)
    .bind(retention)
    .bind(open_recovery)
    .bind(deductions_total)
    .bind(net)
    .bind(journal.entry.id)
    .bind(user.0.user_id)
    .bind(claim.id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(claim))
}

pub async fn release_retention(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReleaseRetention>,
) -> AppResult<Json<Claim>> {
    require(&user.0, "contractors:claims:approve")?;

    let idempotency_key = payload.idempotency_key.trim();
    if idempotency_key.is_empty() || idempotency_key.len() > 128 {
        return Err(AppError::Validation(
            "idempotency_key must contain between 1 and 128 characters".into(),
        ));
    }
    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".into()));
    }

    let date = payload.release_date.unwrap_or_else(|| Utc::now().date_naive());
    let amount = MoneyMinor(payload.amount_minor);
    let mut tx = state.pool.begin().await?;

    lock_claim(&mut tx, user.0.company_id, id).await?;
    let claim = claim_by_id(&mut tx, user.0.company_id, id).await?;
    require_project_dimensions(&mut tx, &user.0, Some(claim.project_id), claim.cost_center_id).await?;

    let lines = claim_lines(&mut tx, claim.id).await?;
    let deductions = claim_deductions(&mut tx, claim.id).await?;
    for line in &lines {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            Some(claim.project_id),
            line.cost_center_id,
        )
        .await?;
    }
    for deduction in &deductions {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            Some(claim.project_id),
            deduction.cost_center_id,
        )
        .await?;
    }
    if claim.status != "POSTED" {
        return Err(AppError::Conflict("claim must be posted before retention release".into()));
    }

    let foreign_release_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM contractors.retention_release WHERE claim_id = $1 AND company_id <> $2",
    )
    .bind(claim.id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_release_rows > 0 {
        return Err(AppError::Conflict(
            "claim retention history contains cross-company release rows; manual reconciliation required".into(),
        ));
    }

    // Reconcile the retention subledger before extending it. The denormalized
    // claim counter alone is not sufficient: a missing, duplicated, or altered
    // release row/journal must fail closed rather than permit another release.
    #[derive(sqlx::FromRow)]
    struct RetentionReleaseIntegrity {
        id: Uuid,
        amount_minor: i64,
        journal_id: Option<Uuid>,
        reversed_at: Option<chrono::DateTime<Utc>>,
        reversal_journal_id: Option<Uuid>,
    }
    let releases = sqlx::query_as::<_, RetentionReleaseIntegrity>(
        r#"
        SELECT id, amount_minor, journal_id, reversed_at, reversal_journal_id
        FROM contractors.retention_release
        WHERE company_id = $1 AND claim_id = $2
        ORDER BY id
        FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .bind(claim.id)
    .fetch_all(&mut *tx)
    .await?;
    let mut released_total = 0_i64;
    for release in releases {
        if release.amount_minor <= 0 {
            return Err(AppError::Conflict(
                "retention release history contains a non-positive amount; manual reconciliation required".into(),
            ));
        }
        if release.reversed_at.is_some() || release.reversal_journal_id.is_some() {
            return Err(AppError::Conflict(
                "posted claim contains a reversed retention release; manual reconciliation required".into(),
            ));
        }
        released_total = released_total.checked_add(release.amount_minor).ok_or_else(|| {
            AppError::Conflict("retention release history total overflow; manual reconciliation required".into())
        })?;
        let journal_id = release.journal_id.ok_or_else(|| {
            AppError::Conflict(
                "retention release has no journal; manual reconciliation required".into(),
            )
        })?;
        let identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
            "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(journal_id)
        .fetch_optional(&mut *tx)
        .await?;
        if !identity.is_some_and(|(source_type, source_id, status)| {
            source_type.as_deref() == Some("RETENTION_RELEASE")
                && source_id == Some(release.id)
                && status == "POSTED"
        }) {
            return Err(AppError::Conflict(
                "retention release journal identity is missing or inconsistent; manual reconciliation required".into(),
            ));
        }
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx,
            user.0.company_id,
            journal_id,
            release.amount_minor,
        )
        .await?;
    }
    if released_total != claim.retention_released_minor {
        return Err(AppError::Conflict(
            "claim retention released balance does not reconcile to its release documents; manual reconciliation required".into(),
        ));
    }

    #[derive(sqlx::FromRow)]
    struct ExistingRelease {
        amount_minor: i64,
        release_date: NaiveDate,
        reason: Option<String>,
    }
    if let Some(existing) = sqlx::query_as::<_, ExistingRelease>(
        r#"
        SELECT amount_minor, release_date, reason
        FROM contractors.retention_release
        WHERE company_id = $1 AND claim_id = $2 AND idempotency_key = $3
        FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .bind(claim.id)
    .bind(idempotency_key)
    .fetch_optional(&mut *tx)
    .await?
    {
        if existing.amount_minor != amount.0
            || payload.release_date.is_some_and(|requested| requested != existing.release_date)
            || payload.reason.as_ref().is_some_and(|reason| Some(reason.as_str()) != existing.reason.as_deref())
        {
            return Err(AppError::IdempotencyMismatch);
        }
        let current = claim_by_id(&mut tx, user.0.company_id, claim.id).await?;
        tx.commit().await?;
        return Ok(Json(current));
    }

    let held = claim
        .retention_minor
        .checked_sub(claim.retention_released_minor)
        .ok_or_else(|| AppError::Conflict("claim retention balance is inconsistent".into()))?;
    if held < 0 {
        return Err(AppError::Conflict("claim retention balance is negative".into()));
    }
    if amount.0 > held {
        return Err(AppError::Validation("release amount exceeds retained amount".into()));
    }

    let contractor = fetch_contractor(&mut tx, user.0.company_id, claim.contractor_id).await?;
    let ap_account = yl_accounting::accounts::resolve_role(
        &mut tx,
        user.0.company_id,
        AccountRole::AccountsPayableContractor,
    )
    .await?;
    let dims = (Some(claim.project_id), claim.cost_center_id);
    let contractor_party = PartyRef::Contractor(contractor.id);
    let release_id = Uuid::now_v7();

    let lines = vec![
        JournalLineCommand::credit(AccountRole::RetentionPayable, amount)
            .with_dimensions(dims.0, dims.1)
            .with_party(Some(contractor_party.clone()))
            .with_description(format!("Claim {} retention release", claim.claim_no)),
        JournalLineCommand::debit_account(ap_account.id, amount)
            .with_dimensions(dims.0, dims.1)
            .with_party(Some(contractor_party.clone()))
            .with_description(format!("Claim {} payable increased", claim.claim_no)),
    ];

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Retention,
        posting_date: date,
        source_type: "RETENTION_RELEASE".to_string(),
        // Each partial release is a separate source document.
        source_id: release_id,
        reversal_of_id: None,
        description: format!("Retention release for claim {}", claim.claim_no),
        currency: Currency::AFN,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    sqlx::query(
        r#"
        INSERT INTO contractors.retention_release
            (id, company_id, claim_id, release_date, amount_minor, journal_id,
             reason, idempotency_key, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        "#,
    )
    .bind(release_id)
    .bind(user.0.company_id)
    .bind(claim.id)
    .bind(date)
    .bind(amount.0)
    .bind(journal.entry.id)
    .bind(&payload.reason)
    .bind(idempotency_key)
    .bind(user.0.user_id)
    .execute(&mut *tx)
    .await?;

    let updated = sqlx::query_as::<_, Claim>(
        r#"
        UPDATE contractors.claim
        SET retention_released_minor = retention_released_minor + $2,
            updated_at = now(), version = version + 1
        WHERE company_id = $1 AND id = $3
          AND status = 'POSTED'
          AND retention_released_minor <= retention_minor - $2
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(amount.0)
    .bind(claim.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("claim retention balance changed during release".into()))?;

    tx.commit().await?;
    Ok(Json(updated))
}

pub async fn reverse_claim(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<Claim>> {
    require(&user.0, "contractors:claims:reverse")?;

    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let mut tx = state.pool.begin().await?;

    lock_claim(&mut tx, user.0.company_id, id).await?;
    let claim = claim_by_id(&mut tx, user.0.company_id, id).await?;
    require_project_dimensions(&mut tx, &user.0, Some(claim.project_id), claim.cost_center_id).await?;
    let lines = claim_lines(&mut tx, claim.id).await?;
    let deductions = claim_deductions(&mut tx, claim.id).await?;
    let (foreign_claim_lines, foreign_claim_deductions): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*)::bigint FROM contractors.claim_line WHERE claim_id = $1 AND company_id <> $2),
            (SELECT COUNT(*)::bigint FROM contractors.claim_deduction WHERE claim_id = $1 AND company_id <> $2)
        "#,
    )
    .bind(claim.id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_claim_lines > 0 || foreign_claim_deductions > 0 {
        return Err(AppError::Conflict(
            "claim contains cross-company source lines or deductions; manual reconciliation required".into(),
        ));
    }
    let claim_lines_total = checked_sum_minor(
        lines.iter().map(|line| line.amount_minor),
        "claim gross",
    )?;
    if claim_lines_total != claim.gross_minor {
        return Err(AppError::Conflict(
            "claim line amounts do not reconcile with the claim gross balance".into(),
        ));
    }
    let reconciled_net = checked_claim_net(
        claim.gross_minor,
        claim.retention_minor,
        claim.advance_recovery_minor,
        claim.deductions_minor,
    )?;
    if reconciled_net != claim.net_minor {
        return Err(AppError::Conflict(
            "claim net amount does not reconcile with gross, retention, recovery, and deductions".into(),
        ));
    }
    let deductions_total = checked_sum_minor(
        deductions.iter().map(|deduction| deduction.amount_minor),
        "claim deduction total",
    )?;
    if deductions_total != claim.deductions_minor {
        return Err(AppError::Conflict(
            "claim deduction records do not reconcile with the claim balance".into(),
        ));
    }
    for line in &lines {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            Some(claim.project_id),
            line.cost_center_id,
        )
        .await?;
    }
    for deduction in &deductions {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            Some(claim.project_id),
            deduction.cost_center_id,
        )
        .await?;
    }
    if claim.status != "POSTED" || claim.reversal_journal_id.is_some() || claim.reversed_at.is_some() {
        return Err(AppError::Conflict("only a posted claim without an existing reversal can be reversed".into()));
    }
    let (foreign_payment_allocations, posted_payment_allocations, draft_payment_allocations, invalid_payment_allocations): (i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE p.id IS NULL OR p.company_id <> $1)::bigint,
            COALESCE(SUM(pa.amount_minor) FILTER (WHERE p.company_id = $1 AND p.status = 'POSTED'), 0)::bigint,
            COUNT(*) FILTER (WHERE p.company_id = $1 AND p.status = 'DRAFT')::bigint,
            COUNT(*) FILTER (WHERE pa.amount_minor <= 0)::bigint
        FROM payments.payment_allocation pa
        LEFT JOIN payments.payment p ON p.id = pa.payment_id
        WHERE pa.target_type = 'CLAIM' AND pa.target_id = $2
        "#,
    )
    .bind(user.0.company_id)
    .bind(claim.id)
    .fetch_one(&mut *tx)
    .await?;
    if invalid_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "claim has non-positive payment allocations; manual reconciliation required".into(),
        ));
    }
    if foreign_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "claim has payment allocations referencing a missing or cross-company payment; manual reconciliation required".into(),
        ));
    }
    if draft_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "claim has draft payment allocations; remove or reallocate them before reversing the claim".into(),
        ));
    }
    if posted_payment_allocations != claim.paid_minor {
        return Err(AppError::Conflict(
            "claim paid balance does not reconcile with posted payment allocations; manual reconciliation required".into(),
        ));
    }
    if claim.paid_minor > 0 {
        return Err(AppError::Conflict("claim has payments; reverse payments first".into()));
    }

    let foreign_release_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM contractors.retention_release WHERE claim_id = $1 AND company_id <> $2",
    )
    .bind(claim.id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_release_rows > 0 {
        return Err(AppError::Conflict(
            "claim retention history contains cross-company release rows; manual reconciliation required".into(),
        ));
    }

    // Reverse each retention release first. Reversing the original claim
    // journal before its later release journals would leave retention payable
    // and contractor payable out of sequence.
    #[derive(sqlx::FromRow)]
    struct RetentionReleaseToReverse {
        id: Uuid,
        amount_minor: i64,
        journal_id: Option<Uuid>,
    }
    let releases = sqlx::query_as::<_, RetentionReleaseToReverse>(
        r#"
        SELECT id, amount_minor, journal_id
        FROM contractors.retention_release
        WHERE company_id = $1 AND claim_id = $2 AND reversed_at IS NULL
        ORDER BY release_date ASC, id ASC
        FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .bind(claim.id)
    .fetch_all(&mut *tx)
    .await?;
    let released_total = checked_sum_minor(
        releases.iter().map(|release| release.amount_minor),
        "retention release total",
    )?;
    if released_total != claim.retention_released_minor {
        return Err(AppError::Conflict(
            "claim retention release records do not reconcile with the claim balance".into(),
        ));
    }
    for release in releases {
        let release_journal_id = release
            .journal_id
            .ok_or_else(|| AppError::Conflict("retention release has no journal".into()))?;
        let release_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
            "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(release_journal_id)
        .fetch_optional(&mut *tx)
        .await?;
        if !release_identity.is_some_and(|(source_type, source_id, status)| {
            source_type.as_deref() == Some("RETENTION_RELEASE")
                && source_id == Some(release.id)
                && status == "POSTED"
        }) {
            return Err(AppError::Conflict(
                "retention release journal identity is missing or inconsistent; manual reconciliation required".into(),
            ));
        }
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx, user.0.company_id, release_journal_id, release.amount_minor,
        ).await?;
        let reversal = yl_accounting::posting::reverse(
            &mut tx,
            user.0.company_id,
            user.0.user_id,
            release_journal_id,
            reversal_date,
            &reason,
        )
        .await?;
        let updated = sqlx::query(
            r#"
            UPDATE contractors.retention_release
            SET reversed_at = now(), reversal_journal_id = $1, reversal_reason = $4
            WHERE company_id = $2 AND id = $3 AND reversed_at IS NULL AND reversal_journal_id IS NULL
            "#,
        )
        .bind(reversal.entry.id)
        .bind(user.0.company_id)
        .bind(release.id)
        .bind(&reason)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() != 1 {
            return Err(AppError::Conflict(
                "retention release changed while the claim was being reversed".into(),
            ));
        }
    }

    let journal_id = claim
        .journal_id
        .ok_or_else(|| AppError::Conflict("claim has no journal".into()))?;
    let claim_journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !claim_journal_identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some("CLAIM")
            && source_id == Some(claim.id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(
            "claim journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }
    let expected_claim_journal_amount = checked_sum_minor(
        [
            claim.gross_minor,
            claim.retention_minor,
            claim.advance_recovery_minor,
            claim.deductions_minor,
        ],
        "claim journal amount",
    )?;
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, expected_claim_journal_amount,
    ).await?;
    let claim_reversal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;

    // Restore advances and retain the recovery rows as an audit trail.
    // Lock advances before recovery rows, matching claim posting and advance
    // reversal. This gives every recovery mutation one deterministic lock order.
    #[derive(sqlx::FromRow)]
    struct RecoveryRef {
        company_id: Uuid,
        claim_id: Uuid,
        advance_id: Uuid,
        amount_minor: i64,
    }
    let invalid_recovery_history: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM contractors.claim_advance_recovery WHERE claim_id = $1 AND (company_id <> $2 OR reversed_at IS NOT NULL)",
    )
    .bind(claim.id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if invalid_recovery_history > 0 {
        return Err(AppError::Conflict(
            "posted claim contains reversed or cross-company advance recovery history; manual reconciliation required".into(),
        ));
    }

    // Discover by claim_id alone: filtering by company_id here would hide a
    // corrupted recovery row whose tenant key no longer matches its parent.
    // Do not lock recovery rows yet; advances are always locked first.
    let recovery_refs = sqlx::query_as::<_, RecoveryRef>(
        r#"SELECT company_id, claim_id, advance_id, amount_minor
           FROM contractors.claim_advance_recovery
           WHERE claim_id = $1 AND reversed_at IS NULL
           ORDER BY advance_id, id"#,
    )
    .bind(claim.id).fetch_all(&mut *tx).await?;
    if recovery_refs.iter().any(|row| {
        row.company_id != user.0.company_id || row.claim_id != claim.id || row.amount_minor <= 0
    }) {
        return Err(AppError::Conflict(
            "claim advance recovery contains inconsistent tenant, claim, or amount data; manual reconciliation required".into(),
        ));
    }

    let mut advance_ids: Vec<Uuid> = recovery_refs.iter().map(|row| row.advance_id).collect();
    advance_ids.sort_unstable();
    advance_ids.dedup();

    let claim_contract = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT contractor_id, project_id FROM contractors.contract WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id).bind(claim.contract_id).fetch_optional(&mut *tx).await?;
    if !claim_contract.is_some_and(|(contractor_id, project_id)| {
        contractor_id == claim.contractor_id && project_id == claim.project_id
    }) {
        return Err(AppError::Conflict(
            "claim contract does not match its contractor and project; manual reconciliation required".into(),
        ));
    }

    #[derive(sqlx::FromRow)]
    struct AdvanceRecoveryState {
        id: Uuid,
        contractor_id: Uuid,
        contract_id: Option<Uuid>,
        linked_contract_id: Option<Uuid>,
        linked_contract_contractor_id: Option<Uuid>,
        linked_contract_project_id: Option<Uuid>,
        project_id: Uuid,
        amount_minor: i64,
        recovered_minor: i64,
        status: String,
        cost_center_valid: bool,
        cash_account_valid: bool,
        wallet_valid: bool,
        journal_valid: bool,
        creator_valid: bool,
    }
    let advances = sqlx::query_as::<_, AdvanceRecoveryState>(
        r#"
        SELECT a.id, a.contractor_id, a.contract_id,
               ct.id AS linked_contract_id,
               ct.contractor_id AS linked_contract_contractor_id,
               ct.project_id AS linked_contract_project_id,
               a.project_id, a.amount_minor, a.recovered_minor, a.status,
               (a.cost_center_id IS NULL OR cc.id IS NOT NULL) AS cost_center_valid,
               ca.id IS NOT NULL AS cash_account_valid,
               (a.wallet_id IS NULL OR w.id IS NOT NULL) AS wallet_valid,
               ((a.journal_id IS NULL AND a.journal_source_id IS NULL)
                 OR (je.id IS NOT NULL AND je.source_type = 'CONTRACTOR_ADVANCE'
                     AND je.source_id = a.journal_source_id
                     AND a.journal_source_id = a.id AND je.status = 'POSTED')) AS journal_valid,
               (a.created_by IS NULL OR u.id IS NOT NULL) AS creator_valid
        FROM contractors.contractor_advance a
        LEFT JOIN contractors.contract ct
          ON ct.company_id = a.company_id AND ct.id = a.contract_id
        LEFT JOIN projects.cost_center cc
          ON cc.company_id = a.company_id AND cc.id = a.cost_center_id
        LEFT JOIN accounting.account ca
          ON ca.company_id = a.company_id AND ca.id = a.cash_account_id
        LEFT JOIN wallets.wallet w
          ON w.company_id = a.company_id AND w.id = a.wallet_id
        LEFT JOIN accounting.journal_entry je
          ON je.company_id = a.company_id AND je.id = a.journal_id
        LEFT JOIN core.app_user u
          ON u.company_id = a.company_id AND u.id = a.created_by
        WHERE a.company_id = $1 AND a.id = ANY($2)
        ORDER BY a.advance_date ASC, a.id ASC
        FOR UPDATE OF a
        "#,
    )
    .bind(user.0.company_id).bind(&advance_ids).fetch_all(&mut *tx).await?;
    if advances.len() != advance_ids.len() {
        return Err(AppError::Conflict(
            "claim recovery references a missing contractor advance; manual reconciliation required".into(),
        ));
    }

    #[derive(sqlx::FromRow)]
    struct ActiveRecoveryRow {
        company_id: Uuid,
        claim_id: Uuid,
        advance_id: Uuid,
        amount_minor: i64,
        linked_claim_company_id: Option<Uuid>,
        linked_claim_contractor_id: Option<Uuid>,
        linked_claim_contract_id: Option<Uuid>,
        linked_claim_project_id: Option<Uuid>,
        linked_claim_status: Option<String>,
    }
    // Lock all active recovery rows only after locking their advances. Scan
    // without a tenant filter so a malformed cross-tenant row cannot disappear
    // from the aggregate used to restore an advance.
    let active_recoveries = sqlx::query_as::<_, ActiveRecoveryRow>(
        r#"
        SELECT r.company_id, r.claim_id, r.advance_id, r.amount_minor,
               c.company_id AS linked_claim_company_id,
               c.contractor_id AS linked_claim_contractor_id,
               c.contract_id AS linked_claim_contract_id,
               c.project_id AS linked_claim_project_id,
               c.status AS linked_claim_status
        FROM contractors.claim_advance_recovery r
        LEFT JOIN contractors.claim c ON c.id = r.claim_id
        WHERE r.advance_id = ANY($1) AND r.reversed_at IS NULL
        ORDER BY r.advance_id, r.claim_id, r.id
        FOR UPDATE OF r
        "#,
    )
    .bind(&advance_ids).fetch_all(&mut *tx).await?;

    let claim_recoveries: Vec<&ActiveRecoveryRow> = active_recoveries.iter()
        .filter(|recovery| recovery.claim_id == claim.id).collect();
    if active_recoveries.iter().any(|recovery| {
        recovery.company_id != user.0.company_id
            || recovery.linked_claim_company_id != Some(user.0.company_id)
            || recovery.linked_claim_status.as_deref() != Some("POSTED")
            || recovery.amount_minor <= 0
    }) {
        return Err(AppError::Conflict(
            "active advance recovery history contains inconsistent tenant or foreign-key data; manual reconciliation required".into(),
        ));
    }
    if claim_recoveries.len() != recovery_refs.len() {
        return Err(AppError::Conflict(
            "claim advance recovery history changed during reversal; manual reconciliation required".into(),
        ));
    }
    let recovered_total = checked_sum_minor(
        claim_recoveries.iter().map(|recovery| recovery.amount_minor),
        "claim advance recovery total",
    )?;
    if recovered_total != claim.advance_recovery_minor {
        return Err(AppError::Conflict(
            "claim advance recovery records do not reconcile with the claim balance".into(),
        ));
    }

    for advance in &advances {
        if advance.contractor_id != claim.contractor_id || advance.project_id != claim.project_id {
            return Err(AppError::Conflict(
                "claim advance recovery references an advance for a different contractor or project".into(),
            ));
        }
        if advance.contract_id.is_some()
            && (advance.linked_contract_id != advance.contract_id
                || advance.linked_contract_contractor_id != Some(advance.contractor_id)
                || advance.linked_contract_project_id != Some(advance.project_id)
                || advance.contract_id != Some(claim.contract_id))
        {
            return Err(AppError::Conflict(
                "claim advance recovery references an advance for a different or inconsistent contract".into(),
            ));
        }
        if !advance.cost_center_valid || !advance.cash_account_valid
            || !advance.wallet_valid || !advance.journal_valid || !advance.creator_valid
        {
            return Err(AppError::Conflict(
                "claim advance contains an invalid company-scoped foreign-key reference; manual reconciliation required".into(),
            ));
        }
        if !matches!(advance.status.as_str(), "OPEN" | "PARTIALLY_RECOVERED" | "RECOVERED") {
            return Err(AppError::Conflict(
                "claim advance recovery references an advance that is no longer recoverable".into(),
            ));
        }
        for recovery in active_recoveries.iter().filter(|recovery| recovery.advance_id == advance.id) {
            if recovery.linked_claim_contractor_id != Some(advance.contractor_id)
                || recovery.linked_claim_project_id != Some(advance.project_id)
                || (advance.contract_id.is_some()
                    && recovery.linked_claim_contract_id != advance.contract_id)
            {
                return Err(AppError::Conflict(
                    "advance recovery ledger links to a claim with a different contractor, contract, or project".into(),
                ));
            }
        }
        let active_total = checked_sum_minor(
            active_recoveries.iter().filter(|recovery| recovery.advance_id == advance.id)
                .map(|recovery| recovery.amount_minor),
            "advance active recovery total",
        )?;
        if active_total != advance.recovered_minor || active_total > advance.amount_minor {
            return Err(AppError::Conflict(
                "contractor advance recovered balance does not reconcile with its active claim recoveries".into(),
            ));
        }
    }

    for recovery in &claim_recoveries {
        let updated = sqlx::query(
            r#"
            UPDATE contractors.contractor_advance
            SET recovered_minor = recovered_minor - $1,
                status = CASE WHEN recovered_minor - $1 = 0 THEN 'OPEN'
                              ELSE 'PARTIALLY_RECOVERED' END,
                version = version + 1
            WHERE id = $2 AND company_id = $3 AND project_id = $4
              AND contractor_id = $5
              AND status IN ('OPEN','PARTIALLY_RECOVERED','RECOVERED')
              AND recovered_minor >= $1
            "#,
        )
        .bind(recovery.amount_minor).bind(recovery.advance_id)
        .bind(user.0.company_id).bind(claim.project_id).bind(claim.contractor_id)
        .execute(&mut *tx).await?;
        if updated.rows_affected() != 1 {
            return Err(AppError::Conflict(
                "contractor advance recovery cannot be reconciled during claim reversal".into(),
            ));
        }
    }
    let archived = sqlx::query(
        r#"UPDATE contractors.claim_advance_recovery SET reversed_at = now()
           WHERE company_id = $1 AND claim_id = $2 AND reversed_at IS NULL"#,
    )
    .bind(user.0.company_id).bind(claim.id).execute(&mut *tx).await?;
    if archived.rows_affected() != claim_recoveries.len() as u64 {
        return Err(AppError::Conflict(
            "claim advance recovery history changed during reversal".into(),
        ));
    }

    // Release contractor-deduction equipment issues only after the claim's
    // journals have been reversed. Keep the original deduction rows as
    // immutable audit history; 0056 excludes reversed rows from active
    // settlement uniqueness.
    #[derive(sqlx::FromRow)]
    struct EquipmentDeductionSource {
        amount_minor: i64,
        stock_journal_id: Option<Uuid>,
        stock_value_minor: Option<i64>,
        source_valid: bool,
    }
    // Lock and validate every active equipment source before releasing it.
    // The deduction FK alone proves tenant identity, not that the issue still
    // represents this contractor's recoverable amount or its posted stock source.
    let equipment_deductions = sqlx::query_as::<_, EquipmentDeductionSource>(
        r#"
        SELECT cd.amount_minor, sm.journal_id AS stock_journal_id,
               sm.value_minor AS stock_value_minor,
               COALESCE(
                   ei.settlement_mode = 'CONTRACTOR_DEDUCTION'
                   AND ei.settled_claim_id = cd.claim_id
                   AND ei.contractor_id = $3
                   AND ei.recoverable_minor = cd.amount_minor
                   AND ei.reversed_at IS NULL
                   AND sm.movement_type = 'ISSUE'
                   AND sm.quantity < 0
                   AND sm.value_minor < 0
                   AND sm.source_type = 'STOCK_ISSUE'
                   AND je.source_type = 'STOCK_ISSUE'
                   AND je.source_id = sm.source_id
                   AND je.status = 'POSTED'
                   AND je.posted_at IS NOT NULL,
                   FALSE
               ) AS source_valid
        FROM contractors.claim_deduction cd
        JOIN inventory.equipment_issue ei
          ON ei.company_id = cd.company_id AND ei.id = cd.equipment_issue_id
        LEFT JOIN inventory.stock_move sm
          ON sm.company_id = ei.company_id AND sm.id = ei.stock_move_id
        LEFT JOIN accounting.journal_entry je
          ON je.company_id = sm.company_id AND je.id = sm.journal_id
        WHERE cd.company_id = $1 AND cd.claim_id = $2
          AND cd.equipment_issue_id IS NOT NULL AND cd.reversed_at IS NULL
        ORDER BY ei.id
        FOR UPDATE OF ei
        "#,
    )
    .bind(user.0.company_id)
    .bind(claim.id)
    .bind(claim.contractor_id)
    .fetch_all(&mut *tx)
    .await?;
    let equipment_deduction_count = equipment_deductions.len() as i64;
    if equipment_deductions.iter().any(|row| !row.source_valid || row.amount_minor <= 0) {
        return Err(AppError::Conflict(
            "equipment issue deduction does not match its active contractor source and posted stock journal; manual reconciliation required".into(),
        ));
    }
    for source in &equipment_deductions {
        let journal_id = source.stock_journal_id.ok_or_else(|| AppError::Conflict(
            "equipment issue stock movement has no journal; manual reconciliation required".into(),
        ))?;
        let stock_value = source.stock_value_minor.ok_or_else(|| AppError::Conflict(
            "equipment issue stock movement has no value; manual reconciliation required".into(),
        ))?;
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx, user.0.company_id, journal_id, stock_value,
        ).await?;
    }

    if equipment_deduction_count > 0 {
        let released = sqlx::query(
            r#"
            UPDATE inventory.equipment_issue ei
            SET settled_claim_id = NULL, version = version + 1
            FROM contractors.claim_deduction cd
            WHERE cd.company_id = $1 AND cd.claim_id = $2
              AND cd.equipment_issue_id = ei.id
              AND ei.company_id = cd.company_id
              AND ei.settled_claim_id = cd.claim_id
            "#,
        )
        .bind(user.0.company_id)
        .bind(claim.id)
        .execute(&mut *tx)
        .await?;
        if released.rows_affected() as i64 != equipment_deduction_count {
            return Err(AppError::Conflict(
                "equipment issue settlements cannot be reconciled during claim reversal".into(),
            ));
        }

        let archived = sqlx::query(
            r#"
            UPDATE contractors.claim_deduction
            SET reversed_at = now()
            WHERE company_id = $1 AND claim_id = $2
              AND equipment_issue_id IS NOT NULL AND reversed_at IS NULL
            "#,
        )
        .bind(user.0.company_id)
        .bind(claim.id)
        .execute(&mut *tx)
        .await?;
        if archived.rows_affected() as i64 != equipment_deduction_count {
            return Err(AppError::Conflict(
                "equipment issue deduction history changed during claim reversal".into(),
            ));
        }
    }

    let reversed_claim = sqlx::query_as::<_, Claim>(
        r#"
        UPDATE contractors.claim
        -- Preserve the original financial snapshot for audit/reporting. Only
        -- the active released-retention balance returns to zero because its
        -- release journals have just been reversed.
        SET status = 'REVERSED', retention_released_minor = 0,
            reversal_journal_id = $3, reversed_at = now(), reversal_reason = $4,
            updated_at = now(), version = version + 1
        WHERE company_id = $1 AND id = $2 AND status = 'POSTED'
          AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(claim.id)
    .bind(claim_reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("claim changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'CONTRACTOR_CLAIM_REVERSED', 'CONTRACTOR_CLAIM', $3,
                jsonb_build_object('status', $4, 'paid_minor', $5, 'journal_id', $6),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $7, 'reason', $8))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(claim.id)
    .bind(&claim.status)
    .bind(claim.paid_minor)
    .bind(journal_id)
    .bind(claim_reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(reversed_claim))
}

impl CreateClaim {
    fn gross_from_lines(&self) -> AppResult<i64> {
        checked_sum_minor(self.lines.iter().map(|line| line.amount_minor), "claim gross")
    }
}

fn checked_sum_minor(
    values: impl IntoIterator<Item = i64>,
    label: &str,
) -> AppResult<i64> {
    values.into_iter().try_fold(0_i64, |total, value| {
        total.checked_add(value).ok_or_else(|| {
            AppError::Validation(format!("{label} exceeds the supported money range"))
        })
    })
}

fn checked_claim_net(
    gross: i64,
    retention: i64,
    advance_recovery: i64,
    deductions: i64,
) -> AppResult<i64> {
    let net = gross
        .checked_sub(retention)
        .and_then(|value| value.checked_sub(advance_recovery))
        .and_then(|value| value.checked_sub(deductions))
        .ok_or_else(|| AppError::Validation("claim net calculation overflow".into()))?;
    if net < 0 {
        return Err(AppError::Validation(
            "retention, advance recovery, and deductions exceed claim gross".into(),
        ));
    }
    Ok(net)
}

#[cfg(test)]
async fn insert_test_contractor(
    pool: &sqlx::PgPool,
    company_id: Uuid,
    code: &str,
    name: &str,
) -> Uuid {
    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', $2) RETURNING id",
    )
    .bind(company_id)
    .bind(name)
    .fetch_one(pool)
    .await
    .expect("insert test business partner");

    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(company_id)
    .bind(code)
    .bind(name)
    .bind(partner_id)
    .fetch_one(pool)
    .await
    .expect("insert test contractor");

    sqlx::query(
        "INSERT INTO core.business_partner_role (company_id, business_partner_id, role_code) VALUES ($1, $2, 'CONTRACTOR')",
    )
    .bind(company_id)
    .bind(partner_id)
    .execute(pool)
    .await
    .expect("insert contractor business-partner role");

    sqlx::query(
        "INSERT INTO core.business_partner_source_link (company_id, business_partner_id, source_system, source_type, source_id, link_status) VALUES ($1, $2, 'YAKLEDGER_RUST', 'CONTRACTOR', $3, 'LINKED')",
    )
    .bind(company_id)
    .bind(partner_id)
    .bind(contractor_id.to_string())
    .execute(pool)
    .await
    .expect("insert contractor source link");

    contractor_id
}

#[cfg(test)]
mod project_scoped_advance_recovery_tests {
    use super::{insert_test_contractor, open_advances_for_claim};
    use chrono::NaiveDate;
    use sqlx::postgres::PgPoolOptions;
    use uuid::Uuid;

    fn database_url() -> Option<String> {
        std::env::var("YL_TEST_DATABASE_URL")
            .ok()
            .filter(|value| !value.trim().is_empty())
    }

    #[tokio::test]
    async fn claim_recovery_reads_only_open_advances_from_the_claim_project() {
        let Some(url) = database_url() else {
            if std::env::var("YL_TEST_DATABASE_REQUIRED")
                .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
                .unwrap_or(false)
            {
                panic!("YL_TEST_DATABASE_REQUIRED is set but no test database URL is configured");
            }
            eprintln!("SKIP: no PostgreSQL test database configured");
            return;
        };

        let pool = PgPoolOptions::new()
            .max_connections(2)
            .connect(&url)
            .await
            .expect("connect to isolated PostgreSQL test database");

        let suffix = Uuid::now_v7().simple().to_string();
        let company_id: Uuid = sqlx::query_scalar(
            "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
        )
        .bind(format!("ADV-SCOPE-{suffix}"))
        .bind("Claim advance project-scope test")
        .fetch_one(&pool)
        .await
        .expect("insert test company");

        let project_a: Uuid = sqlx::query_scalar(
            "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Advance Project A', 'AFN') RETURNING id",
        )
        .bind(company_id)
        .bind(format!("ADV-A-{suffix}"))
        .fetch_one(&pool)
        .await
        .expect("insert project A");

        let project_b: Uuid = sqlx::query_scalar(
            "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Advance Project B', 'AFN') RETURNING id",
        )
        .bind(company_id)
        .bind(format!("ADV-B-{suffix}"))
        .fetch_one(&pool)
        .await
        .expect("insert project B");

        let contractor_id = insert_test_contractor(
            &pool,
            company_id,
            &format!("ADV-CON-{suffix}"),
            "Advance Scope Contractor",
        ).await;

        let account_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO accounting.account
                (company_id, code, name, root_type, account_type, normal_balance)
            VALUES ($1, $2, 'Test Cash', 'ASSET', 'CASH', 'DEBIT')
            RETURNING id
            "#,
        )
        .bind(company_id)
        .bind(format!("ADV-CASH-{suffix}"))
        .fetch_one(&pool)
        .await
        .expect("insert test cash account");

        async fn insert_advance(
            pool: &sqlx::PgPool,
            company_id: Uuid,
            contractor_id: Uuid,
            project_id: Uuid,
            contract_id: Option<Uuid>,
            account_id: Uuid,
            advance_no: &str,
            advance_date: NaiveDate,
            status: &str,
        ) -> Uuid {
            sqlx::query_scalar(
                r#"
                INSERT INTO contractors.contractor_advance
                    (company_id, contractor_id, project_id, contract_id, advance_no,
                     advance_date, amount_minor, cash_account_id, status)
                VALUES ($1, $2, $3, $4, $5, $6, 1000, $7, $8)
                RETURNING id
                "#,
            )
            .bind(company_id)
            .bind(contractor_id)
            .bind(project_id)
            .bind(contract_id)
            .bind(advance_no)
            .bind(advance_date)
            .bind(account_id)
            .bind(status)
            .fetch_one(pool)
            .await
            .expect("insert test contractor advance")
        }

        let claim_contract_id: Uuid = sqlx::query_scalar(
            "INSERT INTO contractors.contract (company_id, contractor_id, project_id, contract_no, title, start_date) VALUES ($1, $2, $3, $4, 'Claim contract', DATE '2026-01-01') RETURNING id",
        )
        .bind(company_id).bind(contractor_id).bind(project_a)
        .bind(format!("ADV-CLAIM-CON-{suffix}"))
        .fetch_one(&pool).await.expect("insert claim contract");
        let other_contract_id: Uuid = sqlx::query_scalar(
            "INSERT INTO contractors.contract (company_id, contractor_id, project_id, contract_no, title, start_date) VALUES ($1, $2, $3, $4, 'Other contract', DATE '2026-01-01') RETURNING id",
        )
        .bind(company_id).bind(contractor_id).bind(project_a)
        .bind(format!("ADV-OTHER-CON-{suffix}"))
        .fetch_one(&pool).await.expect("insert other contract");

        let advance_a1 = insert_advance(
            &pool, company_id, contractor_id, project_a, None, account_id,
            &format!("ADV-A1-{suffix}"), NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(), "OPEN",
        ).await;
        let advance_a2 = insert_advance(
            &pool, company_id, contractor_id, project_a, None, account_id,
            &format!("ADV-A2-{suffix}"), NaiveDate::from_ymd_opt(2026, 1, 2).unwrap(), "PARTIALLY_RECOVERED",
        ).await;
        let _advance_b = insert_advance(
            &pool, company_id, contractor_id, project_b, None, account_id,
            &format!("ADV-B-{suffix}"), NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(), "OPEN",
        ).await;
        let _advance_other_contract = insert_advance(
            &pool, company_id, contractor_id, project_a, Some(other_contract_id), account_id,
            &format!("ADV-OTHER-{suffix}"), NaiveDate::from_ymd_opt(2026, 1, 3).unwrap(), "OPEN",
        ).await;

        let mut conn = pool.acquire().await.expect("acquire test connection");
        let advances = open_advances_for_claim(
            &mut conn,
            company_id,
            contractor_id,
            project_a,
            Some(claim_contract_id),
        )
        .await
        .expect("load advances for project A");

        assert_eq!(
            advances.iter().map(|advance| advance.id).collect::<Vec<_>>(),
            vec![advance_a1, advance_a2],
            "FIFO recovery must not read an advance assigned to project B"
        );
        drop(conn);

        sqlx::query("DELETE FROM contractors.contractor_advance WHERE company_id = $1")
            .bind(company_id)
            .execute(&pool)
            .await
            .expect("delete test advances");
        let partner_id: Uuid = sqlx::query_scalar(
            "SELECT business_partner_id FROM contractors.contractor WHERE id = $1",
        )
        .bind(contractor_id)
        .fetch_one(&pool)
        .await
        .expect("read test contractor business partner");
        sqlx::query("DELETE FROM contractors.contract WHERE company_id = $1")
            .bind(company_id)
            .execute(&pool)
            .await
            .expect("delete test contracts");
        sqlx::query("DELETE FROM contractors.contractor WHERE id = $1")
            .bind(contractor_id)
            .execute(&pool)
            .await
            .expect("delete test contractor");
        sqlx::query("DELETE FROM core.business_partner_source_link WHERE company_id = $1 AND business_partner_id = $2")
            .bind(company_id)
            .bind(partner_id)
            .execute(&pool)
            .await
            .expect("delete test contractor source link");
        sqlx::query("DELETE FROM core.business_partner_role WHERE company_id = $1 AND business_partner_id = $2")
            .bind(company_id)
            .bind(partner_id)
            .execute(&pool)
            .await
            .expect("delete test contractor role");
        sqlx::query("DELETE FROM core.business_partner WHERE company_id = $1 AND id = $2")
            .bind(company_id)
            .bind(partner_id)
            .execute(&pool)
            .await
            .expect("delete test business partner");
        sqlx::query("DELETE FROM projects.project WHERE company_id = $1")
            .bind(company_id)
            .execute(&pool)
            .await
            .expect("delete test projects");
        sqlx::query("DELETE FROM accounting.account WHERE id = $1")
            .bind(account_id)
            .execute(&pool)
            .await
            .expect("delete test account");
        sqlx::query("DELETE FROM core.company WHERE id = $1")
            .bind(company_id)
            .execute(&pool)
            .await
            .expect("delete test company");
        pool.close().await;
    }
}


#[cfg(test)]
mod advance_recovery_state_tests {
    use super::{validate_open_advance, AdvanceRow};
    use uuid::Uuid;

    fn row(status: &str, amount_minor: i64, recovered_minor: i64) -> AdvanceRow {
        AdvanceRow { id: Uuid::nil(), amount_minor, recovered_minor, status: status.into() }
    }

    #[test]
    fn open_and_partial_advance_states_must_match_their_balances() {
        assert!(validate_open_advance(&row("OPEN", 1_000, 0)).is_ok());
        assert!(validate_open_advance(&row("PARTIALLY_RECOVERED", 1_000, 300)).is_ok());
        assert!(validate_open_advance(&row("OPEN", 1_000, 300)).is_err());
        assert!(validate_open_advance(&row("PARTIALLY_RECOVERED", 1_000, 0)).is_err());
        assert!(validate_open_advance(&row("PARTIALLY_RECOVERED", 1_000, 1_000)).is_err());
        assert!(validate_open_advance(&row("OPEN", -1, 0)).is_err());
        assert!(validate_open_advance(&row("OPEN", 1_000, -1)).is_err());
        assert!(validate_open_advance(&row("REVERSED", 1_000, 0)).is_err());
    }
}

#[cfg(test)]
mod claim_financial_arithmetic_tests {
    use super::{checked_claim_net, checked_sum_minor};
    use yl_core::errors::AppError;

    #[test]
    fn claim_amount_sums_are_checked() {
        assert_eq!(checked_sum_minor([100, 200, 300], "claim gross").unwrap(), 600);
        assert!(matches!(
            checked_sum_minor([i64::MAX, 1], "claim gross"),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn claim_net_rejects_deductions_beyond_gross() {
        assert_eq!(checked_claim_net(10_000, 1_000, 2_000, 3_000).unwrap(), 4_000);
        assert!(matches!(
            checked_claim_net(10_000, 2_000, 3_000, 6_000),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn claim_net_rejects_arithmetic_overflow() {
        assert!(matches!(
            checked_claim_net(i64::MAX, 0, 0, -1),
            Err(AppError::Validation(_))
        ));
    }
}


#[cfg(test)]
mod concurrent_advance_recovery_tests {
    use super::{insert_test_contractor, open_advances_for_claim};
    use chrono::NaiveDate;
    use sqlx::postgres::PgPoolOptions;
    use uuid::Uuid;

    fn database_url() -> Option<String> {
        std::env::var("YL_TEST_DATABASE_URL")
            .ok()
            .filter(|value| !value.trim().is_empty())
    }

    #[tokio::test]
    async fn second_claim_reads_advance_balance_after_first_recovery_commits() {
        let Some(url) = database_url() else {
            if std::env::var("YL_TEST_DATABASE_REQUIRED").as_deref() == Ok("1") {
                panic!("YL_TEST_DATABASE_REQUIRED is set but no test database URL is configured");
            }
            eprintln!("SKIP: no PostgreSQL test database configured");
            return;
        };
        let pool = PgPoolOptions::new()
            .max_connections(3)
            .connect(&url)
            .await
            .expect("connect to isolated PostgreSQL test database");

        let suffix = Uuid::now_v7().simple().to_string();
        let company_id: Uuid = sqlx::query_scalar(
            "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
        )
        .bind(format!("ADV-LOCK-{suffix}"))
        .bind("Advance Lock Test Company")
        .fetch_one(&pool)
        .await
        .expect("insert test company");
        let project_id: Uuid = sqlx::query_scalar(
            "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Advance Lock Project', 'AFN') RETURNING id",
        )
        .bind(company_id)
        .bind(format!("ADV-LOCK-P-{suffix}"))
        .fetch_one(&pool)
        .await
        .expect("insert test project");
        let contractor_id = insert_test_contractor(
            &pool,
            company_id,
            &format!("ADV-LOCK-C-{suffix}"),
            "Advance Lock Contractor",
        ).await;
        let account_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO accounting.account
                (company_id, code, name, root_type, account_type, normal_balance)
            VALUES ($1, $2, 'Advance Lock Cash', 'ASSET', 'CASH', 'DEBIT')
            RETURNING id
            "#,
        )
        .bind(company_id)
        .bind(format!("ADV-LOCK-A-{suffix}"))
        .fetch_one(&pool)
        .await
        .expect("insert test cash account");
        let advance_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO contractors.contractor_advance
                (company_id, contractor_id, project_id, advance_no,
                 advance_date, amount_minor, cash_account_id, status)
            VALUES ($1, $2, $3, $4, $5, 1000, $6, 'OPEN')
            RETURNING id
            "#,
        )
        .bind(company_id)
        .bind(contractor_id)
        .bind(project_id)
        .bind(format!("ADV-LOCK-N-{suffix}"))
        .bind(NaiveDate::from_ymd_opt(2026, 1, 1).unwrap())
        .bind(account_id)
        .fetch_one(&pool)
        .await
        .expect("insert test advance");

        // The first posting transaction locks the advance row before it
        // computes outstanding balance.
        let mut first_tx = pool.begin().await.expect("begin first claim transaction");
        let first_read = open_advances_for_claim(
            &mut first_tx,
            company_id,
            contractor_id,
            project_id,
            None,
        )
        .await
        .expect("first claim locks the FIFO advance");
        assert_eq!(first_read.len(), 1);
        assert_eq!(first_read[0].recovered_minor, 0);

        // A second claim blocks on the same row lock. After the first claim
        // commits its recovery, PostgreSQL returns the updated row version.
        let second_pool = pool.clone();
        let second_task = tokio::spawn(async move {
            let mut second_tx = second_pool.begin().await.expect("begin second claim transaction");
            let rows = open_advances_for_claim(
                &mut second_tx,
                company_id,
                contractor_id,
                project_id,
                None,
            )
            .await
            .expect("second claim reads the locked advance after commit");
            second_tx.commit().await.expect("commit second claim read");
            rows
        });
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        sqlx::query(
            r#"
            UPDATE contractors.contractor_advance
            SET recovered_minor = 600,
                status = 'PARTIALLY_RECOVERED',
                version = version + 1
            WHERE id = $1 AND company_id = $2
            "#,
        )
        .bind(advance_id)
        .bind(company_id)
        .execute(&mut *first_tx)
        .await
        .expect("first claim records recovery");
        first_tx.commit().await.expect("commit first claim recovery");

        let second_read = second_task.await.expect("second claim task completes");
        assert_eq!(second_read.len(), 1);
        assert_eq!(second_read[0].id, advance_id);
        assert_eq!(second_read[0].amount_minor - second_read[0].recovered_minor, 400);

        sqlx::query("DELETE FROM contractors.contractor_advance WHERE company_id = $1")
            .bind(company_id)
            .execute(&pool)
            .await
            .expect("delete test advances");
        let partner_id: Uuid = sqlx::query_scalar(
            "SELECT business_partner_id FROM contractors.contractor WHERE id = $1",
        )
        .bind(contractor_id)
        .fetch_one(&pool)
        .await
        .expect("read test contractor business partner");
        sqlx::query("DELETE FROM contractors.contractor WHERE id = $1")
            .bind(contractor_id)
            .execute(&pool)
            .await
            .expect("delete test contractor");
        sqlx::query("DELETE FROM core.business_partner_source_link WHERE company_id = $1 AND business_partner_id = $2")
            .bind(company_id)
            .bind(partner_id)
            .execute(&pool)
            .await
            .expect("delete test contractor source link");
        sqlx::query("DELETE FROM core.business_partner_role WHERE company_id = $1 AND business_partner_id = $2")
            .bind(company_id)
            .bind(partner_id)
            .execute(&pool)
            .await
            .expect("delete test contractor role");
        sqlx::query("DELETE FROM core.business_partner WHERE company_id = $1 AND id = $2")
            .bind(company_id)
            .bind(partner_id)
            .execute(&pool)
            .await
            .expect("delete test business partner");
        sqlx::query("DELETE FROM projects.project WHERE id = $1")
            .bind(project_id)
            .execute(&pool)
            .await
            .expect("delete test project");
        sqlx::query("DELETE FROM accounting.account WHERE id = $1")
            .bind(account_id)
            .execute(&pool)
            .await
            .expect("delete test account");
        sqlx::query("DELETE FROM core.company WHERE id = $1")
            .bind(company_id)
            .execute(&pool)
            .await
            .expect("delete test company");
        pool.close().await;
    }
}

#[cfg(test)]
mod equipment_issue_lock_order_tests {
    use super::ordered_unique_equipment_issue_ids;
    use uuid::Uuid;

    #[test]
    fn equipment_issue_ids_are_sorted_for_deterministic_row_locking() {
        let first = Uuid::from_u128(1);
        let second = Uuid::from_u128(2);
        let third = Uuid::from_u128(3);

        assert_eq!(
            ordered_unique_equipment_issue_ids(vec![third, first, second]).unwrap(),
            vec![first, second, third],
        );
    }

    #[test]
    fn duplicate_equipment_issue_ids_are_rejected_before_locking() {
        let issue_id = Uuid::from_u128(7);
        assert!(ordered_unique_equipment_issue_ids(vec![issue_id, issue_id]).is_err());
    }
}
