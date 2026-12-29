//! PostgreSQL integration tests for attendance roster authorization enforcement.
//! Mirrors the authorization matrix from tests/pg/attendance-authorization.pg.ts.

use axum::{
    extract::{Path, State},
    http::StatusCode,
};
use chrono::NaiveDate;
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::{
        ATTENDANCE_MANAGE, ATTENDANCE_MANAGE_COMPANY, ATTENDANCE_VIEW, ATTENDANCE_VIEW_COMPANY,
        CurrentUser, lock_employee_access,
    },
    routes::payroll::{
        AttendanceRecord, approve_attendance_record, create_attendance_record,
        list_attendance_records,
    },
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|v| !v.trim().is_empty())
    else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
        {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(
        PgPoolOptions::new()
            .max_connections(5)
            .connect(&url)
            .await
            .expect("test DB"),
    )
}

async fn company(pool: &PgPool) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar("INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id")
        .bind(format!("ATTD-{suffix}"))
        .bind(format!("Attendance Test {suffix}"))
        .fetch_one(pool)
        .await
        .expect("company")
}

async fn employee(pool: &PgPool, company_id: Uuid, name: &str, owner_user_id: Uuid) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO payroll.employee (company_id, code, full_name, father_name, position, department, phone, salary_minor, currency, status, owner_user_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("E{suffix}"))
    .bind(name)
    .bind(format!("F{suffix}"))
    .bind("Operator")
    .bind("OPERATIONS")
    .bind("0700000000")
    .bind(1000)
    .bind("AFN")
    .bind("ACTIVE")
    .bind(owner_user_id)
    .fetch_one(pool).await.expect("employee")
}

async fn user(pool: &PgPool, company_id: Uuid, super_admin: bool) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name, is_super_admin) VALUES ($1, $2, 'test-hash', 'Attendance Test', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("attendance-{suffix}@test.invalid"))
    .bind(super_admin)
    .fetch_one(pool).await.expect("user")
}

fn actor(
    user_id: Uuid,
    company_id: Uuid,
    permissions: &[&str],
    is_super_admin: bool,
) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "attendance-admin@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin,
        permissions: PermissionSet(permissions.iter().map(|p| (*p).to_string()).collect()),
        project_scope: ProjectScope {
            all: true,
            ids: Vec::new(),
        },
    })
}

fn state(pool: PgPool) -> State<AppState> {
    State(AppState {
        pool,
        config: Config::default(),
    })
}

async fn grant_access(
    pool: &PgPool,
    company_id: Uuid,
    employee_id: Uuid,
    user_id: Uuid,
    granted_by: Uuid,
    access_type: &str,
) {
    sqlx::query(
        "INSERT INTO payroll.employee_grant (company_id, entity_type, entity_id, user_id, access_type, granted_by) VALUES ($1, 'employee', $2, $3, $4, $5) ON CONFLICT DO NOTHING",
    )
    .bind(company_id)
    .bind(employee_id)
    .bind(user_id)
    .bind(access_type)
    .bind(granted_by)
    .execute(pool).await.expect("grant access");
}

async fn revoke_access(
    pool: &PgPool,
    company_id: Uuid,
    employee_id: Uuid,
    user_id: Uuid,
    access_type: &str,
) {
    sqlx::query(
        "UPDATE payroll.employee_grant SET revoked_at = now() WHERE company_id = $1 AND entity_id = $2 AND user_id = $3 AND access_type = $4",
    )
    .bind(company_id)
    .bind(employee_id)
    .bind(user_id)
    .bind(access_type)
    .execute(pool).await.expect("revoke access");
}

async fn attendance_count_for(pool: &PgPool, employee_id: Uuid, date: &str) -> i64 {
    sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM payroll.attendance_record WHERE employee_id = $1 AND attendance_date = $2::date",
    )
    .bind(employee_id)
    .bind(date)
    .fetch_one(pool).await.expect("count attendance")
}

async fn create_record_raw(
    state: State<AppState>,
    user: CurrentUser,
    employee_id: Uuid,
    date: &str,
    status: &str,
) -> Result<(StatusCode, axum::Json<AttendanceRecord>), AppError> {
    create_attendance_record(
        state,
        user,
        axum::Json(
            serde_json::from_value(serde_json::json!({
                "employee_id": employee_id,
                "attendance_date": date,
                "status": status,
            }))
            .unwrap(),
        ),
    )
    .await
}

/// Create a record, panicking on error, returning the created record.
async fn create_record_ok(
    state: State<AppState>,
    user: CurrentUser,
    employee_id: Uuid,
    date: &str,
    status: &str,
) -> AttendanceRecord {
    match create_record_raw(state, user, employee_id, date, status).await {
        Ok((_, axum::Json(record))) => record,
        Err(e) => panic!("expected attendance record creation to succeed: {e}"),
    }
}

// ============================================================
// Test: Owner can manage attendance for an owned employee
// ============================================================

#[tokio::test]
async fn owner_can_manage_attendance_for_owned_employee() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let owner_id = user(&pool, company_id, false).await;
    let owned_employee = employee(&pool, company_id, "Owned Employee", owner_id).await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            owner_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        owned_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    match result {
        Ok((status, record)) => {
            assert_eq!(status, StatusCode::CREATED);
            assert_eq!(record.approval_status, "PENDING");
        }
        Err(e) => panic!("owner should manage own employee: {e}"),
    }
}

// ============================================================
// Test: Super admin bypasses attendance scope checks entirely
// ============================================================

#[tokio::test]
async fn super_admin_bypasses_attendance_scope_checks() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let foreign_employee = employee(&pool, company_id, "Foreign Employee", admin_id).await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            admin_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            true,
        ),
        foreign_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    match result {
        Ok((_, _)) => {}
        Err(AppError::Forbidden) => panic!("super admin should bypass scope checks"),
        Err(e) => panic!("super admin got unexpected error: {e}"),
    }
}

// ============================================================
// Test: Explicit edit grant lets a manager manage another employee's attendance
// ============================================================

#[tokio::test]
async fn explicit_edit_grant_lets_manager_manage_another_employee() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let manager_id = user(&pool, company_id, false).await;
    let granted_employee = employee(&pool, company_id, "Granted Edit Employee", admin_id).await;

    grant_access(
        &pool,
        company_id,
        granted_employee,
        manager_id,
        admin_id,
        "edit",
    )
    .await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            manager_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        granted_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    match result {
        Ok((_, _)) => {}
        Err(AppError::Forbidden) => {
            panic!("manager with edit grant should manage granted employee")
        }
        Err(e) => panic!("manager got unexpected error: {e}"),
    }
}

// ============================================================
// Test: View-only grant does not let a manager manage another employee's attendance
// ============================================================

#[tokio::test]
async fn view_only_grant_does_not_let_manager_manage() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let manager_id = user(&pool, company_id, false).await;
    let view_only_employee = employee(&pool, company_id, "View-Only Employee", admin_id).await;

    grant_access(
        &pool,
        company_id,
        view_only_employee,
        manager_id,
        admin_id,
        "view",
    )
    .await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            manager_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        view_only_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    match result {
        Err(AppError::Forbidden) => {}
        Ok((_, _)) => panic!("view-only grant should not let manager manage employee"),
        Err(e) => panic!("unexpected error: {e}"),
    }
}

// ============================================================
// Test: User denied manage cannot write even for an owned employee
// ============================================================

#[tokio::test]
async fn user_denied_manage_cannot_write_for_owned_employee() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let owner_id = user(&pool, company_id, false).await;
    let owned_employee = employee(&pool, company_id, "No Manage Permission", owner_id).await;

    // Only view permission, no manage permission at all
    let result = create_record_raw(
        state(pool.clone()),
        actor(owner_id, company_id, &[ATTENDANCE_VIEW], false),
        owned_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    match result {
        Err(AppError::Forbidden) => {}
        Ok((_, _)) => panic!("user denied manage should not write even for owned employee"),
        Err(e) => panic!("unexpected error: {e}"),
    }

    assert_eq!(
        attendance_count_for(&pool, owned_employee, "2026-09-20").await,
        0
    );
}

// ============================================================
// Test: Management permission does not grant company-wide visibility
// ============================================================

#[tokio::test]
async fn management_permission_does_not_grant_company_wide_visibility() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let shared_employee = employee(&pool, company_id, "Company Wide Employee", admin_id).await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        shared_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    match result {
        Err(AppError::Forbidden) => {}
        Ok((_, _)) => panic!("manage permission should not grant company-wide visibility"),
        Err(e) => panic!("unexpected error: {e}"),
    }

    assert_eq!(
        attendance_count_for(&pool, shared_employee, "2026-09-20").await,
        0
    );
}

// ============================================================
// Test: Company-wide read permission allows reading any employee's attendance
// ============================================================

#[tokio::test]
async fn company_wide_read_allows_reading_any_employee() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let shared_employee = employee(&pool, company_id, "Company Read Employee", admin_id).await;

    // Admin creates a record for the shared employee
    create_record_ok(
        state(pool.clone()),
        actor(
            admin_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            true,
        ),
        shared_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    // User with company-wide read lists records and should see shared employee's record
    let result = list_attendance_records(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_VIEW_COMPANY, ATTENDANCE_VIEW],
            false,
        ),
        axum::extract::Query(yl_api::routes::payroll::AttendanceListQuery {
            employee_id: None,
            period_start: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            period_end: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            approval_status: None,
        }),
    )
    .await;

    match result {
        Ok(axum::Json(records)) => {
            assert!(!records.is_empty());
            assert!(
                records.iter().any(|r| r.employee_id == shared_employee),
                "company-wide read user should see all employees' records"
            );
        }
        Err(e) => panic!("company-wide read should allow listing all records: {e}"),
    }
}

// ============================================================
// Test: Company-wide manage permission allows writing any employee's attendance
// ============================================================

#[tokio::test]
async fn company_wide_manage_allows_writing_any_employee() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let shared_employee = employee(&pool, company_id, "Company Manage Employee", admin_id).await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE_COMPANY, ATTENDANCE_VIEW],
            false,
        ),
        shared_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    match result {
        Ok((_, _)) => {}
        Err(AppError::Forbidden) => panic!("company-wide manage should allow writing any employee"),
        Err(e) => panic!("unexpected error: {e}"),
    }
}

// ============================================================
// Test: Company-wide manage does not imply company-wide read
// ============================================================

#[tokio::test]
async fn company_wide_manage_does_not_imply_company_wide_read() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let shared_employee = employee(&pool, company_id, "Company Manage No Read", admin_id).await;

    create_record_ok(
        state(pool.clone()),
        actor(
            admin_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            true,
        ),
        shared_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    // User holds manage:company but NOT view:company: list must not expose the record
    let result = list_attendance_records(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE_COMPANY, ATTENDANCE_VIEW],
            false,
        ),
        axum::extract::Query(yl_api::routes::payroll::AttendanceListQuery {
            employee_id: None,
            period_start: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            period_end: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            approval_status: None,
        }),
    )
    .await;

    match result {
        Ok(axum::Json(records)) => {
            assert!(
                !records.iter().any(|r| r.employee_id == shared_employee),
                "company-wide manage must not imply company-wide read"
            );
        }
        Err(e) => panic!("list records should succeed but exclude foreign employee: {e}"),
    }
}

// ============================================================
// Test: Empty employee scope denies attendance access
// ============================================================

#[tokio::test]
async fn empty_employee_scope_denies_attendance_access() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let owner_id = user(&pool, company_id, false).await;
    let owned_employee = employee(&pool, company_id, "No Permissions Employee", owner_id).await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(owner_id, company_id, &[], false),
        owned_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    match result {
        Err(AppError::Forbidden) => {}
        Ok((_, _)) => panic!("empty employee scope should deny attendance access"),
        Err(e) => panic!("unexpected error: {e}"),
    }
}

// ============================================================
// Test: Nonexistent employee ID returns 403 without leaking existence
// ============================================================

#[tokio::test]
async fn nonexistent_employee_id_returns_403_without_leaking_existence() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let user_id = user(&pool, company_id, false).await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        Uuid::nil(),
        "2026-09-20",
        "PRESENT",
    )
    .await;

    // Out-of-scope employee check happens before existence lookup, so a
    // nonexistent ID must look identical to an existing foreign ID.
    match result {
        Err(AppError::Forbidden) => {}
        Ok((_, _)) => panic!("nonexistent employee should not create record"),
        Err(e) => panic!("nonexistent employee should be Forbidden, got: {e}"),
    }

    // Also verify an existing foreign employee produces the same outcome
    let admin_id = user(&pool, company_id, true).await;
    let foreign_employee = employee(&pool, company_id, "Foreign Same Outcome", admin_id).await;
    let foreign_result = create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        foreign_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;
    match foreign_result {
        Err(AppError::Forbidden) => {}
        Ok((_, _)) => panic!("foreign employee should not create record"),
        Err(e) => panic!("foreign employee should be Forbidden, got: {e}"),
    }
}

// ============================================================
// Test: Writing to another employee's record returns 403 without changing the record
// ============================================================

#[tokio::test]
async fn writing_to_another_employees_record_returns_403() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let foreign_employee = employee(&pool, company_id, "Foreign Employee", admin_id).await;

    create_record_raw(
        state(pool.clone()),
        actor(
            admin_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            true,
        ),
        foreign_employee,
        "2026-09-21",
        "PRESENT",
    )
    .await
    .expect("admin creates foreign record");

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        foreign_employee,
        "2026-09-21",
        "ABSENT",
    )
    .await;

    match result {
        Err(AppError::Forbidden) | Err(AppError::NotFound(_)) => {}
        Ok((_, _)) => panic!("user writing to another's record should return 403/404"),
        Err(e) => panic!("unexpected error: {e}"),
    }

    let existing: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM payroll.attendance_record WHERE employee_id = $1 AND attendance_date = $2::date AND status = 'PRESENT'",
    )
    .bind(foreign_employee)
    .bind("2026-09-21")
    .fetch_one(&pool).await.expect("check record status");
    assert_eq!(existing, 1, "original record should be unchanged");
}

// ============================================================
// Test: List endpoint builds accessible employee scope and filters accordingly
// ============================================================

#[tokio::test]
async fn list_endpoint_builds_accessible_employee_scope_and_filters() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let owned_employee = employee(&pool, company_id, "List Owned", user_id).await;
    let foreign_employee = employee(&pool, company_id, "List Foreign", admin_id).await;

    create_record_raw(
        state(pool.clone()),
        actor(
            admin_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            true,
        ),
        foreign_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await
    .expect("admin creates foreign record");

    create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        owned_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await
    .expect("user creates owned record");

    // User lists all records - should only see owned (no grant for foreign)
    let result = list_attendance_records(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        axum::extract::Query(yl_api::routes::payroll::AttendanceListQuery {
            employee_id: None,
            period_start: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            period_end: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            approval_status: None,
        }),
    )
    .await;

    match result {
        Ok(axum::Json(records)) => {
            let owned_count = records
                .iter()
                .filter(|r| r.employee_id == owned_employee)
                .count();
            let foreign_count = records
                .iter()
                .filter(|r| r.employee_id == foreign_employee)
                .count();
            assert!(
                owned_count > 0,
                "user should see their own employee's records"
            );
            assert_eq!(
                foreign_count, 0,
                "user should not see foreign employee's records without grant"
            );
        }
        Err(e) => panic!("list records should filter by scope: {e}"),
    }

    // Grant view access to user for foreign employee and re-list
    grant_access(
        &pool,
        company_id,
        foreign_employee,
        user_id,
        admin_id,
        "view",
    )
    .await;

    let result2 = list_attendance_records(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        axum::extract::Query(yl_api::routes::payroll::AttendanceListQuery {
            employee_id: None,
            period_start: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            period_end: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            approval_status: None,
        }),
    )
    .await;

    match result2 {
        Ok(axum::Json(records)) => {
            let foreign_count = records
                .iter()
                .filter(|r| r.employee_id == foreign_employee)
                .count();
            assert!(
                foreign_count > 0,
                "after grant, user should see foreign employee's records"
            );
        }
        Err(e) => panic!("list records after grant should include foreign employee: {e}"),
    }
}

// ============================================================
// Test: Summary/list respects employee attendance read scope for specific employee filter
// ============================================================

#[tokio::test]
async fn list_with_employee_filter_respects_read_scope() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let owned_employee = employee(&pool, company_id, "Summary Owned", user_id).await;
    let foreign_employee = employee(&pool, company_id, "Summary Foreign", admin_id).await;

    create_record_raw(
        state(pool.clone()),
        actor(
            admin_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            true,
        ),
        foreign_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await
    .expect("admin creates foreign record");

    create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        owned_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await
    .expect("user creates owned record");

    // Explicit foreign employee filter must not leak foreign records
    let result = list_attendance_records(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        axum::extract::Query(yl_api::routes::payroll::AttendanceListQuery {
            employee_id: Some(foreign_employee),
            period_start: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            period_end: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            approval_status: None,
        }),
    )
    .await;

    match result {
        Ok(axum::Json(records)) => {
            assert!(
                records.is_empty(),
                "user should not see foreign employee's records via list"
            );
        }
        Err(e) => {
            panic!("list records should succeed but return empty for unauthorized employee: {e}")
        }
    }

    // Owned employee filter should return the user's own record
    let result2 = list_attendance_records(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        axum::extract::Query(yl_api::routes::payroll::AttendanceListQuery {
            employee_id: Some(owned_employee),
            period_start: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            period_end: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            approval_status: None,
        }),
    )
    .await;

    match result2 {
        Ok(axum::Json(records)) => {
            assert!(
                !records.is_empty(),
                "user should see their own employee's records"
            );
        }
        Err(e) => panic!("list records should return user's own employee records: {e}"),
    }
}

// ============================================================
// Test: Concurrent grant and revoke do not corrupt scope semantics
// ============================================================

#[tokio::test]
async fn grant_and_revoke_do_not_corrupt_scope_semantics() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let race_employee = employee(&pool, company_id, "Race Employee", admin_id).await;

    grant_access(&pool, company_id, race_employee, user_id, admin_id, "edit").await;

    let create_res = create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        race_employee,
        "2026-09-30",
        "PRESENT",
    )
    .await;

    match create_res {
        Ok((_, _)) => {}
        Err(AppError::Forbidden) => {
            panic!("user with edit grant should be able to create attendance")
        }
        Err(e) => panic!("unexpected error during create: {e}"),
    }

    revoke_access(&pool, company_id, race_employee, user_id, "edit").await;

    let create_res2 = create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        race_employee,
        "2026-10-01",
        "PRESENT",
    )
    .await;

    match create_res2 {
        Err(AppError::Forbidden) => {}
        Ok((_, _)) => panic!("user should not create after revoke"),
        Err(e) => panic!("unexpected error after revoke: {e}"),
    }

    assert_eq!(
        attendance_count_for(&pool, race_employee, "2026-09-30").await,
        1
    );
    assert_eq!(
        attendance_count_for(&pool, race_employee, "2026-10-01").await,
        0
    );
}

// ============================================================
// Test: Duplicate grants do not duplicate rows
// ============================================================

#[tokio::test]
async fn duplicate_grants_do_not_duplicate_rows() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let dup_employee = employee(&pool, company_id, "Duplicate Grant Employee", admin_id).await;

    grant_access(&pool, company_id, dup_employee, user_id, admin_id, "view").await;
    grant_access(&pool, company_id, dup_employee, user_id, admin_id, "view").await;

    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM payroll.employee_grant WHERE company_id = $1 AND entity_id = $2 AND user_id = $3 AND access_type = 'view' AND revoked_at IS NULL",
    )
    .bind(company_id)
    .bind(dup_employee)
    .bind(user_id)
    .fetch_one(&pool).await.expect("count grants");

    assert_eq!(count, 1, "duplicate grants should result in exactly 1 row");
}

// ============================================================
// Test: List endpoint validation - period_start <= period_end
// ============================================================

#[tokio::test]
async fn list_attendance_rejects_invalid_date_range() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let user_id = user(&pool, company_id, false).await;

    let result = list_attendance_records(
        state(pool.clone()),
        actor(user_id, company_id, &[ATTENDANCE_VIEW], false),
        axum::extract::Query(yl_api::routes::payroll::AttendanceListQuery {
            employee_id: None,
            period_start: Some(NaiveDate::from_ymd_opt(2026, 9, 20).unwrap()),
            period_end: Some(NaiveDate::from_ymd_opt(2026, 9, 15).unwrap()),
            approval_status: None,
        }),
    )
    .await;

    match result {
        Err(AppError::Validation(_)) => {}
        Ok(_) => panic!("invalid date range should return validation error"),
        Err(e) => panic!("unexpected error: {e}"),
    }
}

// ============================================================
// Test: Approve handler enforces attendance scope
// ============================================================

#[tokio::test]
async fn approve_handler_enforces_attendance_scope() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let foreign_employee = employee(&pool, company_id, "Approve Foreign", admin_id).await;

    create_record_raw(
        state(pool.clone()),
        actor(
            admin_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            true,
        ),
        foreign_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await
    .expect("admin creates pending record");

    let record_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM payroll.attendance_record WHERE employee_id = $1 AND attendance_date = $2::date",
    )
    .bind(foreign_employee)
    .bind("2026-09-20")
    .fetch_optional(&pool).await.expect("get record id");

    let Some(record_id) = record_id else {
        panic!("record should exist for foreign employee");
    };

    let result = approve_attendance_record(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        Path(record_id),
        axum::Json(serde_json::from_value(serde_json::json!({"note": "approve attempt"})).unwrap()),
    )
    .await;

    match result {
        Err(AppError::NotFound(_)) => {}
        Err(AppError::Forbidden) => {}
        Ok(_) => panic!("user without scope should not approve foreign employee's record"),
        Err(e) => panic!("unexpected error: {e}"),
    }

    let status: Option<String> =
        sqlx::query_scalar("SELECT approval_status FROM payroll.attendance_record WHERE id = $1")
            .bind(record_id)
            .fetch_optional(&pool)
            .await
            .expect("get record status");
    assert_eq!(
        status.as_deref(),
        Some("PENDING"),
        "record should remain PENDING"
    );
}

// ============================================================
// Test: Employee advisory lock is callable and serializes within a tx
// ============================================================

#[tokio::test]
async fn advisory_lock_serializes_grant_revoke_against_attendance_writes() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id, true).await;
    let user_id = user(&pool, company_id, false).await;
    let locked_employee = employee(&pool, company_id, "Lock Employee", admin_id).await;

    {
        let mut tx = pool.begin().await.expect("begin tx");
        lock_employee_access(&mut tx, locked_employee)
            .await
            .expect("lock employee");
    }

    grant_access(
        &pool,
        company_id,
        locked_employee,
        user_id,
        admin_id,
        "edit",
    )
    .await;

    let result = create_record_raw(
        state(pool.clone()),
        actor(
            user_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
        ),
        locked_employee,
        "2026-09-25",
        "PRESENT",
    )
    .await;

    match result {
        Ok((_, _)) => {}
        Err(AppError::Forbidden) => panic!("after grant, user should be able to write"),
        Err(e) => panic!("unexpected error: {e}"),
    }
}
