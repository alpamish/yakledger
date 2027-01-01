//! PostgreSQL regression coverage for expense/payment reversal ordering.
use axum::{extract::{Path, State}, Json};
use chrono::NaiveDate;
use sqlx::postgres::PgPoolOptions;
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::{expenses, journals::ReverseJournal},
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

#[tokio::test]
async fn expense_reversal_is_blocked_while_a_draft_payment_allocation_exists() {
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
        return;
    };
    let pool = PgPoolOptions::new()
        .max_connections(4)
        .connect(&url)
        .await
        .expect("isolated PostgreSQL test database");
    let suffix = Uuid::now_v7().simple().to_string();

    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code,name) VALUES ($1,$2) RETURNING id",
    )
    .bind(format!("EXP-REV-{suffix}"))
    .bind(format!("Expense reversal {suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id,email,password_hash,full_name) VALUES ($1,$2,'test-hash','Expense Reversal Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("expense-reversal-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id,code,name) VALUES ($1,$2,'Expense Reversal CC') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-CC-{suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let expense_account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Test Expense','EXPENSE','EXPENSE','DEBIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-ACCT-{suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let payable_account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Test Expense Payable','LIABILITY','PAYABLE','CREDIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-AP-{suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let cash_account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Test Cash','ASSET','CASH','DEBIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-CASH-{suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id,code,start_date,end_date) VALUES ($1,$2,DATE '2026-01-01',DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-FY-{suffix}"))
    .fetch_one(&pool)
    .await
    .unwrap();
    let period_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.accounting_period (company_id,fiscal_year_id,period_no,start_date,end_date) VALUES ($1,$2,1,DATE '2026-01-01',DATE '2026-01-31') RETURNING id",
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .fetch_one(&pool)
    .await
    .unwrap();

    let expense_id = Uuid::now_v7();
    let journal_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'EXPENSE',DATE '2026-01-16',$3,'DRAFT','EXPENSE',$4,'Test expense posting','AFN',500,500,now(),$5) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-JE-{suffix}"))
    .bind(period_id)
    .bind(expense_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,$2,1,$3,500,0,$5,'Expense debit','AFN'),($1,$2,2,$4,0,500,$5,'Expense payable','AFN')",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(expense_account_id)
    .bind(payable_account_id)
    .bind(cost_center_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO expenses.expense (id,company_id,expense_no,expense_date,expense_account_id,amount_minor,currency,cost_center_id,description,status,journal_id,created_by,posted_at) VALUES ($1,$2,$3,DATE '2026-01-16',$4,500,'AFN',$5,'Test expense','POSTED',$6,$7,now())",
    )
    .bind(expense_id)
    .bind(company_id)
    .bind(format!("EXP-{suffix}"))
    .bind(expense_account_id)
    .bind(cost_center_id)
    .bind(journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .unwrap();

    let payment_id: Uuid = sqlx::query_scalar(
        "INSERT INTO payments.payment (company_id,payment_no,direction,payment_date,cash_account_id,total_minor,unallocated_minor,currency,method,status,created_by) VALUES ($1,$2,'PAY',DATE '2026-01-17',$3,500,0,'AFN','CASH','DRAFT',$4) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-DRAFT-PAY-{suffix}"))
    .bind(cash_account_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO payments.payment_allocation (payment_id,target_type,target_id,amount_minor) VALUES ($1,'EXPENSE',$2,500)",
    )
    .bind(payment_id)
    .bind(expense_id)
    .execute(&pool)
    .await
    .unwrap();

    let actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("expense-reversal-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(["expenses:reverse".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });
    let result = expenses::reverse_expense(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        actor,
        Path(expense_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: Some("draft expense payment allocation guard test".to_string()),
        }),
    )
    .await;
    assert!(
        matches!(&result, Err(AppError::Conflict(message)) if message.contains("payment allocations")),
        "expense reversal must be blocked while a draft payment references it: {result:?}",
    );

    let (expense_status, journal_status): (String, String) = sqlx::query_as(
        "SELECT e.status, j.status FROM expenses.expense e JOIN accounting.journal_entry j ON j.company_id=e.company_id AND j.id=e.journal_id WHERE e.company_id=$1 AND e.id=$2",
    )
    .bind(company_id)
    .bind(expense_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(expense_status, "POSTED");
    assert_eq!(journal_status, "POSTED");

    sqlx::query("DELETE FROM payments.payment WHERE company_id=$1 AND id=$2")
        .bind(company_id)
        .bind(payment_id)
        .execute(&pool)
        .await
        .unwrap();

    // A journal may be internally balanced and correctly linked to an expense
    // yet still be wrong for that source document's amount.
    let mismatched_expense_id = Uuid::now_v7();
    let mismatched_journal_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'EXPENSE',DATE '2026-01-18',$3,'DRAFT','EXPENSE',$4,'Mismatched expense posting','AFN',501,501,now(),$5) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("EXP-MISMATCH-JE-{suffix}"))
    .bind(period_id)
    .bind(mismatched_expense_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,$2,1,$3,501,0,$5,'Mismatched expense debit','AFN'),($1,$2,2,$4,0,501,$5,'Mismatched expense payable','AFN')",
    )
    .bind(company_id)
    .bind(mismatched_journal_id)
    .bind(expense_account_id)
    .bind(payable_account_id)
    .bind(cost_center_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id)
    .bind(mismatched_journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO expenses.expense (id,company_id,expense_no,expense_date,expense_account_id,amount_minor,currency,cost_center_id,description,status,journal_id,created_by,posted_at) VALUES ($1,$2,$3,DATE '2026-01-18',$4,500,'AFN',$5,'Mismatched source expense','POSTED',$6,$7,now())",
    )
    .bind(mismatched_expense_id)
    .bind(company_id)
    .bind(format!("EXP-MISMATCH-{suffix}"))
    .bind(expense_account_id)
    .bind(cost_center_id)
    .bind(mismatched_journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .unwrap();

    let mismatch_actor = CurrentUser(AuthUser {
        user_id,
        company_id,
        email: format!("expense-reversal-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(["expenses:reverse".to_string()].into_iter().collect()),
        project_scope: ProjectScope {
            all: true,
            ids: Vec::new(),
        },
    });
    let mismatch_result = expenses::reverse_expense(
        State(AppState {
            pool: pool.clone(),
            config: Config::default(),
        }),
        mismatch_actor,
        Path(mismatched_expense_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
            reason: Some("reject mismatched source journal amount".to_string()),
        }),
    )
    .await;
    assert!(
        matches!(&mismatch_result, Err(AppError::Conflict(message)) if message.contains("source document")),
        "expense reversal must reject a balanced journal with the wrong source amount: {mismatch_result:?}",
    );
    let (mismatch_expense_status, mismatch_journal_status, mismatch_reversal_count): (
        String,
        String,
        i64,
    ) = sqlx::query_as(
        "SELECT e.status, j.status, (SELECT COUNT(*)::bigint FROM accounting.journal_entry r WHERE r.company_id=j.company_id AND r.reversal_of_id=j.id) FROM expenses.expense e JOIN accounting.journal_entry j ON j.company_id=e.company_id AND j.id=e.journal_id WHERE e.company_id=$1 AND e.id=$2",
    )
    .bind(company_id)
    .bind(mismatched_expense_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(mismatch_expense_status, "POSTED");
    assert_eq!(mismatch_journal_status, "POSTED");
    assert_eq!(mismatch_reversal_count, 0);

    pool.close().await;
}


#[tokio::test]
async fn posted_expense_payment_reversal_releases_allocation_and_reverses_its_journal_atomically() {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL").ok().filter(|v| !v.trim().is_empty()) else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED").map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false) {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return;
    };
    let pool = PgPoolOptions::new().max_connections(4).connect(&url).await.expect("isolated PostgreSQL test database");
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar("INSERT INTO core.company (code,name) VALUES ($1,$2) RETURNING id")
        .bind(format!("EXP-PAY-REV-{suffix}")).bind(format!("Expense payment reversal {suffix}"))
        .fetch_one(&pool).await.unwrap();
    let user_id: Uuid = sqlx::query_scalar("INSERT INTO core.app_user (company_id,email,password_hash,full_name) VALUES ($1,$2,'test-hash','Expense Payment Test') RETURNING id")
        .bind(company_id).bind(format!("expense-payment-reversal-{suffix}@test.invalid"))
        .fetch_one(&pool).await.unwrap();
    let cc: Uuid = sqlx::query_scalar("INSERT INTO projects.cost_center (company_id,code,name) VALUES ($1,$2,'Expense Payment CC') RETURNING id")
        .bind(company_id).bind(format!("EXP-PAY-CC-{suffix}")).fetch_one(&pool).await.unwrap();
    let expense_account: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Expense','EXPENSE','EXPENSE','DEBIT') RETURNING id")
        .bind(company_id).bind(format!("EXP-PAY-ACCT-{suffix}")).fetch_one(&pool).await.unwrap();
    let payable_account: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Expense Payable','LIABILITY','PAYABLE','CREDIT') RETURNING id")
        .bind(company_id).bind(format!("EXP-PAY-AP-{suffix}")).fetch_one(&pool).await.unwrap();
    let cash_account: Uuid = sqlx::query_scalar("INSERT INTO accounting.account (company_id,code,name,root_type,account_type,normal_balance) VALUES ($1,$2,'Cash','ASSET','CASH','DEBIT') RETURNING id")
        .bind(company_id).bind(format!("EXP-PAY-CASH-{suffix}")).fetch_one(&pool).await.unwrap();
    let fy: Uuid = sqlx::query_scalar("INSERT INTO accounting.fiscal_year (company_id,code,start_date,end_date) VALUES ($1,$2,DATE '2026-01-01',DATE '2026-12-31') RETURNING id")
        .bind(company_id).bind(format!("EXP-PAY-FY-{suffix}")).fetch_one(&pool).await.unwrap();
    let period: Uuid = sqlx::query_scalar("INSERT INTO accounting.accounting_period (company_id,fiscal_year_id,period_no,start_date,end_date) VALUES ($1,$2,1,DATE '2026-01-01',DATE '2026-01-31') RETURNING id")
        .bind(company_id).bind(fy).fetch_one(&pool).await.unwrap();

    let expense_id = Uuid::now_v7();
    let expense_journal: Uuid = sqlx::query_scalar("INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'EXPENSE',DATE '2026-01-16',$3,'DRAFT','EXPENSE',$4,'Expense accrual','AFN',500,500,now(),$5) RETURNING id")
        .bind(company_id).bind(format!("EXP-PAY-JE-{suffix}")).bind(period).bind(expense_id).bind(user_id)
        .fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,$2,1,$3,500,0,$5,'Expense debit','AFN'),($1,$2,2,$4,0,500,$5,'Expense payable','AFN')")
        .bind(company_id).bind(expense_journal).bind(expense_account).bind(payable_account).bind(cc).execute(&pool).await.unwrap();
    sqlx::query("UPDATE accounting.journal_entry SET status='POSTED',posted_at=now(),posted_by=$3 WHERE company_id=$1 AND id=$2")
        .bind(company_id).bind(expense_journal).bind(user_id).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO expenses.expense (id,company_id,expense_no,expense_date,expense_account_id,amount_minor,currency,cost_center_id,description,status,journal_id,created_by,posted_at) VALUES ($1,$2,$3,DATE '2026-01-16',$4,500,'AFN',$5,'Expense for payment reversal','POSTED',$6,$7,now())")
        .bind(expense_id).bind(company_id).bind(format!("EXP-PAY-{suffix}")).bind(expense_account).bind(cc).bind(expense_journal).bind(user_id)
        .execute(&pool).await.unwrap();

    let payment_id: Uuid = sqlx::query_scalar("INSERT INTO payments.payment (company_id,payment_no,direction,payment_date,cash_account_id,total_minor,unallocated_minor,currency,method,status,created_by,posted_at) VALUES ($1,$2,'PAY',DATE '2026-01-17',$3,500,0,'AFN','CASH','POSTED',$4,now()) RETURNING id")
        .bind(company_id).bind(format!("EXP-PAYMENT-{suffix}")).bind(cash_account).bind(user_id)
        .fetch_one(&pool).await.unwrap();
    let payment_journal: Uuid = sqlx::query_scalar("INSERT INTO accounting.journal_entry (company_id,journal_no,journal_type,posting_date,period_id,status,source_type,source_id,description,currency,total_debit_minor,total_credit_minor,posted_at,posted_by) VALUES ($1,$2,'PAYMENT',DATE '2026-01-17',$3,'DRAFT','PAYMENT',$4,'Expense payment','AFN',500,500,now(),$5) RETURNING id")
        .bind(company_id).bind(format!("EXP-PAYMENT-JE-{suffix}")).bind(period).bind(payment_id).bind(user_id)
        .fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO accounting.journal_line (company_id,journal_id,line_no,account_id,debit_minor,credit_minor,cost_center_id,description,currency) VALUES ($1,$2,1,$3,500,0,$5,'Expense payable settlement','AFN'),($1,$2,2,$4,0,500,$5,'Cash payment','AFN')")
        .bind(company_id).bind(payment_journal).bind(payable_account).bind(cash_account).bind(cc).execute(&pool).await.unwrap();
    sqlx::query("UPDATE accounting.journal_entry SET status='POSTED',posted_at=now(),posted_by=$3 WHERE company_id=$1 AND id=$2")
        .bind(company_id).bind(payment_journal).bind(user_id).execute(&pool).await.unwrap();
    sqlx::query("UPDATE payments.payment SET journal_id=$1 WHERE company_id=$2 AND id=$3")
        .bind(payment_journal).bind(company_id).bind(payment_id).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO payments.payment_allocation (payment_id,target_type,target_id,amount_minor) VALUES ($1,'EXPENSE',$2,500)")
        .bind(payment_id).bind(expense_id).execute(&pool).await.unwrap();

    let actor = CurrentUser(AuthUser {
        user_id: user_id, company_id, email: format!("expense-payment-reversal-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(), is_super_admin: false,
        permissions: PermissionSet(["payments:reverse".to_string()].into_iter().collect()),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    });

    // A tampered allocation total must fail before any journal or subledger
    // mutation. Restore the allocation and prove the same source can then
    // complete a valid reversal.
    sqlx::query("UPDATE payments.payment_allocation SET amount_minor=400 WHERE payment_id=$1 AND target_type='EXPENSE' AND target_id=$2")
        .bind(payment_id).bind(expense_id).execute(&pool).await.unwrap();
    let rejected = yl_api::routes::payments::reverse_payment(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(actor.0.clone()),
        Path(payment_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: Some("reject corrupted expense allocation".to_string()),
        }),
    ).await;
    assert!(matches!(rejected, Err(AppError::Conflict(_))),
        "corrupted expense allocation must block payment reversal: {rejected:?}");
    let (still_payment, still_payment_journal, still_expense): (String,String,String) =
        sqlx::query_as("SELECT p.status,pj.status,e.status FROM payments.payment p JOIN accounting.journal_entry pj ON pj.company_id=p.company_id AND pj.id=p.journal_id JOIN expenses.expense e ON e.company_id=p.company_id AND e.id=$3 WHERE p.company_id=$1 AND p.id=$2")
            .bind(company_id).bind(payment_id).bind(expense_id).fetch_one(&pool).await.unwrap();
    assert_eq!(still_payment, "POSTED");
    assert_eq!(still_payment_journal, "POSTED");
    assert_eq!(still_expense, "POSTED");
    sqlx::query("UPDATE payments.payment_allocation SET amount_minor=500 WHERE payment_id=$1 AND target_type='EXPENSE' AND target_id=$2")
        .bind(payment_id).bind(expense_id).execute(&pool).await.unwrap();

    let result = yl_api::routes::payments::reverse_payment(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        actor,
        Path(payment_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: Some("expense payment reversal integration test".to_string()),
        }),
    ).await;
    assert!(result.is_ok(), "posted expense payment should reverse: {result:?}");

    let (payment_status, payment_journal_status, expense_status, expense_journal_status): (String,String,String,String) =
        sqlx::query_as("SELECT p.status,pj.status,e.status,ej.status FROM payments.payment p JOIN accounting.journal_entry pj ON pj.company_id=p.company_id AND pj.id=p.journal_id JOIN expenses.expense e ON e.company_id=p.company_id AND e.id=$3 JOIN accounting.journal_entry ej ON ej.company_id=e.company_id AND ej.id=e.journal_id WHERE p.company_id=$1 AND p.id=$2")
            .bind(company_id).bind(payment_id).bind(expense_id).fetch_one(&pool).await.unwrap();
    assert_eq!(payment_status, "REVERSED");
    assert_eq!(payment_journal_status, "REVERSED");
    assert_eq!(expense_status, "POSTED", "reversing payment must not reverse its expense source");
    assert_eq!(expense_journal_status, "POSTED", "expense accrual journal must remain posted");
    let active_allocations: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(pa.amount_minor),0)::bigint FROM payments.payment_allocation pa JOIN payments.payment p ON p.company_id=$1 AND p.id=pa.payment_id WHERE pa.target_type='EXPENSE' AND pa.target_id=$2 AND p.status IN ('DRAFT','POSTED')")
        .bind(company_id).bind(expense_id).fetch_one(&pool).await.unwrap();
    assert_eq!(active_allocations, 0, "reversed payment allocation must stop reserving the expense payable");
    let reversal_count: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id=$1 AND reversal_of_id=$2")
        .bind(company_id).bind(payment_journal).fetch_one(&pool).await.unwrap();
    assert_eq!(reversal_count, 1, "exactly one payment reversal journal must be linked");
    pool.close().await;
}
