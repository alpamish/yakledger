//! Attendance employee authorization module.
//!
//! Provides employee-scope resolution for attendance operations, matching the
//! shared authorization matrix from `tests/pg/attendance-authorization.pg.ts`.
//! Used by payroll handlers to enforce read/manage permissions per employee.

use yl_core::errors::AppResult;
use yl_core::session::AuthUser;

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
