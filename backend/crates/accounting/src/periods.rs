//! Fiscal years and accounting periods. Posting requires an open period.

use chrono::{Datelike, NaiveDate};
use sqlx::PgConnection;
use uuid::Uuid;

use yl_core::errors::{AppError, AppResult};

use crate::model::{AccountingPeriod, FiscalYear};

pub async fn resolve(
    conn: &mut PgConnection,
    company_id: Uuid,
    posting_date: NaiveDate,
) -> AppResult<AccountingPeriod> {
    let period = sqlx::query_as::<_, AccountingPeriod>(
        r#"
        SELECT id, company_id, fiscal_year_id, period_no, start_date, end_date,
               status, closed_at, closed_by
        FROM accounting.accounting_period
        WHERE company_id = $1 AND start_date <= $2 AND end_date >= $2
        ORDER BY start_date
        LIMIT 1
        "#,
    )
    .bind(company_id)
    .bind(posting_date)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NoPeriod(posting_date.to_string()))?;

    if period.status != "OPEN" {
        return Err(AppError::PeriodClosed(format!(
            "period {} ({}) is {}",
            period.period_no,
            period.start_date,
            period.status
        )));
    }
    Ok(period)
}

/// Create a calendar fiscal year and its 12 monthly periods (idempotent).
pub async fn ensure_year(
    conn: &mut PgConnection,
    company_id: Uuid,
    year: i32,
) -> AppResult<FiscalYear> {
    let start_date = NaiveDate::from_ymd_opt(year, 1, 1)
        .ok_or_else(|| AppError::Validation(format!("invalid year {year}")))?;
    let end_date = NaiveDate::from_ymd_opt(year, 12, 31)
        .ok_or_else(|| AppError::Validation(format!("invalid year {year}")))?;
    let code = format!("FY{year}");

    sqlx::query(
        r#"
        INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date, status)
        VALUES ($1, $2, $3, $4, 'OPEN')
        ON CONFLICT (company_id, code) DO NOTHING
        "#,
    )
    .bind(company_id)
    .bind(&code)
    .bind(start_date)
    .bind(end_date)
    .execute(&mut *conn)
    .await?;

    let fiscal_year = sqlx::query_as::<_, FiscalYear>(
        r#"
        SELECT id, company_id, code, start_date, end_date, status, created_at
        FROM accounting.fiscal_year
        WHERE company_id = $1 AND code = $2
        "#,
    )
    .bind(company_id)
    .bind(&code)
    .fetch_one(&mut *conn)
    .await?;

    for month in 1..=12u32 {
        let p_start = NaiveDate::from_ymd_opt(year, month, 1).unwrap();
        let (next_year, next_month) = if month == 12 {
            (year + 1, 1)
        } else {
            (year, month + 1)
        };
        let p_end = NaiveDate::from_ymd_opt(next_year, next_month, 1).unwrap()
            - chrono::Duration::days(1);

        sqlx::query(
            r#"
            INSERT INTO accounting.accounting_period
                (company_id, fiscal_year_id, period_no, start_date, end_date, status)
            VALUES ($1, $2, $3, $4, $5, 'OPEN')
            ON CONFLICT (fiscal_year_id, period_no) DO NOTHING
            "#,
        )
        .bind(company_id)
        .bind(fiscal_year.id)
        .bind(month as i32)
        .bind(p_start)
        .bind(p_end)
        .execute(&mut *conn)
        .await?;
    }

    Ok(fiscal_year)
}

pub async fn ensure_year_for_date(
    conn: &mut PgConnection,
    company_id: Uuid,
    date: NaiveDate,
) -> AppResult<FiscalYear> {
    ensure_year(conn, company_id, date.year()).await
}

pub async fn list_years(conn: &mut PgConnection, company_id: Uuid) -> AppResult<Vec<FiscalYear>> {
    let rows = sqlx::query_as::<_, FiscalYear>(
        r#"
        SELECT id, company_id, code, start_date, end_date, status, created_at
        FROM accounting.fiscal_year
        WHERE company_id = $1
        ORDER BY start_date DESC
        "#,
    )
    .bind(company_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

pub async fn list_periods(
    conn: &mut PgConnection,
    company_id: Uuid,
    fiscal_year_id: Option<Uuid>,
) -> AppResult<Vec<AccountingPeriod>> {
    let rows = sqlx::query_as::<_, AccountingPeriod>(
        r#"
        SELECT id, company_id, fiscal_year_id, period_no, start_date, end_date,
               status, closed_at, closed_by
        FROM accounting.accounting_period
        WHERE company_id = $1
          AND ($2::uuid IS NULL OR fiscal_year_id = $2)
        ORDER BY start_date
        "#,
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

pub async fn set_status(
    conn: &mut PgConnection,
    company_id: Uuid,
    period_id: Uuid,
    status: &str,
    actor_id: Uuid,
) -> AppResult<AccountingPeriod> {
    if !matches!(status, "OPEN" | "CLOSED" | "LOCKED") {
        return Err(AppError::Validation(format!("invalid period status {status}")));
    }
    let period = sqlx::query_as::<_, AccountingPeriod>(
        r#"
        UPDATE accounting.accounting_period
        SET status = $3,
            closed_at = CASE WHEN $3 = 'OPEN' THEN NULL ELSE now() END,
            closed_by = CASE WHEN $3 = 'OPEN' THEN NULL ELSE $4 END
        WHERE company_id = $1 AND id = $2
        RETURNING id, company_id, fiscal_year_id, period_no, start_date, end_date,
                  status, closed_at, closed_by
        "#,
    )
    .bind(company_id)
    .bind(period_id)
    .bind(status)
    .bind(actor_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("period {period_id}")))?;
    Ok(period)
}
