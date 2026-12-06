//! Error model for YakhshiLedger.
//!
//! All request-path errors become RFC 9457 `application/problem+json`
//! responses. Internal details are never leaked to the client.

use axum::{
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Serialize;
use serde_json::json;
use std::fmt;
use thiserror::Error;

/// Top-level application error. Each variant maps to an HTTP status and a
/// stable `type` URI used by clients to handle errors programmatically.
#[derive(Debug, Error)]
pub enum AppError {
    #[error("validation failed: {0}")]
    Validation(String),
    #[error("unauthorized: authentication required")]
    Unauthorized,
    #[error("forbidden: insufficient permission")]
    Forbidden,
    #[error("not found: {0}")]
    NotFound(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("period is closed: {0}")]
    PeriodClosed(String),
    #[error("no accounting period for date {0}")]
    NoPeriod(String),
    #[error("budget exceeded: {0}")]
    BudgetExceeded(String),
    #[error("idempotency key reused with different payload")]
    IdempotencyMismatch,
    #[error("source document already posted: {0}")]
    AlreadyPosted(String),
    #[error("journal already reversed: {0}")]
    AlreadyReversed(String),
    #[error("unbalanced journal: debit={debit} credit={credit}")]
    Unbalanced { debit: i64, credit: i64 },
    #[error("invalid line direction: line must have debit xor credit")]
    InvalidLineDirection,
    #[error("missing dimension: line requires project or cost center")]
    MissingDimension,
    #[error("invalid account: {0}")]
    InvalidAccount(String),
    #[error("argon2 error: {0}")]
    Argon2(#[from] argon2::Error),
    #[error("argon2 password hash error: {0}")]
    Argon2PasswordHash(#[from] argon2::password_hash::Error),
    #[error("uuid parse error: {0}")]
    Uuid(#[from] uuid::Error),
    #[error("chrono parse error: {0}")]
    Chrono(#[from] chrono::ParseError),
    #[error("serde_json error: {0}")]
    SerdeJson(#[from] serde_json::Error),
    #[error("database error: {0}")]
    Sqlx(#[from] sqlx::Error),
    #[error("internal error: {0}")]
    Internal(#[from] anyhow::Error),
}

/// RFC 9457 problem details body.
#[derive(Debug, Clone, Serialize)]
pub struct ProblemDetails {
    #[serde(rename = "type")]
    pub type_uri: String,
    pub title: String,
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

impl AppError {
    /// Stable type URI for this error variant.
    pub fn type_uri(&self) -> &str {
        match self {
            AppError::Validation(_) => "https://yakshi.example/errors/validation",
            AppError::Unauthorized => "https://yakshi.example/errors/unauthorized",
            AppError::Forbidden => "https://yakshi.example/errors/forbidden",
            AppError::NotFound(_) => "https://yakshi.example/errors/not-found",
            AppError::Conflict(_) => "https://yakshi.example/errors/conflict",
            AppError::PeriodClosed(_) => "https://yakshi.example/errors/period-closed",
            AppError::NoPeriod(_) => "https://yakshi.example/errors/no-period",
            AppError::BudgetExceeded(_) => "https://yakshi.example/errors/budget-exceeded",
            AppError::IdempotencyMismatch => {
                "https://yakshi.example/errors/idempotency-mismatch"
            }
            AppError::AlreadyPosted(_) => "https://yakshi.example/errors/already-posted",
            AppError::AlreadyReversed(_) => "https://yakshi.example/errors/already-reversed",
            AppError::Unbalanced { .. } => "https://yakshi.example/errors/unbalanced",
            AppError::InvalidLineDirection => {
                "https://yakshi.example/errors/invalid-line-direction"
            }
            AppError::MissingDimension => "https://yakshi.example/errors/missing-dimension",
            AppError::InvalidAccount(_) => "https://yakshi.example/errors/invalid-account",
            AppError::Argon2(_) => "https://yakshi.example/errors/argon2",
            AppError::Argon2PasswordHash(_) => {
                "https://yakshi.example/errors/argon2-password-hash"
            }
            AppError::Uuid(_) => "https://yakshi.example/errors/uuid-parse",
            AppError::Chrono(_) => "https://yakshi.example/errors/chrono-parse",
            AppError::SerdeJson(_) => "https://yakshi.example/errors/serde-json",
            AppError::Sqlx(_) => "https://yakshi.example/errors/database",
            AppError::Internal(_) => "https://yakshi.example/errors/internal",
        }
    }

    pub fn title(&self) -> &str {
        match self {
            AppError::Validation(_) => "Validation failed",
            AppError::Unauthorized => "Unauthorized",
            AppError::Forbidden => "Forbidden",
            AppError::NotFound(_) => "Not found",
            AppError::Conflict(_) => "Conflict",
            AppError::PeriodClosed(_) => "Accounting period is closed",
            AppError::NoPeriod(_) => "No accounting period",
            AppError::BudgetExceeded(_) => "Budget exceeded",
            AppError::IdempotencyMismatch => "Idempotency key mismatch",
            AppError::AlreadyPosted(_) => "Already posted",
            AppError::AlreadyReversed(_) => "Already reversed",
            AppError::Unbalanced { .. } => "Unbalanced journal",
            AppError::InvalidLineDirection => "Invalid line direction",
            AppError::MissingDimension => "Missing dimension",
            AppError::InvalidAccount(_) => "Invalid account",
            AppError::Argon2(_) => "Password hashing error",
            AppError::Argon2PasswordHash(_) => "Password hash error",
            AppError::Uuid(_) => "UUID parse error",
            AppError::Chrono(_) => "Date parse error",
            AppError::SerdeJson(_) => "JSON error",
            AppError::Sqlx(_) => "Database error",
            AppError::Internal(_) => "Internal server error",
        }
    }

    pub fn status_code(&self) -> StatusCode {
        match self {
            AppError::Validation(_) => StatusCode::UNPROCESSABLE_ENTITY,
            AppError::Unauthorized => StatusCode::UNAUTHORIZED,
            AppError::Forbidden => StatusCode::FORBIDDEN,
            AppError::NotFound(_) => StatusCode::NOT_FOUND,
            AppError::Conflict(_) | AppError::AlreadyPosted(_) | AppError::AlreadyReversed(_) => {
                StatusCode::CONFLICT
            }
            AppError::PeriodClosed(_) | AppError::NoPeriod(_) | AppError::BudgetExceeded(_) => {
                StatusCode::CONFLICT
            }
            AppError::IdempotencyMismatch => StatusCode::CONFLICT,
            AppError::Unbalanced { .. }
            | AppError::InvalidLineDirection
            | AppError::MissingDimension
            | AppError::InvalidAccount(_) => StatusCode::UNPROCESSABLE_ENTITY,
            AppError::Argon2(_) | AppError::Argon2PasswordHash(_) | AppError::Sqlx(_)
            | AppError::Internal(_) => {
                StatusCode::INTERNAL_SERVER_ERROR
            }
            AppError::Uuid(_) | AppError::Chrono(_) | AppError::SerdeJson(_) => {
                StatusCode::UNPROCESSABLE_ENTITY
            }
        }
    }

    pub fn detail(&self) -> Option<String> {
        match self {
            AppError::Validation(msg) => Some(msg.clone()),
            AppError::NotFound(msg) => Some(msg.clone()),
            AppError::Conflict(msg) => Some(msg.clone()),
            AppError::PeriodClosed(msg) => Some(msg.clone()),
            AppError::NoPeriod(msg) => Some(msg.clone()),
            AppError::BudgetExceeded(msg) => Some(msg.clone()),
            AppError::AlreadyPosted(msg) => Some(msg.clone()),
            AppError::AlreadyReversed(msg) => Some(msg.clone()),
            AppError::Unbalanced { debit, credit } => Some(format!(
                "total debit {debit} does not equal total credit {credit}"
            )),
            AppError::InvalidAccount(name) => Some(format!("account '{name}' is invalid for this company")),
            _ => None,
        }
    }
}

impl fmt::Display for ProblemDetails {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({})", self.title, self.status)
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = self.status_code();
        let mut problem = ProblemDetails {
            type_uri: self.type_uri().to_string(),
            title: self.title().to_string(),
            status: u16::from(status),
            detail: self.detail(),
            instance: None,
            request_id: None,
        };

        // Internal errors: log details but return a generic message to the client.
        if matches!(self, AppError::Internal(_)) {
            tracing::error!(error = %self, "internal error returned as 500");
            problem.detail = Some("An internal error occurred".to_string());
        }

        let body = Json(json!(problem));
        (status, [(header::CONTENT_TYPE, "application/problem+json")], body).into_response()
    }
}

/// Convenient result type used throughout the service layer.
pub type AppResult<T> = Result<T, AppError>;
