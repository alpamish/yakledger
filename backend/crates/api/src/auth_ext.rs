//! Request extractors and permission helpers.

use axum::extract::FromRequestParts;
use axum::http::request::Parts;

use yl_core::errors::{AppError, AppResult};
use yl_core::session::AuthUser;

use crate::app::AppState;

/// Extractor for an authenticated user. Missing/invalid sessions yield 401.
pub struct CurrentUser(pub AuthUser);

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        _state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        parts
            .extensions
            .get::<AuthUser>()
            .cloned()
            .map(CurrentUser)
            .ok_or(AppError::Unauthorized)
    }
}

/// Require a permission; super admins pass everything.
pub fn require(user: &AuthUser, permission: &str) -> AppResult<()> {
    if user.has_permission(permission) {
        Ok(())
    } else {
        Err(AppError::Forbidden)
    }
}
