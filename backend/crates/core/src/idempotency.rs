//! Idempotency support for POST endpoints.
//!
//! Clients send an `Idempotency-Key` header. The server stores the key, the
//! request-body hash, and the response. Retries with the same key and same
//! body hash return the stored response; a different body hash returns 409.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use uuid::Uuid;

use crate::errors::AppResult;

/// Stored idempotency record.
#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct IdempotencyRecord {
    pub company_id: Uuid,
    pub key: String,
    pub endpoint: String,
    pub request_hash: String,
    pub response_status: Option<i32>,
    pub response_body: Option<serde_json::Value>,
    pub created_at: chrono::DateTime<chrono::Utc>,
    pub expires_at: Option<chrono::DateTime<chrono::Utc>>,
}

/// Compute a SHA-256 hex digest of the request body for binding to the key.
pub fn request_hash(body: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(body);
    hex::encode(hasher.finalize())
}

/// Look up an existing idempotency record for a key.
pub async fn lookup(
    pool: &PgPool,
    company_id: Uuid,
    key: &str,
) -> AppResult<Option<IdempotencyRecord>> {
    let record = sqlx::query_as(
        r#"
        SELECT company_id, key, endpoint, request_hash, response_status,
               response_body, created_at, expires_at
        FROM core.idempotency_key
        WHERE company_id = $1 AND key = $2
        "#,
    )
    .bind(company_id)
    .bind(key)
    .fetch_optional(pool)
    .await?;

    Ok(record)
}

/// Store a new idempotency record. Returns an error if a different record
/// already exists for the same key (caller should compare request_hash).
pub async fn store(
    pool: &PgPool,
    company_id: Uuid,
    key: &str,
    endpoint: &str,
    request_hash: &str,
    response_status: i32,
    response_body: &serde_json::Value,
    ttl_seconds: i64,
) -> AppResult<IdempotencyRecord> {
    let now = chrono::Utc::now();
    let expires_at = now + chrono::Duration::seconds(ttl_seconds);

    let record = sqlx::query_as(
        r#"
        INSERT INTO core.idempotency_key
            (company_id, key, endpoint, request_hash, response_status,
             response_body, created_at, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING company_id, key, endpoint, request_hash, response_status,
                  response_body, created_at, expires_at
        "#,
    )
    .bind(company_id)
    .bind(key)
    .bind(endpoint)
    .bind(request_hash)
    .bind(response_status)
    .bind(response_body)
    .bind(now)
    .bind(expires_at)
    .fetch_one(pool)
    .await?;

    Ok(record)
}

/// Clean up expired idempotency keys (run periodically by the worker or a
/// scheduled task).
pub async fn cleanup_expired(pool: &PgPool) -> AppResult<u64> {
    let result = sqlx::query(
        r#"
        DELETE FROM core.idempotency_key
        WHERE expires_at IS NOT NULL AND expires_at < $1
        "#,
    )
    .bind(chrono::Utc::now())
    .execute(pool)
    .await?;

    Ok(result.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_hash_is_deterministic() {
        let a = request_hash(b"{\"amount\":100}");
        let b = request_hash(b"{\"amount\":100}");
        assert_eq!(a, b);
        assert_eq!(a.len(), 64);
    }

    #[test]
    fn request_hash_changes_with_body() {
        let a = request_hash(b"{\"amount\":100}");
        let b = request_hash(b"{\"amount\":200}");
        assert_ne!(a, b);
    }
}
