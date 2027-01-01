//! PostgreSQL regression coverage for contractor advance source reversal.

use axum::{extract::{Path, State}, Json};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::{contractors, journals::ReverseJournal},
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

struct Fixture {
    pool: PgPool,
    company_id: Uuid,
    user_id: Uuid,
    advance_id: Uuid,
    journal_id: Uuid,
}

async fn fixture(recovered_minor: i64, journal_amount_minor: i64) -> Option<Fixture> {
    let url = std::env::var("YL_TEST_DATABASE_URL").ok()
        .filter(|value| !value.trim().is_empty());
    let Some(url) = url else {
        let required = std::env::var("YL_TEST_DATABASE_REQUIRED")
            .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        if required { panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing"); }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    let pool = PgPoolOptions::new().max_connections(6).connect(&url).await.expect("isolated PostgreSQL test DB");
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code,name) VALUES ($1,$2) RETURNING id",
    ).bind(format!("CTR-ADV-REV-{suffix}"))
     .bind(format!("Contractor advance reversal {suffix}"))
     .fetch_one(&pool).await.expect("insert company");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id,email,password_hash,full_name) VALUES ($1,$2,'test-hash','Advance Reversal Test') RETURNING id",
    ).bind(company_id).bind(format!("ctr-adv-rev-{suffix}@test.invalid"))
     .fetch_one(&pool).await.expect("insert user");
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id,code,name,currency) VALUES ($1,$2,'Advance Reversal Project','AFN') RETURNING id",
    ).bind(company_id).bind(format!("CTR-PRJ-{suffix}"))
     .fetch_one(&pool).await.expect("insert project");
    let business_partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id,party_type,display_name) VALUES ($1,'UNCLASSIFIED','Advance Reversal Contractor') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("insert contractor business partner");
    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id,code,name,business_partner_id) VALUES ($1,$2,'Advance Reversal Contractor',$3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CTR-{suffix}"))
    .bind(business_partner_id)
    .fetch_one(&pool)
    .await
    .expect("insert contractor");
    sqlx::query(
        "INSERT INTO core.business_partner_role (company_id,business_partner_id,role_code,status) VALUES ($1,$2,'CONTRACTOR','ACTIVE')",
    )
    .bind(company_id)
    .bind(business_partner_id)
    .execute(&pool)
    .await
    .expect("insert contractor business partner role");
    sqlx::query(
        "INSERT INTO core.business_partner_source_link (company_id,business_partner_id,source_system,source_type,source_id,link_status) VALUES ($1,$2,'YAKLEDGER_RUST','CONTRACTOR',$3,'LINKED')",
    )
    .bind(company_id)
    .bind(business_partner_id)
    .bind(contractor_id.to_string())
    .execute(&pool)
    .await
    .expect("insert contractor source link");
    let cash_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Advance Reversal Cash','ASSET','CASH','DEBIT') RETURNING id",
    ).bind(company_id).bind(format!("CTR-CASH-{suffix}"))
     .fetch_one(&pool).await.expect("insert cash account");
    let advance_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Contractor Advance Receivable','ASSET','GENERAL','DEBIT') RETURNING id",
    ).bind(company_id).bind(format!("CTR-ADV-{suffix}"))
     .fetch_one(&pool).await.expect("insert advance account");
    let fiscal_year: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id,code,start_date,end_date) VALUES ($1,$2,DATE '2026-01-01',DATE '2026-12-31') RETURNING id",
    ).bind(company_id).bind(format!("CTR-FY-{suffix}"))
     .fetch_one(&pool).await.expect("insert fiscal year");
    let period: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.accounting_period (company_id,fiscal_year_id,period_no,start_date,end_date) VALUES ($1,$2,1,DATE '2026-01-01',DATE '2026-01-31') RETURNING id",
    ).bind(company_id).bind(fiscal_year)
     .fetch_one(&pool).await.expect("insert accounting period");
    let advance_id = Uuid::now_v7();
    let journal_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,
             description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by)
        VALUES ($1,$2,'ADVANCE',DATE '2026-01-10',$3,'DRAFT','CONTRACTOR_ADVANCE',$4,
                'Contractor advance','AFN',$6,$6,now(),$5)
        RETURNING id
        "#,
    ).bind(company_id).bind(format!("CTR-ADV-JE-{suffix}"))
     .bind(period).bind(advance_id).bind(user_id).bind(journal_amount_minor)
     .fetch_one(&pool).await.expect("insert posted source journal");
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,project_id,description,currency) VALUES ($1,$2,1,$3,$6,0,$5,'Advance receivable','AFN'),($1,$2,2,$4,0,$6,$5,'Cash paid','AFN')",
    ).bind(company_id).bind(journal_id).bind(advance_account).bind(cash_account).bind(project_id).bind(journal_amount_minor)
     .execute(&pool).await.expect("insert journal lines");
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("post balanced contractor advance journal");
    sqlx::query(
        r#"
        INSERT INTO contractors.contractor_advance
            (id,company_id,contractor_id,project_id,advance_no,advance_date,amount_minor,
             recovered_minor,status,cash_account_id,journal_id,journal_source_id,created_by,posted_at)
        VALUES ($1,$2,$3,$4,$5,DATE '2026-01-10',1000,$6,'OPEN',$7,$8,$1,$9,now())
        "#,
    ).bind(advance_id).bind(company_id).bind(contractor_id).bind(project_id)
     .bind(format!("CTR-ADV-NO-{suffix}")).bind(recovered_minor)
     .bind(cash_account).bind(journal_id).bind(user_id)
     .execute(&pool).await.expect("insert contractor advance");

    Some(Fixture { pool, company_id, user_id, advance_id, journal_id })
}

fn state(pool: PgPool) -> State<AppState> {
    State(AppState { pool, config: Config::default() })
}

fn actor(user_id: Uuid, company_id: Uuid) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "contractor-advance-reversal@test.invalid".into(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(vec!["contractors:advances:reverse".into()]),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

fn payload() -> Json<ReverseJournal> {
    Json(ReverseJournal {
        reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
        reason: Some("contractor advance reversal integration test".into()),
    })
}

#[tokio::test]
async fn unrecovered_contractor_advance_reversal_persists_source_and_journal_identity() {
    let Some(f) = fixture(0, 1_000).await else { return };
    let result = contractors::reverse_advance(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.advance_id), payload(),
    ).await;
    assert!(result.is_ok(), "eligible contractor advance should reverse: {result:?}");

    let (status, reversal_journal, reversed_at, reason): (String, Option<Uuid>, Option<chrono::DateTime<chrono::Utc>>, Option<String>) =
        sqlx::query_as("SELECT status,reversal_journal_id,reversed_at,reversal_reason FROM contractors.contractor_advance WHERE company_id=$1 AND id=$2")
            .bind(f.company_id).bind(f.advance_id).fetch_one(&f.pool).await.expect("read reversed source");
    assert_eq!(status, "REVERSED");
    assert!(reversal_journal.is_some());
    assert!(reversed_at.is_some());
    assert_eq!(reason.as_deref(), Some("contractor advance reversal integration test"));

    let (original_status, reversal_count): (String, i64) = sqlx::query_as(
        "SELECT status,(SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.company_id=je.company_id AND r.reversal_of_id=je.id) FROM accounting.journal_entry je WHERE je.company_id=$1 AND je.id=$2",
    ).bind(f.company_id).bind(f.journal_id).fetch_one(&f.pool).await.expect("verify journal reversal");
    assert_eq!(original_status, "REVERSED");
    assert_eq!(reversal_count, 1);

    let audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM core.audit_event WHERE company_id=$1 AND entity_type='CONTRACTOR_ADVANCE' AND entity_id=$2 AND action='CONTRACTOR_ADVANCE_REVERSED'",
    ).bind(f.company_id).bind(f.advance_id).fetch_one(&f.pool).await.expect("verify audit event");
    assert_eq!(audit_count, 1);
    f.pool.close().await;
}

#[tokio::test]
async fn contractor_advance_reversal_rejects_balanced_but_wrong_source_journal_amount() {
    let Some(f) = fixture(0, 1_200).await else { return };
    let result = contractors::reverse_advance(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.advance_id), payload(),
    ).await;
    match result {
        Err(AppError::Conflict(message)) => assert!(
            message.contains("source document"),
            "expected source amount reconciliation error, got: {message}"
        ),
        other => panic!("mismatched source journal amount must block reversal: {other:?}"),
    }
    let (status, reversal_journal): (String, Option<Uuid>) = sqlx::query_as(
        "SELECT status,reversal_journal_id FROM contractors.contractor_advance WHERE company_id=$1 AND id=$2",
    ).bind(f.company_id).bind(f.advance_id).fetch_one(&f.pool).await.expect("read unchanged advance");
    let journal_status: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id=$1 AND id=$2",
    ).bind(f.company_id).bind(f.journal_id).fetch_one(&f.pool).await.expect("read original journal");
    assert_eq!(status, "OPEN");
    assert!(reversal_journal.is_none());
    assert_eq!(journal_status, "POSTED");
    f.pool.close().await;
}

#[tokio::test]
async fn contractor_advance_with_recovered_amount_cannot_be_reversed() {
    let Some(f) = fixture(1, 1_000).await else { return };
    let result = contractors::reverse_advance(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.advance_id), payload(),
    ).await;
    assert!(matches!(result, Err(AppError::Conflict(_))), "recovered advance must be blocked: {result:?}");
    let (status, reversal_journal): (String, Option<Uuid>) = sqlx::query_as(
        "SELECT status,reversal_journal_id FROM contractors.contractor_advance WHERE company_id=$1 AND id=$2",
    ).bind(f.company_id).bind(f.advance_id).fetch_one(&f.pool).await.expect("read unchanged source");
    assert_eq!(status, "OPEN");
    assert!(reversal_journal.is_none());
    let journal_status: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id=$1 AND id=$2",
    ).bind(f.company_id).bind(f.journal_id).fetch_one(&f.pool).await.expect("read original journal");
    assert_eq!(journal_status, "POSTED");
    f.pool.close().await;
}

#[tokio::test]
async fn contractor_advance_reversal_rejects_a_journal_source_id_not_equal_to_its_own_id() {
    let Some(f) = fixture(0, 1_000).await else { return };
    let wrong_source_id = Uuid::now_v7();
    sqlx::query("UPDATE contractors.contractor_advance SET journal_source_id = $3 WHERE company_id = $1 AND id = $2")
        .bind(f.company_id).bind(f.advance_id).bind(wrong_source_id)
        .execute(&f.pool).await.expect("corrupt source identity fixture");
    let result = contractors::reverse_advance(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.advance_id), payload(),
    ).await;
    assert!(matches!(result, Err(AppError::Conflict(_))), "advance must not reverse a different journal source: {result:?}");
    let (status, reversal_journal, journal_status, reversal_count): (String, Option<Uuid>, String, i64) =
        sqlx::query_as(
            r#"SELECT a.status, a.reversal_journal_id, je.status,
                (SELECT COUNT(*)::bigint FROM accounting.journal_entry r
                 WHERE r.company_id = je.company_id AND r.reversal_of_id = je.id)
               FROM contractors.contractor_advance a
               JOIN accounting.journal_entry je ON je.company_id = a.company_id AND je.id = a.journal_id
               WHERE a.company_id = $1 AND a.id = $2"#,
        ).bind(f.company_id).bind(f.advance_id).fetch_one(&f.pool).await
         .expect("verify source identity mismatch stayed untouched");
    assert_eq!(status, "OPEN"); assert!(reversal_journal.is_none());
    assert_eq!(journal_status, "POSTED"); assert_eq!(reversal_count, 0);
    f.pool.close().await;
}

#[tokio::test]
async fn concurrent_contractor_advance_reversal_posts_exactly_one_reversal() {
    let Some(f) = fixture(0, 1_000).await else { return };
    let (first, second) = tokio::join!(
        contractors::reverse_advance(state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.advance_id), payload()),
        contractors::reverse_advance(state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.advance_id), payload()),
    );
    assert_eq!((first.is_ok() as usize) + (second.is_ok() as usize), 1);
    if let Err(error) = first {
        assert!(matches!(error, AppError::Conflict(_)), "unexpected first result: {error:?}");
    } else if let Err(error) = second {
        assert!(matches!(error, AppError::Conflict(_)), "unexpected second result: {error:?}");
    }
    let (status, reversal_journal, reversal_count, audit_count): (String, Option<Uuid>, i64, i64) =
        sqlx::query_as(
            r#"SELECT a.status, a.reversal_journal_id,
                (SELECT COUNT(*)::bigint FROM accounting.journal_entry r
                 WHERE r.company_id = a.company_id AND r.reversal_of_id = a.journal_id),
                (SELECT COUNT(*)::bigint FROM core.audit_event ae
                 WHERE ae.company_id = a.company_id AND ae.entity_type = 'CONTRACTOR_ADVANCE'
                   AND ae.entity_id = a.id AND ae.action = 'CONTRACTOR_ADVANCE_REVERSED')
               FROM contractors.contractor_advance a
               WHERE a.company_id = $1 AND a.id = $2"#,
        ).bind(f.company_id).bind(f.advance_id).fetch_one(&f.pool).await
         .expect("verify concurrent advance reversal");
    assert_eq!(status, "REVERSED"); assert!(reversal_journal.is_some());
    assert_eq!(reversal_count, 1); assert_eq!(audit_count, 1);
    f.pool.close().await;
}
