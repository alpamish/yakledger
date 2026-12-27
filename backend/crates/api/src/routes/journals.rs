//! Manual journals and journal drill-down.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{NaiveDate, Utc};
use serde::Deserialize;
use uuid::Uuid;

use yl_accounting::model::{JournalEntry, PostedJournal};
use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};
use yl_core::{Currency, MoneyMinor};
use yl_domain::{
    AccountSelector, JournalCommand, JournalLineCommand, JournalType, PartyRef,
};

use crate::app::AppState;
use crate::auth_ext::{require, require_project_dimensions, CurrentUser};

#[derive(Debug, Deserialize)]
pub struct JournalLineRequest {
    pub account_role: Option<String>,
    pub account_id: Option<Uuid>,
    pub debit_minor: Option<i64>,
    pub credit_minor: Option<i64>,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub party_type: Option<String>,
    pub party_id: Option<Uuid>,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateJournal {
    pub journal_type: Option<String>,
    pub posting_date: Option<NaiveDate>,
    pub description: Option<String>,
    pub currency: Option<String>,
    pub lines: Vec<JournalLineRequest>,
}

#[derive(Debug, Deserialize)]
pub struct JournalQuery {
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub journal_type: Option<String>,
    pub status: Option<String>,
    pub project_id: Option<Uuid>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ReverseJournal {
    pub reversal_date: Option<NaiveDate>,
    pub reason: Option<String>,
}

fn parse_journal_type(value: &str) -> AppResult<JournalType> {
    Ok(match value.trim().to_ascii_uppercase().as_str() {
        "MANUAL" => JournalType::Manual,
        "OPENING" => JournalType::Opening,
        "EXPENSE" => JournalType::Expense,
        "PAYMENT" => JournalType::Payment,
        "RECEIPT" => JournalType::Receipt,
        "TRANSFER" => JournalType::Transfer,
        "PAYROLL_ACCRUAL" => JournalType::PayrollAccrual,
        "PAYROLL_PAYMENT" => JournalType::PayrollPayment,
        "CLAIM" => JournalType::Claim,
        "RETENTION" => JournalType::Retention,
        "ADVANCE" => JournalType::Advance,
        "STOCK" => JournalType::Stock,
        "DEPRECIATION" => JournalType::Depreciation,
        "DISPOSAL" => JournalType::Disposal,
        "CLOSING" => JournalType::Closing,
        "REVERSAL" => JournalType::Reversal,
        other => {
            return Err(AppError::Validation(format!("unknown journal_type {other}")));
        }
    })
}

fn parse_party(party_type: Option<String>, party_id: Option<Uuid>) -> AppResult<Option<PartyRef>> {
    let Some(kind) = party_type.filter(|k| !k.trim().is_empty()) else {
        return Ok(None);
    };
    let id = party_id
        .ok_or_else(|| AppError::Validation("party_id is required when party_type is set".into()))?;
    Ok(Some(match kind.trim().to_ascii_uppercase().as_str() {
        "CONTRACTOR" => PartyRef::Contractor(id),
        "EMPLOYEE" => PartyRef::Employee(id),
        "SUPPLIER" => PartyRef::Supplier(id),
        "CLIENT" => PartyRef::Client(id),
        "OTHER" => PartyRef::Other(id),
        other => return Err(AppError::Validation(format!("unknown party_type {other}"))),
    }))
}

fn line_command(line: JournalLineRequest) -> AppResult<JournalLineCommand> {
    let account = match (line.account_role.as_deref(), line.account_id) {
        (Some(role), None) => AccountSelector::Role(
            AccountRole::parse(role)
                .ok_or_else(|| AppError::Validation(format!("unknown account_role {role}")))?,
        ),
        (None, Some(id)) => AccountSelector::Account(id),
        _ => {
            return Err(AppError::Validation(
                "each line needs exactly one of account_role or account_id".to_string(),
            ));
        }
    };

    let party = parse_party(line.party_type, line.party_id)?;
    Ok(JournalLineCommand {
        account,
        debit: MoneyMinor(line.debit_minor.unwrap_or(0)),
        credit: MoneyMinor(line.credit_minor.unwrap_or(0)),
        project_id: line.project_id,
        cost_center_id: line.cost_center_id,
        party,
        description: line.description,
    })
}

pub async fn create_journal(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateJournal>,
) -> AppResult<(StatusCode, Json<PostedJournal>)> {
    require(&user.0, "accounting:post")?;

    if payload.lines.is_empty() {
        return Err(AppError::Validation("journal requires lines".to_string()));
    }

    let journal_type = match payload.journal_type.as_deref() {
        Some(value) => parse_journal_type(value)?,
        None => JournalType::Manual,
    };
    let currency = payload
        .currency
        .as_deref()
        .and_then(Currency::from_code)
        .unwrap_or(Currency::AFN);
    let posting_date = payload.posting_date.unwrap_or_else(|| Utc::now().date_naive());

    let mut tx = state.pool.begin().await?;
    let mut lines = Vec::with_capacity(payload.lines.len());
    for line in payload.lines {
        require_project_dimensions(&mut tx, &user.0, line.project_id, line.cost_center_id).await?;
        lines.push(line_command(line)?);
    }

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type,
        posting_date,
        source_type: "MANUAL".to_string(),
        source_id: Uuid::now_v7(),
        reversal_of_id: None,
        description: payload.description.unwrap_or_else(|| "Manual journal".to_string()),
        currency,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;
    tx.commit().await?;

    Ok((StatusCode::CREATED, Json(journal)))
}

pub async fn list_journals(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<JournalQuery>,
) -> AppResult<Json<Vec<JournalEntry>>> {
    require(&user.0, "accounting:view")?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);

    let rows = sqlx::query_as::<_, JournalEntry>(
        r#"
        SELECT je.id, je.company_id, je.journal_no, je.journal_type, je.posting_date,
               je.period_id, je.status, je.source_type, je.source_id, je.reversal_of_id,
               je.description, je.currency, je.total_debit_minor, je.total_credit_minor,
               je.posted_at, je.posted_by, je.created_at, je.version
        FROM accounting.journal_entry je
        WHERE je.company_id = $1
          AND ($2::date IS NULL OR je.posting_date >= $2)
          AND ($3::date IS NULL OR je.posting_date <= $3)
          AND ($4::text IS NULL OR je.journal_type = $4)
          AND ($5::text IS NULL OR je.status = $5)
          AND NOT EXISTS (
                SELECT 1 FROM accounting.journal_line jl
                WHERE jl.journal_id = je.id
                  AND (
                    (jl.project_id IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM projects.project p WHERE p.company_id = je.company_id AND p.id = jl.project_id
                    ))
                    OR
                    (jl.cost_center_id IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM projects.cost_center cc WHERE cc.company_id = je.company_id AND cc.id = jl.cost_center_id
                    ))
                  )
              )
          AND ($6::uuid IS NULL OR EXISTS (
                SELECT 1 FROM accounting.journal_line jl
                WHERE jl.journal_id = je.id AND jl.project_id = $6
              ))
          AND ($8::boolean OR NOT EXISTS (
                SELECT 1 FROM accounting.journal_line jl
                WHERE jl.journal_id = je.id
                  AND (jl.project_id IS NULL OR NOT (jl.project_id = ANY($9)))
              ))
        ORDER BY je.posting_date DESC, je.journal_no DESC
        LIMIT $7
        "#,
    )
    .bind(user.0.company_id)
    .bind(query.from)
    .bind(query.to)
    .bind(query.journal_type)
    .bind(query.status)
    .bind(query.project_id)
    .bind(limit)
    .bind(user.0.project_scope.all)
    .bind(&user.0.project_scope.ids)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn get_journal(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(journal_id): Path<Uuid>,
) -> AppResult<Json<PostedJournal>> {
    require(&user.0, "accounting:view")?;
    let mut conn = state.pool.acquire().await?;
    let journal = yl_accounting::posting::load(&mut conn, user.0.company_id, journal_id).await?;
    for line in &journal.lines {
        require_project_dimensions(&mut conn, &user.0, line.project_id, line.cost_center_id).await?;
    }
    Ok(Json(journal))
}

pub async fn reverse_journal(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(journal_id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<(StatusCode, Json<PostedJournal>)> {
    require(&user.0, "accounting:reverse")?;

    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }

    let mut tx = state.pool.begin().await?;
    let original = yl_accounting::posting::load(&mut tx, user.0.company_id, journal_id).await?;
    if original.entry.source_type.as_deref() != Some("MANUAL") {
        return Err(AppError::Conflict(
            "source-linked journals must be reversed through their source-document workflow so subledgers remain consistent".into(),
        ));
    }
    let has_stock_movements = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM inventory.stock_move WHERE company_id = $1 AND journal_id = $2)",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_one(&mut *tx)
    .await?;
    if has_stock_movements {
        return Err(AppError::Conflict(
            "stock-linked journals must be reversed through their source-document workflow so the stock ledger receives a compensating movement".into(),
        ));
    }
    for line in &original.lines {
        require_project_dimensions(&mut tx, &user.0, line.project_id, line.cost_center_id).await?;
    }
    let journal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;
    tx.commit().await?;

    Ok((StatusCode::CREATED, Json(journal)))
}
