//! Request extractors and permission helpers.

use axum::extract::FromRequestParts;
use axum::http::request::Parts;

use sqlx::{Postgres, Transaction};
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


/// Serialize attendance writes with grant/revoke changes for the same employee.
pub async fn lock_attendance_employee_access(
    tx: &mut Transaction<'_, Postgres>,
    employee_id: uuid::Uuid,
) -> AppResult<()> {
    // Keep the lock namespace identical to Next.js so both backends
    // serialize writes and employee-grant changes for the same UUID.
    let lock_key = format!("yakledger:attendance:{employee_id}");
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(lock_key)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Serialize project membership mutations with attendance writes for every
/// employee currently assigned to the project.
pub async fn lock_attendance_project_memberships(
    tx: &mut Transaction<'_, Postgres>,
    company_id: uuid::Uuid,
    project_id: uuid::Uuid,
) -> AppResult<()> {
    let lock_key = format!("yakledger:attendance:project:{project_id}");
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(lock_key)
        .execute(&mut **tx)
        .await?;

    let employee_ids: Vec<uuid::Uuid> = sqlx::query_scalar(
        r#"
        SELECT employee_id
          FROM payroll.employee_project_assignment
         WHERE company_id = $1 AND project_id = $2
         ORDER BY employee_id
        "#,
    )
    .bind(company_id)
    .bind(project_id)
    .fetch_all(&mut **tx)
    .await?;
    for employee_id in employee_ids {
        lock_attendance_employee_access(tx, employee_id).await?;
    }
    Ok(())
}

/// Enforce the shared attendance roster policy for one employee.
///
/// Access is granted by employee ownership, an active employee-project assignment
/// combined with the caller's project membership, or an explicit employee grant.
/// Company-wide access is checked only through its dedicated permission.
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

    let accessible: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
              FROM payroll.employee e
             WHERE e.company_id = $1
               AND e.id = $2
               AND (
                    e.owner_user_id = $3
                    OR EXISTS (
                        SELECT 1
                          FROM payroll.employee_project_assignment a
                          LEFT JOIN projects.project_member pm
                            ON pm.project_id = a.project_id
                           AND pm.user_id = $3
                          JOIN projects.project p
                            ON p.id = a.project_id
                           AND p.company_id = a.company_id
                         WHERE a.company_id = e.company_id
                           AND a.employee_id = e.id
                           AND a.start_date <= CURRENT_DATE
                           AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
                           AND (
                                $6::boolean
                                OR (
                                    a.project_id = ANY($7::uuid[])
                                    AND pm.user_id IS NOT NULL
                                    AND (NOT $4::boolean OR pm.role IN ('MANAGER', 'ENGINEER'))
                                )
                           )
                    )
                    OR EXISTS (
                        SELECT 1
                          FROM payroll.attendance_access_grant g
                         WHERE g.company_id = e.company_id
                           AND g.employee_id = e.id
                           AND g.user_id = $3
                           AND (
                                g.access_level = $5
                                OR ($5 = 'READ' AND g.access_level = 'MANAGE')
                           )
                    )
               )
        )
        "#,
    )
    .bind(user.company_id)
    .bind(employee_id)
    .bind(user.user_id)
    .bind(manage)
    .bind(if manage { "MANAGE" } else { "READ" })
    .bind(user.project_scope.all)
    .bind(user.project_scope.ids.clone())
    .fetch_one(pool)
    .await?;

    if accessible {
        Ok(())
    } else {
        Err(AppError::NotFound(format!("employee {employee_id}")))
    }
}

/// Recheck attendance employee access using the same transaction that performs
/// the protected attendance mutation. Call after acquiring the employee advisory lock.
pub async fn require_attendance_employee_access_tx(
    tx: &mut Transaction<'_, Postgres>,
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
        .fetch_one(&mut **tx)
        .await?;
        return if exists {
            Ok(())
        } else {
            Err(AppError::NotFound(format!("employee {employee_id}")))
        };
    }

    let accessible: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
              FROM payroll.employee e
             WHERE e.company_id = $1
               AND e.id = $2
               AND (
                    e.owner_user_id = $3
                    OR EXISTS (
                        SELECT 1
                          FROM payroll.employee_project_assignment a
                          LEFT JOIN projects.project_member pm
                            ON pm.project_id = a.project_id
                           AND pm.user_id = $3
                          JOIN projects.project p
                            ON p.id = a.project_id
                           AND p.company_id = a.company_id
                         WHERE a.company_id = e.company_id
                           AND a.employee_id = e.id
                           AND a.start_date <= CURRENT_DATE
                           AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
                           AND (
                                $6::boolean
                                OR (
                                    a.project_id = ANY($7::uuid[])
                                    AND pm.user_id IS NOT NULL
                                    AND (NOT $4::boolean OR pm.role IN ('MANAGER', 'ENGINEER'))
                                )
                           )
                    )
                    OR EXISTS (
                        SELECT 1
                          FROM payroll.attendance_access_grant g
                         WHERE g.company_id = e.company_id
                           AND g.employee_id = e.id
                           AND g.user_id = $3
                           AND (
                                g.access_level = $5
                                OR ($5 = 'READ' AND g.access_level = 'MANAGE')
                           )
                    )
               )
        )
        "#,
    )
    .bind(user.company_id)
    .bind(employee_id)
    .bind(user.user_id)
    .bind(manage)
    .bind(if manage { "MANAGE" } else { "READ" })
    .bind(user.project_scope.all)
    .bind(user.project_scope.ids.clone())
    .fetch_one(&mut **tx)
    .await?;

    if accessible {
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
