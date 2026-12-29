//! PostgreSQL route-level tests for supplier-invoice source reversal.
use axum::{extract::{Path, State}, Json};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::{journals::ReverseJournal, procurement},
};
use yl_core::{
    account_role::AccountRole,
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

struct Fixture {
    pool: PgPool,
    company_id: Uuid,
    user_id: Uuid,
    invoice_id: Uuid,
    journal_id: Uuid,
}

async fn fixture(journal_amount_minor: i64) -> Option<Fixture> {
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
    let pool = PgPoolOptions::new()
        .max_connections(6)
        .connect(&url)
        .await
        .expect("isolated PostgreSQL test database");
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code,name) VALUES ($1,$2) RETURNING id",
    )
    .bind(format!("SUP-INV-REV-{suffix}"))
    .bind(format!("Supplier invoice reversal {suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert company");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id,email,password_hash,full_name) VALUES ($1,$2,'test-hash','Supplier Invoice Reversal Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("supplier-invoice-reversal-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .expect("insert user");
    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id,party_type,display_name) VALUES ($1,'UNCLASSIFIED','Reversal Test Supplier') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("insert supplier business partner");
    let supplier_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.supplier (company_id,code,name,business_partner_id) VALUES ($1,$2,'Reversal Test Supplier',$3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("SUP-{suffix}"))
    .bind(partner_id)
    .fetch_one(&pool)
    .await
    .expect("insert supplier");
    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id,code,name) VALUES ($1,$2,'Supplier invoice test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CC-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert cost center");
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id,code,name,currency,default_cost_center_id) VALUES ($1,$2,'Supplier invoice test project','AFN',$3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("PRJ-{suffix}"))
    .bind(cost_center_id)
    .fetch_one(&pool)
    .await
    .expect("insert project");
    let po_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.purchase_order (company_id,po_no,supplier_id,project_id,cost_center_id,order_date,status,subtotal_minor,total_minor,created_by) VALUES ($1,$2,$3,$4,$5,DATE '2026-01-10','APPROVED',500,500,$6) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("PO-{suffix}"))
    .bind(supplier_id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert purchase order");
    let mut chart_tx = pool.begin().await.expect("begin chart seed");
    yl_accounting::accounts::seed_chart(&mut chart_tx, company_id)
        .await
        .expect("seed chart of accounts");
    chart_tx.commit().await.expect("commit chart seed");
    let mut account_conn = pool.acquire().await.expect("acquire account resolver");
    let grir_account = yl_accounting::accounts::resolve_role(
        &mut account_conn, company_id, AccountRole::GrIrClearing,
    ).await.expect("resolve GR/IR clearing account");
    let payable_account = yl_accounting::accounts::resolve_role(
        &mut account_conn, company_id, AccountRole::AccountsPayableSupplier,
    ).await.expect("resolve supplier payable account");
    let grir_account_id = grir_account.id;
    let payable_account_id = payable_account.id;
    let fiscal_year: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id,code,start_date,end_date) VALUES ($1,$2,DATE '2026-01-01',DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("FY-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert fiscal year");
    let period_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.accounting_period (company_id,fiscal_year_id,period_no,start_date,end_date) VALUES ($1,$2,1,DATE '2026-01-01',DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(fiscal_year)
    .fetch_one(&pool)
    .await
    .expect("insert accounting period");
    let invoice_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.supplier_invoice (company_id,invoice_no,supplier_invoice_no,supplier_id,po_id,invoice_date,status,subtotal_minor,tax_minor,total_minor,paid_minor,created_by) VALUES ($1,$2,$3,$4,$5,DATE '2026-01-10','POSTED',500,0,500,0,$6) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("INV-{suffix}"))
    .bind(format!("SUP-INV-{suffix}"))
    .bind(supplier_id)
    .bind(po_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert posted supplier invoice");
    sqlx::query(
        "INSERT INTO procurement.supplier_invoice_line (company_id,invoice_id,line_no,description,quantity,unit_price,amount_minor) VALUES ($1,$2,1,'Source invoice line',1,500,$3)",
    )
    .bind(company_id)
    .bind(invoice_id)
    .bind(500_i64)
    .execute(&pool)
    .await
    .expect("insert supplier invoice line");

    let journal_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor) VALUES ($1,$2,'EXPENSE',DATE '2026-01-10',$3,'DRAFT','SUPPLIER_INVOICE',$4,'Supplier invoice source','AFN',$5,$5) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("JE-{suffix}"))
    .bind(period_id)
    .bind(invoice_id)
    .bind(journal_amount_minor)
    .fetch_one(&pool)
    .await
    .expect("insert source journal");
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,project_id,cost_center_id,description,currency) VALUES ($1,$2,1,$3,$5,0,$6,$7,'GR/IR clearing','AFN'),($1,$2,2,$4,0,$5,$6,$7,'Supplier payable','AFN')",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(grir_account_id)
    .bind(payable_account_id)
    .bind(journal_amount_minor)
    .bind(project_id)
    .bind(cost_center_id)
    .execute(&pool)
    .await
    .expect("insert balanced source journal lines");
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED',posted_at=now(),posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("post source journal");
    sqlx::query(
        "UPDATE procurement.supplier_invoice SET journal_id=$3,posted_at=now(),version=version+1 WHERE company_id=$1 AND id=$2",
    )
    .bind(company_id)
    .bind(invoice_id)
    .bind(journal_id)
    .execute(&pool)
    .await
    .expect("link invoice to source journal");

    Some(Fixture { pool, company_id, user_id, invoice_id, journal_id })
}

fn state(pool: PgPool) -> State<AppState> {
    State(AppState { pool, config: Config::default() })
}

fn actor(user_id: Uuid, company_id: Uuid) -> CurrentUser {
    CurrentUser(AuthUser {
        user_id,
        company_id,
        email: "supplier-invoice-reversal@test.invalid".into(),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(["procurement:invoices:reverse".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    })
}

fn payload() -> Json<ReverseJournal> {
    Json(ReverseJournal {
        reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
        reason: Some("supplier invoice reversal integration test".into()),
    })
}

#[tokio::test]
async fn unpaid_supplier_invoice_reversal_reverses_source_and_journal_atomically() {
    let Some(f) = fixture(500).await else { return };
    let result = procurement::reverse_supplier_invoice(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.invoice_id), payload(),
    ).await;
    assert!(result.is_ok(), "eligible unpaid supplier invoice should reverse: {result:?}");

    let (status, reversal_journal): (String, Option<Uuid>) = sqlx::query_as(
        "SELECT status,reversal_journal_id FROM procurement.supplier_invoice WHERE company_id=$1 AND id=$2",
    )
    .bind(f.company_id)
    .bind(f.invoice_id)
    .fetch_one(&f.pool)
    .await
    .expect("read reversed invoice");
    assert_eq!(status, "REVERSED");
    let reversal_journal = reversal_journal.expect("invoice reversal journal");

    let (original_status, reversal_count): (String, i64) = sqlx::query_as(
        "SELECT status,(SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.company_id=je.company_id AND r.reversal_of_id=je.id) FROM accounting.journal_entry je WHERE je.company_id=$1 AND je.id=$2",
    )
    .bind(f.company_id)
    .bind(f.journal_id)
    .fetch_one(&f.pool)
    .await
    .expect("read original journal status");
    assert_eq!(original_status, "REVERSED");
    assert_eq!(reversal_count, 1);

    let reversal_totals: (Option<Uuid>, i64, i64) = sqlx::query_as(
        "SELECT reversal_of_id,total_debit_minor,total_credit_minor FROM accounting.journal_entry WHERE company_id=$1 AND id=$2",
    )
    .bind(f.company_id)
    .bind(reversal_journal)
    .fetch_one(&f.pool)
    .await
    .expect("read reversal journal");
    assert_eq!(reversal_totals, (Some(f.journal_id), 500, 500));
    let audit_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM core.audit_event WHERE company_id=$1 AND entity_type='SUPPLIER_INVOICE' AND entity_id=$2 AND action='SUPPLIER_INVOICE_REVERSED'",
    )
    .bind(f.company_id)
    .bind(f.invoice_id)
    .fetch_one(&f.pool)
    .await
    .expect("read supplier invoice audit event");
    assert_eq!(audit_count, 1);

    // A second request must not create another compensating journal.
    let duplicate = procurement::reverse_supplier_invoice(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.invoice_id), payload(),
    ).await;
    assert!(matches!(duplicate, Err(AppError::Conflict(_))), "duplicate reversal must be rejected: {duplicate:?}");
    let duplicate_reversal_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id=$1 AND reversal_of_id=$2",
    ).bind(f.company_id).bind(f.journal_id).fetch_one(&f.pool).await.expect("count duplicate reversals");
    assert_eq!(duplicate_reversal_count, 1);
    f.pool.close().await;
}

#[tokio::test]
async fn supplier_invoice_reversal_rejects_balanced_but_wrong_source_journal_amount() {
    let Some(f) = fixture(600).await else { return };
    let result = procurement::reverse_supplier_invoice(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.invoice_id), payload(),
    ).await;
    match result {
        Err(AppError::Conflict(message)) => assert!(
            message.contains("source document"),
            "expected source amount reconciliation error, got: {message}"
        ),
        other => panic!("mismatched supplier invoice journal must not reverse: {other:?}"),
    }
    let (invoice_status, journal_status, reversal_count): (String, String, i64) = sqlx::query_as(
        "SELECT i.status, je.status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.company_id=je.company_id AND r.reversal_of_id=je.id) FROM procurement.supplier_invoice i JOIN accounting.journal_entry je ON je.company_id=i.company_id AND je.id=i.journal_id WHERE i.company_id=$1 AND i.id=$2",
    )
    .bind(f.company_id)
    .bind(f.invoice_id)
    .fetch_one(&f.pool)
    .await
    .expect("read unchanged invoice and journal");
    assert_eq!(invoice_status, "POSTED");
    assert_eq!(journal_status, "POSTED");
    assert_eq!(reversal_count, 0);
    f.pool.close().await;
}


#[tokio::test]
async fn supplier_invoice_reversal_rejects_paid_balance_without_matching_posted_allocations() {
    let Some(f) = fixture(500).await else { return };
    sqlx::query(
        "UPDATE procurement.supplier_invoice SET paid_minor=100 WHERE company_id=$1 AND id=$2",
    ).bind(f.company_id).bind(f.invoice_id).execute(&f.pool).await
        .expect("create inconsistent paid balance");
    let result = procurement::reverse_supplier_invoice(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.invoice_id), payload(),
    ).await;
    match result {
        Err(AppError::Conflict(message)) => assert!(
            message.contains("paid balance does not reconcile"),
            "expected paid allocation reconciliation failure, got: {message}"
        ),
        other => panic!("inconsistent paid balance must block reversal: {other:?}"),
    }
    let status: String = sqlx::query_scalar(
        "SELECT status FROM procurement.supplier_invoice WHERE company_id=$1 AND id=$2",
    ).bind(f.company_id).bind(f.invoice_id).fetch_one(&f.pool).await
        .expect("read unchanged invoice");
    assert_eq!(status, "POSTED");
    let reversal_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id=$1 AND reversal_of_id=$2",
    ).bind(f.company_id).bind(f.journal_id).fetch_one(&f.pool).await
        .expect("count reversal journals");
    assert_eq!(reversal_count, 0);
    f.pool.close().await;
}

#[tokio::test]
async fn supplier_invoice_reversal_rejects_corrupted_source_lines_without_posting_reversal() {
    let Some(f) = fixture(500).await else { return };
    sqlx::query(
        "UPDATE procurement.supplier_invoice_line SET amount_minor=400 WHERE company_id=$1 AND invoice_id=$2",
    ).bind(f.company_id).bind(f.invoice_id).execute(&f.pool).await
        .expect("corrupt source line total");
    let result = procurement::reverse_supplier_invoice(
        state(f.pool.clone()), actor(f.user_id, f.company_id), Path(f.invoice_id), payload(),
    ).await;
    match result {
        Err(AppError::Conflict(message)) => assert!(
            message.contains("lines and tax do not reconcile"),
            "expected invoice line reconciliation failure, got: {message}"
        ),
        other => panic!("corrupted invoice lines must block reversal: {other:?}"),
    }
    let (invoice_status, journal_status): (String, String) = sqlx::query_as(
        "SELECT i.status, je.status FROM procurement.supplier_invoice i JOIN accounting.journal_entry je ON je.company_id=i.company_id AND je.id=i.journal_id WHERE i.company_id=$1 AND i.id=$2",
    ).bind(f.company_id).bind(f.invoice_id).fetch_one(&f.pool).await
        .expect("read unchanged invoice and journal");
    assert_eq!(invoice_status, "POSTED");
    assert_eq!(journal_status, "POSTED");
    let reversal_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id=$1 AND reversal_of_id=$2",
    ).bind(f.company_id).bind(f.journal_id).fetch_one(&f.pool).await
        .expect("count reversal journals");
    assert_eq!(reversal_count, 0);
    f.pool.close().await;
}
