//! Permission-gated, tenant-scoped AI assistant conversation persistence.
//!
//! This module deliberately contains no model/provider integration and no
//! arbitrary SQL interface. Provider-backed responses and read-only ERP tools
//! are separate checkpoints.
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use yl_core::errors::{AppError, AppResult};

use crate::{
    app::AppState,
    auth_ext::{CurrentUser, require},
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
