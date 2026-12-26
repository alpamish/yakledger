//! End-to-end contractor payable reconciliation through claim posting and reversal.
//! Exercises the real claim lifecycle handlers and compares the posted claim
//! subledger to the contractor-payable GL control account before and after reversal.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::NaiveDate;
use rust_decimal::Decimal;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_accounting::{accounts, reconciliation};
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::{
        claims::{self, ClaimAction, ClaimDeductionRequest, ClaimLineRequest, CreateClaim},
        journals::ReverseJournal,
    },
};
use yl_core::{
    account_role::AccountRole,
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
    else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED")
            .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
        {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(
        PgPoolOptions::new()
            .max_connections(4)
            .connect(&url)
            .await
            .expect("connect isolated PostgreSQL test database"),
    )
}

fn actor(user_id: Uuid, company_id: Uuid, email: &str) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: email.to_string(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec![
            "contractors:claims:create".to_string(),
            "contractors:claims:approve".to_string(),
            "contractors:claims:reverse".to_string(),
        ]),
        project_scope: ProjectScope {
            all: true,
            ids: Vec::new(),
        },
    })
}

#[tokio::test]
async fn posted_claim_deductions_reconcile_to_contractor_payable_before_and_after_reversal() {
    let Some(pool) = test_pool().await else {
        return;
    };
    let suffix = Uuid::now_v7().simple().to_string();
    let mut tx = pool.begin().await.expect("begin fixture transaction");

    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("CLAIM-RECON-{suffix}"))
    .bind(format!("Claim payable reconciliation {suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert company");

    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Claim Reconciliation Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("claim-recon-{suffix}@test.invalid"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert actor");

    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Claim Reconciliation Cost Center') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-RECON-CC-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert cost center");

    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Claim Reconciliation Project', 'AFN', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-RECON-P-{suffix}"))
    .bind(cost_center_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert project");

    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', 'Claim Reconciliation Contractor') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert contractor business partner");

    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id, status) VALUES ($1, $2, 'Claim Reconciliation Contractor', $3, 'ACTIVE') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-RECON-C-{suffix}"))
    .bind(partner_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert contractor");

    sqlx::query(
        "INSERT INTO core.business_partner_role (company_id, business_partner_id, role_code) VALUES ($1, $2, 'CONTRACTOR')",
    )
    .bind(company_id)
    .bind(partner_id)
    .execute(&mut *tx)
    .await
    .expect("insert contractor partner role");

    sqlx::query(
        "INSERT INTO core.business_partner_source_link (company_id, business_partner_id, source_system, source_type, source_id, link_status) VALUES ($1, $2, 'YAKLEDGER_RUST', 'CONTRACTOR', $3, 'LINKED')",
    )
    .bind(company_id)
    .bind(partner_id)
    .bind(contractor_id.to_string())
    .execute(&mut *tx)
    .await
    .expect("insert contractor source link");

    let contract_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contract (company_id, contractor_id, project_id, contract_no, title, start_date, retention_percent, advance_recovery_percent, status) VALUES ($1, $2, $3, $4, 'Claim Reconciliation Contract', DATE '2026-01-01', 0, 0, 'ACTIVE') RETURNING id",
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(project_id)
    .bind(format!("CLAIM-RECON-CON-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert contractor contract");

    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CLAIM-RECON-FY-{suffix}"))
    .fetch_one(&mut *tx)
    .await
    .expect("insert fiscal year");

    sqlx::query(
        "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 2, DATE '2026-02-01', DATE '2026-02-28')",
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .execute(&mut *tx)
    .await
    .expect("insert open accounting period");

    accounts::seed_chart(&mut tx, company_id)
        .await
        .expect("seed chart of accounts");
    let labour_account = accounts::resolve_role(
        &mut tx,
        company_id,
        AccountRole::ConstructionCostLabour,
    )
    .await
    .expect("resolve claim expense account");
    let deduction_account = accounts::resolve_role(
        &mut tx,
        company_id,
        AccountRole::ConstructionCostFuel,
    )
    .await
    .expect("resolve deduction account");

    tx.commit().await.expect("commit fixture");

    let state = AppState {
        pool: pool.clone(),
        config: Config::default(),
    };
    let email = format!("claim-recon-{suffix}@test.invalid");
    let posting_date = NaiveDate::from_ymd_opt(2026, 2, 5).expect("valid posting date");

    let created = claims::create_claim(
        State(state.clone()),
        actor(user_id, company_id, &email),
        Json(CreateClaim {
            contract_id,
            project_id,
            cost_center_id: Some(cost_center_id),
            claim_no: Some(format!("CLM-RECON-{suffix}")),
            period_start: NaiveDate::from_ymd_opt(2026, 2, 1).unwrap(),
            period_end: NaiveDate::from_ymd_opt(2026, 2, 28).unwrap(),
            retention_percent: Some(Decimal::ZERO),
            retention_minor: Some(0),
            advance_recovery_percent: Some(Decimal::ZERO),
            lines: vec![ClaimLineRequest {
                line_no: 1,
                account_id: labour_account.id,
                description: Some("Construction labour".to_string()),
                amount_minor: 5_000,
                cost_center_id: Some(cost_center_id),
            }],
            deductions: vec![ClaimDeductionRequest {
                line_no: 1,
                account_id: deduction_account.id,
                description: Some("Equipment fuel recovery".to_string()),
                amount_minor: 1_200,
                cost_center_id: Some(cost_center_id),
            }],
            equipment_issue_ids: Vec::new(),
            description: Some("Payable reconciliation lifecycle".to_string()),
        }),
    )
    .await
    .expect("create claim");
    assert_eq!(created.0, StatusCode::CREATED);
    let claim_id = created.1 .0.id;

    let action = || {
        Json(ClaimAction {
            action_date: Some(posting_date),
            reason: Some("claim payable reconciliation test".to_string()),
        })
    };

    let _submitted = claims::submit_claim(
        State(state.clone()),
        actor(user_id, company_id, &email),
        Path(claim_id),
        action(),
    )
    .await
    .expect("submit claim");

    let _verified = claims::verify_claim(
        State(state.clone()),
        actor(user_id, company_id, &email),
        Path(claim_id),
        action(),
    )
    .await
    .expect("verify claim");

    let _finance_reviewed = claims::finance_review_claim(
        State(state.clone()),
        actor(user_id, company_id, &email),
        Path(claim_id),
        action(),
    )
    .await
    .expect("send claim to finance review");

    let posted = claims::post_claim(
        State(state.clone()),
        actor(user_id, company_id, &email),
        Path(claim_id),
        action(),
    )
    .await
    .expect("post claim");
    assert_eq!(posted.0.status, "POSTED");
    assert_eq!(posted.0.gross_minor, 5_000);
    assert_eq!(posted.0.deductions_minor, 1_200);
    assert_eq!(posted.0.net_minor, 3_800);

    let mut recon_conn = pool.acquire().await.expect("acquire reconciliation connection");
    let before_reversal =
        reconciliation::reconcile_contractor_payable(&mut *recon_conn, company_id)
            .await
            .expect("reconcile posted contractor payable");
    assert_eq!(before_reversal.subledger_balance_minor, 3_800);
    assert_eq!(before_reversal.gl_balance_minor, -3_800);
    assert_eq!(before_reversal.difference_minor, 0);
    assert!(before_reversal.reconciled);

    let reversed = claims::reverse_claim(
        State(state.clone()),
        actor(user_id, company_id, &email),
        Path(claim_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()),
            reason: Some("reverse claim payable reconciliation test".to_string()),
        }),
    )
    .await
    .expect("reverse posted claim");
    assert_eq!(reversed.0.status, "REVERSED");

    let after_reversal =
        reconciliation::reconcile_contractor_payable(&mut *recon_conn, company_id)
            .await
            .expect("reconcile reversed contractor payable");
    assert_eq!(after_reversal.subledger_balance_minor, 0);
    assert_eq!(after_reversal.gl_balance_minor, 0);
    assert_eq!(after_reversal.difference_minor, 0);
    assert!(after_reversal.reconciled);

    let (claim_status, journal_id): (String, Uuid) = sqlx::query_as(
        "SELECT status, journal_id FROM contractors.claim WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(claim_id)
    .fetch_one(&mut *recon_conn)
    .await
    .expect("read reversed claim");

    let (journal_status, reversal_count): (String, i64) = sqlx::query_as(
        "SELECT je.status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id = $1 AND reversal_of_id = je.id) FROM accounting.journal_entry je WHERE je.company_id = $1 AND je.id = $2",
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_one(&mut *recon_conn)
    .await
    .expect("read claim journal reversal");
    assert_eq!(claim_status, "REVERSED");
    assert_eq!(journal_status, "REVERSED");
    assert_eq!(reversal_count, 1);

    let deduction_history: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM contractors.claim_deduction WHERE company_id = $1 AND claim_id = $2",
    )
    .bind(company_id)
    .bind(claim_id)
    .fetch_one(&mut *recon_conn)
    .await
    .expect("read retained deduction history");
    assert_eq!(deduction_history, 1);

    let duplicate_reversal = claims::reverse_claim(
        State(state),
        actor(user_id, company_id, &email),
        Path(claim_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 2, 20).unwrap()),
            reason: Some("duplicate claim reversal".to_string()),
        }),
    )
    .await;
    assert!(
        matches!(duplicate_reversal, Err(AppError::Conflict(_))),
        "a reversed claim must not be reversed twice: {duplicate_reversal:?}",
    );

    drop(recon_conn);
}
