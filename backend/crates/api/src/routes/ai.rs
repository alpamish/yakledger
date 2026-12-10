//! Permission-gated, tenant-scoped AI assistant conversation persistence.
//!
//! This module deliberately contains no model/provider integration and no
//! arbitrary SQL interface. Provider-backed responses and read-only ERP tools
//! are separate checkpoints.
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use yl_core::errors::{AppError, AppResult};

use crate::{
    app::AppState,
    auth_ext::{CurrentUser, require, require_project_in_company},
};

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Conversation {
    pub id: Uuid,
    pub title: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub last_message_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Message {
    pub id: Uuid,
    pub role: String,
    pub content: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateConversation {
    pub title: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ProjectExpenseQuery {
    pub project_id: Uuid,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ContractorBalanceQuery {
    pub project_id: Uuid,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ContractorBalanceSummary {
    pub contractor_id: Uuid,
    pub contractor_name: String,
    pub currency: String,
    pub outstanding_claim_payable_minor: i64,
    pub unreleased_retention_minor: i64,
    pub outstanding_advance_minor: i64,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ProjectExpenseSummary {
    pub expense_no: String,
    pub expense_date: NaiveDate,
    pub account_code: String,
    pub account_name: String,
    pub amount_minor: i64,
    pub currency: String,
    pub description: String,
}

const CONVERSATION_COLUMNS: &str =
    "id, title, created_at, updated_at, last_message_at";
const MESSAGE_COLUMNS: &str = "id, role, content, created_at";

fn validate_title(title: Option<String>) -> AppResult<String> {
    let title = title.unwrap_or_else(|| "New conversation".to_string());
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 160 {
        return Err(AppError::Validation(
            "conversation title must contain 1 to 160 characters".to_string(),
        ));
    }
    Ok(title.to_string())
}

/// List only the authenticated user's active conversations in their company.
pub async fn list_conversations(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<Vec<Conversation>>> {
    require(&user.0, "ai:chat")?;
    let rows = sqlx::query_as::<_, Conversation>(&format!(
        "SELECT {CONVERSATION_COLUMNS} FROM ai.conversation
         WHERE company_id = $1 AND user_id = $2 AND deleted_at IS NULL
         ORDER BY COALESCE(last_message_at, updated_at) DESC, id DESC
         LIMIT 100"
    ))
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

/// Create a conversation owned by the authenticated company and user.
pub async fn create_conversation(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateConversation>,
) -> AppResult<(StatusCode, Json<Conversation>)> {
    require(&user.0, "ai:chat")?;
    let title = validate_title(payload.title)?;
    let row = sqlx::query_as::<_, Conversation>(&format!(
        "INSERT INTO ai.conversation (company_id, user_id, title)
         VALUES ($1, $2, $3)
         RETURNING {CONVERSATION_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(title)
    .fetch_one(&state.pool)
    .await?;
    Ok((StatusCode::CREATED, Json(row)))
}

/// Fetch messages only when the parent conversation belongs to this actor.
pub async fn list_messages(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(conversation_id): Path<Uuid>,
) -> AppResult<Json<Vec<Message>>> {
    require(&user.0, "ai:chat")?;
    let rows = sqlx::query_as::<_, Message>(&format!(
        "SELECT {MESSAGE_COLUMNS} FROM ai.message
         WHERE conversation_id = $1 AND company_id = $2 AND user_id = $3
           AND EXISTS (
               SELECT 1 FROM ai.conversation c
               WHERE c.id = $1 AND c.company_id = $2 AND c.user_id = $3
                 AND c.deleted_at IS NULL
           )
         ORDER BY created_at ASC, id ASC
         LIMIT 500"
    ))
    .bind(conversation_id)
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .fetch_all(&state.pool)
    .await?;
    // A missing/out-of-scope conversation returns an empty collection rather
    // than exposing whether another user's identifier exists.
    Ok(Json(rows))
}

/// Read-only, project-scoped view of posted expenses for assistant tools.
/// Both the assistant permission and the underlying finance/project permissions
/// are required; the project must belong to this company and the user's scope.
pub async fn project_expenses(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ProjectExpenseQuery>,
) -> AppResult<Json<Vec<ProjectExpenseSummary>>> {
    require(&user.0, "ai:chat")?;
    require(&user.0, "expenses:view")?;
    require(&user.0, "projects:view")?;
    if query.from.zip(query.to).is_some_and(|(from, to)| from > to) {
        return Err(AppError::Validation("from date must be on or before to date".to_string()));
    }
    let mut tx = state.pool.begin().await?;
    require_project_in_company(&mut tx, &user.0, query.project_id).await?;
    let limit = query.limit.unwrap_or(100).clamp(1, 200);
    let rows = sqlx::query_as::<_, ProjectExpenseSummary>(
        r#"
        SELECT e.expense_no, e.expense_date, a.code AS account_code,
               a.name AS account_name, e.amount_minor, e.currency,
               e.description
        FROM expenses.expense e
        JOIN accounting.account a
          ON a.id = e.expense_account_id AND a.company_id = e.company_id
        WHERE e.company_id = $1 AND e.project_id = $2
          AND e.status = 'POSTED'
          AND ($3::date IS NULL OR e.expense_date >= $3)
          AND ($4::date IS NULL OR e.expense_date <= $4)
        ORDER BY e.expense_date DESC, e.expense_no DESC
        LIMIT $5
        "#,
    )
    .bind(user.0.company_id)
    .bind(query.project_id)
    .bind(query.from)
    .bind(query.to)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

/// Reuse the canonical budget variance calculation after adding the assistant
/// capability gate. The underlying handler enforces projects:view and project scope.
pub async fn project_budget_variance(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(project_id): Path<Uuid>,
) -> AppResult<Json<Vec<crate::routes::projects::BudgetVarianceLine>>> {
    require(&user.0, "ai:chat")?;
    crate::routes::projects::project_budget_variance(
        State(state),
        user,
        Path(project_id),
    )
    .await
}


/// Read-only contractor balances for one authorized project. The three
/// balances remain separate: posted claim payable, unreleased retention,
/// and open contractor advances. Claims and advances currently post in AFN.
pub async fn contractor_balances(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ContractorBalanceQuery>,
) -> AppResult<Json<Vec<ContractorBalanceSummary>>> {
    require(&user.0, "ai:chat")?;
    require(&user.0, "projects:view")?;
    require(&user.0, "contractors:view")?;
    require(&user.0, "contractors:claims:view")?;

    let mut tx = state.pool.begin().await?;
    require_project_in_company(&mut tx, &user.0, query.project_id).await?;
    let rows = sqlx::query_as::<_, ContractorBalanceSummary>(
        r#"
        WITH claim_balances AS (
            SELECT contractor_id,
                   SUM(net_minor - paid_minor)::BIGINT AS claim_payable,
                   SUM(retention_minor - retention_released_minor)::BIGINT AS retention_held
            FROM contractors.claim
            WHERE company_id = $1 AND project_id = $2 AND status = 'POSTED'
            GROUP BY contractor_id
        ),
        advance_balances AS (
            SELECT contractor_id,
                   SUM(amount_minor - recovered_minor)::BIGINT AS advance_outstanding
            FROM contractors.contractor_advance
            WHERE company_id = $1 AND project_id = $2
              AND status IN ('OPEN', 'PARTIALLY_RECOVERED')
            GROUP BY contractor_id
        )
        SELECT c.id AS contractor_id, c.name AS contractor_name,
               'AFN'::TEXT AS currency,
               COALESCE(cb.claim_payable, 0)::BIGINT AS outstanding_claim_payable_minor,
               COALESCE(cb.retention_held, 0)::BIGINT AS unreleased_retention_minor,
               COALESCE(ab.advance_outstanding, 0)::BIGINT AS outstanding_advance_minor
        FROM contractors.contractor c
        LEFT JOIN claim_balances cb ON cb.contractor_id = c.id
        LEFT JOIN advance_balances ab ON ab.contractor_id = c.id
        WHERE c.company_id = $1
          AND (COALESCE(cb.claim_payable, 0) <> 0
            OR COALESCE(cb.retention_held, 0) <> 0
            OR COALESCE(ab.advance_outstanding, 0) <> 0)
        ORDER BY c.name ASC, c.id ASC
        "#,
    )
    .bind(user.0.company_id)
    .bind(query.project_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

/// Soft-delete a conversation without affecting another user's records.
pub async fn delete_conversation(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(conversation_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    require(&user.0, "ai:chat")?;
    let result = sqlx::query(
        "UPDATE ai.conversation
         SET deleted_at = now(), updated_at = now()
         WHERE id = $1 AND company_id = $2 AND user_id = $3
           AND deleted_at IS NULL"
    )
    .bind(conversation_id)
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .execute(&state.pool)
    .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::NotFound("conversation".to_string()));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::validate_title;
    use yl_core::errors::AppError;

    #[test]
    fn title_defaults_and_trims() {
        assert_eq!(validate_title(None).unwrap(), "New conversation");
        assert_eq!(validate_title(Some("  Budget review  ".into())).unwrap(), "Budget review");
    }

    #[test]
    fn title_rejects_empty_and_oversized_values() {
        assert!(matches!(validate_title(Some("  ".into())), Err(AppError::Validation(_))));
        assert!(matches!(validate_title(Some("x".repeat(161))), Err(AppError::Validation(_))));
    }
}
