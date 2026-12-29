//! PostgreSQL regression coverage for the approved attendance roster policy.

use axum::{extract::{Path, State}, Json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::{require_attendance_employee_access, require_attendance_employee_access_tx, CurrentUser},
    routes::attendance_access::{self, GrantAttendanceAccess},
    routes::payroll::{self, CreateEmployeeProjectAssignment, EndEmployeeProjectAssignment},
};
use yl_core::config::Config;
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
    let employee_id: Uuid = sqlx::query_scalar(
        "INSERT INTO payroll.employee (company_id, code, full_name, project_id) VALUES ($1, $2, $3, $4) RETURNING id"
    )
    .bind(company_id).bind(code).bind(format!("Employee {code}")).bind(project_id)
    .fetch_one(pool).await.expect("insert employee");
    if let Some(project_id) = project_id {
        sqlx::query(
            "INSERT INTO payroll.employee_project_assignment (company_id, employee_id, project_id, start_date) VALUES ($1, $2, $3, CURRENT_DATE)"
        )
        .bind(company_id).bind(employee_id).bind(project_id)
        .execute(pool).await.expect("insert employee project assignment");
    }
    employee_id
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
    let grantee_id = insert_user(&pool, company_id).await;

    // A company-wide permission is still constrained by tenant identity.
    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, 'Foreign Attendance Test') RETURNING id"
    )
    .bind(format!("ATT-X-{}", Uuid::now_v7().simple()))
    .fetch_one(&pool).await.expect("insert foreign company");
    let foreign_employee = insert_employee(&pool, foreign_company_id, None, "ATT-FOREIGN").await;
    let project_a = insert_project(&pool, company_id, "ATT-A").await;
    let project_b = insert_project(&pool, company_id, "ATT-B").await;
    let project_c = insert_project(&pool, company_id, "ATT-C").await;
    sqlx::query("INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'ENGINEER'), ($3, $2, 'VIEWER')")
        .bind(project_a).bind(user_id).bind(project_c)
        .execute(&pool).await.expect("insert project memberships");

    let assigned = insert_employee(&pool, company_id, Some(project_a), "ATT-ASSIGNED").await;
    let outside = insert_employee(&pool, company_id, Some(project_b), "ATT-OUTSIDE").await;
    let viewer_employee = insert_employee(&pool, company_id, Some(project_c), "ATT-VIEWER").await;
    let unassigned = insert_employee(&pool, company_id, None, "ATT-UNASSIGNED").await;
    let owned = insert_employee(&pool, company_id, None, "ATT-OWNED").await;
    sqlx::query("UPDATE payroll.employee SET owner_user_id = $1 WHERE company_id = $2 AND id = $3")
        .bind(user_id).bind(company_id).bind(owned)
        .execute(&pool).await.expect("assign employee owner");
    let scoped = actor(company_id, user_id, vec![project_a, project_c], &[]);
    let mut scope_tx = pool.begin().await.expect("begin scoped authorization transaction");
    assert!(require_attendance_employee_access_tx(&mut scope_tx, &scoped, assigned, false).await.is_ok());
    assert!(matches!(
        require_attendance_employee_access_tx(&mut scope_tx, &scoped, outside, false).await,
        Err(AppError::NotFound(_))
    ));
    scope_tx.rollback().await.expect("rollback scoped authorization transaction");

    // Company-wide project visibility is not company-wide attendance access:
    // employees without an active project assignment still require ownership,
    // an explicit employee grant, or the dedicated attendance company permission.
    let mut all_project_scope = actor(
        company_id,
        user_id,
        vec![],
        &["employees:attendance:view"],
    );
    all_project_scope.project_scope.all = true;
    assert!(matches!(
        require_attendance_employee_access(&pool, &all_project_scope, unassigned, false).await,
        Err(AppError::NotFound(_))
    ));

    let tenant_admin = actor(
        company_id,
        user_id,
        vec![],
        &["employees:attendance:view_all", "employees:attendance:manage_all"],
    );
    assert!(matches!(
        require_attendance_employee_access(&pool, &tenant_admin, foreign_employee, false).await,
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        require_attendance_employee_access(&pool, &tenant_admin, foreign_employee, true).await,
        Err(AppError::NotFound(_))
    ));

    // Rust employee-project assignments are managed transactionally and are
    // the same scope primitive consumed by attendance authorization.
    let assignment_target = insert_employee(&pool, company_id, None, "ATT-ASSIGNMENT-API").await;
    sqlx::query("INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'ENGINEER')")
        .bind(project_b).bind(user_id)
        .execute(&pool).await.expect("insert assignment project membership");
    let mut assignment_actor_user = actor(
        company_id,
        user_id,
        vec![project_b],
        &["employees:edit"],
    );
    assignment_actor_user.project_scope.all = true;
    let assignment_actor = CurrentUser(assignment_actor_user);
    let app_state = State(AppState { pool: pool.clone(), config: Config::default() });
    let today = chrono::Utc::now().date_naive();
    let assignment = payroll::create_employee_project_assignment(
        app_state.clone(),
        CurrentUser({
            let mut actor = actor(company_id, user_id, vec![project_b], &["employees:edit"]);
            actor.project_scope.all = true;
            actor
        }),
        Path(assignment_target),
        Json(CreateEmployeeProjectAssignment {
            project_id: project_b,
            start_date: today - chrono::Duration::days(10),
            end_date: None,
        }),
    ).await.expect("create employee project assignment").1.0;
    let assignment_scoped = actor(company_id, user_id, vec![project_b], &[]);
    assert!(require_attendance_employee_access(&pool, &assignment_scoped, assignment_target, false).await.is_ok());
    let _ = payroll::end_employee_project_assignment(
        app_state,
        assignment_actor,
        Path((assignment_target, assignment.id)),
        Json(EndEmployeeProjectAssignment { end_date: today - chrono::Duration::days(1) }),
    ).await.expect("end employee project assignment");
    assert!(matches!(
        require_attendance_employee_access(&pool, &assignment_scoped, assignment_target, false).await,
        Err(AppError::NotFound(_))
    ));

    assert!(require_attendance_employee_access(&pool, &scoped, owned, false).await.is_ok());
    assert!(require_attendance_employee_access(&pool, &scoped, owned, true).await.is_ok());

    assert!(require_attendance_employee_access(&pool, &scoped, assigned, false).await.is_ok());
    assert!(require_attendance_employee_access(&pool, &scoped, assigned, true).await.is_ok());
    assert!(require_attendance_employee_access(&pool, &scoped, viewer_employee, false).await.is_ok());
    assert!(matches!(
        require_attendance_employee_access(&pool, &scoped, viewer_employee, true).await,
        Err(AppError::NotFound(_))
    ));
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
    // Ordinary scoped permissions must never widen the employee scope.
    let base_manage = actor(company_id, user_id, vec![], &["employees:attendance:manage"]);
    assert!(matches!(
        require_attendance_employee_access(&pool, &base_manage, unassigned, true).await,
        Err(AppError::NotFound(_))
    ));
    let base_read = actor(company_id, user_id, vec![], &["employees:attendance:view"]);
    assert!(matches!(
        require_attendance_employee_access(&pool, &base_read, unassigned, false).await,
        Err(AppError::NotFound(_))
    ));

    let manage_all = actor(company_id, user_id, vec![], &["employees:attendance:manage_all"]);
    assert!(require_attendance_employee_access(&pool, &manage_all, unassigned, true).await.is_ok());
    assert!(matches!(
        require_attendance_employee_access(&pool, &manage_all, unassigned, false).await,
        Err(AppError::NotFound(_))
    ));

    // Attendance MANAGE alone must not grant the separate authority to
    // delegate roster access.
    let manager_without_grant_permission = CurrentUser(actor(
        company_id,
        user_id,
        vec![],
        &["employees:attendance:manage"],
    ));
    let denied_grant = attendance_access::grant_employee_access(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        manager_without_grant_permission,
        Path(unassigned),
        Json(GrantAttendanceAccess {
            user_id: grantee_id,
            access_level: "READ".into(),
        }),
    ).await;
    assert!(matches!(denied_grant, Err(AppError::Forbidden)));

    // The grant-management API is separately permissioned and records each
    // grant/revocation in the audit stream.
    let grantor = || CurrentUser(actor(
        company_id,
        user_id,
        vec![],
        &[
            "employees:attendance:manage_all",
            "employees:attendance:access:manage",
        ],
    ));
    let app_state = State(AppState { pool: pool.clone(), config: Config::default() });
    let read_payload: GrantAttendanceAccess = serde_json::from_value(serde_json::json!({
        "userId": grantee_id,
        "accessLevel": "READ"
    })).expect("deserialize RecordAccess view grant");
    let created = attendance_access::grant_employee_access(
        app_state.clone(),
        grantor(),
        Path(unassigned),
        Json(read_payload),
    ).await.expect("create explicit view/READ grant");
    let grant_id = created.0.id;
    let granted_audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM core.audit_event WHERE company_id=$1 AND entity_type='ATTENDANCE_ACCESS_GRANT' AND entity_id=$2 AND action='ATTENDANCE_ACCESS_GRANTED'",
    ).bind(company_id).bind(grant_id).fetch_one(&pool).await
        .expect("count attendance grant audit event");
    assert_eq!(granted_audit_count, 1);
    assert_eq!(created.0.access_level, "READ");
    assert_eq!(created.0.access_type, "view");
    let grantee = actor(company_id, grantee_id, vec![], &[]);
    assert!(require_attendance_employee_access(&pool, &grantee, unassigned, false).await.is_ok());
    assert!(matches!(
        require_attendance_employee_access(&pool, &grantee, unassigned, true).await,
        Err(AppError::NotFound(_))
    ));

    let listed = attendance_access::list_employee_access_grants(
        app_state.clone(), grantor(), Path(unassigned),
    ).await.expect("list employee access grants");
    assert_eq!(listed.0.len(), 1);
    assert_eq!(listed.0[0].access_level, "READ");
    assert_eq!(listed.0[0].access_type, "view");

    let edit_payload: GrantAttendanceAccess = serde_json::from_value(serde_json::json!({
        "userId": grantee_id,
        "accessType": "edit"
    })).expect("deserialize RecordAccess edit grant");
    let upgraded = attendance_access::grant_employee_access(
        app_state.clone(),
        grantor(),
        Path(unassigned),
        Json(edit_payload),
    ).await.expect("upgrade explicit grant to edit/MANAGE");
    assert_eq!(upgraded.0.access_level, "MANAGE");
    assert_eq!(upgraded.0.access_type, "edit");
    assert!(require_attendance_employee_access(&pool, &grantee, unassigned, true).await.is_ok());

    let _ = attendance_access::revoke_employee_access_grant(
        app_state,
        grantor(),
        Path(grant_id),
    ).await.expect("revoke explicit grant");
    let revoked_audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM core.audit_event WHERE company_id=$1 AND entity_type='ATTENDANCE_ACCESS_GRANT' AND entity_id=$2 AND action='ATTENDANCE_ACCESS_REVOKED'",
    ).bind(company_id).bind(grant_id).fetch_one(&pool).await
        .expect("count attendance grant revocation audit event");
    assert_eq!(revoked_audit_count, 1);
    assert!(matches!(
        require_attendance_employee_access(&pool, &grantee, unassigned, false).await,
        Err(AppError::NotFound(_))
    ));

    sqlx::query("DELETE FROM payroll.attendance_access_grant WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup attendance grants");
    sqlx::query("DELETE FROM payroll.employee WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup employees");
    sqlx::query("DELETE FROM projects.project_member WHERE project_id IN (SELECT id FROM projects.project WHERE company_id = $1)")
        .bind(company_id).execute(&pool).await.expect("cleanup project memberships");
    sqlx::query("DELETE FROM projects.project WHERE company_id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup projects");
    sqlx::query("DELETE FROM core.audit_event WHERE company_id = $1 AND actor_id IN ($2, $3)")
        .bind(company_id).bind(user_id).bind(grantee_id)
        .execute(&pool).await.expect("cleanup attendance grant audit events");
    sqlx::query("DELETE FROM core.app_user WHERE id IN ($1, $2)")
        .bind(user_id).bind(grantee_id).execute(&pool).await.expect("cleanup users");
    sqlx::query("DELETE FROM payroll.employee WHERE company_id = $1")
        .bind(foreign_company_id).execute(&pool).await.expect("cleanup foreign employee");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(foreign_company_id).execute(&pool).await.expect("cleanup foreign company");
    sqlx::query("DELETE FROM core.company WHERE id = $1")
        .bind(company_id).execute(&pool).await.expect("cleanup test company");
}


#[tokio::test]
async fn attendance_employee_advisory_lock_serializes_grant_and_write_transactions() {
    use yl_api::auth_ext::lock_attendance_employee_access;

    let Some(pool) = test_pool().await else { return };
    let employee_id = Uuid::now_v7();
    let lock_key = format!("yakledger:attendance:{employee_id}");

    // The attendance write path and grant/revoke path call the same helper.
    let mut write_tx = pool.begin().await.expect("begin attendance write transaction");
    lock_attendance_employee_access(&mut write_tx, employee_id)
        .await
        .expect("lock employee for attendance write");

    let grant_can_acquire: bool = sqlx::query_scalar(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))"
    )
    .bind(&lock_key)
    .fetch_one(&pool)
    .await
    .expect("probe grant transaction lock");
    assert!(!grant_can_acquire, "grant/revoke must wait while attendance write holds the employee lock");

    write_tx.commit().await.expect("commit attendance write transaction");

    let mut grant_tx = pool.begin().await.expect("begin grant transaction");
    let grant_can_acquire: bool = sqlx::query_scalar(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))"
    )
    .bind(&lock_key)
    .fetch_one(&mut *grant_tx)
    .await
    .expect("acquire released employee lock");
    assert!(grant_can_acquire, "grant/revoke can proceed after the attendance transaction commits");
    grant_tx.rollback().await.expect("rollback lock probe transaction");
}
