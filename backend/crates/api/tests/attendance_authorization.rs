//! PostgreSQL integration tests for the shared employee-scoped attendance policy.

use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use chrono::NaiveDate;
use sqlx::{PgPool, postgres::PgPoolOptions};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::{CurrentUser, require_attendance_employee_access},
    routes::{
        attendance_access::{
            GrantAttendanceAccess, grant_employee_access, revoke_employee_access_grant,
        },
        payroll::{
            AttendanceApproval, AttendanceListQuery, AttendanceRecord, CreateAttendanceRecord,
            ReviseAttendanceRecord, approve_attendance_record, create_attendance_record,
            list_attendance_records, reject_attendance_record, revise_rejected_attendance_record,
        },
    },
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

const ATTENDANCE_VIEW: &str = "employees:attendance:view";
const ATTENDANCE_MANAGE: &str = "employees:attendance:manage";
const ATTENDANCE_VIEW_ALL: &str = "employees:attendance:view_all";
const ATTENDANCE_MANAGE_ALL: &str = "employees:attendance:manage_all";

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

fn state(pool: &PgPool) -> State<AppState> {
    State(AppState {
        pool: pool.clone(),
        config: Config::default(),
    })
}

fn route_actor(
    user_id: Uuid,
    company_id: Uuid,
    permissions: &[&str],
    is_super_admin: bool,
    projects: Vec<Uuid>,
) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "attendance-route@test.invalid".to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin,
        permissions: PermissionSet(
            permissions
                .iter()
                .map(|value| (*value).to_string())
                .collect(),
        ),
        project_scope: ProjectScope {
            all: false,
            ids: projects,
        },
    })
}

async fn project(pool: &PgPool, company_id: Uuid, code: &str) -> Uuid {
    sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, $3, 'AFN') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("{code}-{}", Uuid::now_v7().simple()))
    .bind(format!("Attendance {code}"))
    .fetch_one(pool)
    .await
    .expect("create project")
}

async fn add_project_member(pool: &PgPool, project_id: Uuid, user_id: Uuid, role: &str) {
    sqlx::query(
        "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, $3)",
    )
    .bind(project_id)
    .bind(user_id)
    .bind(role)
    .execute(pool)
    .await
    .expect("add project member");
}

async fn grant_attendance_access(
    pool: &PgPool,
    company_id: Uuid,
    employee_id: Uuid,
    user_id: Uuid,
    granted_by: Uuid,
    access_level: &str,
) {
    sqlx::query(
        "INSERT INTO payroll.attendance_access_grant (company_id, employee_id, user_id, access_level, granted_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (company_id, employee_id, user_id) DO UPDATE SET access_level = EXCLUDED.access_level, granted_by = EXCLUDED.granted_by",
    )
    .bind(company_id)
    .bind(employee_id)
    .bind(user_id)
    .bind(access_level)
    .bind(granted_by)
    .execute(pool)
    .await
    .expect("grant attendance access");
}

async fn attendance_count_for(pool: &PgPool, employee_id: Uuid) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM payroll.attendance_record WHERE employee_id = $1")
        .bind(employee_id)
        .fetch_one(pool)
        .await
        .expect("count attendance")
}

async fn attendance_count_on(pool: &PgPool, employee_id: Uuid, date: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM payroll.attendance_record WHERE employee_id = $1 AND attendance_date = $2::date",
    )
    .bind(employee_id)
    .bind(date)
    .fetch_one(pool)
    .await
    .expect("count attendance on date")
}

async fn create_record(
    state: State<AppState>,
    actor: CurrentUser,
    employee_id: Uuid,
    date: &str,
    status: &str,
) -> Result<(StatusCode, Json<AttendanceRecord>), AppError> {
    create_attendance_record(
        state,
        actor,
        Json(CreateAttendanceRecord {
            employee_id,
            attendance_date: NaiveDate::parse_from_str(date, "%Y-%m-%d").expect("valid date"),
            status: status.to_string(),
            notes: None,
        }),
    )
    .await
}

async fn create_record_ok(
    state: State<AppState>,
    actor: CurrentUser,
    employee_id: Uuid,
    date: &str,
    status: &str,
) -> AttendanceRecord {
    match create_record(state, actor, employee_id, date, status).await {
        Ok((StatusCode::CREATED, Json(record))) => record,
        Ok((status, _)) => panic!("unexpected success status {status}"),
        Err(error) => panic!("expected attendance create to succeed: {error}"),
    }
}

fn list_query(
    employee_id: Option<Uuid>,
    period_start: Option<&str>,
    period_end: Option<&str>,
    approval_status: Option<&str>,
) -> Query<AttendanceListQuery> {
    Query(AttendanceListQuery {
        employee_id,
        period_start: period_start.map(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap()),
        period_end: period_end.map(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").unwrap()),
        approval_status: approval_status.map(str::to_string),
    })
}

async fn list_records(
    state: State<AppState>,
    actor: CurrentUser,
    query: Query<AttendanceListQuery>,
) -> Result<Vec<AttendanceRecord>, AppError> {
    list_attendance_records(state, actor, query)
        .await
        .map(|Json(rows)| rows)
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

// ============================================================
// Route-level attendance authorization parity tests
// ============================================================

#[tokio::test]
async fn route_owner_can_manage_and_list_owned_attendance() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let owner_id = user(&pool, company_id).await;
    let owned_employee = employee(&pool, company_id, "OWNED-ROUTE", Some(owner_id)).await;
    let actor = || {
        route_actor(
            owner_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
            vec![],
        )
    };

    let record = create_record_ok(
        state(&pool),
        actor(),
        owned_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;
    assert_eq!(record.approval_status, "PENDING");
    assert_eq!(record.created_by, Some(owner_id));

    let rows = list_records(
        state(&pool),
        actor(),
        list_query(
            Some(owned_employee),
            Some("2026-09-20"),
            Some("2026-09-20"),
            None,
        ),
    )
    .await
    .expect("owner lists own attendance");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].employee_id, owned_employee);
}

#[tokio::test]
async fn route_super_admin_bypasses_attendance_scope() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let foreign_employee = employee(&pool, company_id, "ADMIN-ROUTE", None).await;
    let admin = route_actor(admin_id, company_id, &[], true, vec![]);

    let record = create_record_ok(
        state(&pool),
        admin,
        foreign_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;
    assert_eq!(record.approval_status, "PENDING");
}

#[tokio::test]
async fn route_explicit_manage_grant_allows_management_and_read_grant_only_reads() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let manager_id = user(&pool, company_id).await;
    let reader_id = user(&pool, company_id).await;
    let granted_employee = employee(&pool, company_id, "GRANTED-ROUTE", None).await;
    grant_attendance_access(
        &pool,
        company_id,
        granted_employee,
        manager_id,
        admin_id,
        "MANAGE",
    )
    .await;
    grant_attendance_access(
        &pool,
        company_id,
        granted_employee,
        reader_id,
        admin_id,
        "READ",
    )
    .await;

    let manager = route_actor(
        manager_id,
        company_id,
        &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
        false,
        vec![],
    );
    let record = create_record_ok(
        state(&pool),
        manager,
        granted_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;
    assert_eq!(record.employee_id, granted_employee);

    let reader = route_actor(
        reader_id,
        company_id,
        &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
        false,
        vec![],
    );
    let rows = list_records(
        state(&pool),
        CurrentUser(reader.0.clone()),
        list_query(Some(granted_employee), None, None, None),
    )
    .await
    .expect("READ grant allows listing");
    assert_eq!(rows.len(), 1);
    assert!(matches!(
        create_record(
            state(&pool),
            reader,
            granted_employee,
            "2026-09-21",
            "PRESENT"
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    assert_eq!(
        attendance_count_on(&pool, granted_employee, "2026-09-21").await,
        0
    );
}

#[tokio::test]
async fn route_denied_manage_permission_blocks_owned_employee() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let owner_id = user(&pool, company_id).await;
    let owned_employee = employee(&pool, company_id, "NO-MANAGE-ROUTE", Some(owner_id)).await;
    let view_only = route_actor(owner_id, company_id, &[ATTENDANCE_VIEW], false, vec![]);

    assert!(matches!(
        create_record(
            state(&pool),
            view_only,
            owned_employee,
            "2026-09-20",
            "PRESENT"
        )
        .await,
        Err(AppError::Forbidden)
    ));
    assert_eq!(attendance_count_for(&pool, owned_employee).await, 0);
}

#[tokio::test]
async fn route_base_manage_permission_does_not_widen_company_scope() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let user_id = user(&pool, company_id).await;
    let foreign_employee = employee(&pool, company_id, "FOREIGN-ROUTE", None).await;
    let actor = route_actor(
        user_id,
        company_id,
        &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
        false,
        vec![],
    );

    assert!(matches!(
        create_record(
            state(&pool),
            CurrentUser(actor.0.clone()),
            foreign_employee,
            "2026-09-20",
            "PRESENT"
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    assert_eq!(attendance_count_for(&pool, foreign_employee).await, 0);

    let owned_employee = employee(&pool, company_id, "OWNED-LIST-ROUTE", Some(user_id)).await;
    create_record_ok(
        state(&pool),
        route_actor(admin_id, company_id, &[], true, vec![]),
        owned_employee,
        "2026-09-20",
        "PRESENT",
    )
    .await;
    let rows = list_records(state(&pool), actor, list_query(None, None, None, None))
        .await
        .expect("scoped list");
    assert!(rows.iter().any(|row| row.employee_id == owned_employee));
    assert!(rows.iter().all(|row| row.employee_id != foreign_employee));
}

#[tokio::test]
async fn route_view_all_reads_but_does_not_write_and_manage_all_writes_but_does_not_read() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let view_all_id = user(&pool, company_id).await;
    let manage_all_id = user(&pool, company_id).await;
    let shared = employee(&pool, company_id, "COMPANY-ROUTE", None).await;
    let admin = route_actor(admin_id, company_id, &[], true, vec![]);

    create_record_ok(state(&pool), admin, shared, "2026-09-20", "PRESENT").await;

    let view_all = route_actor(
        view_all_id,
        company_id,
        &[ATTENDANCE_VIEW_ALL, ATTENDANCE_VIEW],
        false,
        vec![],
    );
    let rows = list_records(
        state(&pool),
        CurrentUser(view_all.0.clone()),
        list_query(Some(shared), None, None, None),
    )
    .await
    .expect("view_all lists company records");
    assert_eq!(rows.len(), 1);
    assert!(matches!(
        create_record(
            state(&pool),
            route_actor(
                view_all_id,
                company_id,
                &[ATTENDANCE_VIEW_ALL, ATTENDANCE_MANAGE],
                false,
                vec![]
            ),
            shared,
            "2026-09-21",
            "PRESENT",
        )
        .await,
        Err(AppError::NotFound(_))
    ));

    let manage_all = route_actor(
        manage_all_id,
        company_id,
        &[ATTENDANCE_MANAGE_ALL, ATTENDANCE_MANAGE],
        false,
        vec![],
    );
    let created = create_record_ok(
        state(&pool),
        CurrentUser(manage_all.0.clone()),
        shared,
        "2026-09-22",
        "ABSENT",
    )
    .await;
    assert_eq!(created.status, "ABSENT");
    assert!(matches!(
        list_records(
            state(&pool),
            route_actor(
                manage_all_id,
                company_id,
                &[ATTENDANCE_MANAGE_ALL],
                false,
                vec![]
            ),
            list_query(None, None, None, None),
        )
        .await,
        Err(AppError::Forbidden)
    ));
    assert!(matches!(
        require_attendance_employee_access(&pool, &manage_all.0, shared, false).await,
        Err(AppError::NotFound(_))
    ));
}

#[tokio::test]
async fn route_out_of_scope_and_missing_employee_return_same_error_class_without_mutation() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let user_id = user(&pool, company_id).await;
    let foreign = employee(&pool, company_id, "FORGED-ROUTE", None).await;
    let actor = route_actor(
        user_id,
        company_id,
        &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
        false,
        vec![],
    );

    let foreign_error = create_record(
        state(&pool),
        CurrentUser(actor.0.clone()),
        foreign,
        "2026-09-20",
        "PRESENT",
    )
    .await
    .expect_err("foreign employee should be hidden");
    let missing_error = create_record(state(&pool), actor, Uuid::now_v7(), "2026-09-20", "PRESENT")
        .await
        .expect_err("missing employee should be hidden");
    assert!(matches!(foreign_error, AppError::NotFound(_)));
    assert!(matches!(missing_error, AppError::NotFound(_)));

    // Existing foreign row cannot be overwritten or approved by an out-of-scope manager.
    let admin = route_actor(admin_id, company_id, &[], true, vec![]);
    let existing = create_record_ok(
        state(&pool),
        CurrentUser(admin.0.clone()),
        foreign,
        "2026-09-21",
        "PRESENT",
    )
    .await;
    let scoped = route_actor(
        user_id,
        company_id,
        &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
        false,
        vec![],
    );
    assert!(matches!(
        create_record(
            state(&pool),
            CurrentUser(scoped.0.clone()),
            foreign,
            "2026-09-21",
            "ABSENT"
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        approve_attendance_record(
            state(&pool),
            CurrentUser(scoped.0.clone()),
            Path(existing.id),
            Json(AttendanceApproval {
                note: Some("denied".into())
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    assert!(matches!(
        reject_attendance_record(
            state(&pool),
            scoped,
            Path(existing.id),
            Json(AttendanceApproval {
                note: Some("denied".into())
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    let saved: (String, String) = sqlx::query_as(
        "SELECT status, approval_status FROM payroll.attendance_record WHERE id = $1",
    )
    .bind(existing.id)
    .fetch_one(&pool)
    .await
    .expect("read saved attendance");
    assert_eq!(saved.0, "PRESENT");
    assert_eq!(saved.1, "PENDING");
}

#[tokio::test]
async fn route_approve_reject_revise_enforce_scope_and_transitions() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let owner_id = user(&pool, company_id).await;
    let other_id = user(&pool, company_id).await;
    let employee_id = employee(&pool, company_id, "TRANSITION-ROUTE", Some(owner_id)).await;
    let owner = || {
        route_actor(
            owner_id,
            company_id,
            &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
            false,
            vec![],
        )
    };
    let other = route_actor(
        other_id,
        company_id,
        &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
        false,
        vec![],
    );

    let first = create_record_ok(state(&pool), owner(), employee_id, "2026-09-20", "PRESENT").await;
    assert!(matches!(
        reject_attendance_record(
            state(&pool),
            CurrentUser(other.0.clone()),
            Path(first.id),
            Json(AttendanceApproval { note: None }),
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    let approved = approve_attendance_record(
        state(&pool),
        owner(),
        Path(first.id),
        Json(AttendanceApproval {
            note: Some("ok".into()),
        }),
    )
    .await
    .expect("owner approves pending record")
    .0;
    assert_eq!(approved.approval_status, "APPROVED");
    assert_eq!(approved.approved_by, Some(owner_id));
    assert!(matches!(
        approve_attendance_record(
            state(&pool),
            owner(),
            Path(first.id),
            Json(AttendanceApproval { note: None }),
        )
        .await,
        Err(AppError::Conflict(_))
    ));

    let second = create_record_ok(state(&pool), owner(), employee_id, "2026-09-21", "ABSENT").await;
    let rejected = reject_attendance_record(
        state(&pool),
        owner(),
        Path(second.id),
        Json(AttendanceApproval {
            note: Some("rejected".into()),
        }),
    )
    .await
    .expect("owner rejects pending record")
    .0;
    assert_eq!(rejected.approval_status, "REJECTED");

    assert!(matches!(
        revise_rejected_attendance_record(
            state(&pool),
            other,
            Path(second.id),
            Json(ReviseAttendanceRecord {
                status: "PRESENT".into(),
                notes: None
            }),
        )
        .await,
        Err(AppError::NotFound(_))
    ));
    let revised = revise_rejected_attendance_record(
        state(&pool),
        owner(),
        Path(second.id),
        Json(ReviseAttendanceRecord {
            status: "PRESENT".into(),
            notes: Some("fixed".into()),
        }),
    )
    .await
    .expect("owner revises rejected record")
    .0;
    assert_eq!(revised.approval_status, "PENDING");
    assert_eq!(revised.status, "PRESENT");
}

#[tokio::test]
async fn route_list_filters_by_scope_and_employee_and_validates_inputs() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let user_id = user(&pool, company_id).await;
    let owned = employee(&pool, company_id, "LIST-OWNED-ROUTE", Some(user_id)).await;
    let foreign = employee(&pool, company_id, "LIST-FOREIGN-ROUTE", None).await;
    let admin = route_actor(admin_id, company_id, &[], true, vec![]);
    create_record_ok(
        state(&pool),
        CurrentUser(admin.0.clone()),
        owned,
        "2026-09-20",
        "PRESENT",
    )
    .await;
    create_record_ok(state(&pool), admin, foreign, "2026-09-20", "ABSENT").await;

    let actor = route_actor(user_id, company_id, &[ATTENDANCE_VIEW], false, vec![]);
    let rows = list_records(
        state(&pool),
        CurrentUser(actor.0.clone()),
        list_query(None, Some("2026-09-20"), Some("2026-09-20"), None),
    )
    .await
    .expect("list scoped attendance");
    assert!(rows.iter().any(|row| row.employee_id == owned));
    assert!(rows.iter().all(|row| row.employee_id != foreign));

    let foreign_filtered = list_records(
        state(&pool),
        CurrentUser(actor.0.clone()),
        list_query(Some(foreign), None, None, None),
    )
    .await
    .expect("explicit foreign filter is filtered by scope");
    assert!(foreign_filtered.is_empty());

    assert!(matches!(
        list_records(
            state(&pool),
            CurrentUser(actor.0.clone()),
            list_query(None, Some("2026-09-21"), Some("2026-09-20"), None),
        )
        .await,
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        list_records(
            state(&pool),
            actor,
            list_query(None, None, None, Some("UNKNOWN")),
        )
        .await,
        Err(AppError::Validation(_))
    ));
}

#[tokio::test]
async fn route_project_assignment_scope_is_active_and_role_separated() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let viewer_id = user(&pool, company_id).await;
    let project_id = project(&pool, company_id, "ATT-ROUTE").await;
    add_project_member(&pool, project_id, viewer_id, "VIEWER").await;
    let assignee = employee(&pool, company_id, "PROJECT-ROUTE", None).await;
    sqlx::query(
        "INSERT INTO payroll.employee_project_assignment (company_id, employee_id, project_id, start_date, assigned_by) VALUES ($1, $2, $3, CURRENT_DATE - 1, $4)",
    )
    .bind(company_id)
    .bind(assignee)
    .bind(project_id)
    .bind(admin_id)
    .execute(&pool)
    .await
    .expect("assign employee to project");

    let viewer = route_actor(
        viewer_id,
        company_id,
        &[ATTENDANCE_VIEW],
        false,
        vec![project_id],
    );
    let rows = list_records(
        state(&pool),
        CurrentUser(viewer.0.clone()),
        list_query(Some(assignee), None, None, None),
    )
    .await
    .expect("project viewer reads assigned employee attendance");
    assert!(rows.is_empty());

    // A VIEWER can read through project membership but cannot manage.
    let admin = route_actor(admin_id, company_id, &[], true, vec![]);
    create_record_ok(state(&pool), admin, assignee, "2026-09-20", "PRESENT").await;
    let rows = list_records(
        state(&pool),
        CurrentUser(viewer.0.clone()),
        list_query(Some(assignee), None, None, None),
    )
    .await
    .expect("project viewer lists assigned employee attendance");
    assert_eq!(rows.len(), 1);
    assert!(matches!(
        create_record(
            state(&pool),
            route_actor(
                viewer_id,
                company_id,
                &[ATTENDANCE_MANAGE],
                false,
                vec![project_id]
            ),
            assignee,
            "2026-09-21",
            "PRESENT",
        )
        .await,
        Err(AppError::NotFound(_))
    ));

    sqlx::query(
        "UPDATE payroll.employee_project_assignment SET end_date = CURRENT_DATE - 1 WHERE company_id = $1 AND employee_id = $2",
    )
    .bind(company_id)
    .bind(assignee)
    .execute(&pool)
    .await
    .expect("end assignment");
    let rows = list_records(
        state(&pool),
        viewer,
        list_query(Some(assignee), None, None, None),
    )
    .await
    .expect("ended assignment removes read scope");
    assert!(rows.is_empty());
}

#[tokio::test]
async fn route_grant_and_revoke_update_scope_and_audit_once() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let user_id = user(&pool, company_id).await;
    let employee_id = employee(&pool, company_id, "GRANT-ROUTE", None).await;
    let grantor = route_actor(
        admin_id,
        company_id,
        &[ATTENDANCE_MANAGE_ALL, "employees:attendance:access:manage"],
        false,
        vec![],
    );
    let grantee = route_actor(
        user_id,
        company_id,
        &[ATTENDANCE_MANAGE, ATTENDANCE_VIEW],
        false,
        vec![],
    );

    let created = grant_employee_access(
        state(&pool),
        CurrentUser(grantor.0.clone()),
        Path(employee_id),
        Json(GrantAttendanceAccess {
            user_id,
            access_level: "edit".into(),
        }),
    )
    .await
    .expect("grant MANAGE attendance access")
    .0;
    assert_eq!(created.access_level, "MANAGE");
    let record = create_record_ok(
        state(&pool),
        CurrentUser(grantee.0.clone()),
        employee_id,
        "2026-09-20",
        "PRESENT",
    )
    .await;
    assert_eq!(record.employee_id, employee_id);

    let grant_audit: i64 = sqlx::query_scalar(
        "SELECT count(*)::bigint FROM core.audit_event WHERE company_id = $1 AND entity_type = 'ATTENDANCE_ACCESS_GRANT' AND entity_id = $2 AND action = 'ATTENDANCE_ACCESS_GRANTED'",
    )
    .bind(company_id)
    .bind(created.id)
    .fetch_one(&pool)
    .await
    .expect("count grant audits");
    assert_eq!(grant_audit, 1);

    let _ = revoke_employee_access_grant(state(&pool), grantor, Path(created.id))
        .await
        .expect("revoke attendance access");
    assert!(matches!(
        create_record(state(&pool), grantee, employee_id, "2026-09-21", "PRESENT").await,
        Err(AppError::NotFound(_))
    ));
    assert_eq!(
        attendance_count_on(&pool, employee_id, "2026-09-21").await,
        0
    );
}

#[tokio::test]
async fn route_duplicate_grant_constraint_keeps_single_row() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let user_id = user(&pool, company_id).await;
    let employee_id = employee(&pool, company_id, "DUP-ROUTE", None).await;
    grant_attendance_access(&pool, company_id, employee_id, user_id, admin_id, "READ").await;

    let duplicate = sqlx::query(
        "INSERT INTO payroll.attendance_access_grant (company_id, employee_id, user_id, access_level, granted_by) VALUES ($1, $2, $3, 'MANAGE', $4)",
    )
    .bind(company_id)
    .bind(employee_id)
    .bind(user_id)
    .bind(admin_id)
    .execute(&pool)
    .await;
    assert!(
        duplicate.is_err(),
        "unique constraint must reject duplicate grants"
    );

    grant_attendance_access(&pool, company_id, employee_id, user_id, admin_id, "MANAGE").await;
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM payroll.attendance_access_grant WHERE company_id = $1 AND employee_id = $2 AND user_id = $3",
    )
    .bind(company_id)
    .bind(employee_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("count unique attendance grant");
    assert_eq!(count, 1);
}

#[tokio::test]
async fn route_rejects_invalid_status_and_duplicate_day_creation() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let employee_id = employee(&pool, company_id, "INVALID-ROUTE", None).await;
    let admin = route_actor(admin_id, company_id, &[], true, vec![]);

    assert!(matches!(
        create_record(
            state(&pool),
            CurrentUser(admin.0.clone()),
            employee_id,
            "2026-09-20",
            "UNKNOWN"
        )
        .await,
        Err(AppError::Validation(_))
    ));
    create_record_ok(
        state(&pool),
        CurrentUser(admin.0.clone()),
        employee_id,
        "2026-09-20",
        "PRESENT",
    )
    .await;
    assert!(matches!(
        create_record(state(&pool), admin, employee_id, "2026-09-20", "ABSENT").await,
        Err(AppError::Conflict(_))
    ));
    assert_eq!(attendance_count_for(&pool, employee_id).await, 1);
}

#[tokio::test]
async fn route_duplicate_approval_is_serialized_to_one_transition() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let company_id = company(&pool).await;
    let admin_id = user(&pool, company_id).await;
    let employee_id = employee(&pool, company_id, "CONCURRENT-APPROVE", None).await;
    let admin = route_actor(admin_id, company_id, &[], true, vec![]);
    let record = create_record_ok(
        state(&pool),
        CurrentUser(admin.0.clone()),
        employee_id,
        "2026-09-20",
        "PRESENT",
    )
    .await;

    let (first, second) = tokio::join!(
        approve_attendance_record(
            state(&pool),
            CurrentUser(admin.0.clone()),
            Path(record.id),
            Json(AttendanceApproval {
                note: Some("first".into())
            }),
        ),
        approve_attendance_record(
            state(&pool),
            admin,
            Path(record.id),
            Json(AttendanceApproval {
                note: Some("second".into())
            }),
        ),
    );
    let successes = [first.is_ok(), second.is_ok()]
        .into_iter()
        .filter(|ok| *ok)
        .count();
    assert_eq!(
        successes, 1,
        "only one concurrent approval may transition the record"
    );
    let conflicts = [first.as_ref().err(), second.as_ref().err()]
        .into_iter()
        .flatten()
        .filter(|error| matches!(error, AppError::Conflict(_)))
        .count();
    assert_eq!(conflicts, 1);
}
