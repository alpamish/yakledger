//! Financial statements. Every figure is derived from posted journal lines;
//! no statement reads a mutable balance column.

use chrono::NaiveDate;
use sqlx::PgConnection;
use uuid::Uuid;

use yl_core::errors::{AppError, AppResult};

use crate::model::{
    BalanceSheet, DashboardKpi, GeneralLedgerRow, IncomeStatement, ProjectPnl, ProjectPnlRow,
    StatementRow, TrialBalance, TrialBalanceRow,
};

fn checked_total(values: impl IntoIterator<Item = i64>, label: &str) -> AppResult<i64> {
    values.into_iter().try_fold(0i64, |total, value| {
        total.checked_add(value).ok_or_else(|| {
            AppError::Validation(format!("{label} total exceeds supported money range"))
        })
    })
}

fn checked_difference(left: i64, right: i64, label: &str) -> AppResult<i64> {
    left.checked_sub(right).ok_or_else(|| {
        AppError::Validation(format!("{label} exceeds supported money range"))
    })
}

fn checked_add(left: i64, right: i64, label: &str) -> AppResult<i64> {
    left.checked_add(right).ok_or_else(|| {
        AppError::Validation(format!("{label} exceeds supported money range"))
    })
}

pub async fn trial_balance(
    conn: &mut PgConnection,
    company_id: Uuid,
    from: NaiveDate,
    to: NaiveDate,
) -> AppResult<TrialBalance> {
    let rows = sqlx::query_as::<_, TrialBalanceRow>(
        r#"
        SELECT a.id AS account_id, a.code, a.name, a.root_type,
               COALESCE(b.debit_minor, 0)::bigint AS debit_minor,
               COALESCE(b.credit_minor, 0)::bigint AS credit_minor,
               (COALESCE(b.debit_minor, 0) - COALESCE(b.credit_minor, 0))::bigint AS balance_minor
        FROM accounting.account a
        LEFT JOIN (
            SELECT jl.account_id,
                   SUM(jl.debit_minor)::bigint  AS debit_minor,
                   SUM(jl.credit_minor)::bigint AS credit_minor
            FROM accounting.journal_line jl
            JOIN accounting.journal_entry je ON je.id = jl.journal_id
            WHERE je.company_id = $1
              AND je.status IN ('POSTED','REVERSED')
              AND je.posting_date BETWEEN $2 AND $3
            GROUP BY jl.account_id
        ) b ON b.account_id = a.id
        WHERE a.company_id = $1
          AND a.is_group = false
          AND (COALESCE(b.debit_minor, 0) <> 0 OR COALESCE(b.credit_minor, 0) <> 0)
        ORDER BY a.code
        "#,
    )
    .bind(company_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;

    let total_debit_minor = checked_total(rows.iter().map(|r| r.debit_minor), "trial balance debit")?;
    let total_credit_minor = checked_total(rows.iter().map(|r| r.credit_minor), "trial balance credit")?;

    Ok(TrialBalance {
        from,
        to,
        balanced: total_debit_minor == total_credit_minor,
        rows,
        total_debit_minor,
        total_credit_minor,
    })
}

async fn statement_rows(
    conn: &mut PgConnection,
    company_id: Uuid,
    from: NaiveDate,
    to: NaiveDate,
    roots: &[&str],
) -> AppResult<Vec<StatementRow>> {
    let rows = sqlx::query_as::<_, StatementRow>(
        r#"
        SELECT a.id AS account_id, a.code, a.name, a.root_type,
               (CASE
                   WHEN a.root_type = 'INCOME'
                       THEN SUM(jl.credit_minor - jl.debit_minor)
                   ELSE SUM(jl.debit_minor - jl.credit_minor)
                END)::bigint AS amount_minor
        FROM accounting.account a
        JOIN accounting.journal_line jl ON jl.account_id = a.id
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        WHERE a.company_id = $1
          AND a.is_group = false
          AND a.root_type = ANY($4)
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date BETWEEN $2 AND $3
        GROUP BY a.id, a.code, a.name, a.root_type
        HAVING SUM(jl.debit_minor) <> 0 OR SUM(jl.credit_minor) <> 0
        ORDER BY a.code
        "#,
    )
    .bind(company_id)
    .bind(from)
    .bind(to)
    .bind(roots)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

pub async fn income_statement(
    conn: &mut PgConnection,
    company_id: Uuid,
    from: NaiveDate,
    to: NaiveDate,
) -> AppResult<IncomeStatement> {
    let all = statement_rows(conn, company_id, from, to, &["INCOME", "EXPENSE"]).await?;
    let income: Vec<StatementRow> =
        all.iter().filter(|r| r.root_type == "INCOME").cloned().collect();
    let expenses: Vec<StatementRow> =
        all.iter().filter(|r| r.root_type == "EXPENSE").cloned().collect();

    let total_income_minor = checked_total(income.iter().map(|r| r.amount_minor), "income statement income")?;
    let total_expense_minor = checked_total(expenses.iter().map(|r| r.amount_minor), "income statement expense")?;

    Ok(IncomeStatement {
        from,
        to,
        income,
        expenses,
        total_income_minor,
        total_expense_minor,
        net_income_minor: checked_difference(total_income_minor, total_expense_minor, "net income")?,
    })
}

pub async fn balance_sheet(
    conn: &mut PgConnection,
    company_id: Uuid,
    as_of: NaiveDate,
) -> AppResult<BalanceSheet> {
    let rows = sqlx::query_as::<_, StatementRow>(
        r#"
        SELECT a.id AS account_id, a.code, a.name, a.root_type,
               (CASE
                   WHEN a.root_type = 'ASSET'
                       THEN SUM(jl.debit_minor - jl.credit_minor)
                   ELSE SUM(jl.credit_minor - jl.debit_minor)
                END)::bigint AS amount_minor
        FROM accounting.account a
        JOIN accounting.journal_line jl ON jl.account_id = a.id
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        WHERE a.company_id = $1
          AND a.is_group = false
          AND a.root_type IN ('ASSET','LIABILITY','EQUITY')
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date <= $2
        GROUP BY a.id, a.code, a.name, a.root_type
        HAVING SUM(jl.debit_minor) <> 0 OR SUM(jl.credit_minor) <> 0
        ORDER BY a.code
        "#,
    )
    .bind(company_id)
    .bind(as_of)
    .fetch_all(&mut *conn)
    .await?;

    let assets: Vec<StatementRow> =
        rows.iter().filter(|r| r.root_type == "ASSET").cloned().collect();
    let liabilities: Vec<StatementRow> =
        rows.iter().filter(|r| r.root_type == "LIABILITY").cloned().collect();
    let equity: Vec<StatementRow> =
        rows.iter().filter(|r| r.root_type == "EQUITY").cloned().collect();

    let current_earnings_minor = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date <= $2
          AND a.root_type IN ('INCOME','EXPENSE')
        "#,
    )
    .bind(company_id)
    .bind(as_of)
    .fetch_one(&mut *conn)
    .await?;

    let total_assets_minor = checked_total(assets.iter().map(|r| r.amount_minor), "balance sheet assets")?;
    let total_liabilities_minor = checked_total(liabilities.iter().map(|r| r.amount_minor), "balance sheet liabilities")?;
    let total_equity_minor = checked_total(equity.iter().map(|r| r.amount_minor), "balance sheet equity")?;
    let total_equity_and_earnings_minor = checked_add(total_equity_minor, current_earnings_minor, "equity and earnings")?;

    Ok(BalanceSheet {
        as_of,
        assets,
        liabilities,
        equity,
        current_earnings_minor,
        total_assets_minor,
        total_liabilities_minor,
        total_equity_minor,
        total_equity_and_earnings_minor,
        balanced: total_assets_minor == checked_add(total_liabilities_minor, total_equity_and_earnings_minor, "liabilities and equity")?,
    })
}

pub async fn project_pnl(
    conn: &mut PgConnection,
    company_id: Uuid,
    from: NaiveDate,
    to: NaiveDate,
) -> AppResult<ProjectPnl> {
    let projects = sqlx::query_as::<_, ProjectPnlRow>(
        r#"
        SELECT p.id AS project_id, p.code AS project_code, p.name AS project_name,
               COALESCE(b.income_minor, 0)::bigint AS income_minor,
               COALESCE(b.expense_minor, 0)::bigint AS expense_minor,
               (COALESCE(b.income_minor, 0) - COALESCE(b.expense_minor, 0))::bigint AS net_minor
        FROM projects.project p
        LEFT JOIN (
            SELECT jl.project_id,
                   SUM(CASE WHEN a.root_type = 'INCOME'
                            THEN jl.credit_minor - jl.debit_minor ELSE 0 END)::bigint AS income_minor,
                   SUM(CASE WHEN a.root_type = 'EXPENSE'
                            THEN jl.debit_minor - jl.credit_minor ELSE 0 END)::bigint AS expense_minor
            FROM accounting.journal_line jl
            JOIN accounting.journal_entry je ON je.id = jl.journal_id
            JOIN accounting.account a ON a.id = jl.account_id
            WHERE je.company_id = $1
              AND je.status IN ('POSTED','REVERSED')
              AND je.posting_date BETWEEN $2 AND $3
            GROUP BY jl.project_id
        ) b ON b.project_id = p.id
        WHERE p.company_id = $1
        ORDER BY p.code
        "#,
    )
    .bind(company_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;

    Ok(ProjectPnl { from, to, projects })
}

pub async fn general_ledger(
    conn: &mut PgConnection,
    company_id: Uuid,
    from: NaiveDate,
    to: NaiveDate,
    account_id: Option<Uuid>,
) -> AppResult<Vec<GeneralLedgerRow>> {
    let rows = sqlx::query_as::<_, GeneralLedgerRow>(
        r#"
        SELECT je.id AS journal_id, je.journal_no, je.posting_date, je.journal_type,
               je.status AS journal_status, je.description AS journal_description,
               jl.line_no, jl.account_id, a.code AS account_code, a.name AS account_name,
               jl.debit_minor, jl.credit_minor, jl.project_id, jl.cost_center_id,
               jl.party_type, jl.party_id, jl.description AS line_description
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date BETWEEN $2 AND $3
          AND ($4::uuid IS NULL OR jl.account_id = $4)
        ORDER BY je.posting_date, je.journal_no, jl.line_no
        "#,
    )
    .bind(company_id)
    .bind(from)
    .bind(to)
    .bind(account_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

/// Key performance indicators computed from posted GL lines.
///
/// All figures are derived from posted journal lines — no mutable balance
/// column is read. Income/expense cover the posting range; balance figures are
/// as of the `to` date (cumulative to date).
pub async fn dashboard_kpis(
    conn: &mut PgConnection,
    company_id: Uuid,
    from: NaiveDate,
    to: NaiveDate,
) -> AppResult<DashboardKpi> {
    let total_income_minor: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date BETWEEN $2 AND $3
          AND a.root_type = 'INCOME'
        "#,
    )
    .bind(company_id)
    .bind(from)
    .bind(to)
    .fetch_one(&mut *conn)
    .await?;

    let total_expense_minor: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date BETWEEN $2 AND $3
          AND a.root_type = 'EXPENSE'
        "#,
    )
    .bind(company_id)
    .bind(from)
    .bind(to)
    .fetch_one(&mut *conn)
    .await?;

    let total_assets_minor: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date <= $2
          AND a.root_type = 'ASSET'
        "#,
    )
    .bind(company_id)
    .bind(to)
    .fetch_one(&mut *conn)
    .await?;

    let total_liabilities_minor: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date <= $2
          AND a.root_type = 'LIABILITY'
        "#,
    )
    .bind(company_id)
    .bind(to)
    .fetch_one(&mut *conn)
    .await?;

    let total_equity_minor: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date <= $2
          AND a.root_type = 'EQUITY'
        "#,
    )
    .bind(company_id)
    .bind(to)
    .fetch_one(&mut *conn)
    .await?;

    let cash_balance_minor: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND je.posting_date <= $2
          AND a.root_type = 'ASSET'
          AND a.code LIKE '100%'
        "#,
    )
    .bind(company_id)
    .bind(to)
    .fetch_one(&mut *conn)
    .await?;

    Ok(DashboardKpi {
        from,
        to,
        total_income_minor,
        total_expense_minor,
        net_income_minor: checked_difference(total_income_minor, total_expense_minor, "dashboard net income")?,
        total_assets_minor,
        total_liabilities_minor,
        total_equity_minor,
        cash_balance_minor,
    })
}

#[cfg(test)]
mod checked_total_tests {
    use super::{checked_add, checked_difference, checked_total};

    #[test]
    fn report_totals_reject_i64_overflow_and_underflow() {
        assert_eq!(checked_total([10, -3, 4], "test").unwrap(), 11);
        assert!(checked_total([i64::MAX, 1], "test").is_err());
        assert!(checked_total([i64::MIN, -1], "test").is_err());
        assert!(checked_difference(i64::MIN, 1, "test").is_err());
        assert!(checked_add(i64::MAX, 1, "test").is_err());
    }
}

