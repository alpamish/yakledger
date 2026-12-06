//! Health endpoints.

use axum::{
    routing::get,
    Router,
};
use axum::extract::State;
use serde_json::json;

use crate::app::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/health", get(check))
        .route("/health/live", get(live))
        .route("/health/ready", get(ready))
}

pub async fn check(State(state): State<AppState>) -> axum::Json<serde_json::Value> {
    // Quick DB connectivity check.
    let db_ok = sqlx::query("SELECT 1")
        .fetch_one(&state.pool)
        .await
        .is_ok();

    axum::Json(json!({
        "status": if db_ok { "ok" } else { "degraded" },
        "service": "yl-api",
        "database": if db_ok { "connected" } else { "disconnected" },
    }))
}

pub async fn live() -> axum::Json<serde_json::Value> {
    axum::Json(json!({ "status": "ok" }))
}

pub async fn ready(State(state): State<AppState>) -> axum::Json<serde_json::Value> {
    let db_ok = sqlx::query("SELECT 1")
        .fetch_one(&state.pool)
        .await
        .is_ok();

    if db_ok {
        axum::Json(json!({ "status": "ready" }))
    } else {
        axum::Json(json!({ "status": "not ready", "reason": "database unavailable" }))
    }
}
