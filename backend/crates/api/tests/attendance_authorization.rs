//! PostgreSQL integration tests for the shared employee-scoped attendance policy.

use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::auth_ext::require_attendance_employee_access;
use yl_core::{
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
    else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").as_deref() == Ok("1") {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(
        PgPoolOptions::new()
            .max_connections(10)
            .connect(&url)
            .await
            .expect("attendance test database"),
    )
}

async fn company(pool: &PgPool) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar("INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id")
        .bind(format!("ATT-{suffix}"))
        .bind(format!("Attendance Test {suffix}"))
        .fetch_one(pool)
        .await
        .expect("create company")
}

async fn user(pool: &PgPool, company_id: Uuid) -> Uuid {
    let suffix = Uuid::now_v7().simple().to_string();
    sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Attendance Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("attendance-{suffix}@test.invalid"))
    .fetch_one(pool)
    .await
    .expect("create user")
}

fn actor(
    user_id: Uuid,
    company_id: Uuid,
    permissions: &[&str],
    project_scope: ProjectScope,
) -> AuthUser {
    AuthUser {
        user_id,
        company_id,
        email: "attendance-test@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(
            permissions
                .iter()
                .map(|value| (*value).to_string())
                .collect(),
        ),
        project_scope,
    }
}

async fn employee(
    pool: &PgPool,
    company_id: Uuid,
    code: &str,
    owner_user_id: Option<Uuid>,
) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO payroll.employee (company_id, code, full_name, owner_user_id) VALUES ($1, $2, 'Attendance Employee', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(code)
    .bind(owner_user_id)
    .fetch_one(pool)
    .await
    .expect("create employee")
}

#[tokio::test]
async fn attendance_scope_separates_ownership_grants_and_company_permissions() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let foreign_company_id = company(&pool).await;

    let owner_id = user(&pool, company_id).await;
    let reader_id = user(&pool, company_id).await;
    let manager_id = user(&pool, company_id).await;
    let view_all_id = user(&pool, company_id).await;
    let manage_all_id = user(&pool, company_id).await;
    let unrelated_id = user(&pool, company_id).await;
    let foreign_user_id = user(&pool, foreign_company_id).await;

    let owned_employee_id = employee(&pool, company_id, "OWNED", Some(owner_id)).await;
    let foreign_employee_id =
        employee(&pool, foreign_company_id, "FOREIGN", Some(foreign_user_id)).await;

    sqlx::query(
        "INSERT INTO payroll.attendance_access_grant (company_id, employee_id, user_id, access_level, granted_by) VALUES ($1, $2, $3, 'READ', $4), ($1, $2, $5, 'MANAGE', $4)",
    )
    .bind(company_id)
    .bind(owned_employee_id)
    .bind(reader_id)
    .bind(owner_id)
    .bind(manager_id)
    .execute(&pool)
    .await
    .expect("insert explicit employee grants");

    let no_project_scope = || ProjectScope {
        all: false,
        ids: Vec::new(),
    };
    let owner = actor(owner_id, company_id, &[], no_project_scope());
    assert!(
        require_attendance_employee_access(&pool, &owner, owned_employee_id, false)
            .await
            .is_ok()
    );
    assert!(
        require_attendance_employee_access(&pool, &owner, owned_employee_id, true)
            .await
            .is_ok()
    );

    let reader = actor(reader_id, company_id, &[], no_project_scope());
    assert!(
        require_attendance_employee_access(&pool, &reader, owned_employee_id, false)
            .await
            .is_ok()
    );
    assert!(matches!(
        require_attendance_employee_access(&pool, &reader, owned_employee_id, true).await,
        Err(AppError::NotFound(_))
    ));

    let manager = actor(manager_id, company_id, &[], no_project_scope());
    assert!(
        require_attendance_employee_access(&pool, &manager, owned_employee_id, false)
            .await
            .is_ok()
    );
    assert!(
        require_attendance_employee_access(&pool, &manager, owned_employee_id, true)
            .await
            .is_ok()
    );

    let view_all = actor(
        view_all_id,
        company_id,
        &["employees:attendance:view_all"],
        no_project_scope(),
    );
    assert!(
        require_attendance_employee_access(&pool, &view_all, owned_employee_id, false)
            .await
            .is_ok()
    );
    assert!(matches!(
        require_attendance_employee_access(&pool, &view_all, owned_employee_id, true).await,
        Err(AppError::NotFound(_))
    ));

    let manage_all = actor(
        manage_all_id,
        company_id,
        &["employees:attendance:manage_all"],
        no_project_scope(),
    );
    assert!(
        require_attendance_employee_access(&pool, &manage_all, owned_employee_id, true)
            .await
            .is_ok()
    );
    assert!(matches!(
        require_attendance_employee_access(&pool, &manage_all, owned_employee_id, false).await,
        Err(AppError::NotFound(_))
    ));

    let base_manage_only = actor(
        unrelated_id,
        company_id,
        &["employees:attendance:manage"],
        no_project_scope(),
    );
    assert!(matches!(
        require_attendance_employee_access(&pool, &base_manage_only, owned_employee_id, true).await,
        Err(AppError::NotFound(_))
    ));

    assert!(matches!(
        require_attendance_employee_access(&pool, &owner, foreign_employee_id, false).await,
        Err(AppError::NotFound(_))
    ));

    let company_ids = vec![company_id, foreign_company_id];
    sqlx::query("DELETE FROM payroll.attendance_access_grant WHERE company_id = ANY($1)")
        .bind(&company_ids)
        .execute(&pool)
        .await
        .expect("cleanup attendance grants");
    sqlx::query("DELETE FROM payroll.employee_project_assignment WHERE company_id = ANY($1)")
        .bind(&company_ids)
        .execute(&pool)
        .await
        .expect("cleanup attendance assignments");
    sqlx::query("DELETE FROM payroll.employee WHERE company_id = ANY($1)")
        .bind(&company_ids)
        .execute(&pool)
        .await
        .expect("cleanup attendance employees");
    sqlx::query(
        "DELETE FROM projects.project_member WHERE project_id IN (SELECT id FROM projects.project WHERE company_id = ANY($1))",
    )
    .bind(&company_ids)
    .execute(&pool)
    .await
    .expect("cleanup attendance project members");
    sqlx::query("DELETE FROM projects.project WHERE company_id = ANY($1)")
        .bind(&company_ids)
        .execute(&pool)
        .await
        .expect("cleanup attendance projects");
    sqlx::query("DELETE FROM core.app_user WHERE company_id = ANY($1)")
        .bind(&company_ids)
        .execute(&pool)
        .await
        .expect("cleanup attendance users");
    sqlx::query("DELETE FROM core.company WHERE id = ANY($1)")
        .bind(&company_ids)
        .execute(&pool)
        .await
        .expect("cleanup attendance companies");
}

#[tokio::test]
async fn attendance_project_assignment_requires_active_assignment_and_project_scope() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let assigned_user_id = user(&pool, company_id).await;
    let outsider_id = user(&pool, company_id).await;
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, 'ATT-PROJECT', 'Attendance Project', 'AFN') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("create project");
    let employee_id = employee(&pool, company_id, "ASSIGNED", None).await;

    sqlx::query(
        "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'MANAGER')",
    )
    .bind(project_id)
    .bind(assigned_user_id)
    .execute(&pool)
    .await
    .expect("add project member");
    sqlx::query(
        "INSERT INTO payroll.employee_project_assignment (company_id, employee_id, project_id, start_date, assigned_by) VALUES ($1, $2, $3, CURRENT_DATE - 2, $4)",
    )
    .bind(company_id)
    .bind(employee_id)
    .bind(project_id)
    .bind(assigned_user_id)
    .execute(&pool)
    .await
    .expect("assign employee to project");

    let assigned = actor(
        assigned_user_id,
        company_id,
        &[],
        ProjectScope {
            all: false,
            ids: vec![project_id],
        },
    );
    assert!(
        require_attendance_employee_access(&pool, &assigned, employee_id, false)
            .await
            .is_ok()
    );
    assert!(
        require_attendance_employee_access(&pool, &assigned, employee_id, true)
            .await
            .is_ok()
    );

    let outsider = actor(
        outsider_id,
        company_id,
        &[],
        ProjectScope {
            all: false,
            ids: vec![project_id],
        },
    );
    assert!(matches!(
        require_attendance_employee_access(&pool, &outsider, employee_id, false).await,
        Err(AppError::NotFound(_))
    ));

    let no_project_access = actor(
        assigned_user_id,
        company_id,
        &[],
        ProjectScope {
            all: false,
            ids: Vec::new(),
        },
    );
    assert!(matches!(
        require_attendance_employee_access(&pool, &no_project_access, employee_id, false).await,
        Err(AppError::NotFound(_))
    ));

    sqlx::query(
        "UPDATE payroll.employee_project_assignment SET end_date = CURRENT_DATE - 1 WHERE company_id = $1 AND employee_id = $2",
    )
    .bind(company_id)
    .bind(employee_id)
    .execute(&pool)
    .await
    .expect("expire employee assignment");
    assert!(matches!(
        require_attendance_employee_access(&pool, &assigned, employee_id, false).await,
        Err(AppError::NotFound(_))
    ));

    sqlx::query("DELETE FROM projects.project_member WHERE project_id = $1")
        .bind(project_id)
        .execute(&pool)
        .await
        .expect("cleanup attendance project member");
    sqlx::query("DELETE FROM payroll.employee_project_assignment WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup attendance assignment");
    sqlx::query("DELETE FROM payroll.employee WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup attendance employee");
    sqlx::query("DELETE FROM projects.project WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup attendance project");
    sqlx::query("DELETE FROM core.app_user WHERE company_id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup attendance users");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id)
        .execute(&pool)
        .await
        .expect("cleanup attendance company");
}
