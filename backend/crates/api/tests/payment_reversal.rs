//! PostgreSQL route-level payment reversal regression tests. CI supplies an isolated YL_TEST_DATABASE_URL.
use axum::{extract::{Path, State}, Json};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_api::{app::AppState, auth_ext::CurrentUser, routes::{journals::ReverseJournal, payments, wallets}};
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
    let journal: Uuid = sqlx::query_scalar("INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'PAYMENT',DATE '2026-01-16',$3,'POSTED','PAYMENT_TEST',$4,'Test payment','AFN',500,500,now(),$5) RETURNING id")
        .bind(company).bind(format!("JE-{s}")).bind(period).bind(payment).bind(user).fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO accounting.journal_line (journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,1,$2,500,0,$4,'Payable settlement','AFN'),($1,2,$3,0,500,$4,'Cash payment','AFN')")
        .bind(journal).bind(payable).bind(cash).bind(cc).execute(&pool).await.unwrap();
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
    let journal: Uuid = sqlx::query_scalar("INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'PAYMENT',DATE '2026-01-16',$3,'POSTED','PAYMENT_TEST',$4,'Test claim payment','AFN',500,500,now(),$5) RETURNING id")
        .bind(company).bind(format!("JE-{s}")).bind(period).bind(payment).bind(user).fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO accounting.journal_line (journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,1,$2,500,0,$4,'Contractor payable settlement','AFN'),($1,2,$3,0,500,$4,'Cash payment','AFN')")
        .bind(journal).bind(payable).bind(cash).bind(cost_center).execute(&pool).await.unwrap();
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
    let source_id = Uuid::now_v7();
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
