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


/// Verify that a source document still owns the exact posted journal being
/// reversed. The row lock prevents a concurrent source mutation or reversal
/// from racing this identity check.
pub async fn verify_posted_source_journal(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: uuid::Uuid,
    journal_id: uuid::Uuid,
    source_type: &str,
    source_id: uuid::Uuid,
) -> AppResult<()> {
    let identity: Option<(String, Option<uuid::Uuid>, String)> = sqlx::query_as(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_optional(&mut **tx)
    .await?;

    match identity {
        Some((actual_type, Some(actual_id), status))
            if actual_type == source_type && actual_id == source_id && status == "POSTED" =>
        {
            Ok(())
        }
        _ => Err(AppError::Conflict("source document journal identity is invalid or no longer posted".into())),
    }
}

/// Enforce the attendance roster policy for one employee. Project membership
/// provides scoped default access; explicit employee grants distinguish READ
/// from MANAGE. Company-wide attendance access requires its dedicated permission.
pub async fn require_attendance_employee_access(
    pool: &sqlx::PgPool,
    user: &AuthUser,
    employee_id: uuid::Uuid,
    manage: bool,
) -> AppResult<()> {
    let global_permission = if manage {
        "employees:attendance:manage_all"
    } else {
        "employees:attendance:view_all"
    };
    if user.has_permission(global_permission) {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM payroll.employee WHERE company_id = $1 AND id = $2)",
        )
        .bind(user.company_id)
        .bind(employee_id)
        .fetch_one(pool)
        .await?;
        return if exists {
            Ok(())
        } else {
            Err(AppError::NotFound(format!("employee {employee_id}")))
        };
    }

    let project_id = sqlx::query_scalar::<_, Option<uuid::Uuid>>(
        "SELECT project_id FROM payroll.employee WHERE company_id = $1 AND id = $2",
    )
    .bind(user.company_id)
    .bind(employee_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee {employee_id}")))?;

    if let Some(project_id) = project_id {
        let project_role: Option<String> = sqlx::query_scalar(
            r#"
            SELECT pm.role
              FROM projects.project_member pm
              JOIN projects.project p
                ON p.id = pm.project_id AND p.company_id = $3
             WHERE pm.project_id = $1 AND pm.user_id = $2
            "#,
        )
        .bind(project_id)
        .bind(user.user_id)
        .bind(user.company_id)
        .fetch_optional(pool)
        .await?;
        let project_access = project_role.is_some_and(|role| {
            !manage || matches!(role.as_str(), "MANAGER" | "ENGINEER")
        });
        if project_access {
            return Ok(());
        }
    }

    let grant_level = if manage { "MANAGE" } else { "READ" };
    let granted: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
              FROM payroll.attendance_access_grant
             WHERE company_id = $1
               AND employee_id = $2
               AND user_id = $3
               AND (access_level = $4 OR ($4 = 'READ' AND access_level = 'MANAGE'))
        )
        "#,
    )
    .bind(user.company_id)
    .bind(employee_id)
    .bind(user.user_id)
    .bind(grant_level)
    .fetch_one(pool)
    .await?;

    if granted {
        Ok(())
    } else {
        Err(AppError::NotFound(format!("employee {employee_id}")))
    }
}

/// Require company-wide project visibility for reports that aggregate across
/// projects and cannot safely be filtered to a caller's project snapshot.
pub fn require_company_wide_project_scope(user: &AuthUser) -> AppResult<()> {
    if user.project_scope.all {
        Ok(())
    } else {
        Err(AppError::Forbidden)
    }
}

/// Verify that a project belongs to the authenticated company before applying
/// the user's membership snapshot. The `all` scope flag is company-wide, not
/// cross-company.
pub async fn require_project_in_company(
    conn: &mut sqlx::PgConnection,
    user: &AuthUser,
    project_id: uuid::Uuid,
) -> AppResult<()> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM projects.project WHERE company_id = $1 AND id = $2)",
    )
    .bind(user.company_id)
    .bind(project_id)
    .fetch_one(&mut *conn)
    .await?;
    if !exists {
        return Err(AppError::NotFound(format!("project {project_id}")));
    }
    require_project_scope(user, project_id)
}

/// Validate project and cost-center IDs belong to a company, without applying
/// a user's project membership policy. Use this for company-wide operations
/// that still accept project dimensions.
pub async fn validate_project_dimensions_in_company(
    conn: &mut sqlx::PgConnection,
    company_id: uuid::Uuid,
    project_id: Option<uuid::Uuid>,
    cost_center_id: Option<uuid::Uuid>,
) -> AppResult<()> {
    if let Some(project_id) = project_id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM projects.project WHERE company_id = $1 AND id = $2)",
        )
        .bind(company_id)
        .bind(project_id)
        .fetch_one(&mut *conn)
        .await?;
        if !exists {
            return Err(AppError::NotFound(format!("project {project_id}")));
        }
    }
    if let Some(cost_center_id) = cost_center_id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM projects.cost_center WHERE company_id = $1 AND id = $2)",
        )
        .bind(company_id)
        .bind(cost_center_id)
        .fetch_one(&mut *conn)
        .await?;
        if !exists {
            return Err(AppError::NotFound(format!("cost center {cost_center_id}")));
        }
    }
    Ok(())
}

/// Validate an optional project dimension and any cost-center reference against
/// the authenticated company. Unassigned dimensions remain company-wide only.
pub async fn require_project_dimensions(
    conn: &mut sqlx::PgConnection,
    user: &AuthUser,
    project_id: Option<uuid::Uuid>,
    cost_center_id: Option<uuid::Uuid>,
) -> AppResult<()> {
    match project_id {
        Some(project_id) => require_project_in_company(conn, user, project_id).await?,
        None => require_optional_project_scope(user, None)?,
    }

    if let Some(cost_center_id) = cost_center_id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM projects.cost_center WHERE company_id = $1 AND id = $2)",
        )
        .bind(user.company_id)
        .bind(cost_center_id)
        .fetch_one(&mut *conn)
        .await?;
        if !exists {
            return Err(AppError::NotFound(format!("cost center {cost_center_id}")));
        }
    }
    Ok(())
}

/// Validate a company-owned cost-center reference that is not attached to a
/// project dimension (for example, a project's default cost center).
pub async fn require_cost_center_in_company(
    conn: &mut sqlx::PgConnection,
    company_id: uuid::Uuid,
    cost_center_id: Option<uuid::Uuid>,
) -> AppResult<()> {
    if let Some(cost_center_id) = cost_center_id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM projects.cost_center WHERE company_id = $1 AND id = $2)",
        )
        .bind(company_id)
        .bind(cost_center_id)
        .fetch_one(&mut *conn)
        .await?;
        if !exists {
            return Err(AppError::NotFound(format!("cost center {cost_center_id}")));
        }
    }
    Ok(())
}


/// Validate a project's default cost center: it must be company-owned, active,
/// and a leaf rather than a grouping node.
pub async fn require_active_leaf_cost_center(
    conn: &mut sqlx::PgConnection,
    company_id: uuid::Uuid,
    cost_center_id: Option<uuid::Uuid>,
) -> AppResult<()> {
    if let Some(id) = cost_center_id {
        // Serialize default assignment with cost-center hierarchy changes and archival.
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))")
            .bind(company_id)
            .execute(&mut *conn)
            .await?;
        let row = sqlx::query_as::<_, (bool, String)>(
            "SELECT is_group, status FROM projects.cost_center WHERE company_id = $1 AND id = $2",
        ).bind(company_id).bind(id).fetch_optional(&mut *conn).await?
            .ok_or_else(|| AppError::NotFound(format!("cost center {id}")))?;
        if row.0 || row.1 != "ACTIVE" {
            return Err(AppError::Validation("project default cost center must be an active leaf".to_string()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod project_scope_guard_tests {
    use super::{require_optional_project_scope, require_project_scope};
    use uuid::Uuid;
    use yl_core::errors::AppError;
    use yl_core::session::{AuthUser, PermissionSet, ProjectScope};

    fn user(scope: ProjectScope) -> AuthUser {
        AuthUser {
            user_id: Uuid::new_v4(),
            company_id: Uuid::new_v4(),
            email: "scope-test@example.invalid".to_string(),
            session_id: Uuid::new_v4(),
            is_super_admin: false,
            permissions: PermissionSet::empty(),
            project_scope: scope,
        }
    }

    #[test]
    fn project_guard_allows_member_and_denies_non_member() {
        let allowed = Uuid::new_v4();
        let denied = Uuid::new_v4();
        let scoped = user(ProjectScope { all: false, ids: vec![allowed] });

        assert!(require_project_scope(&scoped, allowed).is_ok());
        assert!(matches!(
            require_project_scope(&scoped, denied),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn optional_project_guard_rejects_unassigned_records_for_scoped_users() {
        let scoped = user(ProjectScope { all: false, ids: vec![Uuid::new_v4()] });
        assert!(matches!(
            require_optional_project_scope(&scoped, None),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn global_project_scope_allows_any_project_and_unassigned_records() {
        let global = user(ProjectScope { all: true, ids: Vec::new() });
        assert!(require_project_scope(&global, Uuid::new_v4()).is_ok());
        assert!(require_optional_project_scope(&global, None).is_ok());
    }

    #[test]
    fn company_wide_reports_require_global_project_scope() {
        let scoped = user(ProjectScope { all: false, ids: vec![Uuid::new_v4()] });
        let global = user(ProjectScope { all: true, ids: Vec::new() });
        assert!(matches!(
            super::require_company_wide_project_scope(&scoped),
            Err(AppError::Forbidden)
        ));
        assert!(super::require_company_wide_project_scope(&global).is_ok());
    }
}
