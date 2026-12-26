//! Integration tests for the accounting engine against a live PostgreSQL.
//!
//! Every test opens one connection, begins a transaction, seeds uniquely
//! identified company fixtures, exercises the accounting pipeline, and rolls
//! the transaction back. This limits fixture persistence but does not make a
//! runtime/shared database an acceptable test target: configure a dedicated
//! disposable database through `YL_TEST_DATABASE_URL`.
//!
//! DB-backed tests connect only when `YL_TEST_DATABASE_URL` is explicitly set.
//! Without it they skip locally, unless `YL_TEST_DATABASE_REQUIRED=1` (or
//! `true`) requires a test database. A configured but unreachable URL fails.
//! Runtime `DATABASE_URL` and dotenv files are never consulted by tests.

use chrono::NaiveDate;
use sqlx::{Connection, PgConnection};
use uuid::Uuid;

use yl_accounting::{accounts, periods, posting, reconciliation, reports};
use yl_core::account_role::AccountRole;
use yl_core::errors::AppError;
use yl_core::money::Currency;
use yl_core::MoneyMinor;
use yl_domain::{JournalCommand, JournalLineCommand, JournalType};

const PERIOD_FROM: (i32, u32, u32) = (2026, 1, 1);
const PERIOD_TO: (i32, u32, u32) = (2026, 1, 31);
/// Posting date used by the tests (inside the seeded January 2026 period).
const POSTING_DATE: (i32, u32, u32) = (2026, 1, 15);

fn from_dmy((y, m, d): (i32, u32, u32)) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, d).expect("valid date")
}

fn database_url() -> Option<String> {
    std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|url| !url.trim().is_empty())
}

/// Connect to the configured database, or return `None` (skip) when no
/// database is configured/reachable.
async fn maybe_connect() -> Option<PgConnection> {
    let url = match database_url() {
        Some(url) => url,
        None => {
            let required = std::env::var("YL_TEST_DATABASE_REQUIRED")
                .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
                .unwrap_or(false);
            if required {
                panic!("YL_TEST_DATABASE_REQUIRED is set, but no YL_TEST_DATABASE_URL is configured");
            }
            eprintln!("SKIP: YL_TEST_DATABASE_URL is not configured");
            return None;
        }
    };
    Some(
        PgConnection::connect(&url)
            .await
            .unwrap_or_else(|err| panic!("configured YL_TEST_DATABASE_URL is unreachable: {err}")),
    )
}

/// An isolated company seeded inside the caller's transaction.
struct Fixture {
    company_id: Uuid,
    user_id: Uuid,
    project_id: Uuid,
    cost_center_id: Uuid,
}

/// Seed a fresh, uniquely-identified company plus the chart, a user, a project,
/// a cost center, and the 2026 fiscal year (12 OPEN periods).
async fn seed(conn: &mut PgConnection) -> Fixture {
    let tag = &Uuid::new_v4().simple().to_string()[..12];

    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("T-{tag}"))
    .bind(format!("Integration Test {tag}"))
    .fetch_one(&mut *conn)
    .await
    .expect("insert company");

    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user (company_id, email, password_hash, full_name)
        VALUES ($1, $2, 'x', 'Integration Tester')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("tester-{tag}@integration.test"))
    .fetch_one(&mut *conn)
    .await
    .expect("insert user");

    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CC-{tag}"))
    .bind("Test Cost Center")
    .fetch_one(&mut *conn)
    .await
    .expect("insert cost center");

    let project_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO projects.project (company_id, code, name, currency)
        VALUES ($1, $2, $3, 'AFN')
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(format!("P-{tag}"))
    .bind("Test Project")
    .fetch_one(&mut *conn)
    .await
    .expect("insert project");

    accounts::seed_chart(&mut *conn, company_id)
        .await
        .expect("seed chart");
    periods::ensure_year(&mut *conn, company_id, 2026)
        .await
        .expect("ensure fiscal year");

    Fixture {
        company_id,
        user_id,
        project_id,
        cost_center_id,
    }
}

fn command(
    fx: &Fixture,
    journal_type: JournalType,
    source_type: &str,
    description: &str,
    lines: Vec<JournalLineCommand>,
) -> JournalCommand {
    JournalCommand {
        company_id: fx.company_id,
        journal_type,
        posting_date: from_dmy(POSTING_DATE),
        source_type: source_type.to_string(),
        source_id: Uuid::new_v4(),
        reversal_of_id: None,
        description: description.to_string(),
        currency: Currency::AFN,
        lines,
    }
}

/// Debit an expense role, credit a payable role, both dimensioned to the test
/// project + cost center.
fn expense_lines(fx: &Fixture, amount: i64, debit: AccountRole, credit: AccountRole) -> Vec<JournalLineCommand> {
    vec![
        JournalLineCommand::debit(debit, MoneyMinor::new(amount))
            .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
        JournalLineCommand::credit(credit, MoneyMinor::new(amount))
            .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
    ]
}

#[tokio::test]
async fn posting_keeps_statements_balanced() {
    let Some(mut conn) = maybe_connect().await else { return };

    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    // Expense: Dr Construction cost / Cr Expense payable.
    let expense = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Material purchase",
        expense_lines(&fx, 150_000, AccountRole::ConstructionCostMaterials, AccountRole::ExpensePayable),
    );
    let posted = posting::post(&mut *tx, fx.user_id, &expense).await.expect("post expense");
    assert_eq!(posted.entry.total_debit_minor, 150_000);
    assert_eq!(posted.entry.total_credit_minor, 150_000);
    assert_eq!(posted.lines.len(), 2);

    // Payment: Dr Expense payable / Cr Cash.
    let payment = command(
        &fx,
        JournalType::Payment,
        "expense_payment",
        "Settle material payable",
        expense_lines(&fx, 150_000, AccountRole::ExpensePayable, AccountRole::Cash),
    );
    posting::post(&mut *tx, fx.user_id, &payment).await.expect("post payment");

    let from = from_dmy(PERIOD_FROM);
    let to = from_dmy(PERIOD_TO);

    let tb = reports::trial_balance(&mut *tx, fx.company_id, from, to).await.expect("trial balance");
    assert!(tb.balanced, "trial balance must balance: {:?}", tb);
    assert_eq!(tb.total_debit_minor, tb.total_credit_minor);

    let is = reports::income_statement(&mut *tx, fx.company_id, from, to).await.expect("income statement");
    assert_eq!(is.total_income_minor, 0);
    assert_eq!(is.total_expense_minor, 150_000);
    assert_eq!(is.net_income_minor, -150_000);

    let bs = reports::balance_sheet(&mut *tx, fx.company_id, to).await.expect("balance sheet");
    assert!(bs.balanced, "balance sheet must balance: {:?}", bs);
    assert_eq!(
        bs.total_assets_minor,
        bs.total_liabilities_minor + bs.total_equity_and_earnings_minor
    );

    // General ledger shows exactly the four posted lines.
    let gl = reports::general_ledger(&mut *tx, fx.company_id, from, to, None)
        .await
        .expect("general ledger");
    assert_eq!(gl.len(), 4);

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn unbalanced_journal_is_rejected() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let mut cmd = command(
        &fx,
        JournalType::Manual,
        "manual",
        "Unbalanced",
        vec![
            JournalLineCommand::debit(AccountRole::Cash, MoneyMinor::new(100))
                .with_dimensions(Some(fx.project_id), None),
            JournalLineCommand::credit(AccountRole::ExpensePayable, MoneyMinor::new(90))
                .with_dimensions(Some(fx.project_id), None),
        ],
    );
    // Ensure a unique source even though we expect rejection.
    cmd.source_id = Uuid::new_v4();

    let err = posting::post(&mut *tx, fx.user_id, &cmd).await.expect_err("must reject");
    assert!(
        matches!(err, AppError::Unbalanced { .. }),
        "expected Unbalanced, got {err:?}"
    );

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn source_document_posts_exactly_once() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let mut cmd = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Once only",
        expense_lines(&fx, 10_000, AccountRole::ConstructionCostMaterials, AccountRole::ExpensePayable),
    );
    let source_id = Uuid::new_v4();
    cmd.source_id = source_id;

    let first = posting::post(&mut *tx, fx.user_id, &cmd).await.expect("first post");
    // Reposting the same source returns the existing journal, not a new one.
    let second = posting::post(&mut *tx, fx.user_id, &cmd).await.expect("repeat post");
    assert_eq!(first.entry.id, second.entry.id, "same source must map to one journal");

    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM accounting.journal_entry WHERE company_id = $1 AND source_id = $2",
    )
    .bind(fx.company_id)
    .bind(source_id)
    .fetch_one(&mut *tx)
    .await
    .expect("count journals");
    assert_eq!(count, 1, "exactly one journal per source");

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn reversal_nets_to_zero() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let cmd = command(
        &fx,
        JournalType::Expense,
        "expense",
        "To be reversed",
        expense_lines(&fx, 40_000, AccountRole::ConstructionCostMaterials, AccountRole::ExpensePayable),
    );
    let posted = posting::post(&mut *tx, fx.user_id, &cmd).await.expect("post");

    let reversal = posting::reverse(
        &mut *tx,
        fx.company_id,
        fx.user_id,
        posted.entry.id,
        from_dmy(POSTING_DATE),
        "integration test reversal",
    )
    .await
    .expect("reverse");
    assert_eq!(reversal.entry.reversal_of_id, Some(posted.entry.id));
    assert!(reversal.entry.journal_no.starts_with("RV-"));

    let from = from_dmy(PERIOD_FROM);
    let to = from_dmy(PERIOD_TO);
    let is = reports::income_statement(&mut *tx, fx.company_id, from, to).await.expect("income statement");
    assert_eq!(is.total_expense_minor, 0, "reversal must net the expense to zero");

    // Reversing twice is rejected.
    let again = posting::reverse(
        &mut *tx,
        fx.company_id,
        fx.user_id,
        posted.entry.id,
        from_dmy(POSTING_DATE),
        "double reverse",
    )
    .await;
    assert!(matches!(again, Err(AppError::AlreadyReversed(_))));

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn dashboard_kpis_match_the_statements() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    // Income: Dr Cash / Cr Contract revenue.
    let income = command(
        &fx,
        JournalType::Manual,
        "invoice",
        "Bill client",
        expense_lines(&fx, 80_000, AccountRole::Cash, AccountRole::ContractRevenue),
    );
    posting::post(&mut *tx, fx.user_id, &income).await.expect("post income");

    // Expense.
    let expense = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Labour",
        expense_lines(&fx, 30_000, AccountRole::ConstructionCostLabour, AccountRole::ExpensePayable),
    );
    posting::post(&mut *tx, fx.user_id, &expense).await.expect("post expense");

    let from = from_dmy(PERIOD_FROM);
    let to = from_dmy(PERIOD_TO);

    let is = reports::income_statement(&mut *tx, fx.company_id, from, to).await.expect("income statement");
    let kpi = reports::dashboard_kpis(&mut *tx, fx.company_id, from, to).await.expect("kpis");

    assert_eq!(kpi.total_income_minor, is.total_income_minor);
    assert_eq!(kpi.total_expense_minor, is.total_expense_minor);
    assert_eq!(kpi.net_income_minor, is.net_income_minor);
    assert_eq!(kpi.total_income_minor, 80_000);
    assert_eq!(kpi.total_expense_minor, 30_000);
    assert_eq!(kpi.net_income_minor, 50_000);

    let bs = reports::balance_sheet(&mut *tx, fx.company_id, to).await.expect("balance sheet");
    assert_eq!(kpi.total_assets_minor, bs.total_assets_minor);
    assert_eq!(kpi.total_liabilities_minor, bs.total_liabilities_minor);
    assert_eq!(kpi.total_equity_minor, bs.total_equity_minor);

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn budget_stop_blocks_over_budget_expense() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let expense_account = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::ConstructionCostMaterials)
        .await
        .expect("resolve expense account")
        .id;

    let budget_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO projects.project_budget
            (company_id, project_id, version_no, status, period_start, period_end)
        VALUES ($1, $2, 1, 'DRAFT', $3, $4)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(fx.project_id)
    .bind(from_dmy(PERIOD_FROM))
    .bind(from_dmy(PERIOD_TO))
    .fetch_one(&mut *tx)
    .await
    .expect("insert draft budget");

    sqlx::query(
        r#"
        INSERT INTO projects.budget_line
            (company_id, budget_id, account_id, cost_center_id, amount_minor, control_action)
        VALUES ($1, $2, $3, $4, $5, 'STOP')
        "#,
    )
    .bind(fx.company_id)
    .bind(budget_id)
    .bind(expense_account)
    .bind(fx.cost_center_id)
    .bind(50_000_i64)
    .execute(&mut *tx)
    .await
    .expect("insert budget line");

    sqlx::query(
        "UPDATE projects.project_budget SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1",
    )
    .bind(budget_id)
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("approve budget after inserting its draft lines");

    // Within budget: allowed.
    let ok_cmd = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Within budget",
        expense_lines(&fx, 40_000, AccountRole::ConstructionCostMaterials, AccountRole::ExpensePayable),
    );
    posting::post(&mut *tx, fx.user_id, &ok_cmd).await.expect("within budget should post");

    // Over budget: rejected.
    let over_cmd = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Over budget",
        expense_lines(&fx, 20_000, AccountRole::ConstructionCostMaterials, AccountRole::ExpensePayable),
    );
    let err = posting::post(&mut *tx, fx.user_id, &over_cmd).await.expect_err("over budget must be rejected");
    assert!(
        matches!(err, AppError::BudgetExceeded(_)),
        "expected BudgetExceeded, got {err:?}"
    );

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn budget_warn_and_ignore_allow_over_budget_expenses() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    for (version_no, (action, role)) in [
        (1, ("WARN", AccountRole::ConstructionCostMaterials)),
        (2, ("IGNORE", AccountRole::ConstructionCostLabour)),
    ] {
        // Approved budgets are unique per project and exact period. Give each
        // control-action case its own project rather than inventing versions.
        let case_project_id = if version_no == 1 {
            fx.project_id
        } else {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, $3, 'AFN') RETURNING id",
            )
            .bind(fx.company_id)
            .bind(format!("P-IGNORE-{}", Uuid::new_v4().simple()))
            .bind("IGNORE budget test project")
            .fetch_one(&mut *tx)
            .await
            .expect("insert IGNORE test project")
        };
        let case_fx = Fixture {
            company_id: fx.company_id,
            user_id: fx.user_id,
            project_id: case_project_id,
            cost_center_id: fx.cost_center_id,
        };
        let account_id = accounts::resolve_role(&mut *tx, fx.company_id, role)
            .await
            .expect("resolve expense account")
            .id;
        let budget_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO projects.project_budget
                (company_id, project_id, version_no, status, period_start, period_end)
            VALUES ($1, $2, $5, 'DRAFT', $3, $4)
            RETURNING id
            "#,
        )
        .bind(fx.company_id)
        .bind(case_project_id)
        .bind(from_dmy(PERIOD_FROM))
        .bind(from_dmy(PERIOD_TO))
        .bind(version_no)
        .fetch_one(&mut *tx)
        .await
        .expect("insert draft budget");

        sqlx::query(
            r#"
            INSERT INTO projects.budget_line
                (company_id, budget_id, account_id, cost_center_id, amount_minor, control_action)
            VALUES ($1, $2, $3, $4, 10000, $5)
            "#,
        )
        .bind(fx.company_id)
        .bind(budget_id)
        .bind(account_id)
        .bind(fx.cost_center_id)
        .bind(action)
        .execute(&mut *tx)
        .await
        .expect("insert budget line");

        sqlx::query(
            "UPDATE projects.project_budget SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1",
        )
        .bind(budget_id)
        .bind(fx.user_id)
        .execute(&mut *tx)
        .await
        .expect("approve budget");

        let expense = command(
            &case_fx,
            JournalType::Expense,
            "expense",
            &format!("{action} over-budget expense"),
            expense_lines(&case_fx, 20_000, role, AccountRole::ExpensePayable),
        );
        posting::post(&mut *tx, fx.user_id, &expense)
            .await
            .unwrap_or_else(|err| panic!("{action} must allow over-budget posting: {err:?}"));
    }

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn budget_actuals_exclude_reversed_expense_journals() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let original = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Expense later reversed",
        expense_lines(&fx, 40_000, AccountRole::ConstructionCostMaterials, AccountRole::ExpensePayable),
    );
    let posted = posting::post(&mut *tx, fx.user_id, &original).await.expect("post original");
    posting::reverse(
        &mut *tx,
        fx.company_id,
        fx.user_id,
        posted.entry.id,
        from_dmy(POSTING_DATE),
        "exclude from budget actuals",
    )
    .await
    .expect("reverse original");

    let account_id = accounts::resolve_role(
        &mut *tx,
        fx.company_id,
        AccountRole::ConstructionCostMaterials,
    )
    .await
    .expect("resolve expense account")
    .id;
    let budget_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO projects.project_budget
            (company_id, project_id, version_no, status, period_start, period_end)
        VALUES ($1, $2, 1, 'DRAFT', $3, $4)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(fx.project_id)
    .bind(from_dmy(PERIOD_FROM))
    .bind(from_dmy(PERIOD_TO))
    .fetch_one(&mut *tx)
    .await
    .expect("insert draft budget");

    sqlx::query(
        r#"
        INSERT INTO projects.budget_line
            (company_id, budget_id, account_id, cost_center_id, amount_minor, control_action)
        VALUES ($1, $2, $3, $4, 50000, 'STOP')
        "#,
    )
    .bind(fx.company_id)
    .bind(budget_id)
    .bind(account_id)
    .bind(fx.cost_center_id)
    .execute(&mut *tx)
    .await
    .expect("insert budget line");
    sqlx::query(
        "UPDATE projects.project_budget SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1",
    )
    .bind(budget_id)
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("approve budget");

    let after_reversal = command(
        &fx,
        JournalType::Expense,
        "expense",
        "New expense after reversal",
        expense_lines(&fx, 20_000, AccountRole::ConstructionCostMaterials, AccountRole::ExpensePayable),
    );
    posting::post(&mut *tx, fx.user_id, &after_reversal)
        .await
        .expect("reversed journal must not consume budget actuals");

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn budget_null_cost_center_is_not_a_wildcard() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;
    let account_id = accounts::resolve_role(
        &mut *tx,
        fx.company_id,
        AccountRole::ConstructionCostMaterials,
    )
    .await
    .expect("resolve expense account")
    .id;

    let budget_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO projects.project_budget
            (company_id, project_id, version_no, status, period_start, period_end)
        VALUES ($1, $2, 1, 'DRAFT', $3, $4)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(fx.project_id)
    .bind(from_dmy(PERIOD_FROM))
    .bind(from_dmy(PERIOD_TO))
    .fetch_one(&mut *tx)
    .await
    .expect("insert draft budget");
    sqlx::query(
        r#"
        INSERT INTO projects.budget_line
            (company_id, budget_id, account_id, cost_center_id, amount_minor, control_action)
        VALUES ($1, $2, $3, NULL, 10000, 'STOP')
        "#,
    )
    .bind(fx.company_id)
    .bind(budget_id)
    .bind(account_id)
    .execute(&mut *tx)
    .await
    .expect("insert NULL-cost-center budget line");
    sqlx::query(
        "UPDATE projects.project_budget SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1",
    )
    .bind(budget_id)
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("approve budget");

    // A budget line with NULL cost center must not control an expense assigned
    // to a concrete cost center.
    let nonmatching = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Expense in a different cost-center dimension",
        expense_lines(&fx, 20_000, AccountRole::ConstructionCostMaterials, AccountRole::ExpensePayable),
    );
    posting::post(&mut *tx, fx.user_id, &nonmatching)
        .await
        .expect("NULL cost center must not act as a wildcard");

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn overlapping_approved_budget_periods_all_enforce_their_controls() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;
    let account_id = accounts::resolve_role(
        &mut *tx,
        fx.company_id,
        AccountRole::ConstructionCostMaterials,
    )
    .await
    .expect("resolve expense account")
    .id;

    // A broad monthly WARN budget and a narrower overlapping STOP budget both
    // cover the posting date. The STOP rule must still apply even though the
    // other matching budget would permit the same over-budget posting.
    let budgets = [
        (1_i32, from_dmy(PERIOD_FROM), from_dmy(PERIOD_TO), 100_000_i64, "WARN"),
        (
            2_i32,
            from_dmy((2026, 1, 10)),
            from_dmy((2026, 1, 20)),
            10_000_i64,
            "STOP",
        ),
    ];

    for (version_no, period_start, period_end, amount, action) in budgets {
        let budget_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO projects.project_budget
                (company_id, project_id, version_no, status, period_start, period_end)
            VALUES ($1, $2, $3, 'DRAFT', $4, $5)
            RETURNING id
            "#,
        )
        .bind(fx.company_id)
        .bind(fx.project_id)
        .bind(version_no)
        .bind(period_start)
        .bind(period_end)
        .fetch_one(&mut *tx)
        .await
        .expect("insert overlapping draft budget");

        sqlx::query(
            r#"
            INSERT INTO projects.budget_line
                (company_id, budget_id, account_id, cost_center_id, amount_minor, control_action)
            VALUES ($1, $2, $3, $4, $5, $6)
            "#,
        )
        .bind(fx.company_id)
        .bind(budget_id)
        .bind(account_id)
        .bind(fx.cost_center_id)
        .bind(amount)
        .bind(action)
        .execute(&mut *tx)
        .await
        .expect("insert overlapping budget line");

        sqlx::query(
            "UPDATE projects.project_budget SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1",
        )
        .bind(budget_id)
        .bind(fx.user_id)
        .execute(&mut *tx)
        .await
        .expect("approve overlapping budget");
    }

    let over_narrow_limit = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Expense exceeds narrower overlapping STOP budget",
        expense_lines(
            &fx,
            20_000,
            AccountRole::ConstructionCostMaterials,
            AccountRole::ExpensePayable,
        ),
    );
    let err = posting::post(&mut *tx, fx.user_id, &over_narrow_limit)
        .await
        .expect_err("every matching overlapping budget must be enforced");
    assert!(
        matches!(err, AppError::BudgetExceeded(_)),
        "overlapping STOP budget must reject posting even when WARN also matches, got {err:?}"
    );

    tx.rollback().await.expect("rollback");
}

#[tokio::test]
async fn reconciliation_is_consistent_and_exports_csv() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    // An expense settled immediately from cash: it touches only the expense and
    // cash accounts, so every reconcilable subledger/GL pair stays at zero.
    let cmd = command(
        &fx,
        JournalType::Expense,
        "expense",
        "Materials paid in cash",
        expense_lines(&fx, 25_000, AccountRole::ConstructionCostMaterials, AccountRole::Cash),
    );
    posting::post(&mut *tx, fx.user_id, &cmd).await.expect("post");

    // A posted employee loan must appear in the employee-loan subledger and
    // reconcile to the debit balance in the dedicated receivable GL account.
    let employee_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO payroll.employee
            (company_id, code, full_name, project_id, cost_center_id, salary_minor)
        VALUES ($1, $2, 'Loan Reconciliation Employee', $3, $4, 0)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("LOAN-{}", Uuid::now_v7().simple()))
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert loan employee");
    let cash_account = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await
        .expect("resolve cash account");
    let loan_journal = command(
        &fx,
        JournalType::Advance,
        "EMPLOYEE_LOAN",
        "Employee loan receivable",
        vec![
            JournalLineCommand::debit(AccountRole::EmployeeLoan, MoneyMinor::new(75_000))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
            JournalLineCommand::credit(AccountRole::Cash, MoneyMinor::new(75_000))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
        ],
    );
    let loan_posting = posting::post(&mut *tx, fx.user_id, &loan_journal)
        .await
        .expect("post employee loan journal");
    sqlx::query(
        r#"
        INSERT INTO payroll.employee_loan
            (company_id, employee_id, project_id, cost_center_id, loan_no,
             issue_date, principal_minor, balance_minor, status,
             cash_account_id, journal_id, created_by, approved_by, approved_at, posted_at)
        VALUES ($1,$2,$3,$4,$5,DATE '2026-01-15',75000,75000,'ACTIVE',$6,$7,$8,$8,now(),now())
        "#,
    )
    .bind(fx.company_id)
    .bind(employee_id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(format!("ELOAN-{}", Uuid::now_v7().simple()))
    .bind(cash_account.id)
    .bind(loan_posting.entry.id)
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("insert employee loan subledger row");

    // Inventory valuation must reconcile separately for materials and fuel.
    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Reconciliation Warehouse') RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("RECON-WH-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert reconciliation warehouse");
    let material_item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, inventory_role) VALUES ($1, $2, 'Reconciliation materials', 'MATERIALS') RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("RECON-MAT-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert materials item");
    let fuel_item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, inventory_role) VALUES ($1, $2, 'Reconciliation fuel', 'FUEL') RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("RECON-FUEL-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert fuel item");

    let material_source_id = Uuid::now_v7();
    let material_journal = JournalCommand {
        source_id: material_source_id,
        ..command(
            &fx,
            JournalType::Stock,
            "STOCK_ADJUSTMENT",
            "Inventory materials gain",
            vec![
                JournalLineCommand::debit(AccountRole::InventoryMaterials, MoneyMinor::new(5_000))
                    .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
                JournalLineCommand::credit(AccountRole::InventoryAdjustment, MoneyMinor::new(5_000))
                    .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
            ],
        )
    };
    let material_posted = posting::post(&mut *tx, fx.user_id, &material_journal)
        .await
        .expect("post materials adjustment journal");
    sqlx::query(
        r#"INSERT INTO inventory.stock_move
           (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
            quantity, unit_cost, value_minor, journal_id, source_type, source_id, description)
           VALUES ($1, $2, DATE '2026-01-20', $3, $4, 'ADJUSTMENT_IN', 5, 1000, 5000,
                   $5, 'STOCK_ADJUSTMENT', $6, 'Materials gain for reconciliation')"#,
    )
    .bind(fx.company_id)
    .bind(format!("RECON-MAT-SM-{}", Uuid::now_v7().simple()))
    .bind(material_item_id)
    .bind(warehouse_id)
    .bind(material_posted.entry.id)
    .bind(material_source_id)
    .execute(&mut *tx)
    .await
    .expect("insert materials stock movement");

    // A materials loss adjustment must reduce the same control account and
    // stock subledger by the same signed value.
    let material_loss_source_id = Uuid::now_v7();
    let material_loss_journal = JournalCommand {
        source_id: material_loss_source_id,
        ..command(
            &fx,
            JournalType::Stock,
            "STOCK_ADJUSTMENT",
            "Inventory materials loss",
            vec![
                JournalLineCommand::debit(AccountRole::InventoryAdjustment, MoneyMinor::new(2_000))
                    .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
                JournalLineCommand::credit(AccountRole::InventoryMaterials, MoneyMinor::new(2_000))
                    .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
            ],
        )
    };
    let material_loss_posted = posting::post(&mut *tx, fx.user_id, &material_loss_journal)
        .await
        .expect("post materials loss journal");
    sqlx::query(
        r#"INSERT INTO inventory.stock_move
           (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
            quantity, unit_cost, value_minor, journal_id, source_type, source_id, description)
           VALUES ($1, $2, DATE '2026-01-20', $3, $4, 'ADJUSTMENT_OUT', -2, 1000, -2000,
                   $5, 'STOCK_ADJUSTMENT', $6, 'Materials loss for reconciliation')"#,
    )
    .bind(fx.company_id)
    .bind(format!("RECON-MAT-LOSS-{}", Uuid::now_v7().simple()))
    .bind(material_item_id)
    .bind(warehouse_id)
    .bind(material_loss_posted.entry.id)
    .bind(material_loss_source_id)
    .execute(&mut *tx)
    .await
    .expect("insert materials loss stock movement");

    let fuel_source_id = Uuid::now_v7();
    let fuel_journal = JournalCommand {
        source_id: fuel_source_id,
        ..command(
            &fx,
            JournalType::Stock,
            "STOCK_ISSUE",
            "Inventory fuel issue",
            expense_lines(&fx, 2_000, AccountRole::ConstructionCostFuel, AccountRole::InventoryFuel),
        )
    };
    let fuel_posted = posting::post(&mut *tx, fx.user_id, &fuel_journal)
        .await
        .expect("post fuel issue journal");
    sqlx::query(
        r#"INSERT INTO inventory.stock_move
           (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
            quantity, unit_cost, value_minor, journal_id, source_type, source_id, description)
           VALUES ($1, $2, DATE '2026-01-20', $3, $4, 'ISSUE', -2, 1000, -2000,
                   $5, 'STOCK_ISSUE', $6, 'Fuel issue for reconciliation')"#,
    )
    .bind(fx.company_id)
    .bind(format!("RECON-FUEL-SM-{}", Uuid::now_v7().simple()))
    .bind(fuel_item_id)
    .bind(warehouse_id)
    .bind(fuel_posted.entry.id)
    .bind(fuel_source_id)
    .execute(&mut *tx)
    .await
    .expect("insert fuel stock movement");

    // Opening stock is a real inventory asset: debit the matching control
    // account, credit opening balance equity, and include the signed movement
    // in the same valuation reconciliation as receipts, issues and adjustments.
    let opening_source_id = Uuid::now_v7();
    let opening_journal = JournalCommand {
        source_id: opening_source_id,
        ..command(
            &fx,
            JournalType::Stock,
            "STOCK_OPENING",
            "Inventory materials opening balance",
            vec![
                JournalLineCommand::debit(AccountRole::InventoryMaterials, MoneyMinor::new(1_000))
                    .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
                JournalLineCommand::credit(AccountRole::OpeningBalanceEquity, MoneyMinor::new(1_000))
                    .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
            ],
        )
    };
    let opening_posted = posting::post(&mut *tx, fx.user_id, &opening_journal)
        .await
        .expect("post inventory opening journal");
    sqlx::query(
        r#"INSERT INTO inventory.stock_move
           (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
            quantity, unit_cost, value_minor, journal_id, source_type, source_id, description)
           VALUES ($1, $2, DATE '2026-01-01', $3, $4, 'OPENING', 1, 1000, 1000,
                   $5, 'STOCK_OPENING', $6, 'Materials opening balance for reconciliation')"#,
    )
    .bind(fx.company_id)
    .bind(format!("RECON-MAT-OPEN-{}", Uuid::now_v7().simple()))
    .bind(material_item_id)
    .bind(warehouse_id)
    .bind(opening_posted.entry.id)
    .bind(opening_source_id)
    .execute(&mut *tx)
    .await
    .expect("insert materials opening stock movement");

    // Stock movements are append-only ledger history. Even metadata edits
    // and direct deletes must fail; corrections use compensating movements.
    sqlx::query("SAVEPOINT stock_move_update_guard")
        .execute(&mut *tx)
        .await
        .expect("savepoint before stock movement update");
    let update_stock_move = sqlx::query(
        "UPDATE inventory.stock_move SET description = 'tampered' WHERE company_id = $1 AND source_id = $2",
    )
    .bind(fx.company_id)
    .bind(opening_source_id)
    .execute(&mut *tx)
    .await;
    assert!(update_stock_move.is_err(), "database must reject stock movement updates");
    sqlx::query("ROLLBACK TO SAVEPOINT stock_move_update_guard")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected stock movement update");

    sqlx::query("SAVEPOINT stock_move_delete_guard")
        .execute(&mut *tx)
        .await
        .expect("savepoint before stock movement delete");
    let delete_stock_move = sqlx::query(
        "DELETE FROM inventory.stock_move WHERE company_id = $1 AND source_id = $2",
    )
    .bind(fx.company_id)
    .bind(opening_source_id)
    .execute(&mut *tx)
    .await;
    assert!(delete_stock_move.is_err(), "database must reject stock movement deletes");
    sqlx::query("ROLLBACK TO SAVEPOINT stock_move_delete_guard")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected stock movement delete");

    // A historical item cannot be reclassified without a dedicated GL
    // reclassification workflow. The trigger is a database-level backstop.
    sqlx::query("SAVEPOINT inventory_role_guard")
        .execute(&mut *tx)
        .await
        .expect("savepoint before inventory role change");
    let role_change = sqlx::query(
        "UPDATE inventory.item SET inventory_role = 'FUEL' WHERE company_id = $1 AND id = $2",
    )
    .bind(fx.company_id)
    .bind(material_item_id)
    .execute(&mut *tx)
    .await;
    assert!(role_change.is_err(), "inventory role change must fail after stock movements");
    sqlx::query("ROLLBACK TO SAVEPOINT inventory_role_guard")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected inventory role change");

    let report = reconciliation::full_reconciliation(&mut *tx, fx.company_id, from_dmy(PERIOD_TO))
        .await
        .expect("reconciliation");
    // No subledger activity that would diverge from the GL, so everything
    // reported must be reconciled.
    for line in &report.lines {
        assert_eq!(
            line.difference_minor, 0,
            "subledger {} diverged from GL: {line:?}",
            line.subledger
        );
        assert!(line.reconciled, "subledger {} not reconciled: {line:?}", line.subledger);
    }
    assert!(report.reconciled);
    let materials = report.lines.iter()
        .find(|line| line.subledger == "inventory_materials")
        .expect("materials inventory reconciliation line");
    assert_eq!(materials.subledger_balance_minor, 4_000);
    assert_eq!(materials.gl_balance_minor, 4_000);
    assert_eq!(materials.difference_minor, 0);
    let fuel = report.lines.iter()
        .find(|line| line.subledger == "inventory_fuel")
        .expect("fuel inventory reconciliation line");
    assert_eq!(fuel.subledger_balance_minor, -2_000);
    assert_eq!(fuel.gl_balance_minor, -2_000);
    assert_eq!(fuel.difference_minor, 0);
    let employee_loans = report.lines.iter()
        .find(|line| line.subledger == "employee_loans")
        .expect("employee-loan reconciliation line");
    assert_eq!(employee_loans.subledger_balance_minor, 75_000);
    assert_eq!(employee_loans.gl_balance_minor, 75_000);
    assert_eq!(employee_loans.difference_minor, 0);
    assert!(employee_loans.reconciled);

    // Prove reconciliation catches an unmatched stock-ledger movement,
    // without mutating an existing historical row. The deliberately missing
    // journal models a malformed legacy/imported row; production posting
    // paths always insert the movement and its journal in one transaction.
    sqlx::query("SAVEPOINT inventory_valuation_drift")
        .execute(&mut *tx)
        .await
        .expect("savepoint before inventory valuation drift");
    sqlx::query(
        r#"INSERT INTO inventory.stock_move
           (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
            quantity, unit_cost, value_minor, source_type, source_id, description)
           VALUES ($1, $2, DATE '2026-01-21', $3, $4, 'ADJUSTMENT_IN', 0.0001,
                   10000, 1, 'TEST_UNPOSTED_STOCK_DRIFT', $5,
                   'Unmatched stock movement for reconciliation regression')"#,
    )
    .bind(fx.company_id)
    .bind(format!("RECON-MAT-DRIFT-{}", Uuid::now_v7().simple()))
    .bind(material_item_id)
    .bind(warehouse_id)
    .bind(Uuid::now_v7())
    .execute(&mut *tx)
    .await
    .expect("insert one-minor-unit unmatched stock movement");
    let drift_report = reconciliation::full_reconciliation(
        &mut *tx,
        fx.company_id,
        from_dmy(PERIOD_TO),
    )
    .await
    .expect("reconcile deliberately drifted inventory valuation");
    let drifted_materials = drift_report.lines.iter()
        .find(|line| line.subledger == "inventory_materials")
        .expect("drifted materials inventory reconciliation line");
    assert_eq!(drifted_materials.subledger_balance_minor, 4_001);
    assert_eq!(drifted_materials.gl_balance_minor, 4_000);
    assert_eq!(drifted_materials.difference_minor, 1);
    assert!(!drifted_materials.reconciled);
    assert!(!drift_report.reconciled);
    sqlx::query("ROLLBACK TO SAVEPOINT inventory_valuation_drift")
        .execute(&mut *tx)
        .await
        .expect("restore balanced inventory valuation fixture");

    let csv = report.to_csv();
    assert!(csv.starts_with("subledger,subledger_name"), "unexpected CSV header: {csv}");
    assert_eq!(csv.lines().count(), report.lines.len() + 1, "one header + one row per subledger");

    tx.rollback().await.expect("rollback");
}




/// Assert that one inventory role's signed stock-movement value equals its GL
/// control-account balance at the current point in a posting/reversal lifecycle.
async fn assert_inventory_role_reconciles(
    conn: &mut PgConnection,
    company_id: Uuid,
    subledger: &str,
    expected_minor: i64,
) {
    let lines = reconciliation::reconcile_inventory(conn, company_id)
        .await
        .expect("reconcile inventory roles");
    let line = lines
        .iter()
        .find(|line| line.subledger == subledger)
        .unwrap_or_else(|| panic!("missing inventory reconciliation line {subledger}"));
    assert_eq!(line.subledger_balance_minor, expected_minor, "{line:?}");
    assert_eq!(line.gl_balance_minor, expected_minor, "{line:?}");
    assert_eq!(line.difference_minor, 0, "{line:?}");
    assert!(line.reconciled, "{line:?}");
}

#[tokio::test]
async fn inventory_receipt_issue_and_both_reversal_paths_reconcile_for_materials_and_fuel() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Lifecycle Reconciliation Warehouse') RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("RECON-LIFECYCLE-WH-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert reconciliation warehouse");

    for (item_role, inventory_account, expense_account, subledger, prefix) in [
        (
            "MATERIALS",
            AccountRole::InventoryMaterials,
            AccountRole::ConstructionCostMaterials,
            "inventory_materials",
            "MAT",
        ),
        (
            "FUEL",
            AccountRole::InventoryFuel,
            AccountRole::ConstructionCostFuel,
            "inventory_fuel",
            "FUEL",
        ),
    ] {
        let item_id: Uuid = sqlx::query_scalar(
            "INSERT INTO inventory.item (company_id, code, name, inventory_role) VALUES ($1, $2, $3, $4) RETURNING id",
        )
        .bind(fx.company_id)
        .bind(format!("RECON-{prefix}-{}", Uuid::now_v7().simple()))
        .bind(format!("{prefix} reconciliation lifecycle item"))
        .bind(item_role)
        .fetch_one(&mut *tx)
        .await
        .expect("insert inventory item");

        // Receipt: Dr inventory / Cr GR-IR; stock and GL both increase.
        let receipt_source_id = Uuid::now_v7();
        let receipt_command = JournalCommand {
            source_id: receipt_source_id,
            ..command(
                &fx,
                JournalType::Stock,
                "GOODS_RECEIPT",
                "Reconciliation lifecycle receipt",
                vec![
                    JournalLineCommand::debit(inventory_account, MoneyMinor::new(3_000))
                        .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
                    JournalLineCommand::credit(AccountRole::GrIrClearing, MoneyMinor::new(3_000))
                        .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
                ],
            )
        };
        let receipt = posting::post(&mut *tx, fx.user_id, &receipt_command)
            .await
            .expect("post receipt journal");
        sqlx::query(
            r#"
            INSERT INTO inventory.stock_move
                (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
                 quantity, unit_cost, value_minor, journal_id, source_type, source_id, description)
            VALUES ($1, $2, DATE '2026-01-15', $3, $4, 'RECEIPT',
                    3, 1000, 3000, $5, 'GOODS_RECEIPT', $6, 'Lifecycle receipt')
            "#,
        )
        .bind(fx.company_id)
        .bind(format!("RECON-{prefix}-RECEIPT-{}", Uuid::now_v7().simple()))
        .bind(item_id)
        .bind(warehouse_id)
        .bind(receipt.entry.id)
        .bind(receipt_source_id)
        .execute(&mut *tx)
        .await
        .expect("insert receipt stock movement");
        assert_inventory_role_reconciles(&mut *tx, fx.company_id, subledger, 3_000).await;

        // Issue: Dr construction cost / Cr inventory; both ledgers decrease.
        let issue_source_id = Uuid::now_v7();
        let issue_command = JournalCommand {
            source_id: issue_source_id,
            ..command(
                &fx,
                JournalType::Stock,
                "STOCK_ISSUE",
                "Reconciliation lifecycle issue",
                vec![
                    JournalLineCommand::debit(expense_account, MoneyMinor::new(1_000))
                        .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
                    JournalLineCommand::credit(inventory_account, MoneyMinor::new(1_000))
                        .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
                ],
            )
        };
        let issue = posting::post(&mut *tx, fx.user_id, &issue_command)
            .await
            .expect("post issue journal");
        let issue_move_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO inventory.stock_move
                (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
                 quantity, unit_cost, value_minor, journal_id, source_type, source_id, description)
            VALUES ($1, $2, DATE '2026-01-15', $3, $4, 'ISSUE',
                    -1, 1000, -1000, $5, 'STOCK_ISSUE', $6, 'Lifecycle issue')
            RETURNING id
            "#,
        )
        .bind(fx.company_id)
        .bind(format!("RECON-{prefix}-ISSUE-{}", Uuid::now_v7().simple()))
        .bind(item_id)
        .bind(warehouse_id)
        .bind(issue.entry.id)
        .bind(issue_source_id)
        .fetch_one(&mut *tx)
        .await
        .expect("insert issue stock movement");
        assert_inventory_role_reconciles(&mut *tx, fx.company_id, subledger, 2_000).await;

        // Reverse the issue through the accounting reversal plus an equal and
        // opposite immutable stock movement.
        let issue_reversal = posting::reverse(
            &mut *tx,
            fx.company_id,
            fx.user_id,
            issue.entry.id,
            from_dmy(POSTING_DATE),
            "Reconcile stock issue reversal",
        )
        .await
        .expect("reverse issue journal");
        sqlx::query(
            r#"
            INSERT INTO inventory.stock_move
                (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
                 quantity, unit_cost, value_minor, journal_id, source_type, source_id, description)
            VALUES ($1, $2, DATE '2026-01-15', $3, $4, 'ADJUSTMENT_IN',
                    1, 1000, 1000, $5, 'STOCK_MOVE_REVERSAL', $6, 'Issue reversal')
            "#,
        )
        .bind(fx.company_id)
        .bind(format!("RECON-{prefix}-ISSUE-REV-{}", Uuid::now_v7().simple()))
        .bind(item_id)
        .bind(warehouse_id)
        .bind(issue_reversal.entry.id)
        .bind(issue_move_id)
        .execute(&mut *tx)
        .await
        .expect("insert issue reversal stock movement");
        assert_inventory_role_reconciles(&mut *tx, fx.company_id, subledger, 3_000).await;

        // Reverse the receipt through its source journal and a compensating
        // negative movement; both subledger and GL return to zero.
        let receipt_reversal = posting::reverse(
            &mut *tx,
            fx.company_id,
            fx.user_id,
            receipt.entry.id,
            from_dmy(POSTING_DATE),
            "Reconcile goods receipt reversal",
        )
        .await
        .expect("reverse receipt journal");
        sqlx::query(
            r#"
            INSERT INTO inventory.stock_move
                (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
                 quantity, unit_cost, value_minor, journal_id, source_type, source_id, description)
            VALUES ($1, $2, DATE '2026-01-15', $3, $4, 'ADJUSTMENT_OUT',
                    -3, 1000, -3000, $5, 'GOODS_RECEIPT_REVERSAL', $6, 'Receipt reversal')
            "#,
        )
        .bind(fx.company_id)
        .bind(format!("RECON-{prefix}-RECEIPT-REV-{}", Uuid::now_v7().simple()))
        .bind(item_id)
        .bind(warehouse_id)
        .bind(receipt_reversal.entry.id)
        .bind(receipt_source_id)
        .execute(&mut *tx)
        .await
        .expect("insert receipt reversal stock movement");
        assert_inventory_role_reconciles(&mut *tx, fx.company_id, subledger, 0).await;
    }

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn employee_loan_issue_repayment_and_reversals_reconcile_at_each_stage() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let employee_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO payroll.employee
            (company_id, code, full_name, project_id, cost_center_id, salary_minor)
        VALUES ($1, $2, 'Loan Lifecycle Employee', $3, $4, 0)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("LOAN-LIFE-{}", Uuid::now_v7().simple()))
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert employee");

    let cash = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await
        .expect("resolve cash");
    let loan_journal = command(
        &fx,
        JournalType::Advance,
        "EMPLOYEE_LOAN",
        "Issue employee loan",
        vec![
            JournalLineCommand::debit(AccountRole::EmployeeLoan, MoneyMinor::new(75_000))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
            JournalLineCommand::credit(AccountRole::Cash, MoneyMinor::new(75_000))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
        ],
    );
    let issued = posting::post(&mut *tx, fx.user_id, &loan_journal)
        .await
        .expect("post loan issue");
    let loan_id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO payroll.employee_loan
            (id, company_id, employee_id, project_id, cost_center_id, loan_no,
             issue_date, principal_minor, balance_minor, status, cash_account_id,
             journal_id, created_by, approved_by, approved_at, posted_at)
        VALUES ($1,$2,$3,$4,$5,$6,DATE '2026-01-15',75000,75000,'ACTIVE',$7,$8,$9,$9,now(),now())
        "#,
    )
    .bind(loan_id)
    .bind(fx.company_id)
    .bind(employee_id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(format!("ELOAN-LIFE-{}", Uuid::now_v7().simple()))
    .bind(cash.id)
    .bind(issued.entry.id)
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("insert loan subledger");

    let initial = reconciliation::reconcile_employee_loans(&mut *tx, fx.company_id)
        .await
        .expect("reconcile issued loan");
    assert_eq!(initial.subledger_balance_minor, 75_000);
    assert_eq!(initial.gl_balance_minor, 75_000);
    assert!(initial.reconciled);

    let repayment_journal = command(
        &fx,
        JournalType::Payment,
        "EMPLOYEE_LOAN_REPAYMENT",
        "Partial loan repayment",
        vec![
            JournalLineCommand::debit(AccountRole::Cash, MoneyMinor::new(25_000))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
            JournalLineCommand::credit(AccountRole::EmployeeLoan, MoneyMinor::new(25_000))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
        ],
    );
    let repayment_posting = posting::post(&mut *tx, fx.user_id, &repayment_journal)
        .await
        .expect("post repayment");
    let repayment_id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO payroll.employee_loan_repayment
            (id, company_id, employee_loan_id, employee_id, repayment_no,
             repayment_date, amount_minor, cash_account_id, journal_id, status,
             created_by, approved_by, approved_at, posted_at)
        VALUES ($1,$2,$3,$4,$5,DATE '2026-01-20',25000,$6,$7,'POSTED',$8,$8,now(),now())
        "#,
    )
    .bind(repayment_id)
    .bind(fx.company_id)
    .bind(loan_id)
    .bind(employee_id)
    .bind(format!("ELRP-LIFE-{}", Uuid::now_v7().simple()))
    .bind(cash.id)
    .bind(repayment_posting.entry.id)
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("insert posted repayment");
    sqlx::query(
        "UPDATE payroll.employee_loan SET balance_minor = 50000 WHERE company_id = $1 AND id = $2",
    )
    .bind(fx.company_id)
    .bind(loan_id)
    .execute(&mut *tx)
    .await
    .expect("update loan after repayment");

    let after_repayment = reconciliation::reconcile_employee_loans(&mut *tx, fx.company_id)
        .await
        .expect("reconcile partial repayment");
    assert_eq!(after_repayment.subledger_balance_minor, 50_000);
    assert_eq!(after_repayment.gl_balance_minor, 50_000);
    assert!(after_repayment.reconciled);

    let repayment_reversal = posting::reverse(
        &mut *tx,
        fx.company_id,
        fx.user_id,
        repayment_posting.entry.id,
        from_dmy(PERIOD_TO),
        "Test repayment reversal",
    )
    .await
    .expect("reverse repayment journal");
    sqlx::query(
        "UPDATE payroll.employee_loan SET balance_minor = 75000 WHERE company_id = $1 AND id = $2",
    )
    .bind(fx.company_id)
    .bind(loan_id)
    .execute(&mut *tx)
    .await
    .expect("restore loan balance");
    sqlx::query(
        r#"
        UPDATE payroll.employee_loan_repayment
        SET status = 'REVERSED', reversal_journal_id = $3, reversed_at = now(),
            reversal_reason = 'Test repayment reversal'
        WHERE company_id = $1 AND id = $2
        "#,
    )
    .bind(fx.company_id)
    .bind(repayment_id)
    .bind(repayment_reversal.entry.id)
    .execute(&mut *tx)
    .await
    .expect("mark repayment reversed");

    let after_repayment_reversal =
        reconciliation::reconcile_employee_loans(&mut *tx, fx.company_id)
            .await
            .expect("reconcile reversed repayment");
    assert_eq!(after_repayment_reversal.subledger_balance_minor, 75_000);
    assert_eq!(after_repayment_reversal.gl_balance_minor, 75_000);
    assert!(after_repayment_reversal.reconciled);

    let loan_reversal = posting::reverse(
        &mut *tx,
        fx.company_id,
        fx.user_id,
        issued.entry.id,
        from_dmy(PERIOD_TO),
        "Test loan issuance reversal",
    )
    .await
    .expect("reverse loan journal");
    sqlx::query(
        r#"
        UPDATE payroll.employee_loan
        SET status = 'CANCELLED', balance_minor = 0,
            reversal_journal_id = $3, reversed_at = now(),
            reversal_reason = 'Test loan issuance reversal'
        WHERE company_id = $1 AND id = $2
        "#,
    )
    .bind(fx.company_id)
    .bind(loan_id)
    .bind(loan_reversal.entry.id)
    .execute(&mut *tx)
    .await
    .expect("mark loan cancelled");

    let after_loan_reversal = reconciliation::reconcile_employee_loans(&mut *tx, fx.company_id)
        .await
        .expect("reconcile reversed loan");
    assert_eq!(after_loan_reversal.subledger_balance_minor, 0);
    assert_eq!(after_loan_reversal.gl_balance_minor, 0);
    assert!(after_loan_reversal.reconciled);

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn inactive_wallet_with_outstanding_balance_is_included_in_reconciliation() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let cash_account = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await
        .expect("resolve cash account");
    let wallet_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO wallets.wallet
            (company_id, code, name, wallet_type, holder_type, holder_name,
             account_id, currency, status, created_by)
        VALUES ($1, $2, 'Inactive custodial wallet', 'CUSTODIAL', 'OTHER',
                'Integration Test Holder', $3, 'AFN', 'INACTIVE', $4)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("WALLET-{}", Uuid::now_v7().simple()))
    .bind(cash_account.id)
    .bind(fx.user_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert inactive wallet");

    sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor,
             project_id, cost_center_id, description, source_type, source_id,
             created_by)
        VALUES ($1, $2, 'ADJUSTMENT', 12500, $3, $4,
                'Outstanding balance on inactive wallet', 'TEST', $5, $6)
        "#,
    )
    .bind(fx.company_id)
    .bind(wallet_id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(Uuid::now_v7())
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("insert wallet subledger transaction");

    let lines = reconciliation::reconcile_wallets(&mut *tx, fx.company_id)
        .await
        .expect("reconcile wallets");
    let wallet_line = lines
        .iter()
        .find(|line| line.subledger == format!("wallet_{wallet_id}"))
        .expect("inactive wallet must be present in reconciliation");

    assert_eq!(wallet_line.subledger_balance_minor, 12_500);
    assert_eq!(wallet_line.gl_balance_minor, 0);
    assert_eq!(wallet_line.difference_minor, 12_500);
    assert!(!wallet_line.reconciled);

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn inactive_personal_wallet_reconciles_liability_sign_and_reversal() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let liability_account = accounts::resolve_role(
        &mut *tx,
        fx.company_id,
        AccountRole::SalaryPayable,
    )
    .await
    .expect("resolve salary payable account");
    let cash_account = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await
        .expect("resolve cash account");

    let wallet_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO wallets.wallet
            (company_id, code, name, wallet_type, holder_type, holder_name,
             account_id, currency, status, created_by)
        VALUES ($1, $2, 'Inactive personal wallet', 'PERSONAL', 'OTHER',
                'Integration Test Holder', $3, 'AFN', 'INACTIVE', $4)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("WALLET-PERSONAL-{}", Uuid::now_v7().simple()))
    .bind(liability_account.id)
    .bind(fx.user_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert inactive personal wallet");

    let journal = command(
        &fx,
        JournalType::Manual,
        "WALLET_PERSONAL_TEST",
        "Record personal wallet liability",
        vec![
            JournalLineCommand::debit(AccountRole::Cash, MoneyMinor::new(12_500))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
            JournalLineCommand::credit(AccountRole::SalaryPayable, MoneyMinor::new(12_500))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
        ],
    );
    let posted = posting::post(&mut *tx, fx.user_id, &journal)
        .await
        .expect("post personal wallet liability journal");

    sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id, created_by)
        VALUES ($1, $2, 'ADJUSTMENT', 12500, $3, $4, $5,
                'Personal wallet liability', 'TEST', $6, $7)
        "#,
    )
    .bind(fx.company_id)
    .bind(wallet_id)
    .bind(posted.entry.id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(Uuid::now_v7())
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("insert personal wallet transaction");

    let before_reversal = reconciliation::reconcile_wallets(&mut *tx, fx.company_id)
        .await
        .expect("reconcile inactive personal wallet");
    let line = before_reversal
        .iter()
        .find(|line| line.subledger == format!("wallet_{wallet_id}"))
        .expect("inactive personal wallet must be included");
    assert_eq!(line.subledger_balance_minor, 12_500);
    assert_eq!(line.gl_balance_minor, -12_500);
    assert_eq!(line.difference_minor, 0);
    assert!(line.reconciled, "personal liability sign must be inverted");

    let reversal = posting::reverse(
        &mut *tx,
        fx.company_id,
        fx.user_id,
        posted.entry.id,
        from_dmy(PERIOD_TO),
        "Reverse personal wallet test journal",
    )
    .await
    .expect("reverse personal wallet journal");

    sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id, created_by)
        VALUES ($1, $2, 'REVERSAL', -12500, $3, $4, $5,
                'Reverse personal wallet liability', 'TEST_REVERSAL', $6, $7)
        "#,
    )
    .bind(fx.company_id)
    .bind(wallet_id)
    .bind(reversal.entry.id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(Uuid::now_v7())
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("insert wallet reversal transaction");

    let after_reversal = reconciliation::reconcile_wallets(&mut *tx, fx.company_id)
        .await
        .expect("reconcile reversed inactive personal wallet");
    let line = after_reversal
        .iter()
        .find(|line| line.subledger == format!("wallet_{wallet_id}"))
        .expect("inactive personal wallet must remain included after reversal");
    assert_eq!(line.subledger_balance_minor, 0);
    assert_eq!(line.gl_balance_minor, 0);
    assert_eq!(line.difference_minor, 0);
    assert!(line.reconciled);

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn inactive_custodial_wallet_reconciles_asset_sign_and_reversal() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let wallet_account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, parent_id, code, name, root_type, account_type,
             is_group, normal_balance, currency)
        VALUES (
            $1,
            (SELECT id FROM accounting.account WHERE company_id = $1 AND code = '1140'),
            $2, 'Inactive custodial wallet account', 'ASSET', 'CASH',
            false, 'DEBIT', 'AFN'
        )
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("W-CUST-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("create dedicated wallet GL account");

    let wallet_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO wallets.wallet
            (company_id, code, name, wallet_type, holder_type, holder_name,
             account_id, currency, status, created_by)
        VALUES ($1, $2, 'Inactive custodial wallet', 'CUSTODIAL', 'OTHER',
                'Integration Test Holder', $3, 'AFN', 'INACTIVE', $4)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("WALLET-CUST-{}", Uuid::now_v7().simple()))
    .bind(wallet_account_id)
    .bind(fx.user_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert inactive custodial wallet");

    let journal = command(
        &fx,
        JournalType::Manual,
        "WALLET_CUSTODIAL_TEST",
        "Fund custodial wallet",
        vec![
            JournalLineCommand::debit_account(wallet_account_id, MoneyMinor::new(18_750))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
            JournalLineCommand::credit(AccountRole::Cash, MoneyMinor::new(18_750))
                .with_dimensions(Some(fx.project_id), Some(fx.cost_center_id)),
        ],
    );
    let posted = posting::post(&mut *tx, fx.user_id, &journal)
        .await
        .expect("post custodial wallet funding");

    sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id, created_by)
        VALUES ($1, $2, 'FUNDING', 18750, $3, $4, $5,
                'Custodial wallet funding', 'TEST', $6, $7)
        "#,
    )
    .bind(fx.company_id)
    .bind(wallet_id)
    .bind(posted.entry.id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(Uuid::now_v7())
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("insert custodial wallet transaction");

    let before_reversal = reconciliation::reconcile_wallets(&mut *tx, fx.company_id)
        .await
        .expect("reconcile inactive custodial wallet");
    let line = before_reversal
        .iter()
        .find(|line| line.subledger == format!("wallet_{wallet_id}"))
        .expect("inactive custodial wallet must be included");
    assert_eq!(line.subledger_balance_minor, 18_750);
    assert_eq!(line.gl_balance_minor, 18_750);
    assert_eq!(line.difference_minor, 0);
    assert!(line.reconciled, "custodial asset uses debit-positive GL sign");

    let reversal = posting::reverse(
        &mut *tx,
        fx.company_id,
        fx.user_id,
        posted.entry.id,
        from_dmy(PERIOD_TO),
        "Reverse custodial wallet funding",
    )
    .await
    .expect("reverse custodial wallet journal");

    sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id, created_by)
        VALUES ($1, $2, 'REVERSAL', -18750, $3, $4, $5,
                'Reverse custodial wallet funding', 'TEST_REVERSAL', $6, $7)
        "#,
    )
    .bind(fx.company_id)
    .bind(wallet_id)
    .bind(reversal.entry.id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(Uuid::now_v7())
    .bind(fx.user_id)
    .execute(&mut *tx)
    .await
    .expect("insert custodial wallet reversal transaction");

    let after_reversal = reconciliation::reconcile_wallets(&mut *tx, fx.company_id)
        .await
        .expect("reconcile reversed inactive custodial wallet");
    let line = after_reversal
        .iter()
        .find(|line| line.subledger == format!("wallet_{wallet_id}"))
        .expect("inactive custodial wallet must remain included after reversal");
    assert_eq!(line.subledger_balance_minor, 0);
    assert_eq!(line.gl_balance_minor, 0);
    assert_eq!(line.difference_minor, 0);
    assert!(line.reconciled);

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn wallet_transaction_cannot_cross_company_boundary() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;
    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("FOREIGN-{}", Uuid::now_v7().simple()))
    .bind("Foreign Wallet Tenant")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let cash = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await
        .expect("resolve cash account");
    let wallet_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO wallets.wallet
            (company_id, code, name, wallet_type, holder_type, holder_name,
             account_id, currency, status)
        VALUES ($1, $2, 'Tenant-bound wallet', 'CUSTODIAL', 'OTHER', 'Test', $3, 'AFN', 'ACTIVE')
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("W-TENANT-{}", Uuid::now_v7().simple()))
    .bind(cash.id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert wallet");

    sqlx::query("SAVEPOINT wallet_tenant_integrity")
        .execute(&mut *tx)
        .await
        .expect("create savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor,
             project_id, cost_center_id, description, source_type, source_id)
        VALUES ($1, $2, 'ADJUSTMENT', 100, $3, $4,
                'Cross-company transaction attempt', 'TEST', $5)
        "#,
    )
    .bind(foreign_company_id)
    .bind(wallet_id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(Uuid::now_v7())
    .execute(&mut *tx)
    .await;
    assert!(invalid.is_err(), "wallet transaction must not reference another company's wallet");
    sqlx::query("ROLLBACK TO SAVEPOINT wallet_tenant_integrity")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected insert");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn wallet_account_and_journal_cannot_cross_company_boundary() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;
    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("FOREIGN-WALLET-{}", Uuid::now_v7().simple()))
    .bind("Foreign Wallet Account Tenant")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let foreign_account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, 'Foreign cash account', 'ASSET', 'CASH', 'DEBIT', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("FOREIGN-CASH-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign account");

    sqlx::query("SAVEPOINT wallet_foreign_account")
        .execute(&mut *tx)
        .await
        .expect("create account savepoint");
    let invalid_wallet = sqlx::query(
        r#"
        INSERT INTO wallets.wallet
            (company_id, code, name, wallet_type, holder_type, holder_name,
             account_id, currency, status)
        VALUES ($1, $2, 'Cross-company account wallet', 'CUSTODIAL', 'OTHER',
                'Test', $3, 'AFN', 'ACTIVE')
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("W-FOREIGN-ACCOUNT-{}", Uuid::now_v7().simple()))
    .bind(foreign_account_id)
    .execute(&mut *tx)
    .await;
    assert!(
        invalid_wallet.is_err(),
        "wallet must not use a GL account owned by another company"
    );
    sqlx::query("ROLLBACK TO SAVEPOINT wallet_foreign_account")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected wallet insert");

    periods::ensure_year(&mut *tx, foreign_company_id, 2026)
        .await
        .expect("ensure foreign fiscal year");
    let foreign_period_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM accounting.accounting_period WHERE company_id = $1 AND period_no = 1",
    )
    .bind(foreign_company_id)
    .fetch_one(&mut *tx)
    .await
    .expect("select foreign period");
    let foreign_journal_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id, journal_no, journal_type, posting_date, period_id,
             description, currency)
        VALUES ($1, $2, 'MANUAL', DATE '2026-01-15', $3,
                'Foreign draft journal', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("FOREIGN-JE-{}", Uuid::now_v7().simple()))
    .bind(foreign_period_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign journal");

    let cash = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await
        .expect("resolve local cash account");
    let wallet_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO wallets.wallet
            (company_id, code, name, wallet_type, holder_type, holder_name,
             account_id, currency, status)
        VALUES ($1, $2, 'Local wallet', 'CUSTODIAL', 'OTHER', 'Test',
                $3, 'AFN', 'ACTIVE')
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("W-LOCAL-{}", Uuid::now_v7().simple()))
    .bind(cash.id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert local wallet");

    sqlx::query("SAVEPOINT wallet_foreign_journal")
        .execute(&mut *tx)
        .await
        .expect("create journal savepoint");
    let invalid_transaction = sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id)
        VALUES ($1, $2, 'ADJUSTMENT', 100, $3, $4, $5,
                'Cross-company journal attempt', 'TEST', $6)
        "#,
    )
    .bind(fx.company_id)
    .bind(wallet_id)
    .bind(foreign_journal_id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .bind(Uuid::now_v7())
    .execute(&mut *tx)
    .await;
    assert!(
        invalid_transaction.is_err(),
        "wallet transaction must not reference another company's journal"
    );
    sqlx::query("ROLLBACK TO SAVEPOINT wallet_foreign_journal")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected transaction");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn journal_lines_cannot_reference_another_companys_dimensions() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("FOREIGN-JL-{}", Uuid::now_v7().simple()))
    .bind("Foreign Journal Line Tenant")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let foreign_account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, 'Foreign journal account', 'ASSET', 'CASH', 'DEBIT', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("FJL-ACC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign account");

    let foreign_cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Foreign CC') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FJL-CC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign cost center");

    let foreign_project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Foreign Project', 'AFN') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FJL-P-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign project");

    let local_period_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM accounting.accounting_period WHERE company_id = $1 AND period_no = 1",
    )
    .bind(fx.company_id)
    .fetch_one(&mut *tx)
    .await
    .expect("select local period");
    let journal_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id, journal_no, journal_type, posting_date, period_id,
             description, currency)
        VALUES ($1, $2, 'MANUAL', DATE '2026-01-15', $3, 'Draft tenant test', 'AFN')
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("JL-TENANT-{}", Uuid::now_v7().simple()))
    .bind(local_period_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert local draft journal");

    let local_account_id = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await
        .expect("resolve local account")
        .id;

    let attempts = [
        ("foreign_account", foreign_account_id, Some(fx.project_id), Some(fx.cost_center_id)),
        ("foreign_project", local_account_id, Some(foreign_project_id), Some(fx.cost_center_id)),
        ("foreign_cost_center", local_account_id, Some(fx.project_id), Some(foreign_cost_center_id)),
    ];

    for (savepoint, account_id, project_id, cost_center_id) in attempts {
        let savepoint_sql = format!("SAVEPOINT {savepoint}");
        sqlx::query(&savepoint_sql)
            .execute(&mut *tx)
            .await
            .expect("create savepoint");
        let invalid = sqlx::query(
            r#"
            INSERT INTO accounting.journal_line
                (company_id, journal_id, line_no, account_id, debit_minor, credit_minor,
                 project_id, cost_center_id, currency)
            VALUES ($1, $2, 1, $3, 100, 0, $4, $5, 'AFN')
            "#,
        )
        .bind(fx.company_id)
        .bind(journal_id)
        .bind(account_id)
        .bind(project_id)
        .bind(cost_center_id)
        .execute(&mut *tx)
        .await;
        assert!(
            invalid.is_err(),
            "journal line must reject foreign {savepoint} reference"
        );
        let rollback_sql = format!("ROLLBACK TO SAVEPOINT {savepoint}");
        sqlx::query(&rollback_sql)
            .execute(&mut *tx)
            .await
            .expect("rollback rejected insert");
    }

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn accounting_periods_journals_and_account_hierarchy_cannot_cross_company() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("FOREIGN-ACC-{}", Uuid::now_v7().simple()))
    .bind("Foreign Accounting Tenant")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let foreign_fiscal_year_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.fiscal_year
            (company_id, code, start_date, end_date)
        VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("FY-FOREIGN-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign fiscal year");

    let foreign_period_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.accounting_period
            (company_id, fiscal_year_id, period_no, start_date, end_date)
        VALUES ($1, $2, 1, DATE '2026-01-01', DATE '2026-01-31')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(foreign_fiscal_year_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign period");

    let local_period_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM accounting.accounting_period WHERE company_id = $1 AND period_no = 1",
    )
    .bind(fx.company_id)
    .fetch_one(&mut *tx)
    .await
    .expect("select local period");

    sqlx::query("SAVEPOINT foreign_fiscal_year")
        .execute(&mut *tx)
        .await
        .expect("create fiscal-year savepoint");
    let invalid_period = sqlx::query(
        r#"
        INSERT INTO accounting.accounting_period
            (company_id, fiscal_year_id, period_no, start_date, end_date)
        VALUES ($1, $2, 2, DATE '2026-02-01', DATE '2026-02-28')
        "#,
    )
    .bind(fx.company_id)
    .bind(foreign_fiscal_year_id)
    .execute(&mut *tx)
    .await;
    assert!(invalid_period.is_err(), "period must not reference another company's fiscal year");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_fiscal_year")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected period");

    let foreign_account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, 'Foreign parent', 'ASSET', 'GENERAL', 'DEBIT', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("FOREIGN-PARENT-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign parent account");

    sqlx::query("SAVEPOINT foreign_account_parent")
        .execute(&mut *tx)
        .await
        .expect("create account savepoint");
    let invalid_account = sqlx::query(
        r#"
        INSERT INTO accounting.account
            (company_id, parent_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, $3, 'Invalid child', 'ASSET', 'GENERAL', 'DEBIT', 'AFN')
        "#,
    )
    .bind(fx.company_id)
    .bind(foreign_account_id)
    .bind(format!("INVALID-CHILD-{}", Uuid::now_v7().simple()))
    .execute(&mut *tx)
    .await;
    assert!(invalid_account.is_err(), "account hierarchy must reject a foreign parent");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_account_parent")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected account");

    let foreign_journal_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id, journal_no, journal_type, posting_date, period_id, description, currency)
        VALUES ($1, $2, 'MANUAL', DATE '2026-01-15', $3, 'Foreign draft', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("FOREIGN-JE-{}", Uuid::now_v7().simple()))
    .bind(foreign_period_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign journal");

    sqlx::query("SAVEPOINT foreign_journal_period")
        .execute(&mut *tx)
        .await
        .expect("create journal-period savepoint");
    let invalid_journal_period = sqlx::query(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id, journal_no, journal_type, posting_date, period_id, description, currency)
        VALUES ($1, $2, 'MANUAL', DATE '2026-01-15', $3, 'Invalid period journal', 'AFN')
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("INVALID-PERIOD-JE-{}", Uuid::now_v7().simple()))
    .bind(foreign_period_id)
    .execute(&mut *tx)
    .await;
    assert!(invalid_journal_period.is_err(), "journal must not reference another company's period");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_journal_period")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected journal period");

    sqlx::query("SAVEPOINT foreign_journal_reversal")
        .execute(&mut *tx)
        .await
        .expect("create journal-reversal savepoint");
    let invalid_reversal = sqlx::query(
        r#"
        INSERT INTO accounting.journal_entry
            (company_id, journal_no, journal_type, posting_date, period_id,
             reversal_of_id, description, currency)
        VALUES ($1, $2, 'REVERSAL', DATE '2026-01-15', $3, $4,
                'Invalid cross-company reversal', 'AFN')
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("INVALID-REV-{}", Uuid::now_v7().simple()))
    .bind(local_period_id)
    .bind(foreign_journal_id)
    .execute(&mut *tx)
    .await;
    assert!(invalid_reversal.is_err(), "journal reversal must not reference another company's journal");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_journal_reversal")
        .execute(&mut *tx)
        .await
        .expect("rollback rejected journal reversal");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn project_cost_center_and_budget_dimensions_cannot_cross_company() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("FOREIGN-PROJECT-{}", Uuid::now_v7().simple()))
    .bind("Foreign Project Tenant")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let foreign_cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Foreign CC') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("F-CC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign cost center");

    let foreign_project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Foreign Project', 'AFN') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("F-P-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign project");

    let foreign_account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, 'Foreign expense', 'EXPENSE', 'GENERAL', 'DEBIT', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("F-ACC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign account");

    let local_budget_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO projects.project_budget
            (company_id, project_id, version_no, status, period_start, period_end)
        VALUES ($1, $2, 91, 'DRAFT', DATE '2026-01-01', DATE '2026-12-31')
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(fx.project_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert local draft budget");

    // Use explicit savepoints so every expected FK rejection leaves the transaction usable.
    sqlx::query("SAVEPOINT foreign_parent").execute(&mut *tx).await.expect("savepoint");
    let invalid_parent = sqlx::query(
        "INSERT INTO projects.cost_center (company_id, parent_id, code, name) VALUES ($1, $2, $3, 'Invalid child')",
    )
    .bind(fx.company_id)
    .bind(foreign_cost_center_id)
    .bind(format!("BAD-CC-{}", Uuid::now_v7().simple()))
    .execute(&mut *tx).await;
    assert!(invalid_parent.is_err(), "cost-center parent must belong to same company");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_parent").execute(&mut *tx).await.expect("rollback savepoint");

    sqlx::query("SAVEPOINT foreign_default_cc").execute(&mut *tx).await.expect("savepoint");
    let invalid_project = sqlx::query(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Invalid project', 'AFN', $3)",
    )
    .bind(fx.company_id)
    .bind(format!("BAD-P-{}", Uuid::now_v7().simple()))
    .bind(foreign_cost_center_id)
    .execute(&mut *tx).await;
    assert!(invalid_project.is_err(), "project default cost center must belong to same company");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_default_cc").execute(&mut *tx).await.expect("rollback savepoint");

    sqlx::query("SAVEPOINT foreign_budget_project").execute(&mut *tx).await.expect("savepoint");
    let invalid_budget = sqlx::query(
        "INSERT INTO projects.project_budget (company_id, project_id, version_no, period_start, period_end) VALUES ($1, $2, 92, DATE '2026-01-01', DATE '2026-12-31')",
    )
    .bind(fx.company_id)
    .bind(foreign_project_id)
    .execute(&mut *tx).await;
    assert!(invalid_budget.is_err(), "budget project must belong to same company");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_budget_project").execute(&mut *tx).await.expect("rollback savepoint");

    sqlx::query("SAVEPOINT foreign_budget_account").execute(&mut *tx).await.expect("savepoint");
    let invalid_account_line = sqlx::query(
        "INSERT INTO projects.budget_line (company_id, budget_id, account_id, amount_minor) VALUES ($1, $2, $3, 100)",
    )
    .bind(fx.company_id).bind(local_budget_id).bind(foreign_account_id)
    .execute(&mut *tx).await;
    assert!(invalid_account_line.is_err(), "budget line account must belong to same company");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_budget_account").execute(&mut *tx).await.expect("rollback savepoint");

    sqlx::query("SAVEPOINT foreign_budget_cost_center").execute(&mut *tx).await.expect("savepoint");
    let invalid_cc_line = sqlx::query(
        "INSERT INTO projects.budget_line (company_id, budget_id, account_id, cost_center_id, amount_minor) VALUES ($1, $2, $3, $4, 100)",
    )
    .bind(fx.company_id).bind(local_budget_id)
    .bind(accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::ConstructionCostMaterials).await.expect("local expense account").id)
    .bind(foreign_cost_center_id)
    .execute(&mut *tx).await;
    assert!(invalid_cc_line.is_err(), "budget line cost center must belong to same company");
    sqlx::query("ROLLBACK TO SAVEPOINT foreign_budget_cost_center").execute(&mut *tx).await.expect("rollback savepoint");

    // A nullable cost center remains valid under the composite foreign key.
    sqlx::query(
        "INSERT INTO projects.budget_line (company_id, budget_id, account_id, cost_center_id, amount_minor) VALUES ($1, $2, $3, NULL, 100)",
    )
    .bind(fx.company_id).bind(local_budget_id)
    .bind(accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::ConstructionCostMaterials).await.expect("local expense account").id)
    .execute(&mut *tx).await.expect("nullable cost center is allowed");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn company_account_defaults_cannot_reference_another_company_account() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("FOREIGN-DEFAULT-{}", Uuid::now_v7().simple()))
    .bind("Foreign Account Defaults Tenant")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let foreign_account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, 'Foreign mapped account', 'EXPENSE', 'GENERAL', 'DEBIT', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("F-DEFAULT-ACC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign account");

    let has_defaults: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM accounting.company_account_default WHERE company_id = $1)",
    )
    .bind(fx.company_id)
    .fetch_one(&mut *tx)
    .await
    .expect("check seeded account defaults");
    assert!(has_defaults, "chart seeding must create company account defaults");

    // Exercise every configured role, including nullable mappings. Each failed
    // update is isolated by a savepoint so all 35 composite FKs are verified.
    let columns = [
        "cash_account_id",
        "bank_account_id",
        "ar_account_id",
        "ap_account_id",
        "ap_supplier_account_id",
        "expense_payable_account_id",
        "contractor_receivable_account_id",
        "retention_account_id",
        "contractor_advance_account_id",
        "employee_advance_account_id",
        "supplier_advance_account_id",
        "salary_expense_account_id",
        "salary_payable_account_id",
        "employee_loan_account_id",
        "inventory_account_id",
        "fuel_inventory_account_id",
        "gr_ir_account_id",
        "fixed_asset_account_id",
        "accumulated_depreciation_account_id",
        "depreciation_expense_account_id",
        "gain_on_disposal_account_id",
        "loss_on_disposal_account_id",
        "cost_labour_account_id",
        "cost_materials_account_id",
        "cost_subcontract_account_id",
        "cost_machinery_account_id",
        "cost_fuel_account_id",
        "fuel_variance_account_id",
        "inventory_adjustment_account_id",
        "contract_revenue_account_id",
        "billable_fuel_income_account_id",
        "fx_gain_account_id",
        "fx_loss_account_id",
        "opening_balance_equity_account_id",
        "retained_earnings_account_id",
    ];
    for column in columns {
        sqlx::query("SAVEPOINT foreign_default_account")
            .execute(&mut *tx)
            .await
            .expect("create savepoint");
        let statement = format!(
            "UPDATE accounting.company_account_default SET {column} = $1 WHERE company_id = $2"
        );
        let invalid_mapping = sqlx::query(&statement)
            .bind(foreign_account_id)
            .bind(fx.company_id)
            .execute(&mut *tx)
            .await;
        assert!(
            invalid_mapping.is_err(),
            "company account default column {column} must reject a foreign-company account"
        );
        sqlx::query("ROLLBACK TO SAVEPOINT foreign_default_account")
            .execute(&mut *tx)
            .await
            .expect("rollback rejected mapping update");
    }

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn payment_and_expense_references_cannot_cross_company_boundaries() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let local = seed(&mut *tx).await;
    let foreign = seed(&mut *tx).await;

    let local_account_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM accounting.account WHERE company_id = $1 ORDER BY code LIMIT 1",
    )
    .bind(local.company_id)
    .fetch_one(&mut *tx)
    .await
    .expect("local account");

    let foreign_account_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM accounting.account WHERE company_id = $1 ORDER BY code LIMIT 1",
    )
    .bind(foreign.company_id)
    .fetch_one(&mut *tx)
    .await
    .expect("foreign account");

    let foreign_journal = command(
        &foreign,
        JournalType::Manual,
        "tenant_integrity_test",
        "Foreign tenant journal",
        expense_lines(
            &foreign,
            100,
            AccountRole::ConstructionCostMaterials,
            AccountRole::ExpensePayable,
        ),
    );
    let foreign_journal = posting::post(&mut *tx, foreign.user_id, &foreign_journal)
        .await
        .expect("post foreign journal")
        .entry
        .id;

    // A bank account must use a GL account owned by the same company.
    sqlx::query("SAVEPOINT cross_company_bank_account")
        .execute(&mut *tx)
        .await
        .expect("savepoint");
    let invalid_bank = sqlx::query(
        r#"
        INSERT INTO payments.bank_account
            (company_id, code, name, account_id, currency)
        VALUES ($1, $2, 'Foreign account bank', $3, 'AFN')
        "#,
    )
    .bind(local.company_id)
    .bind(format!("BA-{}", Uuid::now_v7().simple()))
    .bind(foreign_account_id)
    .execute(&mut *tx)
    .await;
    assert!(invalid_bank.is_err(), "bank account must reject a foreign GL account");
    sqlx::query("ROLLBACK TO SAVEPOINT cross_company_bank_account")
        .execute(&mut *tx)
        .await
        .expect("rollback bank account attempt");

    // Payment cash-account ownership is checked independently of its journal.
    sqlx::query("SAVEPOINT cross_company_payment_account")
        .execute(&mut *tx)
        .await
        .expect("savepoint");
    let invalid_payment_account = sqlx::query(
        r#"
        INSERT INTO payments.payment
            (company_id, payment_no, direction, payment_date, cash_account_id,
             total_minor, currency, method)
        VALUES ($1, $2, 'PAY', $3, $4, 100, 'AFN', 'CASH')
        "#,
    )
    .bind(local.company_id)
    .bind(format!("PAY-{}", Uuid::now_v7().simple()))
    .bind(from_dmy(POSTING_DATE))
    .bind(foreign_account_id)
    .execute(&mut *tx)
    .await;
    assert!(invalid_payment_account.is_err(), "payment must reject a foreign cash account");
    sqlx::query("ROLLBACK TO SAVEPOINT cross_company_payment_account")
        .execute(&mut *tx)
        .await
        .expect("rollback payment account attempt");

    sqlx::query("SAVEPOINT cross_company_payment_journal")
        .execute(&mut *tx)
        .await
        .expect("savepoint");
    let invalid_payment_journal = sqlx::query(
        r#"
        INSERT INTO payments.payment
            (company_id, payment_no, direction, payment_date, cash_account_id,
             total_minor, currency, method, journal_id)
        VALUES ($1, $2, 'PAY', $3, $4, 100, 'AFN', 'CASH', $5)
        "#,
    )
    .bind(local.company_id)
    .bind(format!("PAY-{}", Uuid::now_v7().simple()))
    .bind(from_dmy(POSTING_DATE))
    .bind(local_account_id)
    .bind(foreign_journal)
    .execute(&mut *tx)
    .await;
    assert!(invalid_payment_journal.is_err(), "payment must reject a foreign journal");
    sqlx::query("ROLLBACK TO SAVEPOINT cross_company_payment_journal")
        .execute(&mut *tx)
        .await
        .expect("rollback payment journal attempt");

    // Expense account, project, and cost center are all tenant-scoped.
    sqlx::query("SAVEPOINT cross_company_expense_account")
        .execute(&mut *tx)
        .await
        .expect("savepoint");
    let invalid_expense_account = sqlx::query(
        r#"
        INSERT INTO expenses.expense
            (company_id, expense_no, expense_date, expense_account_id,
             amount_minor, currency, project_id, description)
        VALUES ($1, $2, $3, $4, 100, 'AFN', $5, 'Invalid foreign account')
        "#,
    )
    .bind(local.company_id)
    .bind(format!("EXP-{}", Uuid::now_v7().simple()))
    .bind(from_dmy(POSTING_DATE))
    .bind(foreign_account_id)
    .bind(local.project_id)
    .execute(&mut *tx)
    .await;
    assert!(invalid_expense_account.is_err(), "expense must reject a foreign GL account");
    sqlx::query("ROLLBACK TO SAVEPOINT cross_company_expense_account")
        .execute(&mut *tx)
        .await
        .expect("rollback expense account attempt");

    sqlx::query("SAVEPOINT cross_company_expense_project")
        .execute(&mut *tx)
        .await
        .expect("savepoint");
    let invalid_expense_project = sqlx::query(
        r#"
        INSERT INTO expenses.expense
            (company_id, expense_no, expense_date, expense_account_id,
             amount_minor, currency, project_id, description)
        VALUES ($1, $2, $3, $4, 100, 'AFN', $5, 'Invalid foreign project')
        "#,
    )
    .bind(local.company_id)
    .bind(format!("EXP-{}", Uuid::now_v7().simple()))
    .bind(from_dmy(POSTING_DATE))
    .bind(local_account_id)
    .bind(foreign.project_id)
    .execute(&mut *tx)
    .await;
    assert!(invalid_expense_project.is_err(), "expense must reject a foreign project");
    sqlx::query("ROLLBACK TO SAVEPOINT cross_company_expense_project")
        .execute(&mut *tx)
        .await
        .expect("rollback expense project attempt");

    sqlx::query("SAVEPOINT cross_company_expense_cost_center")
        .execute(&mut *tx)
        .await
        .expect("savepoint");
    let invalid_expense_cost_center = sqlx::query(
        r#"
        INSERT INTO expenses.expense
            (company_id, expense_no, expense_date, expense_account_id,
             amount_minor, currency, cost_center_id, description)
        VALUES ($1, $2, $3, $4, 100, 'AFN', $5, 'Invalid foreign cost center')
        "#,
    )
    .bind(local.company_id)
    .bind(format!("EXP-{}", Uuid::now_v7().simple()))
    .bind(from_dmy(POSTING_DATE))
    .bind(local_account_id)
    .bind(foreign.cost_center_id)
    .execute(&mut *tx)
    .await;
    assert!(invalid_expense_cost_center.is_err(), "expense must reject a foreign cost center");
    sqlx::query("ROLLBACK TO SAVEPOINT cross_company_expense_cost_center")
        .execute(&mut *tx)
        .await
        .expect("rollback expense cost-center attempt");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn contractor_contract_and_advance_references_cannot_cross_company() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("FOREIGN-CONTRACTOR-{}", Uuid::now_v7().simple()))
    .bind("Foreign Contractor Tenant")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let local_partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'COMPANY', 'Local Contractor') RETURNING id",
    )
    .bind(fx.company_id)
    .fetch_one(&mut *tx).await.expect("insert local business partner");

    let foreign_partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'COMPANY', 'Foreign Contractor') RETURNING id",
    )
    .bind(foreign_company_id)
    .fetch_one(&mut *tx).await.expect("insert foreign business partner");

    let local_contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Local Contractor', $3) RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("LC-{}", Uuid::now_v7().simple()))
    .bind(local_partner_id)
    .fetch_one(&mut *tx).await.expect("insert local contractor");

    let foreign_contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Foreign Contractor', $3) RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FC-{}", Uuid::now_v7().simple()))
    .bind(foreign_partner_id)
    .fetch_one(&mut *tx).await.expect("insert foreign contractor");

    let foreign_project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Foreign Project', 'AFN') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FCP-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert foreign project");

    let foreign_cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Foreign Cost Center') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FCCC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert foreign cost center");

    let foreign_account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, 'Foreign cash account', 'ASSET', 'CASH', 'DEBIT', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("FCCA-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert foreign account");

    let local_contract_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, $4, 'Local contract', DATE '2026-01-01')
        RETURNING id
        "#,
    )
    .bind(fx.company_id).bind(local_contractor_id).bind(fx.project_id)
    .bind(format!("LCON-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert local contract");

    let foreign_contract_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, $4, 'Foreign contract', DATE '2026-01-01')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id).bind(foreign_contractor_id).bind(foreign_project_id)
    .bind(format!("FCON-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert foreign contract");

    // Every expected FK failure is isolated so the transaction remains usable.
    sqlx::query("SAVEPOINT contract_foreign_contractor").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, $4, 'Invalid contractor', DATE '2026-01-01')
        "#,
    )
    .bind(fx.company_id).bind(foreign_contractor_id).bind(fx.project_id)
    .bind(format!("BAD-CC-{}", Uuid::now_v7().simple()))
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "contract must reject a foreign contractor");
    sqlx::query("ROLLBACK TO SAVEPOINT contract_foreign_contractor").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT contract_foreign_project").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, $4, 'Invalid project', DATE '2026-01-01')
        "#,
    )
    .bind(fx.company_id).bind(local_contractor_id).bind(foreign_project_id)
    .bind(format!("BAD-CP-{}", Uuid::now_v7().simple()))
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "contract must reject a foreign project");
    sqlx::query("ROLLBACK TO SAVEPOINT contract_foreign_project").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT variation_foreign_contract").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.contract_variation
            (company_id, contract_id, variation_no, description, amount_minor)
        VALUES ($1, $2, 'V-1', 'Invalid foreign contract', 100)
        "#,
    )
    .bind(fx.company_id).bind(foreign_contract_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "variation must reject a foreign contract");
    sqlx::query("ROLLBACK TO SAVEPOINT variation_foreign_contract").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT compliance_foreign_contractor").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.compliance_document
            (company_id, contractor_id, doc_type, reference)
        VALUES ($1, $2, 'LICENSE', 'FOREIGN-REF')
        "#,
    )
    .bind(fx.company_id).bind(foreign_contractor_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "compliance document must reject a foreign contractor");
    sqlx::query("ROLLBACK TO SAVEPOINT compliance_foreign_contractor").execute(&mut *tx).await.expect("rollback");

    let local_cash_id = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await.expect("resolve local cash account").id;

    sqlx::query("SAVEPOINT advance_foreign_contractor").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.contractor_advance
            (company_id, contractor_id, contract_id, project_id, advance_no,
             advance_date, amount_minor, cash_account_id)
        VALUES ($1, $2, $3, $4, $5, DATE '2026-01-15', 1000, $6)
        "#,
    )
    .bind(fx.company_id).bind(foreign_contractor_id).bind(local_contract_id)
    .bind(fx.project_id).bind(format!("BAD-ADV-C-{}", Uuid::now_v7().simple()))
    .bind(local_cash_id).execute(&mut *tx).await;
    assert!(invalid.is_err(), "advance must reject a foreign contractor");
    sqlx::query("ROLLBACK TO SAVEPOINT advance_foreign_contractor").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT advance_foreign_project").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.contractor_advance
            (company_id, contractor_id, project_id, advance_no,
             advance_date, amount_minor, cash_account_id)
        VALUES ($1, $2, $3, $4, DATE '2026-01-15', 1000, $5)
        "#,
    )
    .bind(fx.company_id).bind(local_contractor_id).bind(foreign_project_id)
    .bind(format!("BAD-ADV-P-{}", Uuid::now_v7().simple()))
    .bind(local_cash_id).execute(&mut *tx).await;
    assert!(invalid.is_err(), "advance must reject a foreign project");
    sqlx::query("ROLLBACK TO SAVEPOINT advance_foreign_project").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT advance_foreign_account").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.contractor_advance
            (company_id, contractor_id, project_id, advance_no,
             advance_date, amount_minor, cash_account_id)
        VALUES ($1, $2, $3, $4, DATE '2026-01-15', 1000, $5)
        "#,
    )
    .bind(fx.company_id).bind(local_contractor_id).bind(fx.project_id)
    .bind(format!("BAD-ADV-A-{}", Uuid::now_v7().simple()))
    .bind(foreign_account_id).execute(&mut *tx).await;
    assert!(invalid.is_err(), "advance must reject a foreign cash account");
    sqlx::query("ROLLBACK TO SAVEPOINT advance_foreign_account").execute(&mut *tx).await.expect("rollback");

    // Valid same-company parent relationships continue to work.
    sqlx::query(
        r#"
        INSERT INTO contractors.contract_variation
            (company_id, contract_id, variation_no, description, amount_minor)
        VALUES ($1, $2, 'V-VALID', 'Valid local variation', 100)
        "#,
    )
    .bind(fx.company_id).bind(local_contract_id)
    .execute(&mut *tx).await.expect("insert valid local variation");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn claims_and_claim_children_cannot_cross_company_boundaries() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, $2, 'AFN') RETURNING id",
    )
    .bind(format!("FOREIGN-CLAIM-{}", Uuid::now_v7().simple()))
    .bind("Foreign Claim Tenant")
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign company");

    let local_partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'COMPANY', 'Claim Local Contractor') RETURNING id",
    )
    .bind(fx.company_id)
    .fetch_one(&mut *tx).await.expect("local partner");
    let foreign_partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'COMPANY', 'Claim Foreign Contractor') RETURNING id",
    )
    .bind(foreign_company_id)
    .fetch_one(&mut *tx).await.expect("foreign partner");

    let local_contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Claim Local Contractor', $3) RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("CLC-{}", Uuid::now_v7().simple()))
    .bind(local_partner_id)
    .fetch_one(&mut *tx).await.expect("local contractor");
    let foreign_contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Claim Foreign Contractor', $3) RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("CFC-{}", Uuid::now_v7().simple()))
    .bind(foreign_partner_id)
    .fetch_one(&mut *tx).await.expect("foreign contractor");

    let foreign_project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Foreign Claim Project', 'AFN') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FCP-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign project");
    let foreign_cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Foreign Claim Cost Center') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FCCC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign cost center");
    let foreign_account_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO accounting.account
            (company_id, code, name, root_type, account_type, normal_balance, currency)
        VALUES ($1, $2, 'Foreign claim account', 'EXPENSE', 'GENERAL', 'DEBIT', 'AFN')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id)
    .bind(format!("FCLA-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign account");

    let local_contract_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, $4, 'Local claim contract', DATE '2026-01-01')
        RETURNING id
        "#,
    )
    .bind(fx.company_id).bind(local_contractor_id).bind(fx.project_id)
    .bind(format!("LCC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("local contract");
    let foreign_contract_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date)
        VALUES ($1, $2, $3, $4, 'Foreign claim contract', DATE '2026-01-01')
        RETURNING id
        "#,
    )
    .bind(foreign_company_id).bind(foreign_contractor_id).bind(foreign_project_id)
    .bind(format!("FCC-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign contract");

    let claim_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO contractors.claim
            (company_id, claim_no, contract_id, contractor_id, project_id,
             cost_center_id, period_start, period_end, gross_minor)
        VALUES ($1, $2, $3, $4, $5, $6, DATE '2026-01-01', DATE '2026-01-31', 1000)
        RETURNING id
        "#,
    )
    .bind(fx.company_id)
    .bind(format!("CLM-{}", Uuid::now_v7().simple()))
    .bind(local_contract_id)
    .bind(local_contractor_id)
    .bind(fx.project_id)
    .bind(fx.cost_center_id)
    .fetch_one(&mut *tx).await.expect("valid local claim");

    // A claim cannot combine a local company_id with a foreign contract.
    sqlx::query("SAVEPOINT claim_foreign_contract").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.claim
            (company_id, claim_no, contract_id, contractor_id, project_id, period_start, period_end)
        VALUES ($1, $2, $3, $4, $5, DATE '2026-01-01', DATE '2026-01-31')
        "#,
    )
    .bind(fx.company_id).bind(format!("BAD-CLM-C-{}", Uuid::now_v7().simple()))
    .bind(foreign_contract_id).bind(local_contractor_id).bind(fx.project_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "claim must reject a foreign contract");
    sqlx::query("ROLLBACK TO SAVEPOINT claim_foreign_contract").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT claim_foreign_contractor").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.claim
            (company_id, claim_no, contract_id, contractor_id, project_id, period_start, period_end)
        VALUES ($1, $2, $3, $4, $5, DATE '2026-01-01', DATE '2026-01-31')
        "#,
    )
    .bind(fx.company_id).bind(format!("BAD-CLM-CO-{}", Uuid::now_v7().simple()))
    .bind(local_contract_id).bind(foreign_contractor_id).bind(fx.project_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "claim must reject a foreign contractor");
    sqlx::query("ROLLBACK TO SAVEPOINT claim_foreign_contractor").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT claim_foreign_project").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO contractors.claim
            (company_id, claim_no, contract_id, contractor_id, project_id, period_start, period_end)
        VALUES ($1, $2, $3, $4, $5, DATE '2026-01-01', DATE '2026-01-31')
        "#,
    )
    .bind(fx.company_id).bind(format!("BAD-CLM-P-{}", Uuid::now_v7().simple()))
    .bind(local_contract_id).bind(local_contractor_id).bind(foreign_project_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "claim must reject a foreign project");
    sqlx::query("ROLLBACK TO SAVEPOINT claim_foreign_project").execute(&mut *tx).await.expect("rollback");

    // Both child tables carry parent-derived company ownership and independently
    // reject foreign account and cost-center dimensions.
    let local_account_id = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::ConstructionCostMaterials)
        .await.expect("local expense account").id;

    sqlx::query(
        r#"
        INSERT INTO contractors.claim_line
            (company_id, claim_id, line_no, account_id, amount_minor, cost_center_id)
        VALUES ($1, $2, 1, $3, 1000, $4)
        "#,
    )
    .bind(fx.company_id).bind(claim_id).bind(local_account_id).bind(fx.cost_center_id)
    .execute(&mut *tx).await.expect("valid same-company claim line");

    sqlx::query("SAVEPOINT claim_line_foreign_account").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO contractors.claim_line (company_id, claim_id, line_no, account_id, amount_minor) VALUES ($1, $2, 2, $3, 100)",
    )
    .bind(fx.company_id).bind(claim_id).bind(foreign_account_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "claim line must reject a foreign account");
    sqlx::query("ROLLBACK TO SAVEPOINT claim_line_foreign_account").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT claim_line_foreign_cost_center").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO contractors.claim_line (company_id, claim_id, line_no, account_id, amount_minor, cost_center_id) VALUES ($1, $2, 2, $3, 100, $4)",
    )
    .bind(fx.company_id).bind(claim_id).bind(local_account_id).bind(foreign_cost_center_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "claim line must reject a foreign cost center");
    sqlx::query("ROLLBACK TO SAVEPOINT claim_line_foreign_cost_center").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT claim_deduction_foreign_account").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO contractors.claim_deduction (company_id, claim_id, line_no, account_id, amount_minor) VALUES ($1, $2, 1, $3, 100)",
    )
    .bind(fx.company_id).bind(claim_id).bind(foreign_account_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "claim deduction must reject a foreign account");
    sqlx::query("ROLLBACK TO SAVEPOINT claim_deduction_foreign_account").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT claim_deduction_foreign_cost_center").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO contractors.claim_deduction (company_id, claim_id, line_no, account_id, amount_minor, cost_center_id) VALUES ($1, $2, 1, $3, 100, $4)",
    )
    .bind(fx.company_id).bind(claim_id).bind(local_account_id).bind(foreign_cost_center_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "claim deduction must reject a foreign cost center");
    sqlx::query("ROLLBACK TO SAVEPOINT claim_deduction_foreign_cost_center").execute(&mut *tx).await.expect("rollback");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn payroll_employee_and_run_children_cannot_cross_company_boundaries() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, 'Foreign Payroll Tenant', 'AFN') RETURNING id",
    )
    .bind(format!("FPT-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign company");
    let foreign_project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency) VALUES ($1, $2, 'Foreign Payroll Project', 'AFN') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FPP-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign project");
    let foreign_employee_id: Uuid = sqlx::query_scalar(
        "INSERT INTO payroll.employee (company_id, code, full_name, salary_minor, currency, project_id) VALUES ($1, $2, 'Foreign Payroll Employee', 10000, 'AFN', $3) RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("FPE-{}", Uuid::now_v7().simple()))
    .bind(foreign_project_id)
    .fetch_one(&mut *tx).await.expect("foreign employee");

    let local_employee_id: Uuid = sqlx::query_scalar(
        "INSERT INTO payroll.employee (company_id, code, full_name, salary_minor, currency, project_id) VALUES ($1, $2, 'Local Payroll Employee', 10000, 'AFN', $3) RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("LPE-{}", Uuid::now_v7().simple()))
    .bind(fx.project_id)
    .fetch_one(&mut *tx).await.expect("local employee");

    let run_id: Uuid = sqlx::query_scalar(
        "INSERT INTO payroll.payroll_run (company_id, run_no, period_start, period_end, gross_minor, net_minor) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-01-31', 10000, 10000) RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("PR-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("local payroll run");

    // A valid same-company payroll line is accepted; its tenant is derived
    // from the parent run when omitted by a legacy/internal caller.
    let valid_line_id: Uuid = sqlx::query_scalar(
        "INSERT INTO payroll.payroll_line (run_id, employee_id, project_id, gross_minor, net_minor) VALUES ($1, $2, $3, 10000, 10000) RETURNING id",
    )
    .bind(run_id).bind(local_employee_id).bind(fx.project_id)
    .fetch_one(&mut *tx).await.expect("valid local payroll line");

    let derived_company: Uuid = sqlx::query_scalar(
        "SELECT company_id FROM payroll.payroll_line WHERE id = $1",
    ).bind(valid_line_id).fetch_one(&mut *tx).await.expect("derived line tenant");
    assert_eq!(derived_company, fx.company_id);

    sqlx::query("SAVEPOINT payroll_line_foreign_employee").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO payroll.payroll_line (run_id, employee_id, project_id, gross_minor, net_minor) VALUES ($1, $2, $3, 10000, 10000)",
    )
    .bind(run_id).bind(foreign_employee_id).bind(fx.project_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "payroll line must reject a foreign-company employee");
    sqlx::query("ROLLBACK TO SAVEPOINT payroll_line_foreign_employee").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT payroll_line_foreign_project").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO payroll.payroll_line (run_id, employee_id, project_id, gross_minor, net_minor) VALUES ($1, $2, $3, 10000, 10000)",
    )
    .bind(run_id).bind(local_employee_id).bind(foreign_project_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "payroll line must reject a foreign-company project");
    sqlx::query("ROLLBACK TO SAVEPOINT payroll_line_foreign_project").execute(&mut *tx).await.expect("rollback");

    sqlx::query("SAVEPOINT payroll_employee_foreign_project").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO payroll.employee (company_id, code, full_name, salary_minor, currency, project_id) VALUES ($1, $2, 'Invalid Employee', 10000, 'AFN', $3)",
    )
    .bind(fx.company_id).bind(format!("BAD-EMP-{}", Uuid::now_v7().simple())).bind(foreign_project_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "employee must reject a foreign-company default project");
    sqlx::query("ROLLBACK TO SAVEPOINT payroll_employee_foreign_project").execute(&mut *tx).await.expect("rollback");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn inventory_and_procurement_references_cannot_cross_company_boundaries() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name, base_currency) VALUES ($1, 'Foreign Inventory Tenant', 'AFN') RETURNING id",
    )
    .bind(format!("FIT-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign company");

    let local_partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, display_name) VALUES ($1, 'Local Supplier') RETURNING id",
    )
    .bind(fx.company_id).fetch_one(&mut *tx).await.expect("local business partner");
    let foreign_partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, display_name) VALUES ($1, 'Foreign Supplier') RETURNING id",
    )
    .bind(foreign_company_id).fetch_one(&mut *tx).await.expect("foreign business partner");

    let local_supplier_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.supplier (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Local Supplier', $3) RETURNING id",
    )
    .bind(fx.company_id).bind(format!("LS-{}", Uuid::now_v7().simple())).bind(local_partner_id)
    .fetch_one(&mut *tx).await.expect("local supplier");
    let foreign_supplier_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.supplier (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Foreign Supplier', $3) RETURNING id",
    )
    .bind(foreign_company_id).bind(format!("FS-{}", Uuid::now_v7().simple())).bind(foreign_partner_id)
    .fetch_one(&mut *tx).await.expect("foreign supplier");

    let local_item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name) VALUES ($1, $2, 'Local Item') RETURNING id",
    )
    .bind(fx.company_id).bind(format!("LI-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("local item");
    let foreign_item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name) VALUES ($1, $2, 'Foreign Item') RETURNING id",
    )
    .bind(foreign_company_id).bind(format!("FI-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign item");

    let local_warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name, project_id, cost_center_id) VALUES ($1, $2, 'Local Warehouse', $3, $4) RETURNING id",
    )
    .bind(fx.company_id).bind(format!("LW-{}", Uuid::now_v7().simple()))
    .bind(fx.project_id).bind(fx.cost_center_id)
    .fetch_one(&mut *tx).await.expect("local warehouse");
    let foreign_warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Foreign Warehouse') RETURNING id",
    )
    .bind(foreign_company_id).bind(format!("FW-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("foreign warehouse");

    let local_po_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.purchase_order (company_id, po_no, supplier_id, project_id, cost_center_id, order_date) VALUES ($1, $2, $3, $4, $5, DATE '2026-01-01') RETURNING id",
    )
    .bind(fx.company_id).bind(format!("LPO-{}", Uuid::now_v7().simple()))
    .bind(local_supplier_id).bind(fx.project_id).bind(fx.cost_center_id)
    .fetch_one(&mut *tx).await.expect("local purchase order");

    // A tenant cannot place a purchase order with another company's supplier.
    sqlx::query("SAVEPOINT po_foreign_supplier").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO procurement.purchase_order (company_id, po_no, supplier_id, order_date) VALUES ($1, $2, $3, DATE '2026-01-01')",
    )
    .bind(fx.company_id).bind(format!("BAD-PO-{}", Uuid::now_v7().simple()))
    .bind(foreign_supplier_id).execute(&mut *tx).await;
    assert!(invalid.is_err(), "purchase order must reject a foreign-company supplier");
    sqlx::query("ROLLBACK TO SAVEPOINT po_foreign_supplier").execute(&mut *tx).await.expect("rollback");

    // Purchase-order lines cannot pull inventory items across tenants.
    sqlx::query("SAVEPOINT po_line_foreign_item").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO procurement.purchase_order_line (company_id, po_id, line_no, item_id, description, quantity, unit_price, line_total_minor) VALUES ($1, $2, 1, $3, 'Foreign item', 1, 100, 100)",
    )
    .bind(fx.company_id).bind(local_po_id).bind(foreign_item_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "purchase-order line must reject a foreign-company item");
    sqlx::query("ROLLBACK TO SAVEPOINT po_line_foreign_item").execute(&mut *tx).await.expect("rollback");

    // The stock ledger must not attach a foreign item to a local warehouse.
    sqlx::query("SAVEPOINT stock_move_foreign_item").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        r#"
        INSERT INTO inventory.stock_move
            (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
             quantity, unit_cost, value_minor, source_type, source_id, description)
        VALUES ($1, $2, DATE '2026-01-01', $3, $4, 'RECEIPT',
                1, 100, 100, 'TENANT_TEST', $5, 'Foreign item test')
        "#,
    )
    .bind(fx.company_id).bind(format!("BAD-MOVE-{}", Uuid::now_v7().simple()))
    .bind(foreign_item_id).bind(local_warehouse_id).bind(Uuid::now_v7())
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "stock move must reject a foreign-company item");
    sqlx::query("ROLLBACK TO SAVEPOINT stock_move_foreign_item").execute(&mut *tx).await.expect("rollback");

    // Goods receipts cannot use a warehouse owned by another company.
    sqlx::query("SAVEPOINT grn_foreign_warehouse").execute(&mut *tx).await.expect("savepoint");
    let invalid = sqlx::query(
        "INSERT INTO procurement.goods_receipt (company_id, grn_no, supplier_id, warehouse_id, receipt_date, total_value_minor) VALUES ($1, $2, $3, $4, DATE '2026-01-01', 100)",
    )
    .bind(fx.company_id).bind(format!("BAD-GRN-{}", Uuid::now_v7().simple()))
    .bind(local_supplier_id).bind(foreign_warehouse_id)
    .execute(&mut *tx).await;
    assert!(invalid.is_err(), "goods receipt must reject a foreign-company warehouse");
    sqlx::query("ROLLBACK TO SAVEPOINT grn_foreign_warehouse").execute(&mut *tx).await.expect("rollback");

    // Same-company records remain valid after the tenant constraints are added.
    sqlx::query(
        "INSERT INTO procurement.purchase_order_line (company_id, po_id, line_no, item_id, description, quantity, unit_price, line_total_minor) VALUES ($1, $2, 1, $3, 'Local item', 1, 100, 100)",
    )
    .bind(fx.company_id).bind(local_po_id).bind(local_item_id)
    .execute(&mut *tx).await.expect("valid local purchase-order line");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn fixed_assets_and_depreciation_reject_cross_company_references() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let local = seed(&mut *tx).await;
    let foreign = seed(&mut *tx).await;

    let local_category: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.asset_category (company_id, code, name, useful_life_months) VALUES ($1, $2, 'Local machinery', 60) RETURNING id",
    )
    .bind(local.company_id)
    .bind(format!("CAT-L-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert local asset category");
    let foreign_category: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.asset_category (company_id, code, name, useful_life_months) VALUES ($1, $2, 'Foreign machinery', 60) RETURNING id",
    )
    .bind(foreign.company_id)
    .bind(format!("CAT-F-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign asset category");

    let local_cash = accounts::resolve_role(&mut *tx, local.company_id, AccountRole::Cash)
        .await.expect("local cash account");
    let foreign_cash = accounts::resolve_role(&mut *tx, foreign.company_id, AccountRole::Cash)
        .await.expect("foreign cash account");

    let local_asset: Uuid = sqlx::query_scalar(
        r#"INSERT INTO assets.fixed_asset
           (company_id, asset_no, name, category_id, acquisition_date, cost_minor,
            useful_life_months, cash_account_id, created_by)
           VALUES ($1, $2, 'Local excavator', $3, DATE '2026-01-01', 600000,
                   60, $4, $5) RETURNING id"#,
    )
    .bind(local.company_id)
    .bind(format!("FA-L-{}", Uuid::now_v7().simple()))
    .bind(local_category)
    .bind(local_cash.id)
    .bind(local.user_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert local fixed asset");
    let foreign_asset: Uuid = sqlx::query_scalar(
        r#"INSERT INTO assets.fixed_asset
           (company_id, asset_no, name, category_id, acquisition_date, cost_minor,
            useful_life_months, cash_account_id, created_by)
           VALUES ($1, $2, 'Foreign excavator', $3, DATE '2026-01-01', 600000,
                   60, $4, $5) RETURNING id"#,
    )
    .bind(foreign.company_id)
    .bind(format!("FA-F-{}", Uuid::now_v7().simple()))
    .bind(foreign_category)
    .bind(foreign_cash.id)
    .bind(foreign.user_id)
    .fetch_one(&mut *tx)
    .await
    .expect("insert foreign fixed asset");

    sqlx::query("SAVEPOINT fixed_asset_foreign_category")
        .execute(&mut *tx).await.expect("savepoint");
    let invalid_asset = sqlx::query(
        r#"INSERT INTO assets.fixed_asset
           (company_id, asset_no, name, category_id, acquisition_date, cost_minor,
            useful_life_months, cash_account_id)
           VALUES ($1, $2, 'Invalid cross-company asset', $3, DATE '2026-01-01',
                   100000, 60, $4)"#,
    )
    .bind(local.company_id)
    .bind(format!("FA-BAD-{}", Uuid::now_v7().simple()))
    .bind(foreign_category)
    .bind(local_cash.id)
    .execute(&mut *tx).await;
    assert!(invalid_asset.is_err(), "fixed asset must reject a foreign-company category");
    sqlx::query("ROLLBACK TO SAVEPOINT fixed_asset_foreign_category")
        .execute(&mut *tx).await.expect("rollback to savepoint");

    let local_run: Uuid = sqlx::query_scalar(
        r#"INSERT INTO assets.depreciation_run
           (company_id, run_no, period_start, period_end, total_minor)
           VALUES ($1, $2, DATE '2026-01-01', DATE '2026-01-31', 10000) RETURNING id"#,
    )
    .bind(local.company_id)
    .bind(format!("DEP-L-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert local depreciation run");
    let foreign_run: Uuid = sqlx::query_scalar(
        r#"INSERT INTO assets.depreciation_run
           (company_id, run_no, period_start, period_end, total_minor)
           VALUES ($1, $2, DATE '2026-01-01', DATE '2026-01-31', 10000) RETURNING id"#,
    )
    .bind(foreign.company_id)
    .bind(format!("DEP-F-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert foreign depreciation run");

    sqlx::query("SAVEPOINT depreciation_line_foreign_asset")
        .execute(&mut *tx).await.expect("savepoint");
    let invalid_line = sqlx::query(
        "INSERT INTO assets.depreciation_line (company_id, run_id, asset_id, amount_minor, accumulated_after_minor) VALUES ($1, $2, $3, 1000, 1000)",
    )
    .bind(local.company_id).bind(local_run).bind(foreign_asset)
    .execute(&mut *tx).await;
    assert!(invalid_line.is_err(), "depreciation line must reject a foreign-company asset");
    sqlx::query("ROLLBACK TO SAVEPOINT depreciation_line_foreign_asset")
        .execute(&mut *tx).await.expect("rollback to savepoint");

    sqlx::query("SAVEPOINT depreciation_line_foreign_run")
        .execute(&mut *tx).await.expect("savepoint");
    let invalid_run = sqlx::query(
        "INSERT INTO assets.depreciation_line (company_id, run_id, asset_id, amount_minor, accumulated_after_minor) VALUES ($1, $2, $3, 1000, 1000)",
    )
    .bind(local.company_id).bind(foreign_run).bind(local_asset)
    .execute(&mut *tx).await;
    assert!(invalid_run.is_err(), "depreciation line must reject a foreign-company run");
    sqlx::query("ROLLBACK TO SAVEPOINT depreciation_line_foreign_run")
        .execute(&mut *tx).await.expect("rollback to savepoint");

    sqlx::query(
        "INSERT INTO assets.depreciation_line (company_id, run_id, asset_id, amount_minor, accumulated_after_minor) VALUES ($1, $2, $3, 1000, 1000)",
    )
    .bind(local.company_id).bind(local_run).bind(local_asset)
    .execute(&mut *tx).await.expect("valid same-company depreciation line");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn equipment_issues_require_same_company_asset_and_stock_issue() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let local = seed(&mut *tx).await;
    let foreign = seed(&mut *tx).await;

    async fn create_asset(
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        fx: &Fixture,
        label: &str,
    ) -> Uuid {
        let category: Uuid = sqlx::query_scalar(
            "INSERT INTO assets.asset_category (company_id, code, name, useful_life_months) VALUES ($1, $2, 'Equipment', 60) RETURNING id",
        )
        .bind(fx.company_id)
        .bind(format!("EQ-CAT-{label}-{}", Uuid::now_v7().simple()))
        .fetch_one(&mut **tx).await.expect("insert equipment category");
        let cash = accounts::resolve_role(&mut **tx, fx.company_id, AccountRole::Cash)
            .await.expect("cash account");
        sqlx::query_scalar(
            r#"INSERT INTO assets.fixed_asset
               (company_id, asset_no, name, category_id, acquisition_date,
                cost_minor, useful_life_months, cash_account_id, created_by)
               VALUES ($1, $2, $3, $4, DATE '2026-01-01', 500000, 60, $5, $6)
               RETURNING id"#,
        )
        .bind(fx.company_id)
        .bind(format!("EQ-{label}-{}", Uuid::now_v7().simple()))
        .bind(format!("{label} excavator"))
        .bind(category)
        .bind(cash.id)
        .bind(fx.user_id)
        .fetch_one(&mut **tx).await.expect("insert equipment asset")
    }

    async fn create_stock_issue(
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        fx: &Fixture,
        label: &str,
    ) -> Uuid {
        let item_id: Uuid = sqlx::query_scalar(
            "INSERT INTO inventory.item (company_id, code, name, category, unit, inventory_role) VALUES ($1, $2, 'Diesel', 'FUEL', 'L', 'FUEL') RETURNING id",
        )
        .bind(fx.company_id)
        .bind(format!("EQ-FUEL-{label}-{}", Uuid::now_v7().simple()))
        .fetch_one(&mut **tx).await.expect("insert fuel item");
        let warehouse_id: Uuid = sqlx::query_scalar(
            "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Fuel store') RETURNING id",
        )
        .bind(fx.company_id)
        .bind(format!("EQ-WH-{label}-{}", Uuid::now_v7().simple()))
        .fetch_one(&mut **tx).await.expect("insert warehouse");
        let source_id = Uuid::now_v7();
        let journal = posting::post(
            &mut **tx,
            fx.user_id,
            &JournalCommand {
                company_id: fx.company_id,
                journal_type: JournalType::Stock,
                posting_date: NaiveDate::from_ymd_opt(2026, 2, 1).expect("valid posting date"),
                source_type: "EQUIPMENT_TEST".to_string(),
                source_id,
                reversal_of_id: None,
                description: "Diesel issued to equipment".to_string(),
                currency: Currency::AFN,
                lines: expense_lines(
                    fx,
                    5000,
                    AccountRole::ConstructionCostFuel,
                    AccountRole::InventoryFuel,
                ),
            },
        )
        .await
        .expect("post stock issue journal");
        sqlx::query_scalar(
            r#"INSERT INTO inventory.stock_move
               (company_id, move_no, move_date, item_id, warehouse_id,
                movement_type, quantity, value_minor, journal_id, source_type, source_id, description)
               VALUES ($1, $2, DATE '2026-02-01', $3, $4, 'ISSUE', -10, -5000, $5,
                       'EQUIPMENT_TEST', $6, 'Diesel issued to equipment')
               RETURNING id"#,
        )
        .bind(fx.company_id)
        .bind(format!("EQ-SM-{label}-{}", Uuid::now_v7().simple()))
        .bind(item_id)
        .bind(warehouse_id)
        .bind(journal.entry.id)
        .bind(source_id)
        .fetch_one(&mut **tx).await.expect("insert stock issue")
    }

    let local_asset = create_asset(&mut tx, &local, "LOCAL").await;
    let foreign_asset = create_asset(&mut tx, &foreign, "FOREIGN").await;
    let local_move = create_stock_issue(&mut tx, &local, "LOCAL").await;
    let foreign_move = create_stock_issue(&mut tx, &foreign, "FOREIGN").await;

    sqlx::query(
        r#"INSERT INTO inventory.equipment_issue
           (company_id, stock_move_id, fixed_asset_id, issue_date,
            usage_kind, usage_reading, usage_delta, settlement_mode, notes)
           VALUES ($1, $2, $3, DATE '2026-02-01', 'HOURS', 1250.5, 4.0,
                   'PROJECT_COST', 'Valid same-company fuel issue')"#,
    )
    .bind(local.company_id).bind(local_move).bind(local_asset)
    .execute(&mut *tx).await.expect("insert valid equipment issue");

    sqlx::query("SAVEPOINT equipment_issue_duplicate_move")
        .execute(&mut *tx).await.expect("savepoint");
    let duplicate_move = sqlx::query(
        r#"INSERT INTO inventory.equipment_issue
           (company_id, stock_move_id, fixed_asset_id, issue_date)
           VALUES ($1, $2, $3, DATE '2026-02-01')"#,
    )
    .bind(local.company_id).bind(local_move).bind(local_asset)
    .execute(&mut *tx).await;
    assert!(duplicate_move.is_err(), "a stock movement can only be assigned to one equipment issue");
    sqlx::query("ROLLBACK TO SAVEPOINT equipment_issue_duplicate_move")
        .execute(&mut *tx).await.expect("rollback savepoint");

    sqlx::query("SAVEPOINT equipment_issue_foreign_asset")
        .execute(&mut *tx).await.expect("savepoint");
    let bad_asset = sqlx::query(
        r#"INSERT INTO inventory.equipment_issue
           (company_id, stock_move_id, fixed_asset_id, issue_date)
           VALUES ($1, $2, $3, DATE '2026-02-01')"#,
    )
    .bind(local.company_id).bind(local_move).bind(foreign_asset)
    .execute(&mut *tx).await;
    assert!(bad_asset.is_err(), "equipment issue must reject a foreign-company asset");
    sqlx::query("ROLLBACK TO SAVEPOINT equipment_issue_foreign_asset")
        .execute(&mut *tx).await.expect("rollback savepoint");

    sqlx::query("SAVEPOINT equipment_issue_foreign_move")
        .execute(&mut *tx).await.expect("savepoint");
    let bad_move = sqlx::query(
        r#"INSERT INTO inventory.equipment_issue
           (company_id, stock_move_id, fixed_asset_id, issue_date)
           VALUES ($1, $2, $3, DATE '2026-02-01')"#,
    )
    .bind(local.company_id).bind(foreign_move).bind(local_asset)
    .execute(&mut *tx).await;
    assert!(bad_move.is_err(), "equipment issue must reject a foreign-company stock movement");
    sqlx::query("ROLLBACK TO SAVEPOINT equipment_issue_foreign_move")
        .execute(&mut *tx).await.expect("rollback savepoint");

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn equipment_issue_blocks_stock_journal_reversal_in_service_and_database() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;

    let category: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.asset_category (company_id, code, name, useful_life_months) VALUES ($1, $2, 'Equipment', 60) RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("REV-EQ-CAT-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert equipment category");
    let cash = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await.expect("cash account");
    let asset_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO assets.fixed_asset
           (company_id, asset_no, name, category_id, acquisition_date,
            cost_minor, useful_life_months, cash_account_id, created_by)
           VALUES ($1, $2, 'Reversal guard excavator', $3, DATE '2026-01-01',
                   500000, 60, $4, $5)
           RETURNING id"#,
    )
    .bind(fx.company_id)
    .bind(format!("REV-EQ-{}", Uuid::now_v7().simple()))
    .bind(category)
    .bind(cash.id)
    .bind(fx.user_id)
    .fetch_one(&mut *tx).await.expect("insert equipment asset");

    let item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, category, unit, inventory_role) VALUES ($1, $2, 'Diesel', 'FUEL', 'L', 'FUEL') RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("REV-EQ-FUEL-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert fuel item");
    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Reversal guard store') RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("REV-EQ-WH-{}", Uuid::now_v7().simple()))
    .fetch_one(&mut *tx).await.expect("insert warehouse");

    let source_id = Uuid::now_v7();
    let journal = posting::post(
        &mut *tx,
        fx.user_id,
        &JournalCommand {
            company_id: fx.company_id,
            journal_type: JournalType::Stock,
            posting_date: NaiveDate::from_ymd_opt(2026, 2, 1).expect("valid posting date"),
            source_type: "EQUIPMENT_REVERSAL_GUARD_TEST".to_string(),
            source_id,
            reversal_of_id: None,
            description: "Diesel issued to equipment".to_string(),
            currency: Currency::AFN,
            lines: expense_lines(
                &fx,
                5000,
                AccountRole::ConstructionCostFuel,
                AccountRole::InventoryFuel,
            ),
        },
    )
    .await
    .expect("post stock issue journal");

    let stock_move_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO inventory.stock_move
           (company_id, move_no, move_date, item_id, warehouse_id,
            movement_type, quantity, value_minor, journal_id, source_type, source_id, description)
           VALUES ($1, $2, DATE '2026-02-01', $3, $4, 'ISSUE', -10, -5000, $5,
                   'EQUIPMENT_REVERSAL_GUARD_TEST', $6, 'Diesel issued to equipment')
           RETURNING id"#,
    )
    .bind(fx.company_id)
    .bind(format!("REV-EQ-SM-{}", Uuid::now_v7().simple()))
    .bind(item_id)
    .bind(warehouse_id)
    .bind(journal.entry.id)
    .bind(source_id)
    .fetch_one(&mut *tx).await.expect("insert stock issue movement");

    sqlx::query(
        r#"INSERT INTO inventory.equipment_issue
           (company_id, stock_move_id, fixed_asset_id, issue_date, settlement_mode)
           VALUES ($1, $2, $3, DATE '2026-02-01', 'PROJECT_COST')"#,
    )
    .bind(fx.company_id)
    .bind(stock_move_id)
    .bind(asset_id)
    .execute(&mut *tx).await.expect("assign equipment issue");

    let service_reversal = posting::reverse(
        &mut *tx,
        fx.company_id,
        fx.user_id,
        journal.entry.id,
        NaiveDate::from_ymd_opt(2026, 2, 2).expect("valid reversal date"),
        "must remain linked to equipment issue",
    )
    .await;
    assert!(
        matches!(service_reversal, Err(AppError::Conflict(_))),
        "accounting service must reject reversal of an equipment issue journal: {service_reversal:?}"
    );

    sqlx::query("SAVEPOINT detach_equipment_stock_journal")
        .execute(&mut *tx).await.expect("create detach savepoint");
    let detach_journal = sqlx::query(
        "UPDATE inventory.stock_move SET journal_id = NULL WHERE company_id = $1 AND id = $2",
    )
    .bind(fx.company_id)
    .bind(stock_move_id)
    .execute(&mut *tx)
    .await;
    assert!(
        detach_journal.is_err(),
        "database must prevent detaching the posted journal from an assigned equipment stock movement"
    );
    sqlx::query("ROLLBACK TO SAVEPOINT detach_equipment_stock_journal")
        .execute(&mut *tx).await.expect("recover from expected detach rejection");

    sqlx::query("SAVEPOINT direct_journal_reversal")
        .execute(&mut *tx).await.expect("create direct reversal savepoint");
    let direct_reversal = sqlx::query(
        "UPDATE accounting.journal_entry SET status = 'REVERSED' WHERE company_id = $1 AND id = $2",
    )
    .bind(fx.company_id)
    .bind(journal.entry.id)
    .execute(&mut *tx)
    .await;
    assert!(
        direct_reversal.is_err(),
        "database trigger must reject direct reversal while an equipment issue references the journal"
    );
    sqlx::query("ROLLBACK TO SAVEPOINT direct_journal_reversal")
        .execute(&mut *tx).await.expect("recover from expected trigger rejection");

    let status: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2",
    )
    .bind(fx.company_id)
    .bind(journal.entry.id)
    .fetch_one(&mut *tx).await.expect("read original journal status");
    assert_eq!(status, "POSTED");

    let reversal_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id = $1 AND reversal_of_id = $2",
    )
    .bind(fx.company_id)
    .bind(journal.entry.id)
    .fetch_one(&mut *tx).await.expect("count reversal journals");
    assert_eq!(reversal_count, 0);

    tx.rollback().await.expect("rollback");
}


#[tokio::test]
async fn equipment_issue_deduction_can_be_released_and_resettled_with_history() {
    let Some(mut conn) = maybe_connect().await else { return };
    let mut tx = conn.begin().await.expect("begin");
    let fx = seed(&mut *tx).await;
    let suffix = Uuid::now_v7().simple().to_string();

    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', 'Equipment Lifecycle Contractor') RETURNING id",
    )
    .bind(fx.company_id)
    .fetch_one(&mut *tx).await.expect("insert contractor business partner");
    let contractor_id: Uuid = sqlx::query_scalar(
        "INSERT INTO contractors.contractor (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Equipment Lifecycle Contractor', $3) RETURNING id",
    )
    .bind(fx.company_id)
    .bind(format!("EQ-LIFE-C-{suffix}"))
    .bind(partner_id)
    .fetch_one(&mut *tx).await.expect("insert contractor");
    sqlx::query(
        "INSERT INTO core.business_partner_role (company_id, business_partner_id, role_code) VALUES ($1, $2, 'CONTRACTOR')",
    )
    .bind(fx.company_id).bind(partner_id)
    .execute(&mut *tx).await.expect("insert contractor role");
    sqlx::query(
        "INSERT INTO core.business_partner_source_link (company_id, business_partner_id, source_system, source_type, source_id, link_status) VALUES ($1, $2, 'YAKLEDGER_RUST', 'CONTRACTOR', $3, 'LINKED')",
    )
    .bind(fx.company_id).bind(partner_id).bind(contractor_id.to_string())
    .execute(&mut *tx).await.expect("insert contractor source link");

    let contract_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO contractors.contract
           (company_id, contractor_id, project_id, contract_no, title, start_date)
           VALUES ($1, $2, $3, $4, 'Equipment Lifecycle Contract', DATE '2026-01-01')
           RETURNING id"#,
    )
    .bind(fx.company_id).bind(contractor_id).bind(fx.project_id)
    .bind(format!("EQ-LIFE-CON-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert contract");

    let first_claim_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO contractors.claim
           (company_id, claim_no, contract_id, contractor_id, project_id,
            cost_center_id, period_start, period_end, gross_minor, net_minor)
           VALUES ($1, $2, $3, $4, $5, $6, DATE '2026-02-01', DATE '2026-02-28', 5000, 5000)
           RETURNING id"#,
    )
    .bind(fx.company_id).bind(format!("EQ-LIFE-CLM1-{suffix}"))
    .bind(contract_id).bind(contractor_id).bind(fx.project_id).bind(fx.cost_center_id)
    .fetch_one(&mut *tx).await.expect("insert first claim");
    let second_claim_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO contractors.claim
           (company_id, claim_no, contract_id, contractor_id, project_id,
            cost_center_id, period_start, period_end, gross_minor, net_minor)
           VALUES ($1, $2, $3, $4, $5, $6, DATE '2026-03-01', DATE '2026-03-31', 5000, 5000)
           RETURNING id"#,
    )
    .bind(fx.company_id).bind(format!("EQ-LIFE-CLM2-{suffix}"))
    .bind(contract_id).bind(contractor_id).bind(fx.project_id).bind(fx.cost_center_id)
    .fetch_one(&mut *tx).await.expect("insert second claim");

    let category_id: Uuid = sqlx::query_scalar(
        "INSERT INTO assets.asset_category (company_id, code, name, useful_life_months) VALUES ($1, $2, 'Equipment', 60) RETURNING id",
    )
    .bind(fx.company_id).bind(format!("EQ-LIFE-CAT-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert equipment category");
    let cash = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::Cash)
        .await.expect("cash account");
    let asset_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO assets.fixed_asset
           (company_id, asset_no, name, category_id, acquisition_date, cost_minor,
            useful_life_months, cash_account_id, project_id, cost_center_id, created_by)
           VALUES ($1, $2, 'Lifecycle excavator', $3, DATE '2026-01-01', 500000,
                   60, $4, $5, $6, $7) RETURNING id"#,
    )
    .bind(fx.company_id).bind(format!("EQ-LIFE-ASSET-{suffix}"))
    .bind(category_id).bind(cash.id).bind(fx.project_id).bind(fx.cost_center_id).bind(fx.user_id)
    .fetch_one(&mut *tx).await.expect("insert fixed asset");

    let item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, category, unit, inventory_role) VALUES ($1, $2, 'Diesel', 'FUEL', 'L', 'FUEL') RETURNING id",
    )
    .bind(fx.company_id).bind(format!("EQ-LIFE-ITEM-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert fuel item");
    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Lifecycle fuel store') RETURNING id",
    )
    .bind(fx.company_id).bind(format!("EQ-LIFE-WH-{suffix}"))
    .fetch_one(&mut *tx).await.expect("insert warehouse");
    let source_id = Uuid::now_v7();
    let journal = posting::post(
        &mut *tx,
        fx.user_id,
        &JournalCommand {
            company_id: fx.company_id,
            journal_type: JournalType::Stock,
            posting_date: NaiveDate::from_ymd_opt(2026, 2, 5).expect("valid date"),
            source_type: "EQUIPMENT_LIFECYCLE_TEST".to_string(),
            source_id,
            reversal_of_id: None,
            description: "Diesel consumption for excavator".to_string(),
            currency: Currency::AFN,
            lines: expense_lines(&fx, 1200, AccountRole::ConstructionCostFuel, AccountRole::InventoryFuel),
        },
    )
    .await.expect("post stock issue journal");
    let stock_move_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO inventory.stock_move
           (company_id, move_no, move_date, item_id, warehouse_id, movement_type,
            quantity, value_minor, project_id, cost_center_id, journal_id,
            source_type, source_id, description)
           VALUES ($1, $2, DATE '2026-02-05', $3, $4, 'ISSUE', -2, -1200,
                   $5, $6, $7, 'EQUIPMENT_LIFECYCLE_TEST', $8, 'Diesel for excavator')
           RETURNING id"#,
    )
    .bind(fx.company_id).bind(format!("EQ-LIFE-SM-{suffix}"))
    .bind(item_id).bind(warehouse_id).bind(fx.project_id).bind(fx.cost_center_id)
    .bind(journal.entry.id).bind(source_id)
    .fetch_one(&mut *tx).await.expect("insert stock movement");

    let issue_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO inventory.equipment_issue
           (company_id, stock_move_id, fixed_asset_id, issue_date, contractor_id,
            settlement_mode, recoverable_minor, usage_kind)
           VALUES ($1, $2, $3, DATE '2026-02-05', $4,
                   'CONTRACTOR_DEDUCTION', 1200, 'NONE')
           RETURNING id"#,
    )
    .bind(fx.company_id).bind(stock_move_id).bind(asset_id).bind(contractor_id)
    .fetch_one(&mut *tx).await.expect("insert contractor-deduction equipment issue");

    let expense_account = accounts::resolve_role(&mut *tx, fx.company_id, AccountRole::ConstructionCostFuel)
        .await.expect("resolve fuel expense account");
    sqlx::query("UPDATE inventory.equipment_issue SET settled_claim_id = $1, version = version + 1 WHERE company_id = $2 AND id = $3")
        .bind(first_claim_id).bind(fx.company_id).bind(issue_id)
        .execute(&mut *tx).await.expect("settle issue against first claim");
    sqlx::query(
        r#"INSERT INTO contractors.claim_deduction
           (company_id, claim_id, line_no, account_id, description, amount_minor,
            cost_center_id, equipment_issue_id)
           VALUES ($1, $2, 1, $3, 'Equipment diesel recovery', 1200, $4, $5)"#,
    )
    .bind(fx.company_id).bind(first_claim_id).bind(expense_account.id).bind(fx.cost_center_id).bind(issue_id)
    .execute(&mut *tx).await.expect("insert first linked claim deduction");

    // Model the atomic release/archive operation performed by reverse_claim.
    sqlx::query("UPDATE inventory.equipment_issue SET settled_claim_id = NULL, version = version + 1 WHERE company_id = $1 AND id = $2 AND settled_claim_id = $3")
        .bind(fx.company_id).bind(issue_id).bind(first_claim_id)
        .execute(&mut *tx).await.expect("release equipment issue");
    sqlx::query("UPDATE contractors.claim_deduction SET reversed_at = now() WHERE company_id = $1 AND claim_id = $2 AND equipment_issue_id = $3 AND reversed_at IS NULL")
        .bind(fx.company_id).bind(first_claim_id).bind(issue_id)
        .execute(&mut *tx).await.expect("archive first deduction");

    // A second claim may settle the same equipment issue; historical provenance remains.
    sqlx::query("UPDATE inventory.equipment_issue SET settled_claim_id = $1, version = version + 1 WHERE company_id = $2 AND id = $3 AND settled_claim_id IS NULL")
        .bind(second_claim_id).bind(fx.company_id).bind(issue_id)
        .execute(&mut *tx).await.expect("re-settle equipment issue");
    sqlx::query(
        r#"INSERT INTO contractors.claim_deduction
           (company_id, claim_id, line_no, account_id, description, amount_minor,
            cost_center_id, equipment_issue_id)
           VALUES ($1, $2, 1, $3, 'Equipment diesel recovery after reversal', 1200, $4, $5)"#,
    )
    .bind(fx.company_id).bind(second_claim_id).bind(expense_account.id).bind(fx.cost_center_id).bind(issue_id)
    .execute(&mut *tx).await.expect("insert second linked claim deduction");

    let (history_count, active_count, reversed_count): (i64, i64, i64) = sqlx::query_as(
        r#"SELECT COUNT(*)::bigint,
                  COUNT(*) FILTER (WHERE reversed_at IS NULL)::bigint,
                  COUNT(*) FILTER (WHERE reversed_at IS NOT NULL)::bigint
           FROM contractors.claim_deduction
           WHERE company_id = $1 AND equipment_issue_id = $2"#,
    )
    .bind(fx.company_id).bind(issue_id)
    .fetch_one(&mut *tx).await.expect("read equipment deduction history");
    assert_eq!(history_count, 2);
    assert_eq!(active_count, 1);
    assert_eq!(reversed_count, 1);

    let settled_claim: Uuid = sqlx::query_scalar(
        "SELECT settled_claim_id FROM inventory.equipment_issue WHERE company_id = $1 AND id = $2",
    )
    .bind(fx.company_id).bind(issue_id)
    .fetch_one(&mut *tx).await.expect("read current settlement");
    assert_eq!(settled_claim, second_claim_id);

    tx.rollback().await.expect("rollback");
}
