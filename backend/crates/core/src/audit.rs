//! Append-only audit events. Written in the same transaction as the business
//! mutation so audit is never decoupled from the change.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use crate::errors::AppResult;

/// An audit event recorded against an entity mutation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEvent {
    pub action: String,
    pub entity_type: String,
    pub entity_id: Option<Uuid>,
    pub before: Option<serde_json::Value>,
    pub after: Option<serde_json::Value>,
    pub reason: Option<String>,
    pub request_id: Option<String>,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub occurred_at: chrono::DateTime<Utc>,
}

impl AuditEvent {
    pub fn new(action: impl Into<String>, entity_type: impl Into<String>) -> Self {
        Self {
            action: action.into(),
            entity_type: entity_type.into(),
            entity_id: None,
            before: None,
            after: None,
            reason: None,
            request_id: None,
            ip_address: None,
            user_agent: None,
            occurred_at: Utc::now(),
        }
    }

    pub fn entity(mut self, entity_id: Uuid) -> Self {
        self.entity_id = Some(entity_id);
        self
    }

    pub fn before_after(mut self, before: Option<serde_json::Value>, after: Option<serde_json::Value>) -> Self {
        self.before = before;
        self.after = after;
        self
    }

    pub fn reason(mut self, reason: impl Into<String>) -> Self {
        self.reason = Some(reason.into());
        self
    }

    pub fn request_id(mut self, request_id: impl Into<String>) -> Self {
        self.request_id = Some(request_id.into());
        self
    }

    pub fn ip_address(mut self, ip: Option<std::net::IpAddr>) -> Self {
        self.ip_address = ip.map(|ip| ip.to_string());
        self
    }

    pub fn user_agent(mut self, ua: Option<String>) -> Self {
        self.user_agent = ua;
        self
    }
}

/// Record an audit event inside the given transaction.
pub async fn record<'a, E>(
    executor: E,
    company_id: Uuid,
    actor_id: Option<Uuid>,
    event: AuditEvent,
) -> AppResult<()>
where
    E: sqlx::Executor<'a, Database = sqlx::Postgres>,
{
    let ip_address = event.ip_address.as_deref();

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after, reason,
             request_id, ip_address, user_agent, occurred_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        "#,
    )
    .bind(company_id)
    .bind(actor_id)
    .bind(&event.action)
    .bind(&event.entity_type)
    .bind(event.entity_id)
    .bind(event.before.map(|v| serde_json::to_value(v).unwrap_or(serde_json::Value::Null)))
    .bind(event.after.map(|v| serde_json::to_value(v).unwrap_or(serde_json::Value::Null)))
    .bind(&event.reason)
    .bind(&event.request_id)
    .bind(ip_address)
    .bind(event.user_agent.as_deref())
    .bind(event.occurred_at)
    .execute(executor)
    .await?;

    Ok(())
}

/// Query recent audit events for an entity (used by the audit UI).
pub async fn recent_for_entity(
    pool: &PgPool,
    company_id: Uuid,
    entity_type: &str,
    entity_id: Uuid,
    limit: i64,
) -> AppResult<Vec<AuditEventRow>> {
    let rows = sqlx::query_as::<_, AuditEventRow>(
        r#"
        SELECT id, company_id, actor_id, action, entity_type, entity_id,
               before, after, reason, request_id, ip_address, user_agent,
               occurred_at
        FROM core.audit_event
        WHERE company_id = $1 AND entity_type = $2 AND entity_id = $3
        ORDER BY occurred_at DESC
        LIMIT $4
        "#,
    )
    .bind(company_id)
    .bind(entity_type)
    .bind(entity_id)
    .bind(limit)
    .fetch_all(pool)
    .await?;

    Ok(rows)
}

#[derive(Debug, sqlx::FromRow)]
pub struct AuditEventRow {
    pub id: i64,
    pub company_id: Uuid,
    pub actor_id: Option<Uuid>,
    pub action: String,
    pub entity_type: String,
    pub entity_id: Option<Uuid>,
    pub before: Option<serde_json::Value>,
    pub after: Option<serde_json::Value>,
    pub reason: Option<String>,
    pub request_id: Option<String>,
    pub ip_address: Option<String>,
    pub user_agent: Option<String>,
    pub occurred_at: chrono::DateTime<Utc>,
}
