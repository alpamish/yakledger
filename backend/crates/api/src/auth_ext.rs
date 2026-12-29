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

/// Require either of two permissions; returns Ok when at least one is held.
pub fn require_any(user: &AuthUser, permissions: &[&str]) -> AppResult<()> {
    if permissions.iter().any(|p| user.has_permission(p)) {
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
/// the user's project membership snapshot. The `all` scope flag is company-wide, not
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
        )
        .bind(company_id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("cost center {id}")))?;
        if row.0 || row.1 != "ACTIVE" {
            return Err(AppError::Validation(
                "project default cost center must be an active leaf".to_string(),
            ));
        }
    }
    Ok(())
}

// ── Attendance employee authorization ─────────────────────────────────────

/// Employee-level authorization result for attendance operations.
pub struct AttendanceEmployeeScope {
    /// Employee IDs the user can read attendance for.
    pub readable_employee_ids: Vec<uuid::Uuid>,
    /// Employee IDs the user can manage attendance for.
    pub manageable_employee_ids: Vec<uuid::Uuid>,
    /// True when company-wide read is held (explicit permission or super admin).
    pub company_read: bool,
    /// True when company-wide manage is held (explicit permission or super admin).
    pub company_manage: bool,
}

/// Four attendance permission codes, matching the shared permission catalog.
pub const ATTENDANCE_VIEW: &str = "employees:attendance:view";
pub const ATTENDANCE_MANAGE: &str = "employees:attendance:manage";
pub const ATTENDANCE_VIEW_COMPANY: &str = "employees:attendance:view:company";
pub const ATTENDANCE_MANAGE_COMPANY: &str = "employees:attendance:manage:company";

/// Resolve the employee scope for attendance authorization inside a
/// transaction. Uses advisory locks to serialize grant/revoke races against
/// attendance writes.
pub async fn resolve_attendance_employee_scope(
    tx: &mut sqlx::PgConnection,
    user: &AuthUser,
) -> AppResult<AttendanceEmployeeScope> {
    let admin = user.is_super_admin || user.permissions.contains("*");

    // Company-wide explicit permissions.
    let company_read = admin || user.has_permission(ATTENDANCE_VIEW_COMPANY);
    let company_manage = admin || user.has_permission(ATTENDANCE_MANAGE_COMPANY);

    let readable_employee_ids: Vec<uuid::Uuid>;
    let manageable_employee_ids: Vec<uuid::Uuid>;

    if company_read {
        readable_employee_ids = Vec::new(); // empty means company-wide
    } else {
        // Owner + explicit employee grants. Equivalent to Prisma RecordAccess
        // with entity='employee': either view or edit grants read access.
        readable_employee_ids = sqlx::query_scalar::<_, uuid::Uuid>(
            r#"
            SELECT DISTINCT e.id
            FROM payroll.employee e
            WHERE e.company_id = $1
              AND e.owner_user_id = $2
            UNION
            SELECT e.id
            FROM payroll.employee_grant eg
            JOIN payroll.employee e
              ON e.company_id = eg.company_id
             AND e.id = eg.entity_id
            WHERE eg.company_id = $1
              AND eg.user_id = $3
              AND eg.entity_type = 'employee'
              AND eg.access_type IN ('view', 'edit')
              AND eg.revoked_at IS NULL
              AND (eg.expires_at IS NULL OR eg.expires_at > now())
            "#,
        )
        .bind(user.company_id)
        .bind(user.user_id)
        .bind(user.user_id)
        .fetch_all(&mut *tx)
        .await?;
    }

    if company_manage {
        manageable_employee_ids = Vec::new(); // empty means company-wide
    } else {
        // Owner + explicit edit grants (read does NOT imply manage).
        manageable_employee_ids = sqlx::query_scalar::<_, uuid::Uuid>(
            r#"
            SELECT DISTINCT e.id
            FROM payroll.employee e
            WHERE e.company_id = $1
              AND e.owner_user_id = $2
            UNION
            SELECT e.id
            FROM payroll.employee_grant eg
            JOIN payroll.employee e
              ON e.company_id = eg.company_id
             AND e.id = eg.entity_id
            WHERE eg.company_id = $1
              AND eg.user_id = $3
              AND eg.entity_type = 'employee'
              AND eg.access_type = 'edit'
              AND eg.revoked_at IS NULL
              AND (eg.expires_at IS NULL OR eg.expires_at > now())
            "#,
        )
        .bind(user.company_id)
        .bind(user.user_id)
        .bind(user.user_id)
        .fetch_all(&mut *tx)
        .await?;
    }

    Ok(AttendanceEmployeeScope {
        readable_employee_ids,
        manageable_employee_ids,
        company_read,
        company_manage,
    })
}

/// Check whether an employee ID is within the manageable scope.
pub fn employee_is_manageable(scope: &AttendanceEmployeeScope, employee_id: uuid::Uuid) -> bool {
    scope.company_manage || scope.manageable_employee_ids.contains(&employee_id)
}

/// Check whether an employee ID is within the readable scope.
pub fn employee_is_readable(scope: &AttendanceEmployeeScope, employee_id: uuid::Uuid) -> bool {
    scope.company_read || scope.readable_employee_ids.contains(&employee_id)
}

/// Lock an employee for the duration of the transaction to serialize
/// grant/revoke against attendance writes.
pub async fn lock_employee_access(
    tx: &mut sqlx::PgConnection,
    employee_id: uuid::Uuid,
) -> AppResult<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))")
        .bind("yakledger-attendance-employee")
        .bind(employee_id.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(())
}

/// Lock multiple employees in stable order to avoid deadlocks.
pub async fn lock_employees_access(
    tx: &mut sqlx::PgConnection,
    employee_ids: &[uuid::Uuid],
) -> AppResult<()> {
    let mut sorted: Vec<uuid::Uuid> = employee_ids.to_vec();
    sorted.sort();
    for id in sorted {
        lock_employee_access(tx, id).await?;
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
            session_id: Uuid::now_v7(),
            is_super_admin: false,
            permissions: PermissionSet::empty(),
            project_scope: scope,
        }
    }

    #[test]
    fn project_guard_allows_member_and_denies_non_member() {
        let allowed = Uuid::new_v4();
        let denied = Uuid::new_v4();
        let scoped = user(ProjectScope {
            all: false,
            ids: vec![allowed],
        });

        assert!(require_project_scope(&scoped, allowed).is_ok());
        assert!(matches!(
            require_project_scope(&scoped, denied),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn optional_project_guard_rejects_unassigned_records_for_scoped_users() {
        let scoped = user(ProjectScope {
            all: false,
            ids: vec![Uuid::new_v4()],
        });
        assert!(matches!(
            require_optional_project_scope(&scoped, None),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn global_project_scope_allows_any_project_and_unassigned_records() {
        let global = user(ProjectScope {
            all: true,
            ids: Vec::new(),
        });
        assert!(require_project_scope(&global, Uuid::new_v4()).is_ok());
        assert!(require_optional_project_scope(&global, None).is_ok());
    }

    #[test]
    fn company_wide_reports_require_global_project_scope() {
        let scoped = user(ProjectScope {
            all: false,
            ids: vec![Uuid::new_v4()],
        });
        let global = user(ProjectScope {
            all: true,
            ids: Vec::new(),
        });
        assert!(matches!(
            super::require_company_wide_project_scope(&scoped),
            Err(AppError::Forbidden)
        ));
        assert!(super::require_company_wide_project_scope(&global).is_ok());
    }
}
