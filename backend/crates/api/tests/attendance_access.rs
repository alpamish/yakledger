//! PostgreSQL regression coverage for the approved attendance roster policy.

use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::auth_ext::require_attendance_employee_access;
use yl_core::{
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let url = std::env::var("YL_TEST_DATABASE_URL").ok()
        .filter(|value| !value.trim().is_empty());
    let Some(url) = url else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|value| value == "1").unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(PgPoolOptions::new().max_connections(6).connect(&url).await
        .expect("connect to isolated PostgreSQL test database"))
}

async fn insert_user(pool: &PgPool, company_id: Uuid) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Attendance Policy Test') RETURNING id"
    )
    .bind(company_id)
    .bind(format!("attendance-{}@test.invalid", Uuid::now_v7().simple()))
    .fetch_one(pool).await.expect("insert test user")
}

async fn insert_project(pool: &PgPool, company_id: Uuid, code: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, $3, 'AFN') RETURNING id"
    )
    .bind(company_id).bind(code).bind(format!("Attendance {code}"))
    .fetch_one(pool).await.expect("insert project")
}

async fn insert_employee(pool: &PgPool, company_id: Uuid, project_id: Option<Uuid>, code: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO payroll.employee (company_id, code, full_name, project_id) VALUES ($1, $2, $3, $4) RETURNING id"
    )
    .bind(company_id).bind(code).bind(format!("Employee {code}")).bind(project_id)
    .fetch_one(pool).await.expect("insert employee")
}

fn actor(company_id: Uuid, user_id: Uuid, projects: Vec<Uuid>, permissions: &[&str]) -> AuthUser {
    AuthUser {
        user_id,
        company_id,
        email: "attendance-policy@test.invalid".into(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(permissions.iter().map(|p| (*p).to_string()).collect()),
        project_scope: ProjectScope { all: false, ids: projects },
    }
}

#[tokio::test]
async fn attendance_access_separates_project_scope_employee_grants_and_company_wide_permissions() {
    let Some(pool) = test_pool().await else { return };
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, 'Attendance Access Test') RETURNING id"
    )
    .bind(format!("ATT-{}", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("insert company");
    let user_id = insert_user(&pool, company_id).await;
    let project_a = insert_project(&pool, company_id, "ATT-A").await;
    let project_b = insert_project(&pool, company_id, "ATT-B").await;
    sqlx::query("INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'ENGINEER')")
        .bind(project_a).bind(user_id).execute(&pool).await.expect("insert project membership");

    let assigned = insert_employee(&pool, company_id, Some(project_a), "ATT-ASSIGNED").await;
    let outside = insert_employee(&pool, company_id, Some(project_b), "ATT-OUTSIDE").await;
    let unassigned = insert_employee(&pool, company_id, None, "ATT-UNASSIGNED").await;
    let scoped = actor(company_id, user_id, vec![project_a], &[]);

    assert!(require_attendance_employee_access(&pool, &scoped, assigned, false).await.is_ok());
    assert!(require_attendance_employee_access(&pool, &scoped, assigned, true).await.is_ok());
    assert!(matches!(
        require_attendance_employee_access(&pool, &scoped, outside, false).await,
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        require_attendance_employee_access(&pool, &scoped, unassigned, false).await,
        Err(AppError::NotFound(_))
    ));

    sqlx::query(
        "INSERT INTO payroll.attendance_access_grant (company_id, employee_id, user_id, access_level, granted_by) VALUES ($1, $2, $3, 'READ', $3)"
    )
    .bind(company_id).bind(outside).bind(user_id)
    .execute(&pool).await.expect("insert read grant");
    assert!(require_attendance_employee_access(&pool, &scoped, outside, false).await.is_ok());
    assert!(matches!(
        require_attendance_employee_access(&pool, &scoped, outside, true).await,
        Err(AppError::NotFound(_))
    ));

    sqlx::query(
        "UPDATE payroll.attendance_access_grant SET access_level = 'MANAGE' WHERE company_id = $1 AND employee_id = $2 AND user_id = $3"
    )
    .bind(company_id).bind(outside).bind(user_id)
    .execute(&pool).await.expect("upgrade grant");
    assert!(require_attendance_employee_access(&pool, &scoped, outside, true).await.is_ok());

    let read_all = actor(company_id, user_id, vec![], &["employees:attendance:view_all"]);
    assert!(require_attendance_employee_access(&pool, &read_all, unassigned, false).await.is_ok());
    assert!(matches!(
        require_attendance_employee_access(&pool, &read_all, unassigned, true).await,
        Err(AppError::NotFound(_))
    ));
    let manage_all = actor(company_id, user_id, vec![], &["employees:attendance:manage_all"]);
    assert!(require_attendance_employee_access(&pool, &manage_all, unassigned, true).await.is_ok());

    sqlx::query("DELETE FROM payroll.attendance_access_grant WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup attendance grants");
    sqlx::query("DELETE FROM payroll.employee WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup employees");
    sqlx::query("DELETE FROM projects.project_member WHERE project_id IN (SELECT id FROM projects.project WHERE company_id = $1)")
        .bind(company_id).execute(&pool).await.expect("cleanup project memberships");
    sqlx::query("DELETE FROM projects.project WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup projects");
    sqlx::query("DELETE FROM core.app_user WHERE id = $1")
        .bind(user_id).execute(&pool).await.expect("cleanup user");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup test company");
}
