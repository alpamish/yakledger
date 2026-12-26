//! PostgreSQL route-level payment reversal regression tests. CI supplies an isolated YL_TEST_DATABASE_URL.
use axum::{extract::{Path, State}, Json};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_api::{app::AppState, auth_ext::CurrentUser, routes::{journals, journals::ReverseJournal, payments, wallets}};
use yl_core::{config::Config, errors::AppError, session::{AuthUser, PermissionSet, ProjectScope}};

struct Fixture { pool: PgPool, company: Uuid, user: Uuid, payment: Uuid, journal: Uuid, invoice: Uuid, cost_center: Uuid }

async fn fixture(paid_minor: i64) -> Option<Fixture> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    let pool = PgPoolOptions::new().max_connections(6).connect(&url).await.expect("isolated test DB");
    let s = Uuid::now_v7().simple().to_string();
    let company: Uuid = sqlx::query_scalar("INSERT INTO core.company (code,name) VALUES ($1,$2) RETURNING id")
        .bind(format!("PAY-REV-{s}")).bind(format!("Payment reversal {s}")).fetch_one(&pool).await.unwrap();
    let user: Uuid = sqlx::query_scalar("INSERT INTO core.app_user (company_id,email,password_hash,full_name) VALUES ($1,$2,'test-hash','Payment Test') RETURNING id")
        .bind(company).bind(format!("pay-rev-{s}@test.invalid")).fetch_one(&pool).await.unwrap();
    let partner: Uuid = sqlx::query_scalar("INSERT INTO core.business_partner (company_id,party_type,display_name) VALUES ($1,'UNCLASSIFIED','Test Supplier') RETURNING id")
        .bind(company).fetch_one(&pool).await.unwrap();
    let supplier: Uuid = sqlx::query_scalar("INSERT INTO procurement.supplier (company_id,code,name,business_partner_id) VALUES ($1,$2,'Test Supplier',$3) RETURNING id")
        .bind(company).bind(format!("SUP-{s}")).bind(partner).fetch_one(&pool).await.unwrap();
    let cc: Uuid = sqlx::query_scalar("INSERT INTO projects.cost_center (company_id,code,name) VALUES ($1,$2,'Payment Test CC') RETURNING id")
        .bind(company).bind(format!("CC-{s}")).fetch_one(&pool).await.unwrap();
    let cash: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Test Cash','ASSET','CASH','DEBIT') RETURNING id")
        .bind(company).bind(format!("CASH-{s}")).fetch_one(&pool).await.unwrap();
    let payable: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Supplier Payable','LIABILITY','PAYABLE','CREDIT') RETURNING id")
        .bind(company).bind(format!("AP-{s}")).fetch_one(&pool).await.unwrap();
    let fy: Uuid = sqlx::query_scalar("INSERT INTO accounting.fiscal_year (company_id,code,start_date,end_date) VALUES ($1,$2,DATE '2026-01-01',DATE '2026-12-31') RETURNING id")
        .bind(company).bind(format!("FY-{s}")).fetch_one(&pool).await.unwrap();
    let period: Uuid = sqlx::query_scalar("INSERT INTO accounting.accounting_period (company_id,fiscal_year_id,period_no,start_date,end_date) VALUES ($1,$2,1,DATE '2026-01-01',DATE '2026-01-31') RETURNING id")
        .bind(company).bind(fy).fetch_one(&pool).await.unwrap();
    let invoice: Uuid = sqlx::query_scalar("INSERT INTO procurement.supplier_invoice (company_id,invoice_no,supplier_invoice_no,supplier_id,invoice_date,status,subtotal_minor,total_minor,paid_minor,created_by) VALUES ($1,$2,$3,$4,DATE '2026-01-15','POSTED',500,500,$5,$6) RETURNING id")
        .bind(company).bind(format!("INV-{s}")).bind(format!("SUP-INV-{s}")).bind(supplier).bind(paid_minor).bind(user).fetch_one(&pool).await.unwrap();
    let payment: Uuid = sqlx::query_scalar("INSERT INTO payments.payment (company_id,payment_no,direction,party_type,party_id,payment_date,cash_account_id,total_minor,unallocated_minor,currency,method,status,created_by,posted_at) VALUES ($1,$2,'PAY','SUPPLIER',$3,DATE '2026-01-16',$4,500,0,'AFN','CASH','POSTED',$5,now()) RETURNING id")
        .bind(company).bind(format!("PAY-{s}")).bind(supplier).bind(cash).bind(user).fetch_one(&pool).await.unwrap();
    let journal: Uuid = sqlx::query_scalar("INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'PAYMENT',DATE '2026-01-16',$3,'POSTED','PAYMENT',$4,'Test payment','AFN',500,500,now(),$5) RETURNING id")
        .bind(company).bind(format!("JE-{s}")).bind(period).bind(payment).bind(user).fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,$2,1,$3,500,0,$5,'Payable settlement','AFN'),($1,$2,2,$4,0,500,$5,'Cash payment','AFN')")
        .bind(company).bind(journal).bind(payable).bind(cash).bind(cc).execute(&pool).await.unwrap();
    sqlx::query("UPDATE payments.payment SET journal_id=$1 WHERE company_id=$2 AND id=$3")
        .bind(journal).bind(company).bind(payment).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO payments.payment_allocation (payment_id,target_type,target_id,amount_minor) VALUES ($1,'INVOICE',$2,500)")
        .bind(payment).bind(invoice).execute(&pool).await.unwrap();
    Some(Fixture { pool, company, user, payment, journal, invoice, cost_center: cc })
}


struct ClaimFixture { pool: PgPool, company: Uuid, user: Uuid, payment: Uuid, journal: Uuid, claim: Uuid }

async fn claim_fixture(paid_minor: i64) -> Option<ClaimFixture> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    let pool = PgPoolOptions::new().max_connections(6).connect(&url).await.expect("isolated test DB");
    let s = Uuid::now_v7().simple().to_string();
    let company: Uuid = sqlx::query_scalar("INSERT INTO core.company (code,name) VALUES ($1,$2) RETURNING id")
        .bind(format!("PAY-CLM-{s}")).bind(format!("Payment claim reversal {s}")).fetch_one(&pool).await.unwrap();
    let user: Uuid = sqlx::query_scalar("INSERT INTO core.app_user (company_id,email,password_hash,full_name) VALUES ($1,$2,'test-hash','Payment Test') RETURNING id")
        .bind(company).bind(format!("pay-claim-{s}@test.invalid")).fetch_one(&pool).await.unwrap();
    let project: Uuid = sqlx::query_scalar("INSERT INTO projects.project (company_id,code,name,currency) VALUES ($1,$2,'Payment Claim Project','AFN') RETURNING id")
        .bind(company).bind(format!("PRJ-{s}")).fetch_one(&pool).await.unwrap();
    let cost_center: Uuid = sqlx::query_scalar("INSERT INTO projects.cost_center (company_id,code,name) VALUES ($1,$2,'Payment Claim Cost Center') RETURNING id")
        .bind(company).bind(format!("CC-CLM-{s}")).fetch_one(&pool).await.unwrap();
    let partner: Uuid = sqlx::query_scalar("INSERT INTO core.business_partner (company_id,party_type,display_name) VALUES ($1,'UNCLASSIFIED','Payment Test Contractor') RETURNING id")
        .bind(company).fetch_one(&pool).await.unwrap();
    let contractor: Uuid = sqlx::query_scalar("INSERT INTO contractors.contractor (company_id,code,name,business_partner_id) VALUES ($1,$2,'Payment Test Contractor',$3) RETURNING id")
        .bind(company).bind(format!("CTR-{s}")).bind(partner).fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO core.business_partner_role (company_id,business_partner_id,role_code) VALUES ($1,$2,'CONTRACTOR')")
        .bind(company).bind(partner).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO core.business_partner_source_link (company_id,business_partner_id,source_system,source_type,source_id,link_status) VALUES ($1,$2,'YAKLEDGER_RUST','CONTRACTOR',$3,'LINKED')")
        .bind(company).bind(partner).bind(contractor.to_string()).execute(&pool).await.unwrap();
    let contract: Uuid = sqlx::query_scalar("INSERT INTO contractors.contract (company_id,contractor_id,project_id,contract_no,title,start_date,status) VALUES ($1,$2,$3,$4,'Payment Test Contract',DATE '2026-01-01','ACTIVE') RETURNING id")
        .bind(company).bind(contractor).bind(project).bind(format!("CON-{s}")).fetch_one(&pool).await.unwrap();
    let claim: Uuid = sqlx::query_scalar("INSERT INTO contractors.claim (company_id,claim_no,contract_id,contractor_id,project_id,period_start,period_end,status,gross_minor,net_minor,paid_minor) VALUES ($1,$2,$3,$4,$5,DATE '2026-01-01',DATE '2026-01-31','POSTED',500,500,$6) RETURNING id")
        .bind(company).bind(format!("CLM-{s}")).bind(contract).bind(contractor).bind(project).bind(paid_minor).fetch_one(&pool).await.unwrap();
    let cash: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Test Cash','ASSET','CASH','DEBIT') RETURNING id")
        .bind(company).bind(format!("CASH-{s}")).fetch_one(&pool).await.unwrap();
    let payable: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Contractor Payable','LIABILITY','PAYABLE','CREDIT') RETURNING id")
        .bind(company).bind(format!("AP-{s}")).fetch_one(&pool).await.unwrap();
    let fy: Uuid = sqlx::query_scalar("INSERT INTO accounting.fiscal_year (company_id,code,start_date,end_date) VALUES ($1,$2,DATE '2026-01-01',DATE '2026-12-31') RETURNING id")
        .bind(company).bind(format!("FY-{s}")).fetch_one(&pool).await.unwrap();
    let period: Uuid = sqlx::query_scalar("INSERT INTO accounting.accounting_period (company_id,fiscal_year_id,period_no,start_date,end_date) VALUES ($1,$2,1,DATE '2026-01-01',DATE '2026-01-31') RETURNING id")
        .bind(company).bind(fy).fetch_one(&pool).await.unwrap();
    let payment: Uuid = sqlx::query_scalar("INSERT INTO payments.payment (company_id,payment_no,direction,party_type,party_id,payment_date,cash_account_id,total_minor,unallocated_minor,currency,method,status,created_by,posted_at) VALUES ($1,$2,'PAY','CONTRACTOR',$3,DATE '2026-01-16',$4,500,0,'AFN','CASH','POSTED',$5,now()) RETURNING id")
        .bind(company).bind(format!("PAY-{s}")).bind(contractor).bind(cash).bind(user).fetch_one(&pool).await.unwrap();
    let journal: Uuid = sqlx::query_scalar("INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'PAYMENT',DATE '2026-01-16',$3,'POSTED','PAYMENT',$4,'Test claim payment','AFN',500,500,now(),$5) RETURNING id")
        .bind(company).bind(format!("JE-{s}")).bind(period).bind(payment).bind(user).fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,$2,1,$3,500,0,$5,'Contractor payable settlement','AFN'),($1,$2,2,$4,0,500,$5,'Cash payment','AFN')")
        .bind(company).bind(journal).bind(payable).bind(cash).bind(cost_center).execute(&pool).await.unwrap();
    sqlx::query("UPDATE payments.payment SET journal_id=$1 WHERE company_id=$2 AND id=$3")
        .bind(journal).bind(company).bind(payment).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO payments.payment_allocation (payment_id,target_type,target_id,amount_minor) VALUES ($1,'CLAIM',$2,500)")
        .bind(payment).bind(claim).execute(&pool).await.unwrap();
    Some(ClaimFixture { pool, company, user, payment, journal, claim })
}

fn actor(user: Uuid, company: Uuid) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id: user, company_id: company, email: "payment-test@test.invalid".into(),
        session_id: Uuid::now_v7(), is_super_admin: false,
        permissions: PermissionSet(["payments:reverse".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}
fn state(pool: PgPool) -> State<AppState> { State(AppState { pool, config: Config::default() }) }
fn payload() -> Json<ReverseJournal> {
    Json(ReverseJournal { reversal_date: Some(NaiveDate::from_ymd_opt(2026,1,20).unwrap()), reason: Some("payment reversal integration test".into()) })
}

#[tokio::test]
async fn concurrent_reversal_is_exactly_once_and_releases_invoice_balance() {
    let Some(f) = fixture(500).await else { return };
    let (a,b) = tokio::join!(
        payments::reverse_payment(state(f.pool.clone()),actor(f.user,f.company),Path(f.payment),payload()),
        payments::reverse_payment(state(f.pool.clone()),actor(f.user,f.company),Path(f.payment),payload())
    );
    assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()),1,"one reversal succeeds: {a:?}; {b:?}");
    assert_eq!(usize::from(matches!(a,Err(AppError::Conflict(_)))) + usize::from(matches!(b,Err(AppError::Conflict(_)))),1,"second reversal conflicts");
    let (status,version):(String,i32)=sqlx::query_as("SELECT status,version FROM payments.payment WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    assert_eq!((status.as_str(),version),("REVERSED",2));
    let paid:i64=sqlx::query_scalar("SELECT paid_minor FROM procurement.supplier_invoice WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.invoice).fetch_one(&f.pool).await.unwrap();
    assert_eq!(paid,0);
    let (journal_status,reversals):(String,i64)=sqlx::query_as("SELECT status,(SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.reversal_of_id=je.id) FROM accounting.journal_entry je WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_status,"REVERSED"); assert_eq!(reversals,1);
    f.pool.close().await;
}

#[tokio::test]
async fn generic_journal_reversal_cannot_bypass_payment_source_workflow() {
    let Some(f) = fixture(500).await else { return };
    let journal_actor = CurrentUser(AuthUser {
        user_id: f.user, company_id: f.company, email: "journal-test@test.invalid".into(),
        session_id: Uuid::now_v7(), is_super_admin: false,
        permissions: PermissionSet(["accounting:reverse".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let result = journals::reverse_journal(
        state(f.pool.clone()), journal_actor, Path(f.journal), payload(),
    ).await;
    assert!(
        matches!(result, Err(AppError::Conflict(_))),
        "generic journal reversal must reject a payment-owned journal: {result:?}"
    );
    let (payment_status, journal_status, paid): (String, String, i64) = sqlx::query_as(
        "SELECT p.status, je.status, i.paid_minor FROM payments.payment p JOIN accounting.journal_entry je ON je.company_id=p.company_id AND je.id=p.journal_id JOIN procurement.supplier_invoice i ON i.company_id=p.company_id AND i.id=$3 WHERE p.company_id=$1 AND p.id=$2"
    )
        .bind(f.company).bind(f.payment).bind(f.invoice)
        .fetch_one(&f.pool).await.unwrap();
    assert_eq!(payment_status, "POSTED");
    assert_eq!(journal_status, "POSTED");
    assert_eq!(paid, 500);
    f.pool.close().await;
}

#[tokio::test]
async fn payment_reversal_rejects_a_journal_with_mismatched_source_identity() {
    let Some(f) = fixture(500).await else { return };
    sqlx::query(
        "UPDATE accounting.journal_entry SET source_id=$1 WHERE company_id=$2 AND id=$3"
    )
        .bind(Uuid::now_v7()).bind(f.company).bind(f.journal)
        .execute(&f.pool).await.unwrap();

    let result = payments::reverse_payment(
        state(f.pool.clone()), actor(f.user, f.company), Path(f.payment), payload(),
    ).await;
    assert!(
        matches!(result, Err(AppError::Conflict(_))),
        "a payment must not reverse a journal owned by another source: {result:?}"
    );

    let (payment_status, journal_status, reversal_count): (String, String, i64) =
        sqlx::query_as(
            "SELECT p.status, je.status, (SELECT count(*)::bigint FROM accounting.journal_entry r WHERE r.company_id=p.company_id AND r.reversal_of_id=je.id) FROM payments.payment p JOIN accounting.journal_entry je ON je.company_id=p.company_id AND je.id=$3 WHERE p.company_id=$1 AND p.id=$2"
        )
            .bind(f.company).bind(f.payment).bind(f.journal)
            .fetch_one(&f.pool).await.unwrap();
    assert_eq!(payment_status, "POSTED");
    assert_eq!(journal_status, "POSTED");
    assert_eq!(reversal_count, 0);
    let paid: i64 = sqlx::query_scalar(
        "SELECT paid_minor FROM procurement.supplier_invoice WHERE company_id=$1 AND id=$2"
    )
        .bind(f.company).bind(f.invoice).fetch_one(&f.pool).await.unwrap();
    assert_eq!(paid, 500);
    f.pool.close().await;
}

#[tokio::test]
async fn insufficient_invoice_paid_balance_rolls_back_payment_and_journal_reversal() {
    let Some(f) = fixture(0).await else { return };
    let result = payments::reverse_payment(state(f.pool.clone()),actor(f.user,f.company),Path(f.payment),payload()).await;
    assert!(matches!(result,Err(AppError::Conflict(_))),"must reject inconsistent invoice balance: {result:?}");
    let (status,version):(String,i32)=sqlx::query_as("SELECT status,version FROM payments.payment WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    assert_eq!((status.as_str(),version),("POSTED",1));
    let (journal_status,reversals):(String,i64)=sqlx::query_as("SELECT status,(SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.reversal_of_id=je.id) FROM accounting.journal_entry je WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_status,"POSTED"); assert_eq!(reversals,0);
    let paid:i64=sqlx::query_scalar("SELECT paid_minor FROM procurement.supplier_invoice WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.invoice).fetch_one(&f.pool).await.unwrap();
    assert_eq!(paid,0);
    f.pool.close().await;
}

#[tokio::test]
async fn claim_reversal_releases_exact_allocation_amount() {
    let Some(f) = claim_fixture(500).await else { return };
    let result = payments::reverse_payment(state(f.pool.clone()),actor(f.user,f.company),Path(f.payment),payload()).await;
    assert!(result.is_ok(),"claim payment reversal should succeed: {result:?}");
    let paid:i64=sqlx::query_scalar("SELECT paid_minor FROM contractors.claim WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.claim).fetch_one(&f.pool).await.unwrap();
    assert_eq!(paid,0);
    let status:String=sqlx::query_scalar("SELECT status FROM payments.payment WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    assert_eq!(status,"REVERSED");
    let journal_status:String=sqlx::query_scalar("SELECT status FROM accounting.journal_entry WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_status,"REVERSED");
    f.pool.close().await;
}

#[tokio::test]
async fn insufficient_claim_paid_balance_rolls_back_payment_and_journal_reversal() {
    let Some(f) = claim_fixture(0).await else { return };
    let result = payments::reverse_payment(state(f.pool.clone()),actor(f.user,f.company),Path(f.payment),payload()).await;
    assert!(matches!(result,Err(AppError::Conflict(_))),"must reject inconsistent claim balance: {result:?}");
    let (status,version):(String,i32)=sqlx::query_as("SELECT status,version FROM payments.payment WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    assert_eq!((status.as_str(),version),("POSTED",1));
    let journal_status:String=sqlx::query_scalar("SELECT status FROM accounting.journal_entry WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_status,"POSTED");
    let paid:i64=sqlx::query_scalar("SELECT paid_minor FROM contractors.claim WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.claim).fetch_one(&f.pool).await.unwrap();
    assert_eq!(paid,0);
    f.pool.close().await;
}

#[tokio::test]
async fn wallet_payment_without_original_wallet_transaction_cannot_be_reversed() {
    let Some(f) = fixture(500).await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let wallet_account: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Test Wallet','ASSET','CASH','DEBIT') RETURNING id")
        .bind(f.company).bind(format!("WALLET-ACCT-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let wallet: Uuid = sqlx::query_scalar("INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Test Wallet','CUSTODIAL','OTHER','Test Holder',$3,'AFN') RETURNING id")
        .bind(f.company).bind(format!("WALLET-{suffix}")).bind(wallet_account).fetch_one(&f.pool).await.unwrap();
    sqlx::query("UPDATE payments.payment SET wallet_id=$1 WHERE company_id=$2 AND id=$3")
        .bind(wallet).bind(f.company).bind(f.payment).execute(&f.pool).await.unwrap();

    let result = payments::reverse_payment(state(f.pool.clone()),actor(f.user,f.company),Path(f.payment),payload()).await;
    assert!(matches!(result,Err(AppError::Conflict(_))),"missing wallet source must block reversal: {result:?}");
    let (status,version):(String,i32)=sqlx::query_as("SELECT status,version FROM payments.payment WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    assert_eq!((status.as_str(),version),("POSTED",1));
    let journal_status:String=sqlx::query_scalar("SELECT status FROM accounting.journal_entry WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_status,"POSTED");
    let paid:i64=sqlx::query_scalar("SELECT paid_minor FROM procurement.supplier_invoice WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(f.invoice).fetch_one(&f.pool).await.unwrap();
    assert_eq!(paid,500);
    f.pool.close().await;
}

#[tokio::test]
async fn wallet_payment_reversal_rejects_a_mismatched_wallet_journal_link() {
    let Some(f) = fixture(500).await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let wallet_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Mismatched Wallet','ASSET','CASH','DEBIT') RETURNING id"
    )
        .bind(f.company).bind(format!("WALLET-MISMATCH-ACCT-{suffix}"))
        .fetch_one(&f.pool).await.unwrap();
    let wallet: Uuid = sqlx::query_scalar(
        "INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Mismatched Wallet','CUSTODIAL','OTHER','Test Holder',$3,'AFN') RETURNING id"
    )
        .bind(f.company).bind(format!("WALLET-MISMATCH-{suffix}")).bind(wallet_account)
        .fetch_one(&f.pool).await.unwrap();
    sqlx::query("UPDATE payments.payment SET wallet_id=$1 WHERE company_id=$2 AND id=$3")
        .bind(wallet).bind(f.company).bind(f.payment).execute(&f.pool).await.unwrap();
    sqlx::query(
        "INSERT INTO wallets.wallet_transaction (company_id,wallet_id,transaction_type,amount_minor,journal_id,cost_center_id,description,source_type,source_id,created_by) VALUES ($1,$2,'PAYMENT',-500,NULL,$3,'Unlinked payment wallet row','PAYMENT',$4,$5)"
    )
        .bind(f.company).bind(wallet).bind(f.cost_center).bind(f.payment).bind(f.user)
        .execute(&f.pool).await.unwrap();

    let result = payments::reverse_payment(
        state(f.pool.clone()), actor(f.user, f.company), Path(f.payment), payload(),
    ).await;
    assert!(
        matches!(result, Err(AppError::Conflict(_))),
        "wallet subledger rows must reference the same payment journal: {result:?}"
    );
    let (payment_status, journal_status): (String, String) = sqlx::query_as(
        "SELECT p.status, je.status FROM payments.payment p JOIN accounting.journal_entry je ON je.company_id=p.company_id AND je.id=p.journal_id WHERE p.company_id=$1 AND p.id=$2"
    )
        .bind(f.company).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    assert_eq!(payment_status, "POSTED");
    assert_eq!(journal_status, "POSTED");
    f.pool.close().await;
}

#[tokio::test]
async fn wallet_reversal_links_to_the_reversal_journal_and_mirrors_amount() {
    let Some(f) = fixture(500).await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let wallet_account: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Test Wallet','ASSET','CASH','DEBIT') RETURNING id")
        .bind(f.company).bind(format!("WALLET-ACCT-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let wallet: Uuid = sqlx::query_scalar("INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Test Wallet','CUSTODIAL','OTHER','Test Holder',$3,'AFN') RETURNING id")
        .bind(f.company).bind(format!("WALLET-{suffix}")).bind(wallet_account).fetch_one(&f.pool).await.unwrap();
    sqlx::query("UPDATE payments.payment SET wallet_id=$1 WHERE company_id=$2 AND id=$3")
        .bind(wallet).bind(f.company).bind(f.payment).execute(&f.pool).await.unwrap();
    sqlx::query("INSERT INTO wallets.wallet_transaction (company_id,wallet_id,transaction_type,amount_minor,journal_id,cost_center_id,description,source_type,source_id,created_by) VALUES ($1,$2,'PAYMENT',-500,$3,$4,'Original wallet payment','PAYMENT',$5,$6)")
        .bind(f.company).bind(wallet).bind(f.journal).bind(f.cost_center).bind(f.payment).bind(f.user).execute(&f.pool).await.unwrap();

    let result = payments::reverse_payment(state(f.pool.clone()),actor(f.user,f.company),Path(f.payment),payload()).await;
    assert!(result.is_ok(),"wallet payment reversal should succeed: {result:?}");
    let (amount,reversal_journal):(i64,Uuid)=sqlx::query_as("SELECT amount_minor,journal_id FROM wallets.wallet_transaction WHERE company_id=$1 AND wallet_id=$2 AND transaction_type='REVERSAL' AND source_type='PAYMENT_REVERSAL' AND source_id=$3")
        .bind(f.company).bind(wallet).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    assert_eq!(amount,500,"custodial wallet outflow must be mirrored by an equal inflow");
    assert_ne!(reversal_journal,f.journal,"wallet reversal must reference the reversal journal, not the original journal");
    let reversal_of:Option<Uuid>=sqlx::query_scalar("SELECT reversal_of_id FROM accounting.journal_entry WHERE company_id=$1 AND id=$2")
        .bind(f.company).bind(reversal_journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(reversal_of,Some(f.journal));
    f.pool.close().await;
}


#[tokio::test]
async fn direct_wallet_reversal_links_to_the_reversal_journal() {
    let Some(f) = fixture(500).await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let wallet_account: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Direct Reversal Wallet','ASSET','CASH','DEBIT') RETURNING id")
        .bind(f.company).bind(format!("WALLET-REV-ACCT-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let wallet: Uuid = sqlx::query_scalar("INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Direct Reversal Wallet','CUSTODIAL','OTHER','Test Holder',$3,'AFN') RETURNING id")
        .bind(f.company).bind(format!("WALLET-REV-{suffix}")).bind(wallet_account).fetch_one(&f.pool).await.unwrap();
    let source_id = wallet;
    sqlx::query("UPDATE accounting.journal_entry SET source_type='WALLET_ADJUSTMENT', source_id=$1 WHERE company_id=$2 AND id=$3")
        .bind(source_id).bind(f.company).bind(f.journal).execute(&f.pool).await.unwrap();
    let transaction: Uuid = sqlx::query_scalar("INSERT INTO wallets.wallet_transaction (company_id,wallet_id,transaction_type,amount_minor,journal_id,cost_center_id,description,source_type,source_id,created_by) VALUES ($1,$2,'ADJUSTMENT',500,$3,$4,'Original wallet adjustment','WALLET_ADJUSTMENT',$5,$6) RETURNING id")
        .bind(f.company).bind(wallet).bind(f.journal).bind(f.cost_center).bind(source_id).bind(f.user).fetch_one(&f.pool).await.unwrap();

    let wallet_actor = CurrentUser(AuthUser {
        user_id: f.user, company_id: f.company, email: "wallet-test@test.invalid".into(),
        session_id: Uuid::now_v7(), is_super_admin: false,
        permissions: PermissionSet(["wallets:reverse".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let result = wallets::reverse_wallet_transaction(
        state(f.pool.clone()), wallet_actor, Path(wallet), Path(transaction), payload(),
    ).await;
    assert!(result.is_ok(), "direct wallet reversal should succeed: {result:?}");

    let (amount, reversal_journal): (i64, Uuid) = sqlx::query_as(
        "SELECT amount_minor,journal_id FROM wallets.wallet_transaction WHERE company_id=$1 AND wallet_id=$2 AND transaction_type='REVERSAL' AND source_type='WALLET_REVERSAL' AND source_id=$3"
    )
        .bind(f.company).bind(wallet).bind(source_id).fetch_one(&f.pool).await.unwrap();
    assert_eq!(amount, -500, "wallet reversal must mirror the original transaction sign");
    assert_ne!(reversal_journal, f.journal, "wallet reversal must link to the new reversal journal");
    let reversal_of: Option<Uuid> = sqlx::query_scalar(
        "SELECT reversal_of_id FROM accounting.journal_entry WHERE company_id=$1 AND id=$2"
    )
        .bind(f.company).bind(reversal_journal).fetch_one(&f.pool).await.unwrap();
    assert_eq!(reversal_of, Some(f.journal));
    f.pool.close().await;
}


#[tokio::test]
async fn source_document_wallet_transactions_cannot_be_reversed_directly() {
    let Some(f) = fixture(500).await else { return };
    for (transaction_type, source_type, source_id) in [
        ("PAYMENT", "PAYMENT", f.payment),
        ("ADVANCE", "CONTRACTOR_ADVANCE", Uuid::now_v7()),
        ("ADVANCE", "EMPLOYEE_ADVANCE", Uuid::now_v7()),
        ("EMPLOYEE_LOAN", "EMPLOYEE_LOAN", Uuid::now_v7()),
        ("EMPLOYEE_LOAN_REPAYMENT", "EMPLOYEE_LOAN_REPAYMENT", Uuid::now_v7()),
        ("PAYROLL_PAYMENT", "PAYROLL_PAYMENT", Uuid::now_v7()),
        ("TRANSFER_OUT", "WALLET_TRANSFER", Uuid::now_v7()),
    ] {
        let suffix = Uuid::now_v7().simple().to_string();
        let wallet_account: Uuid = sqlx::query_scalar(
            "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Source-Owned Wallet','ASSET','CASH','DEBIT') RETURNING id"
        )
            .bind(f.company).bind(format!("WALLET-SOURCE-ACCT-{suffix}"))
            .fetch_one(&f.pool).await.unwrap();
        let wallet: Uuid = sqlx::query_scalar(
            "INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Source-Owned Wallet','CUSTODIAL','OTHER','Test Holder',$3,'AFN') RETURNING id"
        )
            .bind(f.company).bind(format!("WALLET-SOURCE-{suffix}")).bind(wallet_account)
            .fetch_one(&f.pool).await.unwrap();

        sqlx::query(
            "UPDATE accounting.journal_entry SET source_type=$1, source_id=$2 WHERE company_id=$3 AND id=$4"
        )
            .bind(source_type).bind(source_id).bind(f.company).bind(f.journal)
            .execute(&f.pool).await.unwrap();

        let transaction: Uuid = sqlx::query_scalar(
            "INSERT INTO wallets.wallet_transaction (company_id,wallet_id,transaction_type,amount_minor,journal_id,cost_center_id,description,source_type,source_id,created_by) VALUES ($1,$2,$3,-500,$4,$5,'Source-owned wallet transaction',$6,$7,$8) RETURNING id"
        )
            .bind(f.company).bind(wallet).bind(transaction_type).bind(f.journal)
            .bind(f.cost_center).bind(source_type).bind(source_id).bind(f.user)
            .fetch_one(&f.pool).await.unwrap();

        let wallet_actor = CurrentUser(AuthUser {
            user_id: f.user, company_id: f.company, email: "wallet-source-test@test.invalid".into(),
            session_id: Uuid::now_v7(), is_super_admin: false,
            permissions: PermissionSet(["wallets:reverse".to_string()].into_iter().collect()),
            project_scope: ProjectScope { all: true, ids: Vec::new() },
        });
        let result = wallets::reverse_wallet_transaction(
            state(f.pool.clone()), wallet_actor, Path(wallet), Path(transaction), payload(),
        ).await;
        assert!(
            matches!(result, Err(AppError::Conflict(_))),
            "{transaction_type} must be reversed by its owning workflow: {result:?}"
        );

        let (journal_status, payment_status): (String, String) = sqlx::query_as(
            "SELECT je.status, p.status FROM accounting.journal_entry je CROSS JOIN payments.payment p WHERE je.company_id=$1 AND je.id=$2 AND p.company_id=$1 AND p.id=$3"
        )
            .bind(f.company).bind(f.journal).bind(f.payment)
            .fetch_one(&f.pool).await.unwrap();
        assert_eq!(journal_status, "POSTED", "{transaction_type} journal must remain posted");
        assert_eq!(payment_status, "POSTED", "{transaction_type} must not mutate payment state");
        let reversal_count: i64 = sqlx::query_scalar(
            "SELECT count(*)::bigint FROM accounting.journal_entry WHERE company_id=$1 AND reversal_of_id=$2"
        )
            .bind(f.company).bind(f.journal).fetch_one(&f.pool).await.unwrap();
        assert_eq!(reversal_count, 0, "{transaction_type} must not create a reversal journal");
    }

    f.pool.close().await;
}


async fn transfer_wallet_pair(f: &Fixture, opening_balance: Option<i64>) -> (Uuid, Uuid) {
    let suffix = Uuid::now_v7().simple().to_string();
    let from_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Transfer Source','ASSET','CASH','DEBIT') RETURNING id"
    ).bind(f.company).bind(format!("XFER-FROM-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let to_account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Transfer Destination','ASSET','CASH','DEBIT') RETURNING id"
    ).bind(f.company).bind(format!("XFER-TO-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let from_wallet: Uuid = sqlx::query_scalar(
        "INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Transfer Source','CUSTODIAL','OTHER','Test Holder',$3,'USD') RETURNING id"
    ).bind(f.company).bind(format!("XFER-FROM-W-{suffix}")).bind(from_account).fetch_one(&f.pool).await.unwrap();
    let to_wallet: Uuid = sqlx::query_scalar(
        "INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Transfer Destination','CUSTODIAL','OTHER','Test Holder',$3,'USD') RETURNING id"
    ).bind(f.company).bind(format!("XFER-TO-W-{suffix}")).bind(to_account).fetch_one(&f.pool).await.unwrap();

    if let Some(amount) = opening_balance {
        let offset_account: Uuid = sqlx::query_scalar(
            "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Transfer Opening Offset','LIABILITY','PAYABLE','CREDIT') RETURNING id"
        ).bind(f.company).bind(format!("XFER-OFFSET-{suffix}")).fetch_one(&f.pool).await.unwrap();
        let source_id = Uuid::now_v7();
        let journal: Uuid = sqlx::query_scalar(
            "INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'TRANSFER',DATE '2026-01-16',(SELECT period_id FROM accounting.journal_entry WHERE id=$3),'POSTED','WALLET_OPENING',$4,'Wallet opening balance','USD',$5,$5,now(),$6) RETURNING id"
        ).bind(f.company).bind(format!("XFER-OPEN-{suffix}")).bind(f.journal).bind(source_id).bind(amount).bind(f.user).fetch_one(&f.pool).await.unwrap();
        sqlx::query(
            "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,$2,1,$3,$5,0,$6,'Wallet opening balance','USD'),($1,$2,2,$4,0,$5,$6,'Wallet opening offset','USD')"
        ).bind(f.company).bind(journal).bind(from_account).bind(offset_account).bind(amount).bind(f.cost_center).execute(&f.pool).await.unwrap();
    }
    (from_wallet, to_wallet)
}

fn transfer_actor(user: Uuid, company: Uuid) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id: user, company_id: company, email: "wallet-transfer@test.invalid".into(),
        session_id: Uuid::now_v7(), is_super_admin: false,
        permissions: PermissionSet(["wallets:transfer".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

#[tokio::test]
async fn wallet_transfer_replay_uses_shared_source_identity_and_preserves_currency_date() {
    let Some(f) = fixture(500).await else { return };
    let (from_wallet, to_wallet) = transfer_wallet_pair(&f, Some(1_000)).await;
    let key = format!("transfer-replay-{}", Uuid::now_v7());
    let request = || Json(wallets::TransferWallet {
        from_wallet_id: from_wallet,
        to_wallet_id: to_wallet,
        date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
        amount_minor: 600,
        description: Some("USD wallet transfer test".into()),
        cost_center_id: Some(f.cost_center),
        idempotency_key: Some(key.clone()),
    });

    let first = wallets::transfer_wallet(state(f.pool.clone()), transfer_actor(f.user, f.company), request()).await;
    assert!(first.is_ok(), "first wallet transfer should succeed: {first:?}");
    assert_eq!(first.unwrap().0, axum::http::StatusCode::CREATED);

    let (source_id, journal_id, source_amount, destination_amount): (Uuid, Uuid, i64, i64) =
        sqlx::query_as(
            "SELECT out_leg.source_id, out_leg.journal_id, out_leg.amount_minor, in_leg.amount_minor FROM wallets.wallet_transaction out_leg JOIN wallets.wallet_transaction in_leg ON in_leg.company_id=out_leg.company_id AND in_leg.source_id=out_leg.source_id AND in_leg.idempotency_key=$3 WHERE out_leg.company_id=$1 AND out_leg.idempotency_key=$2"
        ).bind(f.company).bind(format!("{key}:out")).bind(format!("{key}:in")).fetch_one(&f.pool).await.unwrap();
    assert_eq!(source_amount, -600);
    assert_eq!(destination_amount, 600);
    let source_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM wallets.wallet_transaction WHERE company_id=$1 AND source_id=$2 AND source_type='WALLET_TRANSFER'"
    ).bind(f.company).bind(source_id).fetch_one(&f.pool).await.unwrap();
    assert_eq!(source_count, 2, "both ledger legs must share one transfer source identity");
    let (posting_date, currency): (NaiveDate, String) = sqlx::query_as(
        "SELECT posting_date,currency FROM accounting.journal_entry WHERE company_id=$1 AND id=$2"
    ).bind(f.company).bind(journal_id).fetch_one(&f.pool).await.unwrap();
    assert_eq!(posting_date, NaiveDate::from_ymd_opt(2026, 1, 22).unwrap());
    assert_eq!(currency, "USD");

    let replay = wallets::transfer_wallet(state(f.pool.clone()), transfer_actor(f.user, f.company), request()).await;
    assert!(replay.is_ok(), "same transfer retry should return the original result: {replay:?}");
    assert_eq!(replay.unwrap().0, axum::http::StatusCode::OK);
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM wallets.wallet_transaction WHERE company_id=$1 AND idempotency_key IN ($2,$3)"
    ).bind(f.company).bind(format!("{key}:out")).bind(format!("{key}:in")).fetch_one(&f.pool).await.unwrap();
    assert_eq!(total, 2, "idempotent retry must not create additional wallet legs");
    let journal_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM accounting.journal_entry WHERE company_id=$1 AND source_type='WALLET_TRANSFER' AND source_id=$2"
    ).bind(f.company).bind(source_id).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_count, 1);

    let conflicting = wallets::transfer_wallet(
        state(f.pool.clone()), transfer_actor(f.user, f.company),
        Json(wallets::TransferWallet {
            from_wallet_id: from_wallet, to_wallet_id: to_wallet,
            date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
            amount_minor: 700, description: None, cost_center_id: Some(f.cost_center),
            idempotency_key: Some(key.clone()),
        })
    ).await;
    assert!(matches!(conflicting, Err(AppError::Conflict(_))), "reusing a key with a different amount must conflict: {conflicting:?}");

    let changed_date = wallets::transfer_wallet(
        state(f.pool.clone()), transfer_actor(f.user, f.company),
        Json(wallets::TransferWallet {
            from_wallet_id: from_wallet, to_wallet_id: to_wallet,
            date: Some(NaiveDate::from_ymd_opt(2026, 1, 23).unwrap()),
            amount_minor: 600, description: Some("USD wallet transfer test".into()),
            cost_center_id: Some(f.cost_center), idempotency_key: Some(key.clone()),
        })
    ).await;
    assert!(matches!(changed_date, Err(AppError::Conflict(_))),
        "reusing a key with a changed posting date must conflict: {changed_date:?}");

    let changed_description = wallets::transfer_wallet(
        state(f.pool.clone()), transfer_actor(f.user, f.company),
        Json(wallets::TransferWallet {
            from_wallet_id: from_wallet, to_wallet_id: to_wallet,
            date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
            amount_minor: 600, description: Some("different description".into()),
            cost_center_id: Some(f.cost_center), idempotency_key: Some(key.clone()),
        })
    ).await;
    assert!(matches!(changed_description, Err(AppError::Conflict(_))),
        "reusing a key with a changed description must conflict: {changed_description:?}");

    // A replay is valid only when both mirrored legs retain their semantic
    // transaction types and the shared posted journal identity.
    sqlx::query(
        "UPDATE wallets.wallet_transaction SET transaction_type='ADJUSTMENT' \
         WHERE company_id=$1 AND idempotency_key=$2"
    )
    .bind(f.company)
    .bind(format!("{key}:out"))
    .execute(&f.pool)
    .await
    .unwrap();
    let malformed_type = wallets::transfer_wallet(
        state(f.pool.clone()), transfer_actor(f.user, f.company), request()
    ).await;
    assert!(matches!(malformed_type, Err(AppError::Conflict(_))),
        "replay with a corrupted transfer leg type must conflict: {malformed_type:?}");

    sqlx::query(
        "UPDATE wallets.wallet_transaction SET transaction_type='TRANSFER_OUT', journal_id=NULL \
         WHERE company_id=$1 AND idempotency_key=$2"
    )
    .bind(f.company)
    .bind(format!("{key}:out"))
    .execute(&f.pool)
    .await
    .unwrap();
    let missing_journal = wallets::transfer_wallet(
        state(f.pool.clone()), transfer_actor(f.user, f.company), request()
    ).await;
    assert!(matches!(missing_journal, Err(AppError::Conflict(_))),
        "replay with a missing shared journal must conflict: {missing_journal:?}");

    f.pool.close().await;
}

#[tokio::test]
async fn wallet_transfer_rejects_insufficient_balance_without_posting() {
    let Some(f) = fixture(500).await else { return };
    let (from_wallet, to_wallet) = transfer_wallet_pair(&f, None).await;
    let key = format!("transfer-insufficient-{}", Uuid::now_v7());
    let result = wallets::transfer_wallet(
        state(f.pool.clone()), transfer_actor(f.user, f.company),
        Json(wallets::TransferWallet {
            from_wallet_id: from_wallet, to_wallet_id: to_wallet,
            date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
            amount_minor: 100, description: None, cost_center_id: Some(f.cost_center),
            idempotency_key: Some(key.clone()),
        })
    ).await;
    assert!(matches!(result, Err(AppError::Conflict(_))), "empty source wallet must reject transfer: {result:?}");
    let transfers: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM wallets.wallet_transaction WHERE company_id=$1 AND idempotency_key IN ($2,$3)"
    ).bind(f.company).bind(format!("{key}:out")).bind(format!("{key}:in")).fetch_one(&f.pool).await.unwrap();
    assert_eq!(transfers, 0);
    let journals: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM accounting.journal_entry WHERE company_id=$1 AND source_type='WALLET_TRANSFER'"
    ).bind(f.company).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journals, 0, "failed transfer must not leave a journal");
    f.pool.close().await;
}



fn wallet_mutation_actor(user: Uuid, company: Uuid) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id: user, company_id: company, email: "wallet-mutation@test.invalid".into(),
        session_id: Uuid::now_v7(), is_super_admin: false,
        permissions: PermissionSet(["wallets:adjust".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

#[tokio::test]
async fn wallet_adjustment_replay_is_exactly_once_and_requires_its_posted_journal() {
    let Some(f) = fixture(500).await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let account: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Mutation Wallet','ASSET','CASH','DEBIT') RETURNING id"
    ).bind(f.company).bind(format!("WALLET-MUT-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let wallet: Uuid = sqlx::query_scalar(
        "INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Mutation Wallet','CUSTODIAL','OTHER','Test Holder',$3,'AFN') RETURNING id"
    ).bind(f.company).bind(format!("WLT-MUT-{suffix}")).bind(account).fetch_one(&f.pool).await.unwrap();
    sqlx::query(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,'5002','Wallet Adjustment Expense','EXPENSE','GENERAL','DEBIT')"
    ).bind(f.company).execute(&f.pool).await.unwrap();

    let key = format!("wallet-adjustment-{}", Uuid::now_v7());
    let request = || Json(wallets::AdjustWallet {
        wallet_id: Some(wallet), date: Some(NaiveDate::from_ymd_opt(2026,1,22).unwrap()),
        amount_minor: 300, description: Some("Adjustment replay test".into()),
        cost_center_id: Some(f.cost_center), idempotency_key: Some(key.clone()),
    });
    let (a,b) = tokio::join!(
        wallets::adjust_wallet(state(f.pool.clone()),wallet_mutation_actor(f.user,f.company),Path(wallet),request()),
        wallets::adjust_wallet(state(f.pool.clone()),wallet_mutation_actor(f.user,f.company),Path(wallet),request())
    );
    assert!(a.is_ok() && b.is_ok(), "concurrent identical calls should succeed: {a:?}; {b:?}");
    let statuses = [a.unwrap().0,b.unwrap().0];
    assert!(statuses.contains(&axum::http::StatusCode::CREATED) && statuses.contains(&axum::http::StatusCode::OK),
        "one request creates and the other replays: {statuses:?}");

    let count:i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM wallets.wallet_transaction WHERE company_id=$1 AND wallet_id=$2 AND idempotency_key=$3"
    ).bind(f.company).bind(wallet).bind(&key).fetch_one(&f.pool).await.unwrap();
    let journal:Uuid = sqlx::query_scalar(
        "SELECT journal_id FROM wallets.wallet_transaction WHERE company_id=$1 AND wallet_id=$2 AND idempotency_key=$3"
    ).bind(f.company).bind(wallet).bind(&key).fetch_one(&f.pool).await.unwrap();
    assert_eq!(count,1,"only one ledger row may be created");
    let journal_count:i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM accounting.journal_entry WHERE company_id=$1 AND id=$2 AND source_type='WALLET_ADJUSTMENT' AND source_id=$3 AND status='POSTED'"
    ).bind(f.company).bind(journal).bind(wallet).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_count,1);

    let changed = Json(wallets::AdjustWallet {
        wallet_id: Some(wallet), date: Some(NaiveDate::from_ymd_opt(2026,1,22).unwrap()),
        amount_minor: 300, description: Some("Changed description".into()),
        cost_center_id: Some(f.cost_center), idempotency_key: Some(key.clone()),
    });
    let conflict = wallets::adjust_wallet(state(f.pool.clone()),wallet_mutation_actor(f.user,f.company),Path(wallet),changed).await;
    assert!(matches!(conflict,Err(AppError::Conflict(_))),"changed request must conflict: {conflict:?}");

    sqlx::query("UPDATE wallets.wallet_transaction SET journal_id=NULL WHERE company_id=$1 AND idempotency_key=$2")
        .bind(f.company).bind(&key).execute(&f.pool).await.unwrap();
    let missing = wallets::adjust_wallet(state(f.pool.clone()),wallet_mutation_actor(f.user,f.company),Path(wallet),request()).await;
    assert!(matches!(missing,Err(AppError::Conflict(_))),"missing journal must fail closed: {missing:?}");
    f.pool.close().await;
}


fn wallet_permission_actor(user: Uuid, company: Uuid, permission: &str) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id: user, company_id: company, email: "wallet-operation@test.invalid".into(),
        session_id: Uuid::now_v7(), is_super_admin: false,
        permissions: PermissionSet([permission.to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

#[tokio::test]
async fn wallet_funding_concurrent_replay_posts_once() {
    let Some(f) = fixture(500).await else { return };
    let suffix=Uuid::now_v7().simple().to_string();
    let account:Uuid=sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Funding Wallet','ASSET','CASH','DEBIT') RETURNING id")
        .bind(f.company).bind(format!("FUND-WLT-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let wallet:Uuid=sqlx::query_scalar("INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Funding Wallet','CUSTODIAL','OTHER','Funding Test',$3,'AFN') RETURNING id")
        .bind(f.company).bind(format!("FUND-W-{suffix}")).bind(account).fetch_one(&f.pool).await.unwrap();
    let cash_code:String=sqlx::query_scalar("SELECT a.code FROM payments.payment p JOIN accounting.account a ON a.id=p.cash_account_id WHERE p.company_id=$1 AND p.id=$2")
        .bind(f.company).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    let key=format!("funding-replay-{suffix}");
    let request=||Json(wallets::FundWallet {
        wallet_id:Some(wallet),date:Some(NaiveDate::from_ymd_opt(2026,1,22).unwrap()),
        cash_account_code:Some(cash_code.clone()),amount_minor:250,
        description:Some("Funding exactly once".into()),cost_center_id:Some(f.cost_center),
        idempotency_key:Some(key.clone()),
    });
    let (a,b)=tokio::join!(
        wallets::fund_wallet(state(f.pool.clone()),wallet_permission_actor(f.user,f.company,"wallets:fund"),Path(wallet),request()),
        wallets::fund_wallet(state(f.pool.clone()),wallet_permission_actor(f.user,f.company,"wallets:fund"),Path(wallet),request())
    );
    assert!(a.is_ok()&&b.is_ok(),"concurrent funding retries should both resolve: {a:?}; {b:?}");
    let statuses=[a.unwrap().0,b.unwrap().0];
    assert!(statuses.contains(&axum::http::StatusCode::CREATED)&&statuses.contains(&axum::http::StatusCode::OK));
    let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM wallets.wallet_transaction WHERE company_id=$1 AND wallet_id=$2 AND idempotency_key=$3")
        .bind(f.company).bind(wallet).bind(&key).fetch_one(&f.pool).await.unwrap();
    assert_eq!(count,1);
    let journal_count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM accounting.journal_entry WHERE company_id=$1 AND source_type='WALLET_FUNDING' AND source_id=$2 AND status='POSTED'")
        .bind(f.company).bind(wallet).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_count,1);
    f.pool.close().await;
}

#[tokio::test]
async fn wallet_reimbursement_replay_survives_outstanding_balance_change() {
    let Some(f)=fixture(500).await else{return};
    let suffix=Uuid::now_v7().simple().to_string();
    let wallet_account:Uuid=sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Personal Wallet','LIABILITY','PAYABLE','CREDIT') RETURNING id")
        .bind(f.company).bind(format!("REIM-WLT-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let wallet:Uuid=sqlx::query_scalar("INSERT INTO wallets.wallet (company_id,code,name,wallet_type,holder_type,holder_name,account_id,currency) VALUES ($1,$2,'Personal Wallet','PERSONAL','OTHER','Reimbursement Test',$3,'AFN') RETURNING id")
        .bind(f.company).bind(format!("REIM-W-{suffix}")).bind(wallet_account).fetch_one(&f.pool).await.unwrap();
    let offset:Uuid=sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Opening Offset','ASSET','CASH','DEBIT') RETURNING id")
        .bind(f.company).bind(format!("REIM-OFF-{suffix}")).fetch_one(&f.pool).await.unwrap();
    let source=Uuid::now_v7();
    let opening:Uuid=sqlx::query_scalar("INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'TRANSFER',DATE '2026-01-16',(SELECT period_id FROM accounting.journal_entry WHERE id=$3),'POSTED','WALLET_OPENING',$4,'Personal wallet opening','AFN',800,800,now(),$5) RETURNING id")
        .bind(f.company).bind(format!("REIM-OPEN-{suffix}")).bind(f.journal).bind(source).bind(f.user).fetch_one(&f.pool).await.unwrap();
    sqlx::query("INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,$2,1,$3,800,0,$5,'Opening offset','AFN'),($1,$2,2,$4,0,800,$5,'Personal wallet opening','AFN')")
        .bind(f.company).bind(opening).bind(offset).bind(wallet_account).bind(f.cost_center).execute(&f.pool).await.unwrap();
    let cash_code:String=sqlx::query_scalar("SELECT a.code FROM payments.payment p JOIN accounting.account a ON a.id=p.cash_account_id WHERE p.company_id=$1 AND p.id=$2")
        .bind(f.company).bind(f.payment).fetch_one(&f.pool).await.unwrap();
    let key=format!("reimburse-replay-{suffix}");
    let request=||Json(wallets::ReimburseWallet {
        wallet_id:Some(wallet),date:Some(NaiveDate::from_ymd_opt(2026,1,22).unwrap()),
        cash_account_code:Some(cash_code.clone()),amount_minor:300,
        description:Some("Reimbursement exactly once".into()),cost_center_id:Some(f.cost_center),
        idempotency_key:Some(key.clone()),
    });
    let (a,b)=tokio::join!(
        wallets::reimburse_wallet(state(f.pool.clone()),wallet_permission_actor(f.user,f.company,"wallets:reimburse"),Path(wallet),request()),
        wallets::reimburse_wallet(state(f.pool.clone()),wallet_permission_actor(f.user,f.company,"wallets:reimburse"),Path(wallet),request())
    );
    assert!(a.is_ok()&&b.is_ok(),"concurrent reimbursement retries should both resolve: {a:?}; {b:?}");
    let statuses=[a.unwrap().0,b.unwrap().0];
    assert!(statuses.contains(&axum::http::StatusCode::CREATED)&&statuses.contains(&axum::http::StatusCode::OK));
    let count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM wallets.wallet_transaction WHERE company_id=$1 AND wallet_id=$2 AND idempotency_key=$3")
        .bind(f.company).bind(wallet).bind(&key).fetch_one(&f.pool).await.unwrap();
    assert_eq!(count,1);
    let (amount,journal):(i64,Uuid)=sqlx::query_as("SELECT amount_minor,journal_id FROM wallets.wallet_transaction WHERE company_id=$1 AND wallet_id=$2 AND idempotency_key=$3")
        .bind(f.company).bind(wallet).bind(&key).fetch_one(&f.pool).await.unwrap();
    assert_eq!(amount,-300);
    let journal_count:i64=sqlx::query_scalar("SELECT COUNT(*) FROM accounting.journal_entry WHERE company_id=$1 AND id=$2 AND source_type='WALLET_REIMBURSEMENT' AND source_id=$3 AND status='POSTED'")
        .bind(f.company).bind(journal).bind(wallet).fetch_one(&f.pool).await.unwrap();
    assert_eq!(journal_count,1);
    let balance:i64=sqlx::query_scalar("SELECT COALESCE(SUM(jl.credit_minor-jl.debit_minor),0)::bigint FROM accounting.journal_line jl JOIN accounting.journal_entry je ON je.id=jl.journal_id WHERE jl.account_id=$1 AND je.status IN ('POSTED','REVERSED')")
        .bind(wallet_account).fetch_one(&f.pool).await.unwrap();
    assert_eq!(balance,500,"replay must not reimburse the liability a second time");
    f.pool.close().await;
}
