//! Auth route mounting.

use axum::routing::{post, get};
use axum::Router;
use crate::app::AppState;
use super::{login, logout, me, refresh};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/auth/me", get(me))
        .route("/auth/refresh", post(refresh))
}
