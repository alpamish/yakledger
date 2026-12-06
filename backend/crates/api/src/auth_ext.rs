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


/// Require access to a project in the authenticated user's project snapshot.
/// Return NotFound rather than Forbidden so callers cannot probe project IDs.
pub fn require_project_scope(user: &AuthUser, project_id: uuid::Uuid) -> AppResult<()> {
    if user.project_scope.allows(project_id) {
        Ok(())
    } else {
        Err(AppError::NotFound(format!("project {project_id}")))
    }
}

/// Validate an optional project dimension. Unassigned records are visible only
/// to users with company-wide project scope; project-scoped users must have an
/// explicit project dimension that they are authorized to access.
pub fn require_optional_project_scope(
    user: &AuthUser,
    project_id: Option<uuid::Uuid>,
) -> AppResult<()> {
    match project_id {
        Some(project_id) => require_project_scope(user, project_id),
        None if user.project_scope.all => Ok(()),
        None => Err(AppError::NotFound("project-scoped record".to_string())),
    }
}
