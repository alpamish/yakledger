//! Expense accrual documents. Creating an expense posts a balanced journal:
//! Dr expense account / Cr expense payable.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};
use yl_core::{Currency, MoneyMinor};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType, PartyRef};

use crate::app::AppState;
use crate::auth_ext::{require, require_project_dimensions, CurrentUser};
use crate::routes::journals::ReverseJournal;

#[derive(Debug, Clone, Serialize)]
pub struct BudgetControlWarning {
    pub budget_id: Uuid,
    pub currency: String,
    pub budget_version: i32,
    pub budget_amount_minor: i64,
    pub actual_before_minor: i64,
    pub expense_amount_minor: i64,
    pub projected_total_minor: i64,
    pub over_budget_minor: i64,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Expense {
    pub id: Uuid,
    pub company_id: Uuid,
    pub expense_no: String,
    pub expense_date: NaiveDate,
    pub expense_account_id: Uuid,
    pub amount_minor: i64,
    pub currency: String,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub payee_type: Option<String>,
    pub payee_id: Option<Uuid>,
    pub description: String,
    pub status: String,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub posted_at: Option<DateTime<Utc>>,
    pub version: i32,
    #[sqlx(skip)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub budget_warnings: Vec<BudgetControlWarning>,
}

const EXPENSE_COLUMNS: &str = "id, company_id, expense_no, expense_date, expense_account_id, \
    amount_minor, currency, project_id, cost_center_id, payee_type, payee_id, description, \
    status, journal_id, reversal_journal_id, reversed_at, reversal_reason, created_by, created_at, posted_at, version";

#[derive(Debug, Deserialize)]
pub struct CreateExpense {
    pub expense_date: Option<NaiveDate>,
    pub account_code: Option<String>,
    pub account_id: Option<Uuid>,
    pub amount_minor: i64,
    pub currency: Option<String>,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub payee_type: Option<String>,
    pub payee_id: Option<Uuid>,
    pub description: String,
}

#[derive(Debug, Deserialize)]
pub struct ExpenseQuery {
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub project_id: Option<Uuid>,
    pub status: Option<String>,
    pub limit: Option<i64>,
}

fn parse_party(party_type: Option<String>, party_id: Option<Uuid>) -> AppResult<Option<PartyRef>> {
    let Some(kind) = party_type.filter(|k| !k.trim().is_empty()) else {
        return Ok(None);
    };
    // Suppliers/employees are not yet first-class tables in Phase 3. A payee
    // type without an id is stored on the document but cannot tag GL lines.
    let Some(id) = party_id else {
        return Ok(None);
    };
    Ok(Some(match kind.trim().to_ascii_uppercase().as_str() {
        "CONTRACTOR" => PartyRef::Contractor(id),
        "EMPLOYEE" => PartyRef::Employee(id),
        "SUPPLIER" => PartyRef::Supplier(id),
        "CLIENT" => PartyRef::Client(id),
        "OTHER" => PartyRef::Other(id),
        other => return Err(AppError::Validation(format!("unknown payee_type {other}"))),
    }))
}

#[derive(Debug, FromRow)]
struct BudgetControlRow {
    budget_id: Uuid,
    version_no: i32,
    budget_amount_minor: i64,
    control_action: String,
    actual_before_minor: i64,
    has_currency_mismatch: bool,
}

/// Apply the approved budget controls for the expense's exact project,
/// accounting date, account, and nullable cost-center dimension.
///
/// Matching is deliberately exact: a NULL cost center budget line controls
/// only expenses with no cost center; it is not a wildcard. Actuals include
/// POSTED expenses only, so reversed expenses no longer consume budget.
///
/// Lock matching approved budget rows before reading actuals. This serializes
/// competing expense posts against the same budget and prevents two concurrent
/// STOP-controlled expenses from both spending the same remaining balance.
async fn check_project_budget_controls(
    conn: &mut PgConnection,
    company_id: Uuid,
    project_id: Option<Uuid>,
    expense_date: NaiveDate,
    account_id: Uuid,
    cost_center_id: Option<Uuid>,
    expense_currency: &str,
    expense_amount_minor: i64,
) -> AppResult<Vec<BudgetControlWarning>> {
    let Some(project_id) = project_id else {
        return Ok(Vec::new());
    };

    // Match the lock order used by budget creation/approval: project first,
    // then budget rows. FOR SHARE is compatible across expense posts but
    // blocks concurrent budget approval/version changes until this post ends.
    sqlx::query(
        "SELECT id FROM projects.project WHERE company_id = $1 AND id = $2 FOR SHARE",
    )
    .bind(company_id)
    .bind(project_id)
    .fetch_one(&mut *conn)
    .await?;

    let locked_budgets = sqlx::query_as::<_, (Uuid, String)>(
        r#"
        SELECT b.id, p.currency
        FROM projects.project_budget b
        JOIN projects.budget_line bl ON bl.budget_id = b.id
        JOIN projects.project p ON p.company_id = b.company_id AND p.id = b.project_id
        WHERE b.company_id = $1
          AND b.project_id = $2
          AND b.status = 'APPROVED'
          AND $3::date BETWEEN b.period_start AND b.period_end
          AND bl.account_id = $4
          AND bl.cost_center_id IS NOT DISTINCT FROM $5
        ORDER BY b.id
        FOR UPDATE OF b
        "#,
    )
    .bind(company_id)
    .bind(project_id)
    .bind(expense_date)
    .bind(account_id)
    .bind(cost_center_id)
    .fetch_all(&mut *conn)
    .await?;

    if locked_budgets.iter().any(|(_, budget_currency)| budget_currency != expense_currency) {
        return Err(AppError::Validation(
            "expense currency must match the project currency when a project budget controls the expense".to_string(),
        ));
    }

    let controls = sqlx::query_as::<_, BudgetControlRow>(
        r#"
        SELECT b.id AS budget_id,
               b.version_no,
               bl.amount_minor AS budget_amount_minor,
               bl.control_action,
               COALESCE((
                   SELECT SUM(e.amount_minor)::bigint
                   FROM expenses.expense e
                   WHERE e.company_id = b.company_id
                     AND e.project_id = b.project_id
                     AND e.expense_account_id = bl.account_id
                     AND e.cost_center_id IS NOT DISTINCT FROM bl.cost_center_id
                     AND e.expense_date BETWEEN b.period_start AND b.period_end
                     AND e.status = 'POSTED'
                     AND e.currency = p.currency
               ), 0)::bigint AS actual_before_minor,
               EXISTS (
                   SELECT 1
                   FROM expenses.expense e
                   WHERE e.company_id = b.company_id
                     AND e.project_id = b.project_id
                     AND e.expense_account_id = bl.account_id
                     AND e.cost_center_id IS NOT DISTINCT FROM bl.cost_center_id
                     AND e.expense_date BETWEEN b.period_start AND b.period_end
                     AND e.status = 'POSTED'
                     AND e.currency <> p.currency
               ) AS has_currency_mismatch
        FROM projects.project_budget b
        JOIN projects.budget_line bl ON bl.budget_id = b.id
        JOIN projects.project p ON p.company_id = b.company_id AND p.id = b.project_id
        WHERE b.company_id = $1
          AND b.project_id = $2
          AND b.status = 'APPROVED'
          AND $3::date BETWEEN b.period_start AND b.period_end
          AND bl.account_id = $4
          AND bl.cost_center_id IS NOT DISTINCT FROM $5
        ORDER BY b.period_start, b.period_end, b.version_no DESC
        "#,
    )
    .bind(company_id)
    .bind(project_id)
    .bind(expense_date)
    .bind(account_id)
    .bind(cost_center_id)
    .fetch_all(&mut *conn)
    .await?;

    let mut warnings = Vec::new();
    for control in controls {
        if control.has_currency_mismatch {
            return Err(AppError::Conflict(
                "posted expenses for this budget dimension contain a currency inconsistent with the project; reconcile the existing records before posting".to_string(),
            ));
        }
        let projected = control.actual_before_minor
            .checked_add(expense_amount_minor)
            .ok_or_else(|| AppError::Validation("projected budget spend exceeds supported range".to_string()))?;
        if projected <= control.budget_amount_minor {
            continue;
        }
        let over_budget = projected - control.budget_amount_minor;
        match control.control_action.as_str() {
            "STOP" => {
                return Err(AppError::Conflict(format!(
                    "budget STOP: project {project_id}, budget version {}, account {account_id} would exceed its {expense_currency} limit by {} minor units",
                    control.version_no, over_budget
                )));
            }
            "WARN" => warnings.push(BudgetControlWarning {
                budget_id: control.budget_id,
                currency: expense_currency.to_string(),
                budget_version: control.version_no,
                budget_amount_minor: control.budget_amount_minor,
                actual_before_minor: control.actual_before_minor,
                expense_amount_minor,
                projected_total_minor: projected,
                over_budget_minor: over_budget,
            }),
            "IGNORE" => {}
            other => {
                return Err(AppError::Conflict(format!(
                    "unsupported persisted budget control action {other}"
                )));
            }
        }
    }
    Ok(warnings)
}

pub async fn create_expense(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateExpense>,
) -> AppResult<(StatusCode, Json<Expense>)> {
    require(&user.0, "expenses:create")?;

    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".to_string()));
    }
    if payload.project_id.is_none() && payload.cost_center_id.is_none() {
        return Err(AppError::MissingDimension);
    }
    let party = parse_party(payload.payee_type.clone(), payload.payee_id)?;
    let currency = payload
        .currency
        .as_deref()
        .and_then(Currency::from_code)
        .unwrap_or(Currency::AFN);
    let expense_date = payload.expense_date.unwrap_or_else(|| Utc::now().date_naive());

    let mut tx = state.pool.begin().await?;
    require_project_dimensions(&mut tx, &user.0, payload.project_id, payload.cost_center_id).await?;

    let account = match (payload.account_code.as_deref(), payload.account_id) {
        (Some(code), None) => {
            yl_accounting::accounts::by_code(&mut tx, user.0.company_id, code).await?
        }
        (None, Some(id)) => yl_accounting::accounts::by_id(&mut tx, user.0.company_id, id).await?,
        _ => {
            return Err(AppError::Validation(
                "provide exactly one of account_code or account_id".to_string(),
            ));
        }
    };
    yl_accounting::accounts::validate_account(&account, user.0.company_id)?;

    let budget_warnings = check_project_budget_controls(
        &mut tx,
        user.0.company_id,
        payload.project_id,
        expense_date,
        account.id,
        payload.cost_center_id,
        currency.code(),
        payload.amount_minor,
    )
    .await?;

    let expense_no =
        yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "expense", "EXP-", 6)
            .await?;

    let expense = sqlx::query_as::<_, Expense>(&format!(
        "INSERT INTO expenses.expense \
            (company_id, expense_no, expense_date, expense_account_id, amount_minor, \
             currency, project_id, cost_center_id, payee_type, payee_id, description, \
             status, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'DRAFT', $12) \
         RETURNING {EXPENSE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&expense_no)
    .bind(expense_date)
    .bind(account.id)
    .bind(payload.amount_minor)
    .bind(currency.code())
    .bind(payload.project_id)
    .bind(payload.cost_center_id)
    .bind(payload.payee_type.as_deref().map(|s| s.to_ascii_uppercase()))
    .bind(payload.payee_id)
    .bind(&payload.description)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let amount = MoneyMinor(payload.amount_minor);
    let dimensions = (payload.project_id, payload.cost_center_id);
    let lines = vec![
        JournalLineCommand::debit_account(account.id, amount)
            .with_dimensions(dimensions.0, dimensions.1)
            .with_party(party.clone())
            .with_description(payload.description.clone()),
        JournalLineCommand::credit(AccountRole::ExpensePayable, amount)
            .with_dimensions(dimensions.0, dimensions.1)
            .with_party(party)
            .with_description(payload.description.clone()),
    ];

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Expense,
        posting_date: expense_date,
        source_type: "EXPENSE".to_string(),
        source_id: expense.id,
        reversal_of_id: None,
        description: format!("Expense {} — {}", expense.expense_no, payload.description),
        currency,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let expense = sqlx::query_as::<_, Expense>(&format!(
        "UPDATE expenses.expense \
         SET status = 'POSTED', journal_id = $3, posted_at = now(), version = version + 1 \
         WHERE company_id = $1 AND id = $2 \
         RETURNING {EXPENSE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(expense.id)
    .bind(journal.entry.id)
    .fetch_one(&mut *tx)
    .await?;
    let mut expense = expense;
    expense.budget_warnings = budget_warnings;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(expense)))
}

pub async fn list_expenses(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ExpenseQuery>,
) -> AppResult<Json<Vec<Expense>>> {
    require(&user.0, "expenses:view")?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);

    let rows = sqlx::query_as::<_, Expense>(&format!(
        "SELECT {EXPENSE_COLUMNS} FROM expenses.expense \
         WHERE company_id = $1 \
           AND (project_id IS NULL OR EXISTS (SELECT 1 FROM projects.project p WHERE p.company_id = expenses.expense.company_id AND p.id = expenses.expense.project_id)) \
           AND (cost_center_id IS NULL OR EXISTS (SELECT 1 FROM projects.cost_center cc WHERE cc.company_id = expenses.expense.company_id AND cc.id = expenses.expense.cost_center_id)) \
           AND ($2::date IS NULL OR expense_date >= $2) \
           AND ($3::date IS NULL OR expense_date <= $3) \
           AND ($4::uuid IS NULL OR project_id = $4) \
           AND ($5::text IS NULL OR status = $5) \
           AND ($7::boolean OR project_id = ANY($8)) \
         ORDER BY expense_date DESC, expense_no DESC \
         LIMIT $6"
    ))
    .bind(user.0.company_id)
    .bind(query.from)
    .bind(query.to)
    .bind(query.project_id)
    .bind(query.status)
    .bind(limit)
    .bind(user.0.project_scope.all)
    .bind(&user.0.project_scope.ids)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn get_expense(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(expense_id): Path<Uuid>,
) -> AppResult<Json<Expense>> {
    require(&user.0, "expenses:view")?;
    let expense = sqlx::query_as::<_, Expense>(&format!(
        "SELECT {EXPENSE_COLUMNS} FROM expenses.expense WHERE company_id = $1 AND id = $2"
    ))
    .bind(user.0.company_id)
    .bind(expense_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("expense {expense_id}")))?;
    let mut conn = state.pool.acquire().await?;
    require_project_dimensions(&mut conn, &user.0, expense.project_id, expense.cost_center_id).await?;
    Ok(Json(expense))
}

pub async fn reverse_expense(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(expense_id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<Expense>> {
    require(&user.0, "expenses:reverse")?;

    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }

    let mut tx = state.pool.begin().await?;

    let expense = sqlx::query_as::<_, Expense>(&format!(
        "SELECT {EXPENSE_COLUMNS} FROM expenses.expense \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(expense_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("expense {expense_id}")))?;
    require_project_dimensions(&mut tx, &user.0, expense.project_id, expense.cost_center_id).await?;

    if expense.status != "POSTED" {
        return Err(AppError::Conflict(format!(
            "expense {} is {} and cannot be reversed",
            expense.expense_no, expense.status
        )));
    }
    if expense.reversal_journal_id.is_some() || expense.reversed_at.is_some() || expense.reversal_reason.is_some() {
        return Err(AppError::Conflict("expense already has reversal identity".into()));
    }
    let (foreign_payment_allocations, active_payment_allocations, invalid_payment_allocations): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE p.id IS NULL OR p.company_id <> $1)::bigint,
            COUNT(*) FILTER (WHERE p.company_id = $1 AND p.status IN ('DRAFT', 'POSTED'))::bigint,
            COUNT(*) FILTER (WHERE pa.amount_minor <= 0)::bigint
        FROM payments.payment_allocation pa
        LEFT JOIN payments.payment p ON p.id = pa.payment_id
        WHERE pa.target_type = 'EXPENSE' AND pa.target_id = $2
        "#,
    )
    .bind(user.0.company_id)
    .bind(expense.id)
    .fetch_one(&mut *tx)
    .await?;
    if invalid_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "expense has non-positive payment allocations; manual reconciliation required".into(),
        ));
    }
    if foreign_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "expense has payment allocations referencing a missing or cross-company payment; manual reconciliation required".into(),
        ));
    }
    if active_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "expense has draft or posted payment allocations; remove or reverse payments before reversing the expense".into(),
        ));
    }
    let journal_id = expense
        .journal_id
        .ok_or_else(|| AppError::Conflict("expense has no journal".to_string()))?;
    let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !journal_identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some("EXPENSE")
            && source_id == Some(expense.id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(
            "expense journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, expense.amount_minor,
    ).await?;

    let reversal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;

    let expense = sqlx::query_as::<_, Expense>(&format!(
        "UPDATE expenses.expense \
         SET status = 'REVERSED', reversal_journal_id = $3, reversed_at = now(), \
             reversal_reason = $4, version = version + 1 \
         WHERE company_id = $1 AND id = $2 AND status = 'POSTED' \
           AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL \
         RETURNING {EXPENSE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(expense_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("expense changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'EXPENSE_REVERSED', 'EXPENSE', $3,
                jsonb_build_object('status', 'POSTED', 'journal_id', $4, 'amount_minor', $5),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $6, 'reason', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(expense_id)
    .bind(journal_id)
    .bind(expense.amount_minor)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(expense))
}
