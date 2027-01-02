//! Payroll: employees, advances/loans, payroll runs, accrual, and payment.
//! Posting rules follow docs/architecture/09_ACCOUNTING_ENGINE_DESIGN.md
//! sections 6.7–6.8.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};
use yl_core::{Currency, MoneyMinor};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType, PartyRef};

use crate::app::AppState;
use crate::auth_ext::{require, lock_attendance_employee_access, lock_attendance_project_memberships, require_attendance_employee_access_tx, require_company_wide_project_scope, validate_project_dimensions_in_company, CurrentUser};
use crate::routes::journals::ReverseJournal;

async fn verify_source_journal(
    tx: &mut Transaction<'_, Postgres>,
    company_id: Uuid,
    journal_id: Uuid,
    expected_source_type: &str,
    expected_source_id: Uuid,
) -> AppResult<()> {
    let identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_optional(&mut **tx)
    .await?;
    if !identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some(expected_source_type)
            && source_id == Some(expected_source_id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(format!(
            "{expected_source_type} journal identity is missing or inconsistent; manual reconciliation required"
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct EmployeeProjectAssignment {
    pub id: Uuid,
    pub company_id: Uuid,
    pub employee_id: Uuid,
    pub project_id: Uuid,
    pub start_date: NaiveDate,
    pub end_date: Option<NaiveDate>,
    pub assigned_by: Option<Uuid>,
    pub created_at: chrono::DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateEmployeeProjectAssignment {
    pub project_id: Uuid,
    pub start_date: NaiveDate,
    pub end_date: Option<NaiveDate>,
}

#[derive(Debug, Deserialize)]
pub struct EndEmployeeProjectAssignment {
    pub end_date: NaiveDate,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Employee {
    pub id: Uuid,
    pub company_id: Uuid,
    pub owner_user_id: Option<Uuid>,
    pub code: String,
    pub full_name: String,
    pub father_name: Option<String>,
    pub position: Option<String>,
    pub department: Option<String>,
    pub phone: Option<String>,
    pub national_id: Option<String>,
    pub bank_account: Option<String>,
    pub salary_minor: i64,
    pub currency: String,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub hire_date: Option<NaiveDate>,
    pub termination_date: Option<NaiveDate>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PayrollRun {
    pub id: Uuid,
    pub company_id: Uuid,
    pub run_no: String,
    pub description: Option<String>,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub status: String,
    #[sqlx(rename = "type")]
    #[serde(rename = "type")]
    pub run_type: String,
    pub days_per_month: i32,
    pub attendance_policy_version: i32,
    pub wallet_id: Option<Uuid>,
    pub gross_minor: i64,
    pub advance_offset_minor: i64,
    pub loan_offset_minor: i64,
    pub net_minor: i64,
    pub paid_minor: i64,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<chrono::DateTime<Utc>>,
    pub reversal_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PayrollLine {
    pub id: Uuid,
    pub run_id: Uuid,
    pub employee_id: Uuid,
    pub full_name: String,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub base_salary_minor: i64,
    pub salary_snapshot_minor: i64,
    pub work_days: i32,
    pub attendance_half_days: i32,
    pub allowances_minor: i64,
    pub bonuses_minor: i64,
    pub deductions_minor: i64,
    pub gross_minor: i64,
    pub advance_offset_minor: i64,
    pub loan_offset_minor: i64,
    pub net_payable_minor: i64,
    pub net_minor: i64,
    pub paid_minor: i64,
    pub payment_status: String,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct EmployeeAdvance {
    pub id: Uuid,
    pub company_id: Uuid,
    pub employee_id: Uuid,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub advance_no: String,
    pub advance_date: NaiveDate,
    pub amount_minor: i64,
    pub recovered_minor: i64,
    pub status: String,
    pub cash_account_id: Uuid,
    pub wallet_id: Option<Uuid>,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<chrono::DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub reference: Option<String>,
    pub idempotency_key: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: chrono::DateTime<Utc>,
    pub posted_at: Option<chrono::DateTime<Utc>>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct EmployeeLoan {
    pub id: Uuid,
    pub company_id: Uuid,
    pub employee_id: Uuid,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub loan_no: String,
    pub issue_date: NaiveDate,
    pub due_date: Option<NaiveDate>,
    pub principal_minor: i64,
    pub balance_minor: i64,
    pub monthly_installment_minor: Option<i64>,
    pub auto_deduct: bool,
    pub currency: String,
    pub status: String,
    pub cash_account_id: Uuid,
    pub wallet_id: Option<Uuid>,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<chrono::DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub reference: Option<String>,
    pub note: Option<String>,
    pub idempotency_key: Option<String>,
    pub created_by: Option<Uuid>,
    pub approved_by: Option<Uuid>,
    pub approved_at: Option<chrono::DateTime<Utc>>,
    pub posted_at: Option<chrono::DateTime<Utc>>,
    pub created_at: chrono::DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct EmployeeLoanRepayment {
    pub id: Uuid,
    pub company_id: Uuid,
    pub employee_loan_id: Uuid,
    pub employee_id: Uuid,
    pub repayment_no: String,
    pub repayment_date: NaiveDate,
    pub amount_minor: i64,
    pub cash_account_id: Uuid,
    pub wallet_id: Option<Uuid>,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub status: String,
    pub reference: Option<String>,
    pub note: Option<String>,
    pub idempotency_key: Option<String>,
    pub created_by: Option<Uuid>,
    pub approved_by: Option<Uuid>,
    pub approved_at: Option<chrono::DateTime<Utc>>,
    pub posted_at: Option<chrono::DateTime<Utc>>,
    pub reversed_at: Option<chrono::DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub created_at: chrono::DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PayrollPayment {
    pub id: Uuid,
    pub company_id: Uuid,
    pub payment_no: String,
    pub run_id: Uuid,
    pub employee_id: Option<Uuid>,
    pub payment_date: NaiveDate,
    pub amount_minor: i64,
    pub cash_account_id: Uuid,
    pub wallet_id: Option<Uuid>,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<chrono::DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub method: String,
    pub reference: Option<String>,
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateEmployee {
    pub code: Option<String>,
    pub full_name: String,
    pub father_name: Option<String>,
    pub position: Option<String>,
    pub department: Option<String>,
    pub phone: Option<String>,
    pub national_id: Option<String>,
    pub bank_account: Option<String>,
    pub salary_minor: i64,
    pub currency: Option<String>,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub hire_date: Option<NaiveDate>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateEmployeeAdvance {
    pub employee_id: Uuid,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub advance_date: Option<NaiveDate>,
    pub amount_minor: i64,
    pub cash_account_code: Option<String>,
    pub wallet_id: Option<Uuid>,
    pub reference: Option<String>,
    pub description: Option<String>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateEmployeeLoan {
    pub employee_id: Uuid,
    pub issue_date: Option<NaiveDate>,
    pub due_date: Option<NaiveDate>,
    pub principal_minor: i64,
    pub monthly_installment_minor: Option<i64>,
    pub auto_deduct: Option<bool>,
    pub cash_account_code: Option<String>,
    pub wallet_id: Option<Uuid>,
    pub reference: Option<String>,
    pub note: Option<String>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateEmployeeLoanRepayment {
    pub repayment_date: Option<NaiveDate>,
    pub amount_minor: i64,
    pub cash_account_code: Option<String>,
    pub wallet_id: Option<Uuid>,
    pub reference: Option<String>,
    pub note: Option<String>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct EmployeeLoanListQuery {
    pub employee_id: Option<Uuid>,
    pub status: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct EmployeeLoanRepaymentListQuery {
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct EmployeeAdvanceListQuery {
    pub employee_id: Option<Uuid>,
    pub status: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreatePayrollRun {
    pub run_no: Option<String>,
    pub description: Option<String>,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub lines: Vec<PayrollLineRequest>,
    pub run_type: Option<String>,
    pub days_per_month: Option<i32>,
    pub wallet_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct GeneratePayrollRun {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub employee_ids: Option<Vec<Uuid>>,
    pub allowances_minor: Option<i64>,
    pub bonuses_minor: Option<i64>,
    pub deductions_minor: Option<i64>,
    pub work_days: Option<i32>,
    pub days_per_month: Option<i32>,
    pub run_type: Option<String>,
    pub wallet_id: Option<Uuid>,
    pub description: Option<String>,
    pub run_no: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PayrollLineRequest {
    pub employee_id: Uuid,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub gross_minor: i64,
    pub allowances_minor: Option<i64>,
    pub bonuses_minor: Option<i64>,
    pub deductions_minor: Option<i64>,
    pub work_days: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct PayrollAction {
    pub action_date: Option<NaiveDate>,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PayPayroll {
    pub run_id: Uuid,
    pub employee_id: Option<Uuid>,
    pub payment_date: Option<NaiveDate>,
    pub amount_minor: i64,
    pub cash_account_code: Option<String>,
    pub wallet_id: Option<Uuid>,
    pub method: Option<String>,
    pub reference: Option<String>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AttendanceRecord {
    pub id: Uuid,
    pub company_id: Uuid,
    pub employee_id: Uuid,
    pub attendance_date: NaiveDate,
    pub status: String,
    pub notes: Option<String>,
    pub approval_status: String,
    pub policy_version: i32,
    pub paid_half_days: i16,
    pub created_by: Option<Uuid>,
    pub approved_by: Option<Uuid>,
    pub approved_at: Option<chrono::DateTime<Utc>>,
    pub approval_note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateAttendanceRecord {
    pub employee_id: Uuid,
    pub attendance_date: NaiveDate,
    pub status: String,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AttendanceListQuery {
    pub employee_id: Option<Uuid>,
    pub period_start: Option<NaiveDate>,
    pub period_end: Option<NaiveDate>,
    pub approval_status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AttendanceApproval {
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReviseAttendanceRecord {
    pub status: String,
    pub notes: Option<String>,
}


const ATTENDANCE_POLICY_VERSION: i32 = 1;
const ATTENDANCE_HALF_DAY_UNITS: i32 = 2;

fn new_payroll_days_per_month(requested: Option<i32>) -> AppResult<i32> {
    match requested {
        None | Some(31) => Ok(31),
        Some(_) => Err(AppError::Validation(
            "new payroll runs must use the fixed 31-day monthly basis".into(),
        )),
    }
}

fn ensure_no_pending_attendance(pending_count: i64, employee_code: &str) -> AppResult<()> {
    if pending_count > 0 {
        return Err(AppError::Conflict(format!(
            "employee {employee_code} has pending attendance records; approve or reject them before generating payroll"
        )));
    }
    Ok(())
}

fn effective_attendance_half_days(
    total_records: i64,
    approved_records: i64,
    approved_paid_half_days: i64,
    fallback_work_days: i32,
) -> AppResult<i32> {
    if total_records < 0 || approved_records < 0 || approved_records > total_records
        || approved_paid_half_days < 0 || fallback_work_days < 0
    {
        return Err(AppError::Validation("invalid attendance aggregation".into()));
    }
    // Rejected records are deliberately excluded. If no records are approved,
    // retain the explicit work-days fallback; an approved all-absent period is
    // distinct and correctly produces zero paid half-days.
    if approved_records == 0 {
        return fallback_work_days
            .checked_mul(ATTENDANCE_HALF_DAY_UNITS)
            .ok_or_else(|| AppError::Validation("attendance total overflow".into()));
    }
    i32::try_from(approved_paid_half_days)
        .map_err(|_| AppError::Validation("attendance total exceeds supported range".into()))
}

fn prorated_salary_minor(salary_minor: i64, attendance_half_days: i32, days_per_month: i32) -> AppResult<i64> {
    if salary_minor < 0 || attendance_half_days < 0 || days_per_month <= 0 {
        return Err(AppError::Validation("invalid payroll proration inputs".into()));
    }
    let denominator = (days_per_month as i128) * (ATTENDANCE_HALF_DAY_UNITS as i128);
    let numerator = (salary_minor as i128) * (attendance_half_days as i128);
    let rounded = numerator.checked_add(denominator / 2)
        .ok_or_else(|| AppError::Validation("payroll proration overflow".into()))?
        / denominator;
    i64::try_from(rounded).map_err(|_| AppError::Validation("payroll proration exceeds supported range".into()))
}

// ── Employee handlers ───────────────────────────────────────────────────────

/// Signed GL balance for an account (positive in its normal direction).
async fn account_balance(
    conn: &mut sqlx::PgConnection,
    account_id: Uuid,
) -> AppResult<i64> {
    let value = sqlx::query_scalar::<_, Option<i64>>(
        r#"
        SELECT COALESCE(SUM(CASE WHEN a.normal_balance = 'CREDIT'
                                 THEN jl.credit_minor - jl.debit_minor
                                 ELSE jl.debit_minor - jl.credit_minor END), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        JOIN accounting.account a ON a.id = jl.account_id
        WHERE jl.account_id = $1 AND je.status IN ('POSTED','REVERSED')
        "#,
    )
    .bind(account_id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(value.unwrap_or(0))
}

pub async fn create_employee(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateEmployee>,
) -> AppResult<(StatusCode, Json<Employee>)> {
    require(&user.0, "employees:create")?;

    require_company_wide_project_scope(&user.0)?;

    if payload.salary_minor < 0 {
        return Err(AppError::Validation("salary_minor must be non-negative".into()));
    }

    let mut tx = state.pool.begin().await?;
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, payload.project_id, payload.cost_center_id).await?;
    let code = match payload.code.as_deref() {
        Some(c) => c.to_string(),
        None => {
            yl_accounting::posting::next_sequence(
                &mut *tx,
                user.0.company_id,
                "employee",
                "EMP-",
                5,
            )
            .await?
        }
    };
    let currency = payload.currency.as_deref().and_then(Currency::from_code).unwrap_or(Currency::AFN);

    let employee = sqlx::query_as::<_, Employee>(
        r#"
        INSERT INTO payroll.employee
            (company_id, owner_user_id, code, full_name, father_name, position, department,
             phone, national_id, bank_account, salary_minor, currency, project_id,
             cost_center_id, hire_date, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'ACTIVE')
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(&code)
    .bind(&payload.full_name)
    .bind(&payload.father_name)
    .bind(&payload.position)
    .bind(&payload.department)
    .bind(&payload.phone)
    .bind(&payload.national_id)
    .bind(&payload.bank_account)
    .bind(payload.salary_minor)
    .bind(currency.code())
    .bind(payload.project_id)
    .bind(payload.cost_center_id)
    .bind(payload.hire_date)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(project_id) = payload.project_id {
        sqlx::query(
            r#"
            INSERT INTO payroll.employee_project_assignment
                (company_id, employee_id, project_id, start_date, assigned_by)
            VALUES ($1, $2, $3, COALESCE($4, CURRENT_DATE), $5)
            ON CONFLICT (company_id, employee_id, project_id, start_date) DO NOTHING
            "#,
        )
        .bind(user.0.company_id)
        .bind(employee.id)
        .bind(project_id)
        .bind(payload.hire_date)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(employee)))
}

pub async fn create_employee_advance(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateEmployeeAdvance>,
) -> AppResult<(StatusCode, Json<EmployeeAdvance>)> {
    require(&user.0, "cashAdvance:create")?;
    require_company_wide_project_scope(&user.0)?;

    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".into()));
    }
    if payload.cash_account_code.is_some() == payload.wallet_id.is_some() {
        return Err(AppError::Validation(
            "provide exactly one of cash_account_code or wallet_id".into(),
        ));
    }

    let date = payload.advance_date.unwrap_or_else(|| Utc::now().date_naive());
    let amount = MoneyMinor(payload.amount_minor);
    let mut tx = state.pool.begin().await?;

    if let Some(key) = payload.idempotency_key.as_deref() {
        let lock_key = format!(
            "yakledger:employee-advance-idempotency:{}:{key}",
            user.0.company_id
        );
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(lock_key)
            .execute(&mut *tx)
            .await?;
        if let Some(existing) = sqlx::query_as::<_, EmployeeAdvance>(
            "SELECT * FROM payroll.employee_advance WHERE company_id = $1 AND idempotency_key = $2",
        )
        .bind(user.0.company_id)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?
        {
            let existing_cash_code = if payload.wallet_id.is_none() {
                Some(sqlx::query_scalar::<_, String>(
                    "SELECT code FROM accounting.account WHERE company_id = $1 AND id = $2",
                )
                .bind(user.0.company_id)
                .bind(existing.cash_account_id)
                .fetch_one(&mut *tx)
                .await?)
            } else {
                None
            };
            let requested_cash_code = payload.cash_account_code.as_deref().unwrap_or("1001");
            if existing.employee_id != payload.employee_id
                || existing.amount_minor != payload.amount_minor
                || payload.advance_date.is_some_and(|requested| existing.advance_date != requested)
                || existing.wallet_id != payload.wallet_id
                || existing.reference != payload.reference
                || payload.project_id.is_some_and(|value| existing.project_id != Some(value))
                || payload.cost_center_id.is_some_and(|value| existing.cost_center_id != Some(value))
                || existing_cash_code.as_deref().is_some_and(|value| value != requested_cash_code)
            {
                return Err(AppError::Conflict("idempotency key was already used for a different employee advance".into()));
            }
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(existing)));
        }
    }

    let employee = sqlx::query_as::<_, Employee>(
        "SELECT * FROM payroll.employee WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(payload.employee_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee {}", payload.employee_id)))?;

    if employee.status == "TERMINATED" {
        return Err(AppError::Conflict("cannot issue an advance to a terminated employee".into()));
    }

    let project_id = payload.project_id.or(employee.project_id);
    let cost_center_id = payload.cost_center_id.or(employee.cost_center_id);
    if project_id.is_none() && cost_center_id.is_none() {
        return Err(AppError::MissingDimension);
    }
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, project_id, cost_center_id).await?;

    let funding = if let Some(wallet_id) = payload.wallet_id {
        let wallet = sqlx::query_as::<_, (Uuid, String, String, String)>(
            "SELECT account_id, wallet_type, status, name FROM wallets.wallet WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;
        if wallet.2 != "ACTIVE" {
            return Err(AppError::Conflict("wallet is not active".into()));
        }
        if wallet.1 == "CUSTODIAL" {
            let balance = account_balance(&mut tx, wallet.0).await?;
            if balance < amount.0 {
                return Err(AppError::Conflict(format!(
                    "wallet {} has insufficient funds ({} < {})", wallet.3, balance, amount.0
                )));
            }
        }
        (wallet.0, Some(wallet_id), wallet.1)
    } else {
        let code = payload.cash_account_code.as_deref().unwrap_or("1001");
        let account = yl_accounting::accounts::by_code(&mut *tx, user.0.company_id, code).await?;
        yl_accounting::accounts::validate_account(&account, user.0.company_id)?;
        (account.id, None, "CASH_ACCOUNT".to_string())
    };

    let advance_no = yl_accounting::posting::next_sequence(
        &mut *tx, user.0.company_id, "employee_advance", "EADV-", 6
    ).await?;
    let advance_id = Uuid::now_v7();
    let description = payload.description.clone()
        .unwrap_or_else(|| format!("Advance {advance_no} to {}", employee.full_name));
    let wallet_description = description.clone();
    let party = Some(PartyRef::Employee(employee.id));
    let dims = (project_id, cost_center_id);
    let lines = vec![
        JournalLineCommand::debit(AccountRole::EmployeeAdvance, amount)
            .with_dimensions(dims.0, dims.1)
            .with_party(party.clone())
            .with_description(description.clone()),
        JournalLineCommand::credit_account(funding.0, amount)
            .with_dimensions(dims.0, dims.1)
            .with_party(party)
            .with_description(description.clone()),
    ];
    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Advance,
        posting_date: date,
        source_type: "EMPLOYEE_ADVANCE".to_string(),
        source_id: advance_id,
        reversal_of_id: None,
        description,
        currency: Currency::AFN,
        lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let advance = sqlx::query_as::<_, EmployeeAdvance>(
        r#"
        INSERT INTO payroll.employee_advance
            (id, company_id, employee_id, project_id, cost_center_id,
             advance_no, advance_date, amount_minor, recovered_minor, status,
             cash_account_id, wallet_id, journal_id, reference, idempotency_key,
             created_by, posted_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 'OPEN', $9, $10, $11, $12, $13, $14, now())
        RETURNING *
        "#,
    )
    .bind(advance_id)
    .bind(user.0.company_id)
    .bind(employee.id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(&advance_no)
    .bind(date)
    .bind(amount.0)
    .bind(funding.0)
    .bind(funding.1)
    .bind(journal.entry.id)
    .bind(&payload.reference)
    .bind(&payload.idempotency_key)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(wallet_id) = funding.1 {
        let signed = if funding.2 == "PERSONAL" { amount.0 } else { -amount.0 };
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id, created_by)
            VALUES ($1, $2, 'ADVANCE', $3, $4, $5, $6, $7, 'EMPLOYEE_ADVANCE', $8, $9)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(signed)
        .bind(journal.entry.id)
        .bind(project_id)
        .bind(cost_center_id)
        .bind(&wallet_description)
        .bind(advance.id)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(advance)))
}

pub async fn reverse_employee_advance(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<EmployeeAdvance>> {
    require(&user.0, "cashAdvance:reverse")?;
    require_company_wide_project_scope(&user.0)?;

    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let mut tx = state.pool.begin().await?;

    let advance = sqlx::query_as::<_, EmployeeAdvance>(
        "SELECT * FROM payroll.employee_advance WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee advance {id}")))?;

    if advance.status != "OPEN" {
        return Err(AppError::Conflict("only an open employee advance can be reversed".into()));
    }
    if advance.reversal_journal_id.is_some() || advance.reversed_at.is_some() || advance.reversal_reason.is_some() {
        return Err(AppError::Conflict("employee advance already has reversal identity".into()));
    }
    if advance.recovered_minor != 0 {
        return Err(AppError::Conflict(
            "reverse payroll recoveries before reversing this employee advance".into(),
        ));
    }
    let (foreign_allocations, active_allocations, invalid_allocations): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE company_id <> $2)::bigint,
            COUNT(*) FILTER (WHERE company_id = $2 AND status = 'ACTIVE')::bigint,
            COUNT(*) FILTER (WHERE company_id = $2 AND status = 'ACTIVE' AND amount_minor <= 0)::bigint
        FROM payroll.employee_advance_allocation
        WHERE employee_advance_id = $1
        "#,
    )
    .bind(id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_allocations > 0 || invalid_allocations > 0 {
        return Err(AppError::Conflict(
            "employee advance allocation history contains cross-company or non-positive rows; manual reconciliation required".into(),
        ));
    }
    if active_allocations > 0 {
        return Err(AppError::Conflict("employee advance still has active payroll allocations".into()));
    }

    let journal_id = advance.journal_id
        .ok_or_else(|| AppError::Conflict("employee advance has no journal".into()))?;
    verify_source_journal(&mut tx, user.0.company_id, journal_id, "EMPLOYEE_ADVANCE", advance.id).await?;
    if advance.wallet_id.is_some() {
        crate::routes::wallets::verify_wallet_journal_totals(
            &mut tx, user.0.company_id, journal_id, advance.amount_minor,
        ).await?;
    } else {
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx, user.0.company_id, journal_id, advance.amount_minor,
        ).await?;
    }

    let reversal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;

    let advance_wallet_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE source_type = 'EMPLOYEE_ADVANCE' AND source_id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if advance_wallet_rows != if advance.wallet_id.is_some() { 1_i64 } else { 0_i64 } {
        return Err(AppError::Conflict(
            "employee advance wallet ledger cardinality does not match its source document".into(),
        ));
    }

    if let Some(wallet_id) = advance.wallet_id {
        let originals = sqlx::query_as::<_, (i64, Option<Uuid>, Option<Uuid>, Option<Uuid>, String, String, Uuid)>(
            r#"
            SELECT wt.amount_minor, wt.journal_id, wt.project_id, wt.cost_center_id,
                   wt.description, w.wallet_type, wt.id
            FROM wallets.wallet_transaction wt
            JOIN wallets.wallet w ON w.company_id = wt.company_id AND w.id = wt.wallet_id
            WHERE wt.company_id = $1 AND wt.wallet_id = $2
              AND wt.source_type = 'EMPLOYEE_ADVANCE' AND wt.source_id = $3
              AND wt.transaction_type = 'ADVANCE'
            FOR UPDATE OF wt
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        if originals.len() != 1
            || originals[0].1 != Some(journal_id)
            || !crate::routes::wallets::wallet_signed_amount_matches(
                &originals[0].5, originals[0].0, advance.amount_minor, true,
            )
            || originals[0].2 != advance.project_id
            || originals[0].3 != advance.cost_center_id
        {
            return Err(AppError::Conflict(
                "employee advance wallet ledger does not contain exactly one matching original entry".into(),
            ));
        }
        let original = originals.into_iter().next().ok_or_else(|| {
            AppError::Conflict("employee advance wallet transaction is missing".into())
        })?;
        let reversal_amount = original.0.checked_neg()
            .ok_or_else(|| AppError::Validation("employee advance wallet reversal amount overflow".into()))?;
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 reversal_of_transaction_id, created_by)
            VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7, 'EMPLOYEE_ADVANCE_REVERSAL', $8, $9, $10)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(reversal_amount)
        .bind(reversal.entry.id)
        .bind(original.2)
        .bind(original.3)
        .bind(format!("Reversal of employee advance {} — {}", advance.advance_no, original.4))
        .bind(id)
        .bind(original.6)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }

    let updated = sqlx::query_as::<_, EmployeeAdvance>(
        r#"
        UPDATE payroll.employee_advance
        SET status = 'REVERSED', reversal_journal_id = $3,
            reversed_at = now(), reversal_reason = $4, version = version + 1
        WHERE company_id = $1 AND id = $2
          AND status = 'OPEN' AND recovered_minor = 0
          AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("employee advance changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'EMPLOYEE_ADVANCE_REVERSED', 'EMPLOYEE_ADVANCE', $3,
                jsonb_build_object('status', $4, 'recovered_minor', $5, 'journal_id', $6),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $7, 'reason', $8))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(advance.id)
    .bind(&advance.status)
    .bind(advance.recovered_minor)
    .bind(journal_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

pub async fn list_employee_advances(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<EmployeeAdvanceListQuery>,
) -> AppResult<Json<Vec<EmployeeAdvance>>> {
    require(&user.0, "cashAdvance:view")?;
    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, EmployeeAdvance>(
        r#"
        SELECT * FROM payroll.employee_advance
        WHERE company_id = $1
          AND ($2::uuid IS NULL OR employee_id = $2)
          AND ($3::text IS NULL OR status = $3)
        ORDER BY advance_date DESC, created_at DESC, id DESC
        LIMIT $4
        "#,
    )
    .bind(user.0.company_id)
    .bind(query.employee_id)
    .bind(query.status.as_deref())
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}


pub async fn create_employee_loan(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateEmployeeLoan>,
) -> AppResult<(StatusCode, Json<EmployeeLoan>)> {
    require(&user.0, "cashAdvance:create")?;
    require_company_wide_project_scope(&user.0)?;
    if payload.principal_minor <= 0 {
        return Err(AppError::Validation("principal_minor must be positive".into()));
    }
    if payload.monthly_installment_minor.is_some_and(|value| value <= 0) {
        return Err(AppError::Validation("monthly_installment_minor must be positive".into()));
    }
    if payload.cash_account_code.is_some() == payload.wallet_id.is_some() {
        return Err(AppError::Validation(
            "provide exactly one of cash_account_code or wallet_id".into(),
        ));
    }

    let issue_date = payload.issue_date.unwrap_or_else(|| Utc::now().date_naive());
    if payload.due_date.is_some_and(|due| due < issue_date) {
        return Err(AppError::Validation("due_date cannot be earlier than issue_date".into()));
    }
    let amount = MoneyMinor(payload.principal_minor);
    let mut tx = state.pool.begin().await?;

    // Serialize all requests using the same company-scoped key, including
    // malformed retries that target a different employee row.
    if let Some(key) = payload.idempotency_key.as_deref() {
        let lock_key = format!("{}:employee-loan:{}", user.0.company_id, key);
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(lock_key)
            .execute(&mut *tx)
            .await?;
    }

    if let Some(key) = payload.idempotency_key.as_deref() {
        if let Some(existing) = sqlx::query_as::<_, EmployeeLoan>(
            "SELECT * FROM payroll.employee_loan WHERE company_id = $1 AND idempotency_key = $2",
        )
        .bind(user.0.company_id)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?
        {
            let existing_cash_code = if existing.wallet_id.is_none() {
                Some(sqlx::query_scalar::<_, String>(
                    "SELECT code FROM accounting.account WHERE company_id = $1 AND id = $2",
                )
                .bind(user.0.company_id)
                .bind(existing.cash_account_id)
                .fetch_one(&mut *tx)
                .await?)
            } else { None };
            let requested_cash_code = payload.cash_account_code.as_deref().unwrap_or("1001");
            if existing.employee_id != payload.employee_id
                || existing.principal_minor != payload.principal_minor
                || payload.issue_date.is_some_and(|requested| existing.issue_date != requested)
                || existing.due_date != payload.due_date
                || existing.monthly_installment_minor != payload.monthly_installment_minor
                || existing.auto_deduct != payload.auto_deduct.unwrap_or(true)
                || existing.wallet_id != payload.wallet_id
                || existing.reference != payload.reference
                || existing.note != payload.note
                || existing_cash_code.as_deref().is_some_and(|code| code != requested_cash_code)
            {
                return Err(AppError::Conflict("idempotency key was already used for a different employee loan".into()));
            }
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(existing)));
        }
    }

    let employee = sqlx::query_as::<_, Employee>(
        "SELECT * FROM payroll.employee WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(payload.employee_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee {}", payload.employee_id)))?;

    if employee.status == "TERMINATED" {
        return Err(AppError::Conflict("cannot issue a loan to a terminated employee".into()));
    }
    let project_id = employee.project_id;
    let cost_center_id = employee.cost_center_id;
    if project_id.is_none() && cost_center_id.is_none() {
        return Err(AppError::MissingDimension);
    }
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, project_id, cost_center_id).await?;

    let funding = if let Some(wallet_id) = payload.wallet_id {
        let wallet = sqlx::query_as::<_, (Uuid, String, String, String)>(
            "SELECT account_id, wallet_type, status, name FROM wallets.wallet WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;
        if wallet.2 != "ACTIVE" {
            return Err(AppError::Conflict("wallet is not active".into()));
        }
        if wallet.1 == "CUSTODIAL" {
            let balance = account_balance(&mut tx, wallet.0).await?;
            if balance < amount.0 {
                return Err(AppError::Conflict(format!(
                    "wallet {} has insufficient funds ({} < {})", wallet.3, balance, amount.0
                )));
            }
        }
        (wallet.0, Some(wallet_id), wallet.1)
    } else {
        let code = payload.cash_account_code.as_deref().unwrap_or("1001");
        let account = yl_accounting::accounts::by_code(&mut *tx, user.0.company_id, code).await?;
        yl_accounting::accounts::validate_account(&account, user.0.company_id)?;
        (account.id, None, "CASH_ACCOUNT".to_string())
    };

    let loan_no = yl_accounting::posting::next_sequence(
        &mut *tx, user.0.company_id, "employee_loan", "ELOAN-", 6
    ).await?;
    let loan_id = Uuid::now_v7();
    let party = Some(PartyRef::Employee(employee.id));
    let description = payload.note.clone()
        .unwrap_or_else(|| format!("Employee loan {loan_no} — {}", employee.full_name));
    let dims = (project_id, cost_center_id);
    let journal_lines = vec![
        JournalLineCommand::debit(AccountRole::EmployeeLoan, amount)
            .with_dimensions(dims.0, dims.1)
            .with_party(party.clone())
            .with_description(description.clone()),
        JournalLineCommand::credit_account(funding.0, amount)
            .with_dimensions(dims.0, dims.1)
            .with_party(party)
            .with_description(description.clone()),
    ];
    let command = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Advance,
        posting_date: issue_date,
        source_type: "EMPLOYEE_LOAN".to_string(),
        source_id: loan_id,
        reversal_of_id: None,
        description,
        currency: Currency::AFN,
        lines: journal_lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &command).await?;
    let loan = sqlx::query_as::<_, EmployeeLoan>(
        r#"
        INSERT INTO payroll.employee_loan
            (id, company_id, employee_id, project_id, cost_center_id, loan_no,
             issue_date, due_date, principal_minor, balance_minor,
             monthly_installment_minor, auto_deduct, currency, status,
             cash_account_id, wallet_id, journal_id, reference, note,
             idempotency_key, created_by, approved_by, approved_at, posted_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,'AFN','ACTIVE',
                $12,$13,$14,$15,$16,$17,$18,$18,now(),now())
        RETURNING *
        "#,
    )
    .bind(loan_id)
    .bind(user.0.company_id)
    .bind(employee.id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(&loan_no)
    .bind(issue_date)
    .bind(payload.due_date)
    .bind(amount.0)
    .bind(payload.monthly_installment_minor)
    .bind(payload.auto_deduct.unwrap_or(true))
    .bind(funding.0)
    .bind(funding.1)
    .bind(journal.entry.id)
    .bind(&payload.reference)
    .bind(&payload.note)
    .bind(&payload.idempotency_key)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(wallet_id) = funding.1 {
        let signed = if funding.2 == "PERSONAL" { amount.0 } else { -amount.0 };
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 idempotency_key, created_by)
            VALUES ($1,$2,'EMPLOYEE_LOAN',$3,$4,$5,$6,$7,'EMPLOYEE_LOAN',$8,$9,$10)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(signed)
        .bind(journal.entry.id)
        .bind(project_id)
        .bind(cost_center_id)
        .bind(format!("Employee loan {loan_no}"))
        .bind(loan_id)
        .bind(payload.idempotency_key.as_ref().map(|key| format!("employee-loan:{key}:wallet")))
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(loan)))
}

pub async fn list_employee_loans(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<EmployeeLoanListQuery>,
) -> AppResult<Json<Vec<EmployeeLoan>>> {
    require(&user.0, "cashAdvance:view")?;
    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, EmployeeLoan>(
        r#"
        SELECT * FROM payroll.employee_loan
        WHERE company_id = $1
          AND ($2::uuid IS NULL OR employee_id = $2)
          AND ($3::text IS NULL OR status = $3)
        ORDER BY issue_date DESC, created_at DESC, id DESC
        LIMIT $4
        "#,
    )
    .bind(user.0.company_id)
    .bind(query.employee_id)
    .bind(query.status.as_deref())
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn reverse_employee_loan(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<EmployeeLoan>> {
    require(&user.0, "cashAdvance:reverse")?;
    require_company_wide_project_scope(&user.0)?;
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let mut tx = state.pool.begin().await?;
    let loan = sqlx::query_as::<_, EmployeeLoan>(
        "SELECT * FROM payroll.employee_loan WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee loan {id}")))?;
    if loan.status != "ACTIVE" || loan.balance_minor != loan.principal_minor {
        return Err(AppError::Conflict("employee loan with repayments or payroll recoveries cannot be reversed".into()));
    }
    if loan.reversal_journal_id.is_some() || loan.reversed_at.is_some() || loan.reversal_reason.is_some() {
        return Err(AppError::Conflict("employee loan already has reversal identity".into()));
    }
    let (foreign_allocations, active_allocations, invalid_allocations,
         foreign_repayments, posted_repayments): (i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_allocation
             WHERE employee_loan_id = $1 AND company_id <> $2),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_allocation
             WHERE employee_loan_id = $1 AND company_id = $2 AND status = 'ACTIVE'),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_allocation
             WHERE employee_loan_id = $1 AND company_id = $2
               AND status = 'ACTIVE' AND amount_minor <= 0),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_repayment
             WHERE employee_loan_id = $1 AND company_id <> $2),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_repayment
             WHERE employee_loan_id = $1 AND company_id = $2 AND status = 'POSTED')
        "#,
    )
    .bind(id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_allocations > 0 || foreign_repayments > 0 || invalid_allocations > 0 {
        return Err(AppError::Conflict(
            "employee loan history contains cross-company or non-positive allocation rows; manual reconciliation required".into(),
        ));
    }
    if active_allocations > 0 || posted_repayments > 0 {
        return Err(AppError::Conflict("employee loan has repayment history and cannot be reversed".into()));
    }
    let original_journal_id = loan.journal_id
        .ok_or_else(|| AppError::Conflict("employee loan has no journal".into()))?;
    verify_source_journal(&mut tx, user.0.company_id, original_journal_id, "EMPLOYEE_LOAN", loan.id).await?;
    if loan.wallet_id.is_some() {
        crate::routes::wallets::verify_wallet_journal_totals(
            &mut tx, user.0.company_id, original_journal_id, loan.principal_minor,
        ).await?;
    } else {
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx, user.0.company_id, original_journal_id, loan.principal_minor,
        ).await?;
    }

    let reversal = yl_accounting::posting::reverse(
        &mut tx, user.0.company_id, user.0.user_id, original_journal_id,
        reversal_date, &reason,
    ).await?;
    let loan_wallet_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE source_type = 'EMPLOYEE_LOAN' AND source_id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if loan_wallet_rows != if loan.wallet_id.is_some() { 1_i64 } else { 0_i64 } {
        return Err(AppError::Conflict(
            "employee loan wallet ledger cardinality does not match its source document".into(),
        ));
    }

    if let Some(wallet_id) = loan.wallet_id {
        let originals = sqlx::query_as::<_, (i64, Option<Uuid>, Option<Uuid>, Option<Uuid>, String, String, Uuid)>(
            r#"
            SELECT wt.amount_minor, wt.journal_id, wt.project_id, wt.cost_center_id,
                   wt.description, w.wallet_type, wt.id
            FROM wallets.wallet_transaction wt
            JOIN wallets.wallet w ON w.company_id = wt.company_id AND w.id = wt.wallet_id
            WHERE wt.company_id = $1 AND wt.wallet_id = $2
              AND wt.source_type = 'EMPLOYEE_LOAN' AND wt.source_id = $3
              AND wt.transaction_type = 'EMPLOYEE_LOAN'
            FOR UPDATE OF wt
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        if originals.len() != 1
            || originals[0].1 != Some(original_journal_id)
            || !crate::routes::wallets::wallet_signed_amount_matches(
                &originals[0].5, originals[0].0, loan.principal_minor, true,
            )
            || originals[0].2 != loan.project_id
            || originals[0].3 != loan.cost_center_id
        {
            return Err(AppError::Conflict(
                "employee loan wallet ledger does not contain exactly one matching original entry".into(),
            ));
        }
        let original = originals.into_iter().next().ok_or_else(|| {
            AppError::Conflict("employee loan wallet transaction is missing".into())
        })?;
        let reversal_amount = original.0.checked_neg()
            .ok_or_else(|| AppError::Validation("employee loan wallet reversal amount overflow".into()))?;
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 reversal_of_transaction_id, created_by)
            VALUES ($1,$2,'REVERSAL',$3,$4,$5,$6,$7,'EMPLOYEE_LOAN_REVERSAL',$8,$9, $10)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(reversal_amount)
        .bind(reversal.entry.id)
        .bind(original.2)
        .bind(original.3)
        .bind(format!("Reversal of employee loan {} — {}", loan.loan_no, original.4))
        .bind(id)
        .bind(original.6)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }
    let updated = sqlx::query_as::<_, EmployeeLoan>(
        r#"
        UPDATE payroll.employee_loan
        SET status = 'CANCELLED', balance_minor = 0, reversal_journal_id = $3,
            reversed_at = now(), reversal_reason = $4, version = version + 1
        WHERE company_id = $1 AND id = $2
          AND status = 'ACTIVE' AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("employee loan changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'EMPLOYEE_LOAN_REVERSED', 'EMPLOYEE_LOAN', $3,
                jsonb_build_object('status', $4, 'balance_minor', $5, 'journal_id', $6),
                jsonb_build_object('status', 'CANCELLED', 'balance_minor', 0,
                                   'reversal_journal_id', $7, 'reason', $8))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(loan.id)
    .bind(&loan.status)
    .bind(loan.balance_minor)
    .bind(original_journal_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

pub async fn create_employee_loan_repayment(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(loan_id): Path<Uuid>,
    Json(payload): Json<CreateEmployeeLoanRepayment>,
) -> AppResult<(StatusCode, Json<EmployeeLoanRepayment>)> {
    require(&user.0, "cashAdvance:create")?;
    require_company_wide_project_scope(&user.0)?;
    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".into()));
    }
    if payload.cash_account_code.is_some() == payload.wallet_id.is_some() {
        return Err(AppError::Validation(
            "provide exactly one of cash_account_code or wallet_id".into(),
        ));
    }
    let repayment_date = payload.repayment_date.unwrap_or_else(|| Utc::now().date_naive());
    let mut tx = state.pool.begin().await?;

    // The same key is serialized company-wide, not merely by loan row, so a
    // conflicting retry for another loan is reported as a proper conflict.
    if let Some(key) = payload.idempotency_key.as_deref() {
        let lock_key = format!("{}:employee-loan-repayment:{}", user.0.company_id, key);
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(lock_key)
            .execute(&mut *tx)
            .await?;
    }

    if let Some(key) = payload.idempotency_key.as_deref() {
        if let Some(existing) = sqlx::query_as::<_, EmployeeLoanRepayment>(
            "SELECT * FROM payroll.employee_loan_repayment WHERE company_id = $1 AND idempotency_key = $2",
        )
        .bind(user.0.company_id)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?
        {
            let existing_cash_code = if existing.wallet_id.is_none() {
                Some(sqlx::query_scalar::<_, String>(
                    "SELECT code FROM accounting.account WHERE company_id = $1 AND id = $2",
                )
                .bind(user.0.company_id)
                .bind(existing.cash_account_id)
                .fetch_one(&mut *tx)
                .await?)
            } else { None };
            let requested_cash_code = payload.cash_account_code.as_deref().unwrap_or("1001");
            if existing.employee_loan_id != loan_id
                || existing.amount_minor != payload.amount_minor
                || payload.repayment_date.is_some_and(|requested| existing.repayment_date != requested)
                || existing.wallet_id != payload.wallet_id
                || existing.reference != payload.reference
                || existing.note != payload.note
                || existing_cash_code.as_deref().is_some_and(|code| code != requested_cash_code)
            {
                return Err(AppError::Conflict("idempotency key was already used for a different loan repayment".into()));
            }
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(existing)));
        }
    }

    let loan = sqlx::query_as::<_, EmployeeLoan>(
        "SELECT * FROM payroll.employee_loan WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(loan_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee loan {loan_id}")))?;

    if loan.status != "ACTIVE" || loan.balance_minor <= 0 {
        return Err(AppError::Conflict("only an active employee loan can receive repayments".into()));
    }
    let pending: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount_minor),0)::bigint FROM payroll.employee_loan_repayment WHERE company_id = $1 AND employee_loan_id = $2 AND status = 'PENDING'",
    )
    .bind(user.0.company_id)
    .bind(loan_id)
    .fetch_one(&mut *tx)
    .await?;
    let available = loan.balance_minor.checked_sub(pending)
        .ok_or_else(|| AppError::Conflict("pending repayments exceed loan balance".into()))?;
    if payload.amount_minor > available {
        return Err(AppError::Conflict("repayment exceeds the unreserved outstanding loan balance".into()));
    }

    let funding = if let Some(wallet_id) = payload.wallet_id {
        let wallet = sqlx::query_as::<_, (Uuid, String, String)>(
            "SELECT account_id, wallet_type, status FROM wallets.wallet WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;
        if wallet.2 != "ACTIVE" {
            return Err(AppError::Conflict("wallet is not active".into()));
        }
        (wallet.0, Some(wallet_id), wallet.1)
    } else {
        let code = payload.cash_account_code.as_deref().unwrap_or("1001");
        let account = yl_accounting::accounts::by_code(&mut *tx, user.0.company_id, code).await?;
        yl_accounting::accounts::validate_account(&account, user.0.company_id)?;
        (account.id, None, "CASH_ACCOUNT".to_string())
    };

    let amount = MoneyMinor(payload.amount_minor);
    let repayment_no = yl_accounting::posting::next_sequence(
        &mut *tx, user.0.company_id, "employee_loan_repayment", "ELRP-", 6
    ).await?;
    let repayment_id = Uuid::now_v7();
    let description = payload.note.clone()
        .unwrap_or_else(|| format!("Repayment {repayment_no} for employee loan {}", loan.loan_no));
    let dims = (loan.project_id, loan.cost_center_id);
    let party = Some(PartyRef::Employee(loan.employee_id));
    let journal_lines = vec![
        JournalLineCommand::debit_account(funding.0, amount)
            .with_dimensions(dims.0, dims.1)
            .with_party(party.clone())
            .with_description(description.clone()),
        JournalLineCommand::credit(AccountRole::EmployeeLoan, amount)
            .with_dimensions(dims.0, dims.1)
            .with_party(party)
            .with_description(description.clone()),
    ];
    let command = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Payment,
        posting_date: repayment_date,
        source_type: "EMPLOYEE_LOAN_REPAYMENT".to_string(),
        source_id: repayment_id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines: journal_lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &command).await?;
    let new_balance = loan.balance_minor.checked_sub(amount.0)
        .ok_or_else(|| AppError::Validation("employee loan balance overflow".into()))?;
    let new_status = if new_balance == 0 { "PAID" } else { "ACTIVE" };
    let repayment = sqlx::query_as::<_, EmployeeLoanRepayment>(
        r#"
        INSERT INTO payroll.employee_loan_repayment
            (id, company_id, employee_loan_id, employee_id, repayment_no,
             repayment_date, amount_minor, cash_account_id, wallet_id, journal_id,
             status, reference, note, idempotency_key, created_by, approved_by,
             approved_at, posted_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'POSTED',$11,$12,$13,$14,$14,now(),now())
        RETURNING *
        "#,
    )
    .bind(repayment_id)
    .bind(user.0.company_id)
    .bind(loan_id)
    .bind(loan.employee_id)
    .bind(&repayment_no)
    .bind(repayment_date)
    .bind(amount.0)
    .bind(funding.0)
    .bind(funding.1)
    .bind(journal.entry.id)
    .bind(&payload.reference)
    .bind(&payload.note)
    .bind(&payload.idempotency_key)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE payroll.employee_loan SET balance_minor = $3, status = $4, version = version + 1 WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(loan_id)
    .bind(new_balance)
    .bind(new_status)
    .execute(&mut *tx)
    .await?;

    if let Some(wallet_id) = funding.1 {
        let signed = if funding.2 == "PERSONAL" { -amount.0 } else { amount.0 };
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 idempotency_key, created_by)
            VALUES ($1,$2,'EMPLOYEE_LOAN_REPAYMENT',$3,$4,$5,$6,$7,
                    'EMPLOYEE_LOAN_REPAYMENT',$8,$9,$10)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(signed)
        .bind(journal.entry.id)
        .bind(dims.0)
        .bind(dims.1)
        .bind(description)
        .bind(repayment_id)
        .bind(payload.idempotency_key.as_ref().map(|key| format!("employee-loan-repayment:{key}:wallet")))
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(repayment)))
}

pub async fn list_employee_loan_repayments(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(loan_id): Path<Uuid>,
    Query(query): Query<EmployeeLoanRepaymentListQuery>,
) -> AppResult<Json<Vec<EmployeeLoanRepayment>>> {
    require(&user.0, "cashAdvance:view")?;
    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, EmployeeLoanRepayment>(
        r#"
        SELECT * FROM payroll.employee_loan_repayment
        WHERE company_id = $1 AND employee_loan_id = $2
        ORDER BY repayment_date DESC, created_at DESC, id DESC
        LIMIT $3
        "#,
    )
    .bind(user.0.company_id)
    .bind(loan_id)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn reverse_employee_loan_repayment(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((loan_id, repayment_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<EmployeeLoanRepayment>> {
    require(&user.0, "cashAdvance:reverse")?;
    require_company_wide_project_scope(&user.0)?;
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let mut tx = state.pool.begin().await?;
    let repayment = sqlx::query_as::<_, EmployeeLoanRepayment>(
        "SELECT * FROM payroll.employee_loan_repayment WHERE company_id = $1 AND employee_loan_id = $2 AND id = $3 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(loan_id)
    .bind(repayment_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee loan repayment {repayment_id}")))?;
    if repayment.status != "POSTED" {
        return Err(AppError::Conflict("only posted loan repayments can be reversed".into()));
    }
    if repayment.reversal_journal_id.is_some() || repayment.reversed_at.is_some() || repayment.reversal_reason.is_some() {
        return Err(AppError::Conflict("employee loan repayment already has reversal identity".into()));
    }
    let loan = sqlx::query_as::<_, EmployeeLoan>(
        "SELECT * FROM payroll.employee_loan WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(loan_id)
    .fetch_one(&mut *tx)
    .await?;
    if !matches!(loan.status.as_str(), "ACTIVE" | "PAID") {
        return Err(AppError::Conflict("cannot reverse a repayment on a cancelled or invalid loan".into()));
    }
    let (
        foreign_allocations,
        invalid_active_allocations,
        active_payroll_recoveries_minor,
        foreign_repayments,
        invalid_posted_repayments,
        posted_repayments_minor,
    ): (i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_allocation
             WHERE employee_loan_id = $1 AND company_id <> $2),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_allocation
             WHERE employee_loan_id = $1 AND company_id = $2
               AND status = 'ACTIVE' AND amount_minor <= 0),
            (SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_loan_allocation
             WHERE employee_loan_id = $1 AND company_id = $2 AND status = 'ACTIVE'),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_repayment
             WHERE employee_loan_id = $1 AND company_id <> $2),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_repayment
             WHERE employee_loan_id = $1 AND company_id = $2
               AND status = 'POSTED' AND amount_minor <= 0),
            (SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_loan_repayment
             WHERE employee_loan_id = $1 AND company_id = $2 AND status = 'POSTED')
        "#,
    )
    .bind(loan_id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_allocations > 0 || invalid_active_allocations > 0
        || foreign_repayments > 0 || invalid_posted_repayments > 0
    {
        return Err(AppError::Conflict(
            "employee loan recovery history contains cross-company or non-positive rows; manual reconciliation required".into(),
        ));
    }
    let new_balance = employee_loan_balance_after_repayment_reversal(
        loan.principal_minor,
        loan.balance_minor,
        active_payroll_recoveries_minor,
        posted_repayments_minor,
        repayment.amount_minor,
    )?;
    let original_journal_id = repayment.journal_id
        .ok_or_else(|| AppError::Conflict("loan repayment has no journal".into()))?;
    verify_source_journal(&mut tx, user.0.company_id, original_journal_id, "EMPLOYEE_LOAN_REPAYMENT", repayment.id).await?;
    if repayment.wallet_id.is_some() {
        crate::routes::wallets::verify_wallet_journal_totals(
            &mut tx, user.0.company_id, original_journal_id, repayment.amount_minor,
        ).await?;
    } else {
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx, user.0.company_id, original_journal_id, repayment.amount_minor,
        ).await?;
    }

    let reversal = yl_accounting::posting::reverse(
        &mut tx, user.0.company_id, user.0.user_id, original_journal_id,
        reversal_date, &reason,
    ).await?;
    let repayment_wallet_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE source_type = 'EMPLOYEE_LOAN_REPAYMENT' AND source_id = $1",
    )
    .bind(repayment_id)
    .fetch_one(&mut *tx)
    .await?;
    if repayment_wallet_rows != (if repayment.wallet_id.is_some() { 1_i64 } else { 0_i64 }) {
        return Err(AppError::Conflict(
            "employee loan repayment wallet ledger cardinality does not match its source document".into(),
        ));
    }

    if let Some(wallet_id) = repayment.wallet_id {
        let originals = sqlx::query_as::<_, (i64, Option<Uuid>, Option<Uuid>, Option<Uuid>, String, String, Uuid)>(
            r#"
            SELECT wt.amount_minor, wt.journal_id, wt.project_id, wt.cost_center_id,
                   wt.description, w.wallet_type, wt.id
            FROM wallets.wallet_transaction wt
            JOIN wallets.wallet w ON w.company_id = wt.company_id AND w.id = wt.wallet_id
            WHERE wt.company_id = $1 AND wt.wallet_id = $2
              AND wt.source_type = 'EMPLOYEE_LOAN_REPAYMENT' AND wt.source_id = $3
              AND wt.transaction_type = 'EMPLOYEE_LOAN_REPAYMENT'
            FOR UPDATE OF wt
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(repayment_id)
        .fetch_all(&mut *tx)
        .await?;
        if originals.len() != 1
            || originals[0].1 != Some(original_journal_id)
            || !crate::routes::wallets::wallet_signed_amount_matches(
                &originals[0].5, originals[0].0, repayment.amount_minor, false,
            )
            || originals[0].2 != loan.project_id
            || originals[0].3 != loan.cost_center_id
        {
            return Err(AppError::Conflict(
                "employee loan repayment wallet ledger does not contain exactly one matching original entry".into(),
            ));
        }
        let original = originals.into_iter().next().ok_or_else(|| {
            AppError::Conflict("employee loan repayment wallet transaction is missing".into())
        })?;
        let reversal_amount = original.0.checked_neg()
            .ok_or_else(|| AppError::Validation("employee loan repayment wallet reversal amount overflow".into()))?;
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 reversal_of_transaction_id, created_by)
            VALUES ($1,$2,'REVERSAL',$3,$4,$5,$6,$7,'EMPLOYEE_LOAN_REPAYMENT_REVERSAL',$8,$9, $10)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(reversal_amount)
        .bind(reversal.entry.id)
        .bind(original.2)
        .bind(original.3)
        .bind(format!("Reversal of repayment {} — {}", repayment.repayment_no, original.4))
        .bind(repayment_id)
        .bind(original.6)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }
    let loan_status = if new_balance == 0 { "PAID" } else { "ACTIVE" };
    sqlx::query(
        "UPDATE payroll.employee_loan SET balance_minor = $3, status = $4, version = version + 1 WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(loan_id)
    .bind(new_balance)
    .bind(loan_status)
    .execute(&mut *tx)
    .await?;
    let updated = sqlx::query_as::<_, EmployeeLoanRepayment>(
        r#"
        UPDATE payroll.employee_loan_repayment
        SET status = 'REVERSED', reversal_journal_id = $4, reversed_at = now(),
            reversal_reason = $5, version = version + 1
        WHERE company_id = $1 AND employee_loan_id = $2 AND id = $3
          AND status = 'POSTED' AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(loan_id)
    .bind(repayment_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("employee loan repayment changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'EMPLOYEE_LOAN_REPAYMENT_REVERSED', 'EMPLOYEE_LOAN_REPAYMENT', $3,
                jsonb_build_object('status', $4, 'amount_minor', $5, 'journal_id', $6),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $7, 'reason', $8))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(repayment.id)
    .bind(&repayment.status)
    .bind(repayment.amount_minor)
    .bind(original_journal_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

pub async fn list_employees(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<crate::routes::contractors::ContractorQuery>,
) -> AppResult<Json<Vec<Employee>>> {
    require(&user.0, "employees:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, Employee>(
        "SELECT * FROM payroll.employee \
         WHERE company_id = $1 AND ($2::text IS NULL OR status = $3) \
         ORDER BY code LIMIT $4",
    )
    .bind(user.0.company_id)
    .bind(query.status.clone())
    .bind(query.status.clone())
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn get_employee(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Employee>> {
    require(&user.0, "employees:view")?;

    require_company_wide_project_scope(&user.0)?;
    let row = sqlx::query_as::<_, Employee>(
        "SELECT * FROM payroll.employee WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee {id}")))?;
    Ok(Json(row))
}


pub async fn list_employee_project_assignments(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(employee_id): Path<Uuid>,
) -> AppResult<Json<Vec<EmployeeProjectAssignment>>> {
    require(&user.0, "employees:view")?;
    require_company_wide_project_scope(&user.0)?;
    let employee_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM payroll.employee WHERE company_id = $1 AND id = $2)",
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .fetch_one(&state.pool)
    .await?;
    if !employee_exists {
        return Err(AppError::NotFound(format!("employee {employee_id}")));
    }
    let rows = sqlx::query_as::<_, EmployeeProjectAssignment>(
        r#"
        SELECT id, company_id, employee_id, project_id, start_date, end_date,
               assigned_by, created_at
          FROM payroll.employee_project_assignment
         WHERE company_id = $1 AND employee_id = $2
         ORDER BY start_date DESC, created_at DESC
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_employee_project_assignment(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(employee_id): Path<Uuid>,
    Json(payload): Json<CreateEmployeeProjectAssignment>,
) -> AppResult<(StatusCode, Json<EmployeeProjectAssignment>)> {
    require(&user.0, "employees:edit")?;
    require_company_wide_project_scope(&user.0)?;
    if payload.end_date.is_some_and(|end| end < payload.start_date) {
        return Err(AppError::Validation("assignment end_date must be on or after start_date".into()));
    }
    if !user.0.project_scope.allows(payload.project_id) {
        return Err(AppError::NotFound(format!("project {}", payload.project_id)));
    }

    let mut tx = state.pool.begin().await?;
    lock_attendance_project_memberships(&mut tx, user.0.company_id, payload.project_id).await?;
    lock_attendance_employee_access(&mut tx, employee_id).await?;
    let dimensions_exist: bool = sqlx::query_scalar(
        r#"
        SELECT EXISTS (
            SELECT 1
              FROM payroll.employee e
              JOIN projects.project p
                ON p.id = $3 AND p.company_id = e.company_id
             WHERE e.company_id = $1 AND e.id = $2
        )
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(payload.project_id)
    .fetch_one(&mut *tx)
    .await?;
    if !dimensions_exist {
        return Err(AppError::NotFound("employee or project not found".into()));
    }

    let assignment = sqlx::query_as::<_, EmployeeProjectAssignment>(
        r#"
        INSERT INTO payroll.employee_project_assignment
            (company_id, employee_id, project_id, start_date, end_date, assigned_by)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, company_id, employee_id, project_id, start_date, end_date,
                  assigned_by, created_at
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(payload.project_id)
    .bind(payload.start_date)
    .bind(payload.end_date)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, after)
        VALUES ($1, $2, 'EMPLOYEE_PROJECT_ASSIGNED', 'EMPLOYEE_PROJECT_ASSIGNMENT', $3,
                jsonb_build_object('employee_id', $4, 'project_id', $5,
                                   'start_date', $6, 'end_date', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(assignment.id)
    .bind(employee_id)
    .bind(payload.project_id)
    .bind(payload.start_date)
    .bind(payload.end_date)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(assignment)))
}

pub async fn end_employee_project_assignment(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((employee_id, assignment_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<EndEmployeeProjectAssignment>,
) -> AppResult<Json<EmployeeProjectAssignment>> {
    require(&user.0, "employees:edit")?;
    require_company_wide_project_scope(&user.0)?;
    let existing = sqlx::query_as::<_, EmployeeProjectAssignment>(
        r#"
        SELECT id, company_id, employee_id, project_id, start_date, end_date,
               assigned_by, created_at
          FROM payroll.employee_project_assignment
         WHERE company_id = $1 AND employee_id = $2 AND id = $3
        "#,
    )
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(assignment_id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee project assignment {assignment_id}")))?;
    if payload.end_date < existing.start_date {
        return Err(AppError::Validation("assignment end_date must be on or after start_date".into()));
    }

    let mut tx = state.pool.begin().await?;
    lock_attendance_project_memberships(&mut tx, user.0.company_id, existing.project_id).await?;
    lock_attendance_employee_access(&mut tx, employee_id).await?;
    let updated = sqlx::query_as::<_, EmployeeProjectAssignment>(
        r#"
        UPDATE payroll.employee_project_assignment
           SET end_date = $1
         WHERE company_id = $2 AND employee_id = $3 AND id = $4
        RETURNING id, company_id, employee_id, project_id, start_date, end_date,
                  assigned_by, created_at
        "#,
    )
    .bind(payload.end_date)
    .bind(user.0.company_id)
    .bind(employee_id)
    .bind(assignment_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("employee project assignment {assignment_id}")))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'EMPLOYEE_PROJECT_ASSIGNMENT_ENDED', 'EMPLOYEE_PROJECT_ASSIGNMENT', $3,
                jsonb_build_object('end_date', $4),
                jsonb_build_object('end_date', $5))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(assignment_id)
    .bind(existing.end_date)
    .bind(payload.end_date)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

fn attendance_record_select() -> &'static str {
    r#"
    SELECT ar.id, ar.company_id, ar.employee_id, ar.attendance_date,
           ar.status, ar.notes, ar.approval_status, ar.policy_version,
           f.paid_half_days, ar.created_by, ar.approved_by, ar.approved_at,
           ar.approval_note
    FROM payroll.attendance_record ar
    JOIN payroll.attendance_pay_factor f
      ON f.policy_version = ar.policy_version AND f.status = ar.status
    "#
}

pub async fn create_attendance_record(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateAttendanceRecord>,
) -> AppResult<(StatusCode, Json<AttendanceRecord>)> {
    if !user.0.has_permission("employees:attendance:manage")
        && !user.0.has_permission("employees:attendance:manage_all")
    {
        return Err(AppError::Forbidden);
    }
    let status = payload.status.trim().to_ascii_uppercase();
    if !matches!(status.as_str(), "PRESENT" | "SICK" | "HALF_DAY" | "HOLIDAY" | "OFF_DAY" | "ABSENT" | "LEAVE") {
        return Err(AppError::Validation("unsupported attendance status for policy version 1".into()));
    }
    let mut tx = state.pool.begin().await?;
    lock_attendance_employee_access(&mut tx, payload.employee_id).await?;
    require_attendance_employee_access_tx(&mut tx, &user.0, payload.employee_id, true).await?;
    let employee_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM payroll.employee WHERE company_id = $1 AND id = $2 AND status <> 'TERMINATED')",
    )
    .bind(user.0.company_id)
    .bind(payload.employee_id)
    .fetch_one(&mut *tx)
    .await?;
    if !employee_exists {
        return Err(AppError::NotFound(format!("active employee {}", payload.employee_id)));
    }
    let id = sqlx::query_scalar::<_, Uuid>(
        r#"
        INSERT INTO payroll.attendance_record
            (company_id, employee_id, attendance_date, status, notes, policy_version, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (company_id, employee_id, attendance_date) DO NOTHING
        RETURNING id
        "#,
    )
    .bind(user.0.company_id)
    .bind(payload.employee_id)
    .bind(payload.attendance_date)
    .bind(&status)
    .bind(&payload.notes)
    .bind(ATTENDANCE_POLICY_VERSION)
    .bind(user.0.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict(
        "attendance already exists for this employee and date".into(),
    ))?;
    let query = format!("{} WHERE ar.company_id = $1 AND ar.id = $2", attendance_record_select());
    let record = sqlx::query_as::<_, AttendanceRecord>(&query)
        .bind(user.0.company_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(record)))
}

pub async fn list_attendance_records(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<AttendanceListQuery>,
) -> AppResult<Json<Vec<AttendanceRecord>>> {
    if !user.0.has_permission("employees:attendance:view")
        && !user.0.has_permission("employees:attendance:view_all")
    {
        return Err(AppError::Forbidden);
    }
    if query.period_start.zip(query.period_end).is_some_and(|(start, end)| end < start) {
        return Err(AppError::Validation("period_end must be >= period_start".into()));
    }
    if query.approval_status.as_deref().is_some_and(|status| !matches!(status, "PENDING" | "APPROVED" | "REJECTED")) {
        return Err(AppError::Validation("invalid attendance approval_status".into()));
    }
    let sql = format!(
        "{} JOIN payroll.employee e ON e.company_id = ar.company_id AND e.id = ar.employee_id
          WHERE ar.company_id = $1
          AND ($2::uuid IS NULL OR ar.employee_id = $2)
          AND ($3::date IS NULL OR ar.attendance_date >= $3)
          AND ($4::date IS NULL OR ar.attendance_date <= $4)
          AND ($5::text IS NULL OR ar.approval_status = $5)
          AND (
              $6::boolean
              OR e.owner_user_id = $7
              OR EXISTS (
                  SELECT 1
                    FROM payroll.employee_project_assignment a
                    LEFT JOIN projects.project_member pm
                      ON pm.project_id = a.project_id
                     AND pm.user_id = $7
                    JOIN projects.project p
                      ON p.id = a.project_id
                     AND p.company_id = a.company_id
                   WHERE a.company_id = e.company_id
                     AND a.employee_id = e.id
                     AND (
                          $8::boolean
                          OR (a.project_id = ANY($9::uuid[]) AND pm.user_id IS NOT NULL)
                     )
                     AND a.start_date <= CURRENT_DATE
                     AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
              )
              OR EXISTS (
                  SELECT 1 FROM payroll.attendance_access_grant g
                  WHERE g.company_id = ar.company_id
                    AND g.employee_id = ar.employee_id
                    AND g.user_id = $7
                    AND g.access_level IN ('READ', 'MANAGE')
              )
          )
          ORDER BY ar.attendance_date DESC, ar.employee_id",
        attendance_record_select()
    );
    let rows = sqlx::query_as::<_, AttendanceRecord>(&sql)
        .bind(user.0.company_id)
        .bind(query.employee_id)
        .bind(query.period_start)
        .bind(query.period_end)
        .bind(query.approval_status)
        .bind(user.0.has_permission("employees:attendance:view_all"))
        .bind(user.0.user_id)
        .bind(user.0.project_scope.all)
        .bind(user.0.project_scope.ids.clone())
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(rows))
}

pub async fn revise_rejected_attendance_record(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReviseAttendanceRecord>,
) -> AppResult<Json<AttendanceRecord>> {
    if !user.0.has_permission("employees:attendance:manage")
        && !user.0.has_permission("employees:attendance:manage_all")
    {
        return Err(AppError::Forbidden);
    }
    let employee_id: Uuid = sqlx::query_scalar(
        "SELECT employee_id FROM payroll.attendance_record WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("attendance record {id}")))?;
    let mut tx = state.pool.begin().await?;
    lock_attendance_employee_access(&mut tx, employee_id).await?;
    require_attendance_employee_access_tx(&mut tx, &user.0, employee_id, true).await?;
    let status = payload.status.trim().to_ascii_uppercase();
    if !matches!(status.as_str(), "PRESENT" | "SICK" | "HALF_DAY" | "HOLIDAY" | "OFF_DAY" | "ABSENT" | "LEAVE") {
        return Err(AppError::Validation("unsupported attendance status for policy version 1".into()));
    }
    let changed = sqlx::query(
        r#"
        UPDATE payroll.attendance_record
        SET status = $1, notes = $2, approval_status = 'PENDING',
            approved_by = NULL, approved_at = NULL, approval_note = NULL,
            policy_version = $3, updated_at = now()
        WHERE company_id = $4 AND id = $5 AND approval_status = 'REJECTED'
        "#,
    )
    .bind(&status)
    .bind(&payload.notes)
    .bind(ATTENDANCE_POLICY_VERSION)
    .bind(user.0.company_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(AppError::Conflict("only rejected attendance records can be revised".into()));
    }
    let sql = format!("{} WHERE ar.company_id = $1 AND ar.id = $2", attendance_record_select());
    let record = sqlx::query_as::<_, AttendanceRecord>(&sql)
        .bind(user.0.company_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(record))
}

pub async fn approve_attendance_record(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<AttendanceApproval>,
) -> AppResult<Json<AttendanceRecord>> {
    if !user.0.has_permission("employees:attendance:manage")
        && !user.0.has_permission("employees:attendance:manage_all")
    {
        return Err(AppError::Forbidden);
    }
    let employee_id: Uuid = sqlx::query_scalar(
        "SELECT employee_id FROM payroll.attendance_record WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("attendance record {id}")))?;
    let mut tx = state.pool.begin().await?;
    lock_attendance_employee_access(&mut tx, employee_id).await?;
    require_attendance_employee_access_tx(&mut tx, &user.0, employee_id, true).await?;
    let changed = sqlx::query(
        r#"
        UPDATE payroll.attendance_record
        SET approval_status = 'APPROVED', approved_by = $1,
            approved_at = now(), approval_note = $2, updated_at = now()
        WHERE company_id = $3 AND id = $4 AND approval_status = 'PENDING'
        "#,
    )
    .bind(user.0.user_id)
    .bind(&payload.note)
    .bind(user.0.company_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(AppError::Conflict("attendance record is missing or no longer pending".into()));
    }
    let sql = format!("{} WHERE ar.company_id = $1 AND ar.id = $2", attendance_record_select());
    let record = sqlx::query_as::<_, AttendanceRecord>(&sql)
        .bind(user.0.company_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(record))
}

pub async fn reject_attendance_record(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<AttendanceApproval>,
) -> AppResult<Json<AttendanceRecord>> {
    if !user.0.has_permission("employees:attendance:manage")
        && !user.0.has_permission("employees:attendance:manage_all")
    {
        return Err(AppError::Forbidden);
    }
    let employee_id: Uuid = sqlx::query_scalar(
        "SELECT employee_id FROM payroll.attendance_record WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("attendance record {id}")))?;
    let mut tx = state.pool.begin().await?;
    lock_attendance_employee_access(&mut tx, employee_id).await?;
    require_attendance_employee_access_tx(&mut tx, &user.0, employee_id, true).await?;
    let changed = sqlx::query(
        r#"
        UPDATE payroll.attendance_record
        SET approval_status = 'REJECTED', approval_note = $1, updated_at = now()
        WHERE company_id = $2 AND id = $3 AND approval_status = 'PENDING'
        "#,
    )
    .bind(&payload.note)
    .bind(user.0.company_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(AppError::Conflict("attendance record is missing or no longer pending".into()));
    }
    let sql = format!("{} WHERE ar.company_id = $1 AND ar.id = $2", attendance_record_select());
    let record = sqlx::query_as::<_, AttendanceRecord>(&sql)
        .bind(user.0.company_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(record))
}

// ── Payroll run handlers ────────────────────────────────────────────────────

pub async fn create_payroll_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreatePayrollRun>,
) -> AppResult<(StatusCode, Json<PayrollRun>)> {
    require(&user.0, "employees:payroll:manage")?;

    require_company_wide_project_scope(&user.0)?;

    if payload.period_end < payload.period_start {
        return Err(AppError::Validation("period_end must be >= period_start".into()));
    }
    if payload.lines.is_empty() {
        return Err(AppError::Validation("payroll run requires at least one line".into()));
    }
    let run_type = match payload.run_type.as_deref() {
        Some("FINAL_SETTLEMENT") => "FINAL_SETTLEMENT",
        _ => "STANDARD",
    };
    let days_per_month = new_payroll_days_per_month(payload.days_per_month)?;

    let mut tx = state.pool.begin().await?;
    let run_no = match payload.run_no.as_deref() {
        Some(n) => n.to_string(),
        None => {
            yl_accounting::posting::next_sequence(
                &mut *tx,
                user.0.company_id,
                "payroll_run",
                "PYR-",
                6,
            )
            .await?
        }
    };

    let run = sqlx::query_as::<_, PayrollRun>(
        r#"
        INSERT INTO payroll.payroll_run
            (company_id, run_no, description, period_start, period_end, status,
             type, days_per_month, wallet_id,
             gross_minor, advance_offset_minor, loan_offset_minor, net_minor, paid_minor)
        VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8, 0, 0, 0, 0, 0)
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(&run_no)
    .bind(&payload.description)
    .bind(payload.period_start)
    .bind(payload.period_end)
    .bind(run_type)
    .bind(days_per_month)
    .bind(payload.wallet_id)
    .fetch_one(&mut *tx)
    .await?;

    for line in &payload.lines {
        validate_project_dimensions_in_company(&mut tx, user.0.company_id, line.project_id, line.cost_center_id).await?;
        if line.gross_minor <= 0 {
            return Err(AppError::Validation("gross_minor must be positive".into()));
        }
        let dims = (line.project_id, line.cost_center_id);
        if dims.0.is_none() && dims.1.is_none() {
            return Err(AppError::MissingDimension);
        }
        sqlx::query(
            r#"
            INSERT INTO payroll.payroll_line
                (company_id, run_id, employee_id, project_id, cost_center_id,
                 base_salary_minor, salary_snapshot_minor, work_days,
                 allowances_minor, bonuses_minor, deductions_minor,
                 gross_minor, advance_offset_minor, loan_offset_minor,
                 net_payable_minor, net_minor, payment_status)
            VALUES ($1, $2, $3, $4, $5, $6, 0, 0, $7, $8, $9, $10, 0, 0, $10, $10, 'UNPAID')
            "#,
        )
        .bind(user.0.company_id)
        .bind(run.id)
        .bind(line.employee_id)
        .bind(line.project_id)
        .bind(line.cost_center_id)
        .bind(0i64) // base_salary_minor (manual: unknown)
        .bind(line.allowances_minor.unwrap_or(0))
        .bind(line.bonuses_minor.unwrap_or(0))
        .bind(line.deductions_minor.unwrap_or(0))
        .bind(line.gross_minor)
        .execute(&mut *tx)
        .await?;
    }

    let mut gross = 0i64;
    for line in &payload.lines {
        gross = gross.checked_add(line.gross_minor).ok_or_else(|| {
            AppError::Validation("gross total overflow".into())
        })?;
    }

    let run = sqlx::query_as::<_, PayrollRun>(
        r#"
        UPDATE payroll.payroll_run
        SET gross_minor = $2, net_minor = $2
        WHERE company_id = $1 AND id = $3
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(gross)
    .bind(run.id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(run)))
}

#[derive(Debug, Deserialize)]
pub struct PayrollRunListQuery {
    pub status: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    pub format: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PatchPayrollLine {
    pub work_days: Option<i32>,
    pub allowances_minor: Option<i64>,
    pub bonuses_minor: Option<i64>,
    pub deductions_minor: Option<i64>,
}

pub async fn generate_payroll_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<GeneratePayrollRun>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    require(&user.0, "employees:payroll:manage")?;

    require_company_wide_project_scope(&user.0)?;

    if payload.period_end < payload.period_start {
        return Err(AppError::Validation("period_end must be >= period_start".into()));
    }
    let run_type = match payload.run_type.as_deref() {
        Some("FINAL_SETTLEMENT") => "FINAL_SETTLEMENT",
        Some("STANDARD") | None => "STANDARD",
        Some(_) => return Err(AppError::Validation("invalid run_type".into())),
    };
    let days_per_month = new_payroll_days_per_month(payload.days_per_month)?;

    let period_days = (payload.period_end - payload.period_start).num_days() + 1;
    let default_work_days = period_days.clamp(0, days_per_month as i64) as i32;
    let work_days = payload
        .work_days
        .unwrap_or(default_work_days)
        .clamp(0, days_per_month);

    let allowances = payload.allowances_minor.unwrap_or(0);
    let bonuses = payload.bonuses_minor.unwrap_or(0);
    let deductions = payload.deductions_minor.unwrap_or(0);

    let mut tx = state.pool.begin().await?;
    let run_no = match payload.run_no.as_deref() {
        Some(n) => n.to_string(),
        None => {
            yl_accounting::posting::next_sequence(
                &mut *tx,
                user.0.company_id,
                "payroll_run",
                "PYR-",
                6,
            )
            .await?
        }
    };

    let run = sqlx::query_as::<_, PayrollRun>(
        r#"
        INSERT INTO payroll.payroll_run
            (company_id, run_no, description, period_start, period_end, status,
             type, days_per_month, wallet_id,
             gross_minor, advance_offset_minor, loan_offset_minor, net_minor, paid_minor)
        VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8, 0, 0, 0, 0, 0)
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(&run_no)
    .bind(&payload.description)
    .bind(payload.period_start)
    .bind(payload.period_end)
    .bind(run_type)
    .bind(days_per_month)
    .bind(payload.wallet_id)
    .fetch_one(&mut *tx)
    .await?;

    // Load candidate employees.
    let employees = if let Some(ids) = &payload.employee_ids {
        if ids.is_empty() {
            Vec::new()
        } else {
            sqlx::query_as::<_, Employee>(
                "SELECT * FROM payroll.employee \
                 WHERE company_id = $1 AND id = ANY($2) \
                 ORDER BY code",
            )
            .bind(user.0.company_id)
            .bind(ids)
            .fetch_all(&mut *tx)
            .await?
        }
    } else {
        sqlx::query_as::<_, Employee>(
            "SELECT * FROM payroll.employee \
             WHERE company_id = $1 AND status IN ('ACTIVE','ON_LEAVE') \
             ORDER BY code",
        )
        .bind(user.0.company_id)
        .fetch_all(&mut *tx)
        .await?
    };

    let mut generated = 0i64;
    let mut skipped = 0i64;
    let mut errors: Vec<serde_json::Value> = Vec::new();

    for emp in &employees {
        if emp.status == "TERMINATED" {
            skipped += 1;
            continue;
        }
        if emp.project_id.is_none() && emp.cost_center_id.is_none() {
            errors.push(serde_json::json!({
                "employee_id": emp.id,
                "reason": "missing dimension (project_id or cost_center_id required)"
            }));
            continue;
        }
        validate_project_dimensions_in_company(&mut tx, user.0.company_id, emp.project_id, emp.cost_center_id).await?;
        let snapshot = emp.salary_minor;
        // base = round(snapshot * work_days / days_per_month)
        let attendance = sqlx::query_as::<_, (i64, i64, i64, i64)>(
            r#"
            SELECT COUNT(*)::bigint,
                   COUNT(*) FILTER (WHERE ar.approval_status = 'PENDING')::bigint,
                   COUNT(*) FILTER (WHERE ar.approval_status = 'APPROVED')::bigint,
                   COALESCE(SUM(f.paid_half_days) FILTER (WHERE ar.approval_status = 'APPROVED'), 0)::bigint
            FROM payroll.attendance_record ar
            JOIN payroll.attendance_pay_factor f
              ON f.policy_version = ar.policy_version AND f.status = ar.status
            WHERE ar.company_id = $1 AND ar.employee_id = $2
              AND ar.attendance_date BETWEEN $3 AND $4
              AND ar.policy_version = $5
            "#,
        )
        .bind(user.0.company_id)
        .bind(emp.id)
        .bind(payload.period_start)
        .bind(payload.period_end)
        .bind(ATTENDANCE_POLICY_VERSION)
        .fetch_one(&mut *tx)
        .await?;
        ensure_no_pending_attendance(attendance.1, &emp.code)?;
        let attendance_half_days = effective_attendance_half_days(
            attendance.0,
            attendance.2,
            attendance.3,
            work_days,
        )?;
        let effective_work_days = attendance_half_days / ATTENDANCE_HALF_DAY_UNITS;
        let base = prorated_salary_minor(snapshot, attendance_half_days, days_per_month)?;
        let gross = base
            .checked_add(allowances)
            .and_then(|g| g.checked_add(bonuses))
            .and_then(|g| g.checked_sub(deductions));
        let gross = match gross {
            Some(g) if g >= 0 => g,
            Some(_) => {
                errors.push(serde_json::json!({
                    "employee_id": emp.id,
                    "reason": "deductions exceed gross"
                }));
                continue;
            }
            None => {
                errors.push(serde_json::json!({
                    "employee_id": emp.id,
                    "reason": "arithmetic overflow"
                }));
                continue;
            }
        };

        // Insert line; UNIQUE(run_id, employee_id) → skip on conflict.
        let inserted = sqlx::query_as::<_, PayrollLine>(
            r#"
            INSERT INTO payroll.payroll_line
                (company_id, run_id, employee_id, project_id, cost_center_id,
                 base_salary_minor, salary_snapshot_minor, work_days, attendance_half_days,
                 allowances_minor, bonuses_minor, deductions_minor,
                 gross_minor, advance_offset_minor, loan_offset_minor,
                 net_payable_minor, net_minor, payment_status)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0, 0, $13, $13, 'UNPAID')
            RETURNING id, run_id, employee_id, $14::text AS full_name, project_id,
                      cost_center_id, base_salary_minor, salary_snapshot_minor,
                      work_days, attendance_half_days, allowances_minor, bonuses_minor, deductions_minor,
                      gross_minor, advance_offset_minor, loan_offset_minor,
                      net_payable_minor, net_minor, paid_minor, payment_status
            "#,
        )
        .bind(user.0.company_id)
        .bind(run.id)
        .bind(emp.id)
        .bind(emp.project_id)
        .bind(emp.cost_center_id)
        .bind(base)
        .bind(snapshot)
        .bind(effective_work_days)
        .bind(attendance_half_days)
        .bind(allowances)
        .bind(bonuses)
        .bind(deductions)
        .bind(gross)
        .bind(&emp.full_name)
        .fetch_optional(&mut *tx)
        .await;

        match inserted {
            Ok(Some(_line)) => {
                generated += 1;
            }
            Ok(None) => {
                skipped += 1;
            }
            Err(e) => {
                // Unique violation on (run_id, employee_id) → treat as skipped.
                if e.to_string().contains("unique") || e.to_string().contains("duplicate") {
                    skipped += 1;
                } else {
                    errors.push(serde_json::json!({
                        "employee_id": emp.id,
                        "reason": e.to_string()
                    }));
                }
            }
        }
    }

    // Re-query the persisted lines so retries and pre-existing draft lines are
    // included. PostgreSQL SUM(bigint)::bigint fails closed if the total overflows.
    let total_gross: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(gross_minor),0)::bigint FROM payroll.payroll_line WHERE run_id = $1",
    )
    .bind(run.id)
    .fetch_one(&mut *tx)
    .await?;

    let run = sqlx::query_as::<_, PayrollRun>(
        r#"
        UPDATE payroll.payroll_run
        SET gross_minor = $2, net_minor = $2
        WHERE company_id = $1 AND id = $3
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(total_gross)
    .bind(run.id)
    .fetch_one(&mut *tx)
    .await?;

    // Re-fetch lines with full_name for the response.
    let lines = sqlx::query_as::<_, PayrollLine>(
        r#"
        SELECT pl.id, pl.run_id, pl.employee_id, e.full_name, pl.project_id,
               pl.cost_center_id, pl.base_salary_minor, pl.salary_snapshot_minor,
               pl.work_days, pl.attendance_half_days, pl.allowances_minor, pl.bonuses_minor,
               pl.deductions_minor, pl.gross_minor, pl.advance_offset_minor,
               pl.loan_offset_minor, pl.net_payable_minor, pl.net_minor,
               pl.paid_minor, pl.payment_status
        FROM payroll.payroll_line pl
        JOIN payroll.employee e ON e.id = pl.employee_id
        WHERE pl.run_id = $1
        ORDER BY pl.id
        "#,
    )
    .bind(run.id)
    .fetch_all(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({
            "run": run,
            "lines": lines,
            "generated": generated,
            "skipped": skipped,
            "errors": errors,
        })),
    ))
}

pub async fn list_payroll_runs(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<PayrollRunListQuery>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "employees:payroll:view")?;

    require_company_wide_project_scope(&user.0)?;

    let page = query.page.unwrap_or(1).max(1);
    let page_size = query.page_size.unwrap_or(50).clamp(1, 500);
    let offset = (page - 1) * page_size;

    let status = query.status.clone();
    let rows = sqlx::query_as::<_, PayrollRun>(
        r#"
        SELECT * FROM payroll.payroll_run
        WHERE company_id = $1 AND ($2::text IS NULL OR status = $3)
        ORDER BY period_end DESC, run_no DESC
        LIMIT $4 OFFSET $5
        "#,
    )
    .bind(user.0.company_id)
    .bind(status.clone())
    .bind(status.clone())
    .bind(page_size)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;

    let total: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*)::bigint FROM payroll.payroll_run \
         WHERE company_id = $1 AND ($2::text IS NULL OR status = $3)",
    )
    .bind(user.0.company_id)
    .bind(query.status.clone())
    .bind(query.status.clone())
    .fetch_one(&state.pool)
    .await?;

    // Summary: posted runs with paid < net.
    let (outstanding, unpaid): (i64, i64) = sqlx::query_as::<_, (i64, i64)>(
        r#"
        SELECT COALESCE(SUM(net_minor - paid_minor), 0)::bigint,
               COUNT(*)::bigint
        FROM payroll.payroll_run
        WHERE company_id = $1 AND status = 'POSTED' AND paid_minor < net_minor
        "#,
    )
    .bind(user.0.company_id)
    .fetch_one(&state.pool)
    .await?;

    let total_pages = if total == 0 {
        1
    } else {
        (total + page_size - 1) / page_size
    };

    if query.format.as_deref() == Some("array") {
        return Ok(Json(serde_json::json!(rows)));
    }

    Ok(Json(serde_json::json!({
        "runs": rows,
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_pages": total_pages,
        "summary": {
            "outstanding_salary_minor": outstanding,
            "unpaid_payrolls": unpaid,
        },
    })))
}

pub async fn patch_payroll_line(
    State(state): State<AppState>,
    user: CurrentUser,
    Path((run_id, line_id)): Path<(Uuid, Uuid)>,
    Json(payload): Json<PatchPayrollLine>,
) -> AppResult<Json<PayrollLine>> {
    require(&user.0, "employees:payroll:manage")?;

    require_company_wide_project_scope(&user.0)?;

    let mut tx = state.pool.begin().await?;

    let run = sqlx::query_as::<_, PayrollRun>(
        "SELECT * FROM payroll.payroll_run WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(run_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payroll run {run_id}")))?;

    if run.status != "DRAFT" {
        return Err(AppError::Conflict("only draft payroll runs can be edited".into()));
    }

    let line = sqlx::query_as::<_, PayrollLine>(
        r#"
        SELECT pl.id, pl.run_id, pl.employee_id, e.full_name, pl.project_id,
               pl.cost_center_id, pl.base_salary_minor, pl.salary_snapshot_minor,
               pl.work_days, pl.attendance_half_days, pl.allowances_minor, pl.bonuses_minor,
               pl.deductions_minor, pl.gross_minor, pl.advance_offset_minor,
               pl.loan_offset_minor, pl.net_payable_minor, pl.net_minor,
               pl.paid_minor, pl.payment_status
        FROM payroll.payroll_line pl
        JOIN payroll.employee e ON e.id = pl.employee_id
        WHERE pl.id = $1 AND pl.run_id = $2
        "#,
    )
    .bind(line_id)
    .bind(run_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payroll line {line_id}")))?;

    if line.salary_snapshot_minor == 0 {
        return Err(AppError::Validation(
            "manual lines (no salary snapshot) cannot be patched; use manual edit".into(),
        ));
    }

    let work_days = payload.work_days.unwrap_or(line.work_days).clamp(0, run.days_per_month);
    let attendance_half_days = if payload.work_days.is_some() {
        work_days.checked_mul(ATTENDANCE_HALF_DAY_UNITS)
            .ok_or_else(|| AppError::Validation("attendance total overflow".into()))?
    } else {
        line.attendance_half_days
    };
    let allowances = payload.allowances_minor.unwrap_or(line.allowances_minor);
    let bonuses = payload.bonuses_minor.unwrap_or(line.bonuses_minor);
    let deductions = payload.deductions_minor.unwrap_or(line.deductions_minor);

    let base = prorated_salary_minor(line.salary_snapshot_minor, attendance_half_days, run.days_per_month)?;
    let gross = base
        .checked_add(allowances)
        .and_then(|g| g.checked_add(bonuses))
        .and_then(|g| g.checked_sub(deductions))
        .ok_or_else(|| AppError::Validation("arithmetic overflow".into()))?;
    if gross < 0 {
        return Err(AppError::Validation("deductions exceed gross".into()));
    }
    let net = gross; // offsets stay 0 this phase

    sqlx::query(
        r#"
        UPDATE payroll.payroll_line
        SET work_days = $2, attendance_half_days = $3,
            allowances_minor = $4, bonuses_minor = $5,
            deductions_minor = $6, base_salary_minor = $7, gross_minor = $8,
            net_payable_minor = $9, net_minor = $10
        WHERE id = $1
        "#,
    )
    .bind(line_id)
    .bind(work_days)
    .bind(attendance_half_days)
    .bind(allowances)
    .bind(bonuses)
    .bind(deductions)
    .bind(base)
    .bind(gross)
    .bind(net)
    .bind(net)
    .execute(&mut *tx)
    .await?;

    // Roll up run totals.
    let agg = sqlx::query_as::<_, (i64,)>(
        "SELECT COALESCE(SUM(gross_minor),0)::bigint FROM payroll.payroll_line WHERE run_id = $1",
    )
    .bind(run_id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE payroll.payroll_run SET gross_minor = $2, net_minor = $2 WHERE id = $1",
    )
    .bind(run_id)
    .bind(agg.0)
    .execute(&mut *tx)
    .await?;

    let updated = sqlx::query_as::<_, PayrollLine>(
        r#"
        SELECT pl.id, pl.run_id, pl.employee_id, e.full_name, pl.project_id,
               pl.cost_center_id, pl.base_salary_minor, pl.salary_snapshot_minor,
               pl.work_days, pl.attendance_half_days, pl.allowances_minor, pl.bonuses_minor,
               pl.deductions_minor, pl.gross_minor, pl.advance_offset_minor,
               pl.loan_offset_minor, pl.net_payable_minor, pl.net_minor,
               pl.paid_minor, pl.payment_status
        FROM payroll.payroll_line pl
        JOIN payroll.employee e ON e.id = pl.employee_id
        WHERE pl.id = $1
        "#,
    )
    .bind(line_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

pub async fn get_payroll_summary(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "employees:payroll:view")?;

    require_company_wide_project_scope(&user.0)?;
    let (outstanding, unpaid): (i64, i64) = sqlx::query_as::<_, (i64, i64)>(
        r#"
        SELECT COALESCE(SUM(net_minor - paid_minor), 0)::bigint,
               COUNT(*)::bigint
        FROM payroll.payroll_run
        WHERE company_id = $1 AND status = 'POSTED' AND paid_minor < net_minor
        "#,
    )
    .bind(user.0.company_id)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(serde_json::json!({
        "outstanding_salary_minor": outstanding,
        "unpaid_payrolls": unpaid,
    })))
}

pub async fn get_payroll_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "employees:payroll:view")?;

    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let run = sqlx::query_as::<_, PayrollRun>(
        "SELECT * FROM payroll.payroll_run WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payroll run {id}")))?;
    let lines = sqlx::query_as::<_, PayrollLine>(
        r#"
        SELECT pl.id, pl.run_id, pl.employee_id, e.full_name, pl.project_id,
               pl.cost_center_id, pl.base_salary_minor, pl.salary_snapshot_minor,
               pl.work_days, pl.attendance_half_days, pl.allowances_minor, pl.bonuses_minor,
               pl.deductions_minor, pl.gross_minor, pl.advance_offset_minor,
               pl.loan_offset_minor, pl.net_payable_minor, pl.net_minor,
               pl.paid_minor, pl.payment_status
        FROM payroll.payroll_line pl
        JOIN payroll.employee e ON e.id = pl.employee_id
        WHERE pl.run_id = $1
        ORDER BY pl.id
        "#,
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let allocation_rows = sqlx::query_as::<_, (Uuid, Uuid, String, i64, String, Option<chrono::DateTime<Utc>>)>(
        r#"
        SELECT allocation.id, allocation.employee_advance_id, advance.advance_no,
               allocation.amount_minor, allocation.status, allocation.reversed_at
        FROM payroll.employee_advance_allocation allocation
        JOIN payroll.employee_advance advance
          ON advance.id = allocation.employee_advance_id
        WHERE allocation.company_id = $1 AND allocation.payroll_run_id = $2
        ORDER BY advance.advance_date, advance.created_at, advance.id
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let advance_allocations: Vec<serde_json::Value> = allocation_rows
        .into_iter()
        .map(|(allocation_id, advance_id, advance_no, amount_minor, status, reversed_at)| {
            serde_json::json!({
                "id": allocation_id,
                "employee_advance_id": advance_id,
                "advance_no": advance_no,
                "amount_minor": amount_minor,
                "status": status,
                "reversed_at": reversed_at,
            })
        })
        .collect();
    let payment_allocation_rows = sqlx::query_as::<_, (Uuid, Uuid, String, Uuid, Uuid, String, i64, String, Option<chrono::DateTime<Utc>>)>(
        r#"
        SELECT allocation.id, allocation.payroll_payment_id, payment.payment_no,
               allocation.payroll_line_id, allocation.employee_id, employee.full_name,
               allocation.amount_minor, allocation.status, allocation.reversed_at
        FROM payroll.payroll_payment_allocation allocation
        JOIN payroll.payroll_payment payment
          ON payment.id = allocation.payroll_payment_id
        JOIN payroll.employee employee
          ON employee.id = allocation.employee_id
        WHERE allocation.company_id = $1 AND allocation.payroll_run_id = $2
        ORDER BY payment.payment_date, payment.created_at, allocation.id
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let payment_allocations: Vec<serde_json::Value> = payment_allocation_rows
        .into_iter()
        .map(|(allocation_id, payment_id, payment_no, line_id, employee_id, employee_name, amount_minor, status, reversed_at)| {
            serde_json::json!({
                "id": allocation_id,
                "payroll_payment_id": payment_id,
                "payment_no": payment_no,
                "payroll_line_id": line_id,
                "employee_id": employee_id,
                "employee_name": employee_name,
                "amount_minor": amount_minor,
                "status": status,
                "reversed_at": reversed_at,
            })
        })
        .collect();
    let loan_allocation_rows = sqlx::query_as::<_, (Uuid, Uuid, String, Uuid, i64, String, Option<chrono::DateTime<Utc>>)>(
        r#"
        SELECT allocation.id, allocation.employee_loan_id, loan.loan_no,
               allocation.payroll_line_id, allocation.amount_minor,
               allocation.status, allocation.reversed_at
        FROM payroll.employee_loan_allocation allocation
        JOIN payroll.employee_loan loan
          ON loan.id = allocation.employee_loan_id
        WHERE allocation.company_id = $1 AND allocation.payroll_run_id = $2
        ORDER BY loan.issue_date, loan.loan_no, allocation.id
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let loan_allocations: Vec<serde_json::Value> = loan_allocation_rows
        .into_iter()
        .map(|(allocation_id, loan_id, loan_no, line_id, amount_minor, status, reversed_at)| {
            serde_json::json!({
                "id": allocation_id,
                "employee_loan_id": loan_id,
                "loan_no": loan_no,
                "payroll_line_id": line_id,
                "amount_minor": amount_minor,
                "status": status,
                "reversed_at": reversed_at,
            })
        })
        .collect();
    Ok(Json(serde_json::json!({
        "run": run,
        "lines": lines,
        "advance_allocations": advance_allocations,
        "loan_allocations": loan_allocations,
        "payment_allocations": payment_allocations,
    })))
}

fn plan_employee_advance_recovery(
    advances: &[(Uuid, i64, i64)],
    available_minor: i64,
) -> AppResult<Vec<(Uuid, i64, i64)>> {
    if available_minor < 0 {
        return Err(AppError::Validation("available payroll net cannot be negative".into()));
    }
    let mut remaining = available_minor;
    let mut plan = Vec::new();
    for (advance_id, amount_minor, recovered_minor) in advances {
        if *amount_minor <= 0 || *recovered_minor < 0 || *recovered_minor > *amount_minor {
            return Err(AppError::Validation("invalid employee advance balance".into()));
        }
        if remaining == 0 {
            break;
        }
        let outstanding = amount_minor.checked_sub(*recovered_minor)
            .ok_or_else(|| AppError::Validation("invalid employee advance balance".into()))?;
        if outstanding == 0 {
            continue;
        }
        let allocation = remaining.min(outstanding);
        let new_recovered = recovered_minor.checked_add(allocation)
            .ok_or_else(|| AppError::Validation("employee advance overflow".into()))?;
        plan.push((*advance_id, allocation, new_recovered));
        remaining -= allocation;
    }
    Ok(plan)
}

async fn allocate_employee_advances_for_run(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    run_id: Uuid,
    period_end: NaiveDate,
) -> AppResult<i64> {
    let lines = sqlx::query_as::<_, (Uuid, Uuid, i64, i64, i64, i64, i64)>(
        r#"
        SELECT id, employee_id, gross_minor, advance_offset_minor,
               loan_offset_minor, net_minor, paid_minor
        FROM payroll.payroll_line
        WHERE run_id = $1
        ORDER BY employee_id, id
        FOR UPDATE
        "#,
    )
    .bind(run_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut total_recovered = 0i64;
    for (line_id, employee_id, gross, existing_advance, loan_offset, current_net, paid) in lines {
        if paid > 0 {
            return Err(AppError::Conflict(
                "draft payroll line unexpectedly contains payments".into(),
            ));
        }
        let available = current_net.max(0);
        if available == 0 {
            continue;
        }

        // Lock this employee's open advances in deterministic FIFO order. The
        // row locks serialize approvals of concurrent payroll runs.
        let advances = sqlx::query_as::<_, (Uuid, i64, i64)>(
            r#"
            SELECT id, amount_minor, recovered_minor
            FROM payroll.employee_advance
            WHERE company_id = $1 AND employee_id = $2
              AND advance_date <= $3
              AND status IN ('OPEN','PARTIALLY_RECOVERED')
              AND recovered_minor < amount_minor
            ORDER BY advance_date, created_at, id
            FOR UPDATE
            "#,
        )
        .bind(company_id)
        .bind(employee_id)
        .bind(period_end)
        .fetch_all(&mut **tx)
        .await?;

        let advance_rows: Vec<(Uuid, i64, i64)> = advances;
        let plan = plan_employee_advance_recovery(&advance_rows, available)?;
        let mut line_recovered = 0i64;
        for (advance_id, allocation, new_recovered) in plan {
            let amount_minor = advance_rows.iter()
                .find(|(id, _, _)| *id == advance_id)
                .map(|(_, amount, _)| *amount)
                .ok_or_else(|| AppError::Validation("advance disappeared from FIFO plan".into()))?;
            let new_status = if new_recovered == amount_minor { "RECOVERED" } else { "PARTIALLY_RECOVERED" };

            sqlx::query(
                r#"
                UPDATE payroll.employee_advance
                SET recovered_minor = $2, status = $3, version = version + 1
                WHERE company_id = $1 AND id = $4
                "#,
            )
            .bind(company_id)
            .bind(new_recovered)
            .bind(new_status)
            .bind(advance_id)
            .execute(&mut **tx)
            .await?;

            sqlx::query(
                r#"
                INSERT INTO payroll.employee_advance_allocation
                    (company_id, employee_advance_id, payroll_run_id, payroll_line_id, amount_minor)
                VALUES ($1, $2, $3, $4, $5)
                "#,
            )
            .bind(company_id)
            .bind(advance_id)
            .bind(run_id)
            .bind(line_id)
            .bind(allocation)
            .execute(&mut **tx)
            .await?;

            line_recovered = line_recovered.checked_add(allocation)
                .ok_or_else(|| AppError::Validation("payroll advance total overflow".into()))?;
        }

        if line_recovered > 0 {
            let advance_offset = existing_advance.checked_add(line_recovered)
                .ok_or_else(|| AppError::Validation("payroll advance offset overflow".into()))?;
            let net = gross.checked_sub(advance_offset)
                .and_then(|v| v.checked_sub(loan_offset))
                .ok_or_else(|| AppError::Validation("payroll net overflow".into()))?;
            if net < 0 {
                return Err(AppError::Validation("advance recovery exceeds employee net pay".into()));
            }
            sqlx::query(
                r#"
                UPDATE payroll.payroll_line
                SET advance_offset_minor = $2, net_payable_minor = $3, net_minor = $3
                WHERE id = $1
                "#,
            )
            .bind(line_id)
            .bind(advance_offset)
            .bind(net)
            .execute(&mut **tx)
            .await?;
            total_recovered = total_recovered.checked_add(line_recovered)
                .ok_or_else(|| AppError::Validation("payroll advance total overflow".into()))?;
        }
    }
    Ok(total_recovered)
}

async fn reverse_employee_advance_allocations(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    run_id: Uuid,
) -> AppResult<()> {
    let allocations = sqlx::query_as::<_, (Uuid, Uuid, i64)>(
        r#"
        SELECT id, employee_advance_id, amount_minor
        FROM payroll.employee_advance_allocation
        WHERE company_id = $1 AND payroll_run_id = $2 AND status = 'ACTIVE'
        ORDER BY employee_advance_id, id
        FOR UPDATE
        "#,
    )
    .bind(company_id)
    .bind(run_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut affected_advances = std::collections::BTreeSet::new();
    for (allocation_id, advance_id, _amount_minor) in allocations {
        sqlx::query(
            "UPDATE payroll.employee_advance_allocation SET status = 'REVERSED', reversed_at = now() WHERE id = $1",
        )
        .bind(allocation_id)
        .execute(&mut **tx)
        .await?;
        affected_advances.insert(advance_id);
    }

    // Recalculate from all still-active allocations. A simple subtraction is
    // incorrect when a later payroll has already recovered another part of
    // the same advance and an earlier payroll is subsequently reversed.
    for advance_id in affected_advances {
        let (amount,): (i64,) = sqlx::query_as(
            "SELECT amount_minor FROM payroll.employee_advance WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(company_id)
        .bind(advance_id)
        .fetch_one(&mut **tx)
        .await?;
        let recovered: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_advance_allocation WHERE company_id = $1 AND employee_advance_id = $2 AND status = 'ACTIVE'",
        )
        .bind(company_id)
        .bind(advance_id)
        .fetch_one(&mut **tx)
        .await?;
        if recovered < 0 || recovered > amount {
            return Err(AppError::Validation("active employee advance allocations exceed the advance".into()));
        }
        let status = if recovered == 0 { "OPEN" }
            else if recovered == amount { "RECOVERED" }
            else { "PARTIALLY_RECOVERED" };
        sqlx::query(
            "UPDATE payroll.employee_advance SET recovered_minor = $2, status = $3, version = version + 1 WHERE company_id = $1 AND id = $4",
        )
        .bind(company_id)
        .bind(recovered)
        .bind(status)
        .bind(advance_id)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

fn plan_employee_loan_recovery(
    loans: &[(Uuid, i64, Option<i64>)],
    available_minor: i64,
) -> AppResult<Vec<(Uuid, i64, i64)>> {
    if available_minor < 0 {
        return Err(AppError::Validation("available payroll amount cannot be negative".into()));
    }
    let mut remaining = available_minor;
    let mut plan = Vec::new();
    for (loan_id, balance_minor, installment_minor) in loans {
        if *balance_minor < 0 {
            return Err(AppError::Validation("employee loan balance cannot be negative".into()));
        }
        if remaining == 0 {
            break;
        }
        if *balance_minor == 0 {
            continue;
        }
        let scheduled = installment_minor.unwrap_or(*balance_minor).min(*balance_minor);
        if scheduled <= 0 {
            continue;
        }
        let allocation = remaining.min(scheduled);
        let new_balance = balance_minor.checked_sub(allocation)
            .ok_or_else(|| AppError::Validation("employee loan recovery overflow".into()))?;
        plan.push((*loan_id, allocation, new_balance));
        remaining = remaining.checked_sub(allocation)
            .ok_or_else(|| AppError::Validation("employee loan recovery overflow".into()))?;
    }
    Ok(plan)
}

async fn recompute_employee_loan_balance(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    loan_id: Uuid,
) -> AppResult<i64> {
    let (principal, current_status): (i64, String) = sqlx::query_as(
        "SELECT principal_minor, status FROM payroll.employee_loan WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(company_id)
    .bind(loan_id)
    .fetch_one(&mut **tx)
    .await?;
    let payroll_recovered: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_loan_allocation WHERE company_id = $1 AND employee_loan_id = $2 AND status = 'ACTIVE'",
    )
    .bind(company_id)
    .bind(loan_id)
    .fetch_one(&mut **tx)
    .await?;
    let manual_recovered: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_loan_repayment WHERE company_id = $1 AND employee_loan_id = $2 AND status = 'POSTED'",
    )
    .bind(company_id)
    .bind(loan_id)
    .fetch_one(&mut **tx)
    .await?;
    let recovered = payroll_recovered.checked_add(manual_recovered)
        .ok_or_else(|| AppError::Validation("employee loan recovered total overflow".into()))?;
    let balance = principal.checked_sub(recovered)
        .ok_or_else(|| AppError::Conflict("employee loan recoveries exceed principal".into()))?;
    if balance < 0 || balance > principal {
        return Err(AppError::Conflict("employee loan balance is outside principal bounds".into()));
    }
    if matches!(current_status.as_str(), "ACTIVE" | "PAID") {
        let status = if balance == 0 { "PAID" } else { "ACTIVE" };
        sqlx::query(
            "UPDATE payroll.employee_loan SET balance_minor = $3, status = $4, version = version + 1 WHERE company_id = $1 AND id = $2",
        )
        .bind(company_id)
        .bind(loan_id)
        .bind(balance)
        .bind(status)
        .execute(&mut **tx)
        .await?;
    }
    Ok(balance)
}

async fn allocate_employee_loans_for_run(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    run_id: Uuid,
    period_end: NaiveDate,
) -> AppResult<i64> {
    let lines = sqlx::query_as::<_, (Uuid, Uuid, i64, i64, i64, i64, i64)>(
        r#"
        SELECT id, employee_id, gross_minor, advance_offset_minor,
               loan_offset_minor, net_minor, paid_minor
        FROM payroll.payroll_line
        WHERE run_id = $1
        ORDER BY employee_id, id
        FOR UPDATE
        "#,
    )
    .bind(run_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut total_recovered = 0i64;
    for (line_id, employee_id, gross, advance_offset, existing_loan_offset, current_net, paid) in lines {
        if paid > 0 {
            return Err(AppError::Conflict(
                "draft payroll line unexpectedly contains payments".into(),
            ));
        }
        let available = current_net.max(0);
        if available == 0 {
            continue;
        }

        let loans = sqlx::query_as::<_, (Uuid, i64, Option<i64>)>(
            r#"
            SELECT id, balance_minor, monthly_installment_minor
            FROM payroll.employee_loan
            WHERE company_id = $1 AND employee_id = $2
              AND issue_date <= $3 AND status = 'ACTIVE'
              AND auto_deduct = TRUE AND balance_minor > 0
            ORDER BY issue_date, created_at, id
            FOR UPDATE
            "#,
        )
        .bind(company_id)
        .bind(employee_id)
        .bind(period_end)
        .fetch_all(&mut **tx)
        .await?;

        // Pending manual repayments reserve part of the balance so payroll
        // cannot recover the same amount while a cash repayment awaits approval.
        let mut effective_loans = Vec::with_capacity(loans.len());
        for (loan_id, balance, installment) in &loans {
            let pending: i64 = sqlx::query_scalar(
                "SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_loan_repayment WHERE company_id = $1 AND employee_loan_id = $2 AND status = 'PENDING'",
            )
            .bind(company_id)
            .bind(loan_id)
            .fetch_one(&mut **tx)
            .await?;
            let effective_balance = balance.checked_sub(pending)
                .ok_or_else(|| AppError::Conflict("pending employee loan repayments exceed balance".into()))?;
            if effective_balance < 0 {
                return Err(AppError::Conflict("pending employee loan repayments exceed balance".into()));
            }
            effective_loans.push((*loan_id, effective_balance, *installment));
        }

        let plan = plan_employee_loan_recovery(&effective_loans, available)?;
        let mut line_recovered = 0i64;
        for (loan_id, allocation, _new_effective_balance) in plan {
            let actual_balance = loans.iter()
                .find(|(id, _, _)| *id == loan_id)
                .map(|(_, balance, _)| *balance)
                .ok_or_else(|| AppError::Validation("loan disappeared from FIFO plan".into()))?;
            let new_balance = actual_balance.checked_sub(allocation)
                .ok_or_else(|| AppError::Validation("employee loan balance overflow".into()))?;
            if new_balance < 0 {
                return Err(AppError::Conflict("employee loan recovery exceeds current balance".into()));
            }
            let new_status = if new_balance == 0 { "PAID" } else { "ACTIVE" };
            sqlx::query(
                "UPDATE payroll.employee_loan SET balance_minor = $3, status = $4, version = version + 1 WHERE company_id = $1 AND id = $2",
            )
            .bind(company_id)
            .bind(loan_id)
            .bind(new_balance)
            .bind(new_status)
            .execute(&mut **tx)
            .await?;
            sqlx::query(
                r#"
                INSERT INTO payroll.employee_loan_allocation
                    (company_id, employee_loan_id, payroll_run_id, payroll_line_id, amount_minor)
                VALUES ($1, $2, $3, $4, $5)
                "#,
            )
            .bind(company_id)
            .bind(loan_id)
            .bind(run_id)
            .bind(line_id)
            .bind(allocation)
            .execute(&mut **tx)
            .await?;
            line_recovered = line_recovered.checked_add(allocation)
                .ok_or_else(|| AppError::Validation("payroll loan total overflow".into()))?;
        }

        if line_recovered > 0 {
            let loan_offset = existing_loan_offset.checked_add(line_recovered)
                .ok_or_else(|| AppError::Validation("payroll loan offset overflow".into()))?;
            let net = gross.checked_sub(advance_offset)
                .and_then(|value| value.checked_sub(loan_offset))
                .ok_or_else(|| AppError::Validation("payroll net overflow".into()))?;
            if net < 0 {
                return Err(AppError::Validation("loan recovery exceeds employee net pay".into()));
            }
            sqlx::query(
                "UPDATE payroll.payroll_line SET loan_offset_minor = $2, net_payable_minor = $3, net_minor = $3 WHERE id = $1",
            )
            .bind(line_id)
            .bind(loan_offset)
            .bind(net)
            .execute(&mut **tx)
            .await?;
            total_recovered = total_recovered.checked_add(line_recovered)
                .ok_or_else(|| AppError::Validation("payroll loan total overflow".into()))?;
        }
    }
    Ok(total_recovered)
}

async fn reverse_employee_loan_allocations(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    run_id: Uuid,
) -> AppResult<()> {
    let allocations = sqlx::query_as::<_, (Uuid, Uuid)>(
        r#"
        SELECT id, employee_loan_id
        FROM payroll.employee_loan_allocation
        WHERE company_id = $1 AND payroll_run_id = $2 AND status = 'ACTIVE'
        ORDER BY employee_loan_id, id
        FOR UPDATE
        "#,
    )
    .bind(company_id)
    .bind(run_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut affected_loans = std::collections::BTreeSet::new();
    for (allocation_id, loan_id) in allocations {
        sqlx::query(
            "UPDATE payroll.employee_loan_allocation SET status = 'REVERSED', reversed_at = now() WHERE id = $1",
        )
        .bind(allocation_id)
        .execute(&mut **tx)
        .await?;
        affected_loans.insert(loan_id);
    }
    for loan_id in affected_loans {
        recompute_employee_loan_balance(tx, company_id, loan_id).await?;
    }
    Ok(())
}

pub async fn approve_payroll_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(_payload): Json<PayrollAction>,
) -> AppResult<Json<PayrollRun>> {
    require(&user.0, "employees:payroll:approve")?;

    require_company_wide_project_scope(&user.0)?;

    let mut tx = state.pool.begin().await?;

    let run = sqlx::query_as::<_, PayrollRun>(
        "SELECT * FROM payroll.payroll_run WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payroll run {id}")))?;

    if run.status != "DRAFT" {
        return Err(AppError::Conflict("only draft payroll runs can be approved".into()));
    }

    // Reserve/recover outstanding employee advances in FIFO order before
    // approval. This runs under row locks and shares the approval transaction.
    let advance_recovered = allocate_employee_advances_for_run(&mut tx, user.0.company_id, id, run.period_end).await?;
    let loan_recovered = allocate_employee_loans_for_run(&mut tx, user.0.company_id, id, run.period_end).await?;
    let total_advance_offset = run.advance_offset_minor.checked_add(advance_recovered)
        .ok_or_else(|| AppError::Validation("payroll advance offset overflow".into()))?;
    let total_loan_offset = run.loan_offset_minor.checked_add(loan_recovered)
        .ok_or_else(|| AppError::Validation("payroll loan offset overflow".into()))?;
    let net_minor = run.gross_minor.checked_sub(total_advance_offset)
        .and_then(|value| value.checked_sub(total_loan_offset))
        .filter(|value| *value >= 0)
        .ok_or_else(|| AppError::Validation("payroll recovery offsets exceed gross payable".into()))?;
    let run = sqlx::query_as::<_, PayrollRun>(
        r#"
        UPDATE payroll.payroll_run
        SET status = 'APPROVED', approved_by = $3, approved_at = now(),
            advance_offset_minor = $4,
            loan_offset_minor = $5,
            net_minor = $6,
            version = version + 1
        WHERE company_id = $1 AND id = $2
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(user.0.user_id)
    .bind(total_advance_offset)
    .bind(total_loan_offset)
    .bind(net_minor)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(run))
}

fn build_payroll_accrual_journal_lines(
    lines: &[PayrollLine],
    salary_payable_account_id: Uuid,
    salary_expense_account_id: Uuid,
    run_no: &str,
) -> Vec<JournalLineCommand> {
    let mut journal_lines = Vec::new();
    // Every side of the accrual remains on the employee line's own dimensions.
    for line in lines {
        let dims = (line.project_id, line.cost_center_id);
        let party = Some(PartyRef::Employee(line.employee_id));
        journal_lines.push(
            JournalLineCommand::debit_account(salary_expense_account_id, MoneyMinor(line.gross_minor))
                .with_dimensions(dims.0, dims.1)
                .with_party(party.clone())
                .with_description(format!("Payroll {run_no} gross expense — {}", line.full_name)),
        );
        journal_lines.push(
            JournalLineCommand::credit_account(salary_payable_account_id, MoneyMinor(line.gross_minor))
                .with_dimensions(dims.0, dims.1)
                .with_party(party.clone())
                .with_description(format!("Payroll {run_no} gross payable — {}", line.full_name)),
        );

        if line.advance_offset_minor > 0 {
            journal_lines.push(
                JournalLineCommand::debit_account(salary_payable_account_id, MoneyMinor(line.advance_offset_minor))
                    .with_dimensions(dims.0, dims.1)
                    .with_party(party.clone())
                    .with_description(format!("Payroll {run_no} advance offset — {}", line.full_name)),
            );
            journal_lines.push(
                JournalLineCommand::credit(AccountRole::EmployeeAdvance, MoneyMinor(line.advance_offset_minor))
                    .with_dimensions(dims.0, dims.1)
                    .with_party(party.clone())
                    .with_description(format!("Payroll {run_no} advance recovery — {}", line.full_name)),
            );
        }
        if line.loan_offset_minor > 0 {
            journal_lines.push(
                JournalLineCommand::debit_account(salary_payable_account_id, MoneyMinor(line.loan_offset_minor))
                    .with_dimensions(dims.0, dims.1)
                    .with_party(party.clone())
                    .with_description(format!("Payroll {run_no} loan offset — {}", line.full_name)),
            );
            journal_lines.push(
                JournalLineCommand::credit(AccountRole::EmployeeLoan, MoneyMinor(line.loan_offset_minor))
                    .with_dimensions(dims.0, dims.1)
                    .with_party(party)
                    .with_description(format!("Payroll {run_no} loan recovery — {}", line.full_name)),
            );
        }
    }
    journal_lines
}

pub async fn post_payroll_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<PayrollAction>,
) -> AppResult<Json<PayrollRun>> {
    require(&user.0, "employees:payroll:post")?;

    require_company_wide_project_scope(&user.0)?;

    let date = payload.action_date.unwrap_or_else(|| Utc::now().date_naive());
    let currency = Currency::AFN;

    let mut tx = state.pool.begin().await?;

    let run = sqlx::query_as::<_, PayrollRun>(
        "SELECT * FROM payroll.payroll_run WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payroll run {id}")))?;

    if run.status != "APPROVED" {
        return Err(AppError::Conflict("only approved payroll runs can be posted".into()));
    }

    let lines = sqlx::query_as::<_, PayrollLine>(
        r#"
        SELECT pl.id, pl.run_id, pl.employee_id, e.full_name, pl.project_id,
               pl.cost_center_id, pl.base_salary_minor, pl.salary_snapshot_minor,
               pl.work_days, pl.attendance_half_days, pl.allowances_minor, pl.bonuses_minor,
               pl.deductions_minor, pl.gross_minor, pl.advance_offset_minor,
               pl.loan_offset_minor, pl.net_payable_minor, pl.net_minor,
               pl.paid_minor, pl.payment_status
        FROM payroll.payroll_line pl
        JOIN payroll.employee e ON e.id = pl.employee_id
        WHERE pl.run_id = $1
        ORDER BY pl.id
        "#,
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;

    if lines.is_empty() {
        return Err(AppError::Validation("payroll run has no lines".into()));
    }
    for line in &lines {
        validate_project_dimensions_in_company(&mut tx, user.0.company_id, line.project_id, line.cost_center_id).await?;
    }

    let mut gross = 0i64;
    let mut net = 0i64;
    let mut total_advance_offset = 0i64;
    let mut total_loan_offset = 0i64;
    for line in &lines {
        gross = gross.checked_add(line.gross_minor).ok_or_else(|| AppError::Validation("overflow".into()))?;
        net = net.checked_add(line.net_minor).ok_or_else(|| AppError::Validation("overflow".into()))?;
        total_advance_offset = total_advance_offset.checked_add(line.advance_offset_minor).ok_or_else(|| AppError::Validation("overflow".into()))?;
        total_loan_offset = total_loan_offset.checked_add(line.loan_offset_minor).ok_or_else(|| AppError::Validation("overflow".into()))?;
    }

    // Build accrual journal per design doc 6.7.
    let ap_role = yl_accounting::accounts::resolve_role(&mut tx, user.0.company_id, AccountRole::SalaryPayable).await?;
    let exp_role = yl_accounting::accounts::resolve_role(&mut tx, user.0.company_id, AccountRole::SalaryExpense).await?;

    let journal_lines = build_payroll_accrual_journal_lines(
        &lines,
        ap_role.id,
        exp_role.id,
        &run.run_no,
    );

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::PayrollAccrual,
        posting_date: date,
        source_type: "PAYROLL_RUN".to_string(),
        source_id: run.id,
        reversal_of_id: None,
        description: format!("Payroll accrual {}", run.run_no),
        currency,
        lines: journal_lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let net = gross - total_advance_offset - total_loan_offset;
    let run = sqlx::query_as::<_, PayrollRun>(
        r#"
        UPDATE payroll.payroll_run
        SET status = 'POSTED', advance_offset_minor = $2, loan_offset_minor = $3,
            net_minor = $4, journal_id = $5, posted_at = now(),
            posted_by = $6, version = version + 1
        WHERE company_id = $1 AND id = $7
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(total_advance_offset)
    .bind(total_loan_offset)
    .bind(net)
    .bind(journal.entry.id)
    .bind(user.0.user_id)
    .bind(run.id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(run))
}

pub async fn reverse_payroll_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<PayrollRun>> {
    require(&user.0, "employees:payroll:reverse")?;

    require_company_wide_project_scope(&user.0)?;

    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }

    let mut tx = state.pool.begin().await?;

    let run = sqlx::query_as::<_, PayrollRun>(
        "SELECT * FROM payroll.payroll_run WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payroll run {id}")))?;

    if run.status != "POSTED" || run.reversal_journal_id.is_some() || run.reversed_at.is_some() || run.reversal_reason.is_some() {
        return Err(AppError::Conflict("only a posted payroll run without an existing reversal can be reversed".into()));
    }
    if run.paid_minor != 0 {
        return Err(AppError::Conflict("payroll run has payments; reverse payments first".into()));
    }
    let (foreign_payments, unreversed_payments): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE company_id <> $1)::bigint,
            COUNT(*) FILTER (WHERE company_id = $1 AND status <> 'REVERSED')::bigint
        FROM payroll.payroll_payment
        WHERE run_id = $2
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_payments > 0 {
        return Err(AppError::Conflict(
            "payroll run has cross-company payment records; manual reconciliation required".into(),
        ));
    }
    if unreversed_payments != 0 {
        return Err(AppError::Conflict("payroll run still has unreversed payment source documents".into()));
    }
    let inconsistent_reversed_payments: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
        FROM payroll.payroll_payment pp
        LEFT JOIN accounting.journal_entry original
          ON original.company_id = pp.company_id AND original.id = pp.journal_id
        LEFT JOIN accounting.journal_entry reversal
          ON reversal.company_id = pp.company_id AND reversal.id = pp.reversal_journal_id
        WHERE pp.company_id = $1 AND pp.run_id = $2 AND pp.status = 'REVERSED'
          AND (
              pp.journal_id IS NULL
              OR pp.journal_source_id IS DISTINCT FROM pp.id
              OR pp.reversal_journal_id IS NULL
              OR pp.reversed_at IS NULL
              OR COALESCE(BTRIM(pp.reversal_reason), '') = ''
              OR original.id IS NULL
              OR original.source_type IS DISTINCT FROM 'PAYROLL_PAYMENT'
              OR original.source_id IS DISTINCT FROM pp.id
              OR original.status <> 'REVERSED'
              OR reversal.id IS NULL
              OR reversal.reversal_of_id IS DISTINCT FROM original.id
              OR reversal.status <> 'POSTED'
          )
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if inconsistent_reversed_payments > 0 {
        return Err(AppError::Conflict(
            "payroll run contains reversed payment records whose journal reversal identity does not reconcile; manual reconciliation required".into(),
        ));
    }

    // The run-level paid counter is denormalized from payroll lines. Do not
    // reverse the accrual journal unless the line-level balances and payment
    // allocation subledger independently confirm that every payment is fully
    // unwound.
    let (
        line_gross_total,
        line_advance_offset_total,
        line_loan_offset_total,
        line_net_total,
        line_paid_total,
        inconsistent_payment_lines,
    ): (i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COALESCE(SUM(gross_minor), 0)::bigint,
            COALESCE(SUM(advance_offset_minor), 0)::bigint,
            COALESCE(SUM(loan_offset_minor), 0)::bigint,
            COALESCE(SUM(net_minor), 0)::bigint,
            COALESCE(SUM(paid_minor), 0)::bigint,
            COUNT(*) FILTER (
                WHERE paid_minor <> 0
                   OR payment_status <> 'UNPAID'
                   OR paid_minor < 0
                   OR paid_minor > net_payable_minor
            )::bigint
        FROM payroll.payroll_line
        WHERE run_id = $1
        "#,
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if line_gross_total != run.gross_minor
        || line_advance_offset_total != run.advance_offset_minor
        || line_loan_offset_total != run.loan_offset_minor
        || line_net_total != run.net_minor
    {
        return Err(AppError::Conflict(
            "payroll run source totals do not reconcile to its payroll lines; manual reconciliation required".into(),
        ));
    }
    let (foreign_payment_allocations, active_payment_allocations, invalid_payment_allocations): (i64, i64, i64) =
        sqlx::query_as(
            r#"
            SELECT
                COUNT(*) FILTER (WHERE pp.company_id <> $1 OR ppa.company_id <> $1)::bigint,
                COUNT(*) FILTER (
                    WHERE pp.company_id = $1 AND ppa.company_id = $1 AND ppa.status = 'ACTIVE'
                )::bigint,
                COUNT(*) FILTER (
                    WHERE pp.company_id = $1 AND ppa.company_id = $1 AND ppa.amount_minor <= 0
                )::bigint
            FROM payroll.payroll_payment_allocation ppa
            JOIN payroll.payroll_payment pp ON pp.id = ppa.payroll_payment_id
            WHERE pp.run_id = $2
            "#,
        )
        .bind(user.0.company_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    validate_payroll_run_reversal_subledger(
        run.paid_minor,
        line_paid_total,
        inconsistent_payment_lines,
        foreign_payment_allocations,
        active_payment_allocations,
        invalid_payment_allocations,
    )?;

    let journal_id = run.journal_id.ok_or_else(|| AppError::Conflict("run has no journal".into()))?;
    verify_source_journal(&mut tx, user.0.company_id, journal_id, "PAYROLL_RUN", run.id).await?;
    let expected_payroll_journal_amount = run.gross_minor
        .checked_add(run.advance_offset_minor)
        .and_then(|value| value.checked_add(run.loan_offset_minor))
        .ok_or_else(|| AppError::Conflict("payroll run journal amount overflow".into()))?;
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, expected_payroll_journal_amount,
    ).await?;

    let (
        foreign_advance_allocations,
        invalid_advance_allocations,
        active_advance_allocations_minor,
        inactive_advance_allocations,
        foreign_loan_allocations,
        invalid_loan_allocations,
        active_loan_allocations_minor,
        inactive_loan_allocations,
    ): (i64, i64, i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*)::bigint FROM payroll.employee_advance_allocation
             WHERE payroll_run_id = $1 AND company_id <> $2),
            (SELECT COUNT(*)::bigint FROM payroll.employee_advance_allocation
             WHERE company_id = $2 AND payroll_run_id = $1
               AND status = 'ACTIVE' AND amount_minor <= 0),
            (SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_advance_allocation
             WHERE company_id = $2 AND payroll_run_id = $1 AND status = 'ACTIVE'),
            (SELECT COUNT(*)::bigint FROM payroll.employee_advance_allocation
             WHERE company_id = $2 AND payroll_run_id = $1 AND status <> 'ACTIVE'),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_allocation
             WHERE payroll_run_id = $1 AND company_id <> $2),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_allocation
             WHERE company_id = $2 AND payroll_run_id = $1
               AND status = 'ACTIVE' AND amount_minor <= 0),
            (SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_loan_allocation
             WHERE company_id = $2 AND payroll_run_id = $1 AND status = 'ACTIVE'),
            (SELECT COUNT(*)::bigint FROM payroll.employee_loan_allocation
             WHERE company_id = $2 AND payroll_run_id = $1 AND status <> 'ACTIVE')
        "#,
    )
    .bind(id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_advance_allocations > 0 || foreign_loan_allocations > 0
        || invalid_advance_allocations > 0 || invalid_loan_allocations > 0
    {
        return Err(AppError::Conflict(
            "payroll run recovery allocations contain cross-company or non-positive rows; manual reconciliation required".into(),
        ));
    }
    validate_payroll_run_recovery_allocations(
        run.advance_offset_minor,
        run.loan_offset_minor,
        active_advance_allocations_minor,
        active_loan_allocations_minor,
        inactive_advance_allocations,
        inactive_loan_allocations,
    )?;
    let (invalid_advance_allocation_links, mismatched_advance_line_totals,
         invalid_loan_allocation_links, mismatched_loan_line_totals): (i64, i64, i64, i64) =
        sqlx::query_as(
            r#"
            SELECT
                (SELECT COUNT(*)::bigint
                 FROM payroll.employee_advance_allocation aa
                 LEFT JOIN payroll.employee_advance ea ON ea.id = aa.employee_advance_id
                 LEFT JOIN payroll.payroll_line pl ON pl.id = aa.payroll_line_id
                 WHERE aa.company_id = $2 AND aa.payroll_run_id = $1 AND aa.status = 'ACTIVE'
                   AND (ea.id IS NULL OR ea.company_id <> $2
                        OR pl.id IS NULL OR pl.company_id <> $2 OR pl.run_id <> $1
                        OR pl.employee_id <> ea.employee_id)),
                (SELECT COUNT(*)::bigint
                 FROM payroll.payroll_line pl
                 LEFT JOIN (
                    SELECT payroll_line_id, SUM(amount_minor)::bigint AS amount_minor
                    FROM payroll.employee_advance_allocation
                    WHERE company_id = $2 AND payroll_run_id = $1 AND status = 'ACTIVE'
                    GROUP BY payroll_line_id
                 ) aa ON aa.payroll_line_id = pl.id
                 WHERE pl.company_id = $2 AND pl.run_id = $1
                   AND COALESCE(aa.amount_minor, 0) <> pl.advance_offset_minor),
                (SELECT COUNT(*)::bigint
                 FROM payroll.employee_loan_allocation la
                 LEFT JOIN payroll.employee_loan el ON el.id = la.employee_loan_id
                 LEFT JOIN payroll.payroll_line pl ON pl.id = la.payroll_line_id
                 WHERE la.company_id = $2 AND la.payroll_run_id = $1 AND la.status = 'ACTIVE'
                   AND (el.id IS NULL OR el.company_id <> $2
                        OR pl.id IS NULL OR pl.company_id <> $2 OR pl.run_id <> $1
                        OR pl.employee_id <> el.employee_id)),
                (SELECT COUNT(*)::bigint
                 FROM payroll.payroll_line pl
                 LEFT JOIN (
                    SELECT payroll_line_id, SUM(amount_minor)::bigint AS amount_minor
                    FROM payroll.employee_loan_allocation
                    WHERE company_id = $2 AND payroll_run_id = $1 AND status = 'ACTIVE'
                    GROUP BY payroll_line_id
                 ) la ON la.payroll_line_id = pl.id
                 WHERE pl.company_id = $2 AND pl.run_id = $1
                   AND COALESCE(la.amount_minor, 0) <> pl.loan_offset_minor)
            "#,
        )
        .bind(id)
        .bind(user.0.company_id)
        .fetch_one(&mut *tx)
        .await?;
    if invalid_advance_allocation_links > 0 || mismatched_advance_line_totals > 0
        || invalid_loan_allocation_links > 0 || mismatched_loan_line_totals > 0
    {
        return Err(AppError::Conflict(
            "payroll run recovery allocations do not match their employee and payroll-line sources; manual reconciliation required".into(),
        ));
    }

    let reversal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;

    // Release recovered advances only after the accrual journal reversal has
    // succeeded; both actions commit atomically.
    reverse_employee_advance_allocations(&mut tx, user.0.company_id, id).await?;
    reverse_employee_loan_allocations(&mut tx, user.0.company_id, id).await?;

    let updated = sqlx::query_as::<_, PayrollRun>(
        r#"
        UPDATE payroll.payroll_run
        SET status = 'REVERSED', reversal_journal_id = $3,
            reversed_at = now(), reversal_reason = $4, version = version + 1
        WHERE company_id = $1 AND id = $2 AND status = 'POSTED'
          AND paid_minor = 0 AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("payroll run changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'PAYROLL_RUN_REVERSED', 'PAYROLL_RUN', $3,
                jsonb_build_object('status', $4, 'paid_minor', $5, 'journal_id', $6),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $7, 'reason', $8))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(run.id)
    .bind(&run.status)
    .bind(run.paid_minor)
    .bind(journal_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

// ── Payroll payment ─────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
struct PayrollPaymentAllocationPlan {
    payroll_line_id: Uuid,
    employee_id: Uuid,
    full_name: String,
    project_id: Option<Uuid>,
    cost_center_id: Option<Uuid>,
    amount_minor: i64,
}

fn plan_payroll_payment_allocations(
    lines: &[PayrollLine],
    amount_minor: i64,
    employee_id: Option<Uuid>,
) -> AppResult<Vec<PayrollPaymentAllocationPlan>> {
    if amount_minor <= 0 {
        return Err(AppError::Validation("payment amount must be positive".into()));
    }
    if let Some(employee_id) = employee_id {
        if !lines.iter().any(|line| line.employee_id == employee_id) {
            return Err(AppError::NotFound(format!("employee {employee_id} not on this run")));
        }
    }

    let mut remaining = amount_minor;
    let mut allocations = Vec::new();
    for line in lines {
        if employee_id.is_some_and(|id| id != line.employee_id) {
            continue;
        }
        let outstanding = line.net_payable_minor.checked_sub(line.paid_minor)
            .ok_or_else(|| AppError::Validation("invalid payroll line paid balance".into()))?;
        if outstanding < 0 {
            return Err(AppError::Conflict("payroll line is overpaid".into()));
        }
        if outstanding == 0 || remaining == 0 {
            continue;
        }
        let take = remaining.min(outstanding);
        allocations.push(PayrollPaymentAllocationPlan {
            payroll_line_id: line.id,
            employee_id: line.employee_id,
            full_name: line.full_name.clone(),
            project_id: line.project_id,
            cost_center_id: line.cost_center_id,
            amount_minor: take,
        });
        remaining -= take;
    }
    if remaining > 0 {
        return Err(AppError::Validation("payment exceeds remaining payroll payable".into()));
    }
    Ok(allocations)
}

fn validate_payroll_payment_allocation_total(
    payment_amount_minor: i64,
    allocation_amounts: &[i64],
) -> AppResult<()> {
    if payment_amount_minor <= 0 || allocation_amounts.is_empty() {
        return Err(AppError::Conflict(
            "payroll payment amount or line allocations are invalid".into(),
        ));
    }
    let total = allocation_amounts.iter().try_fold(0_i64, |sum, amount| {
        if *amount <= 0 {
            return None;
        }
        sum.checked_add(*amount)
    }).ok_or_else(|| AppError::Conflict(
        "payroll payment allocations contain a non-positive amount or overflow".into(),
    ))?;
    if total != payment_amount_minor {
        return Err(AppError::Conflict(
            "payroll payment line allocations do not reconcile to the payment amount".into(),
        ));
    }
    Ok(())
}

fn payroll_payment_wallet_dimensions_match(
    allocations: &[(i64, Option<Uuid>, Option<Uuid>)],
    wallet_rows: &[(i64, Option<Uuid>, Option<Uuid>)],
) -> bool {
    let mut expected = allocations.to_vec();
    let mut actual = wallet_rows.to_vec();
    expected.sort();
    actual.sort();
    expected == actual
}

fn validate_payroll_run_reversal_subledger(
    run_paid_minor: i64,
    line_paid_total_minor: i64,
    inconsistent_payment_lines: i64,
    foreign_payment_allocations: i64,
    active_payment_allocations: i64,
    invalid_payment_allocations: i64,
) -> AppResult<()> {
    if line_paid_total_minor != run_paid_minor
        || inconsistent_payment_lines > 0
        || foreign_payment_allocations > 0
        || active_payment_allocations > 0
        || invalid_payment_allocations > 0
    {
        return Err(AppError::Conflict(
            "payroll run payment lines or allocation history do not reconcile; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

fn validate_payroll_run_recovery_allocations(
    run_advance_offset_minor: i64,
    run_loan_offset_minor: i64,
    active_advance_allocations_minor: i64,
    active_loan_allocations_minor: i64,
    inactive_advance_allocations: i64,
    inactive_loan_allocations: i64,
) -> AppResult<()> {
    if run_advance_offset_minor < 0
        || run_loan_offset_minor < 0
        || active_advance_allocations_minor != run_advance_offset_minor
        || active_loan_allocations_minor != run_loan_offset_minor
        || inactive_advance_allocations > 0
        || inactive_loan_allocations > 0
    {
        return Err(AppError::Conflict(
            "payroll run advance or loan recovery allocations do not reconcile with its posted offsets; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

fn employee_loan_balance_after_repayment_reversal(
    principal_minor: i64,
    current_balance_minor: i64,
    active_payroll_recoveries_minor: i64,
    posted_repayments_minor: i64,
    repayment_amount_minor: i64,
) -> AppResult<i64> {
    if principal_minor <= 0
        || current_balance_minor < 0
        || active_payroll_recoveries_minor < 0
        || posted_repayments_minor <= 0
        || repayment_amount_minor <= 0
    {
        return Err(AppError::Conflict(
            "employee loan recovery history contains non-positive or invalid balances; manual reconciliation required".into(),
        ));
    }
    let expected_balance = principal_minor
        .checked_sub(active_payroll_recoveries_minor)
        .and_then(|value| value.checked_sub(posted_repayments_minor))
        .ok_or_else(|| AppError::Conflict("employee loan recovery total overflow; manual reconciliation required".into()))?;
    if expected_balance < 0 || expected_balance > principal_minor
        || expected_balance != current_balance_minor
    {
        return Err(AppError::Conflict(
            "employee loan balance does not reconcile with active payroll allocations and posted repayments; manual reconciliation required".into(),
        ));
    }
    let new_balance = current_balance_minor.checked_add(repayment_amount_minor)
        .ok_or_else(|| AppError::Conflict("employee loan balance overflow during repayment reversal".into()))?;
    if new_balance > principal_minor {
        return Err(AppError::Conflict("repayment reversal would exceed original loan principal".into()));
    }
    Ok(new_balance)
}

fn payroll_payment_balance_after_reversal(
    current_paid_minor: i64,
    reversed_amount_minor: i64,
    net_payable_minor: i64,
) -> AppResult<(i64, &'static str)> {
    let paid = current_paid_minor.checked_sub(reversed_amount_minor)
        .ok_or_else(|| AppError::Conflict(
            "payroll line paid balance is lower than the payment allocation being reversed".into(),
        ))?;
    if paid < 0 {
        return Err(AppError::Conflict("payroll line paid balance is lower than the payment allocation being reversed".into()));
    }
    if paid > net_payable_minor {
        return Err(AppError::Conflict("remaining payroll payments exceed line net payable".into()));
    }
    let status = if paid >= net_payable_minor {
        "PAID"
    } else if paid > 0 {
        "PARTIAL"
    } else {
        "UNPAID"
    };
    Ok((paid, status))
}

fn build_payroll_payment_journal_lines(
    allocations: &[PayrollPaymentAllocationPlan],
    salary_payable_account_id: Uuid,
    funding_account_id: Uuid,
    payment_no: &str,
    run_no: &str,
) -> Vec<JournalLineCommand> {
    let mut lines = Vec::with_capacity(allocations.len() * 2);
    for allocation in allocations {
        let party = Some(PartyRef::Employee(allocation.employee_id));
        let dims = (allocation.project_id, allocation.cost_center_id);
        lines.push(
            JournalLineCommand::debit_account(
                salary_payable_account_id,
                MoneyMinor(allocation.amount_minor),
            )
            .with_dimensions(dims.0, dims.1)
            .with_party(party.clone())
            .with_description(format!(
                "Payroll payment {payment_no} — run {run_no} — {}",
                allocation.full_name
            )),
        );
        lines.push(
            JournalLineCommand::credit_account(
                funding_account_id,
                MoneyMinor(allocation.amount_minor),
            )
            .with_dimensions(dims.0, dims.1)
            .with_party(party)
            .with_description(format!(
                "Payroll payment {payment_no} — run {run_no} — {}",
                allocation.full_name
            )),
        );
    }
    lines
}

/// Serialize retries that share a company-scoped payroll payment idempotency key.
/// The unique constraint remains the final guard; the transaction lock ensures
/// a waiter rechecks the existing payment instead of surfacing a uniqueness error.
async fn lock_payroll_payment_idempotency(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    idempotency_key: &str,
) -> AppResult<()> {
    let lock_key = format!(
        "yakledger:payroll-payment-idempotency:{company_id}:{idempotency_key}"
    );
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(lock_key)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

pub async fn pay_payroll(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<PayPayroll>,
) -> AppResult<(StatusCode, Json<PayrollPayment>)> {
    require(&user.0, "employees:payroll:payment:create")?;
    require_company_wide_project_scope(&user.0)?;

    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".into()));
    }
    if payload.wallet_id.is_some() && payload.cash_account_code.is_some() {
        return Err(AppError::Validation(
            "provide either wallet_id or cash_account_code, not both".into(),
        ));
    }

    let date = payload.payment_date.unwrap_or_else(|| Utc::now().date_naive());
    let amount = MoneyMinor(payload.amount_minor);
    let mut tx = state.pool.begin().await?;

    if let Some(key) = payload.idempotency_key.as_deref() {
        lock_payroll_payment_idempotency(&mut tx, user.0.company_id, key).await?;
        if let Some(existing) = sqlx::query_as::<_, PayrollPayment>(
            "SELECT * FROM payroll.payroll_payment WHERE company_id = $1 AND idempotency_key = $2",
        )
        .bind(user.0.company_id)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?
        {
            let cash_code_matches = if let Some(code) = payload.cash_account_code.as_deref() {
                let existing_code = sqlx::query_scalar::<_, String>(
                    "SELECT code FROM accounting.account WHERE company_id = $1 AND id = $2",
                )
                .bind(user.0.company_id)
                .bind(existing.cash_account_id)
                .fetch_one(&mut *tx)
                .await?;
                existing.wallet_id.is_none() && existing_code == code
            } else {
                true
            };
            if existing.run_id != payload.run_id
                || existing.employee_id != payload.employee_id
                || existing.amount_minor != payload.amount_minor
                || payload.payment_date.is_some_and(|requested| existing.payment_date != requested)
                || payload.wallet_id.is_some_and(|wallet_id| existing.wallet_id != Some(wallet_id))
                || payload.method.as_ref().is_some_and(|method| &existing.method != method)
                || payload.reference.as_ref().is_some_and(|reference| existing.reference.as_ref() != Some(reference))
                || !cash_code_matches
            {
                return Err(AppError::Conflict(
                    "idempotency key was already used for a different payroll payment".into(),
                ));
            }
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(existing)));
        }
    }

    let run = sqlx::query_as::<_, PayrollRun>(
        "SELECT * FROM payroll.payroll_run WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(payload.run_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payroll run {}", payload.run_id)))?;

    if run.status != "POSTED" {
        return Err(AppError::Conflict("payroll run must be posted before payment".into()));
    }
    let run_outstanding = run.net_minor.checked_sub(run.paid_minor)
        .ok_or_else(|| AppError::Conflict("invalid payroll run paid balance".into()))?;
    if payload.amount_minor > run_outstanding {
        return Err(AppError::Validation("payment exceeds net payable".into()));
    }

    let lines = sqlx::query_as::<_, PayrollLine>(
        r#"
        SELECT pl.id, pl.run_id, pl.employee_id, e.full_name, pl.project_id,
               pl.cost_center_id, pl.base_salary_minor, pl.salary_snapshot_minor,
               pl.work_days, pl.attendance_half_days, pl.allowances_minor, pl.bonuses_minor,
               pl.deductions_minor, pl.gross_minor, pl.advance_offset_minor,
               pl.loan_offset_minor, pl.net_payable_minor, pl.net_minor,
               pl.paid_minor, pl.payment_status
        FROM payroll.payroll_line pl
        JOIN payroll.employee e ON e.id = pl.employee_id
        WHERE pl.run_id = $1
        ORDER BY pl.id
        FOR UPDATE OF pl
        "#,
    )
    .bind(run.id)
    .fetch_all(&mut *tx)
    .await?;
    let allocations = plan_payroll_payment_allocations(
        &lines,
        payload.amount_minor,
        payload.employee_id,
    )?;

    // An explicit funding source wins; otherwise a run-level wallet is the
    // default. Cash and wallet funding cannot be mixed in one payment.
    let effective_wallet_id = payload.wallet_id.or_else(|| {
        if payload.cash_account_code.is_none() {
            run.wallet_id
        } else {
            None
        }
    });
    let funding_account = if let Some(wallet_id) = effective_wallet_id {
        let wallet = sqlx::query_as::<_, (Uuid, String, String)>(
            "SELECT account_id, wallet_type, status FROM wallets.wallet WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;
        if wallet.2 != "ACTIVE" {
            return Err(AppError::Conflict("wallet is not active".into()));
        }
        if wallet.1 == "CUSTODIAL" {
            let balance = account_balance(&mut tx, wallet.0).await?;
            if balance < amount.0 {
                return Err(AppError::Conflict(format!(
                    "wallet has insufficient funds ({} < {})",
                    balance, amount.0
                )));
            }
        }
        (wallet.0, wallet.1, Some(wallet_id))
    } else if let Some(code) = payload.cash_account_code.as_deref() {
        let acct = yl_accounting::accounts::by_code(&mut *tx, user.0.company_id, code).await?;
        yl_accounting::accounts::validate_account(&acct, user.0.company_id)?;
        (acct.id, acct.account_type.clone(), None)
    } else {
        return Err(AppError::Validation(
            "provide a cash_account_code or configure a default payroll wallet".into(),
        ));
    };

    for allocation in &allocations {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            allocation.project_id,
            allocation.cost_center_id,
        )
        .await?;
    }

    let payment_no = yl_accounting::posting::next_sequence(
        &mut *tx,
        user.0.company_id,
        "payroll_payment",
        "PYPAY-",
        6,
    )
    .await?;
    let salary_payable = yl_accounting::accounts::resolve_role(
        &mut tx,
        user.0.company_id,
        AccountRole::SalaryPayable,
    )
    .await?;
    let journal_lines = build_payroll_payment_journal_lines(
        &allocations,
        salary_payable.id,
        funding_account.0,
        &payment_no,
        &run.run_no,
    );
    let payment_id = Uuid::now_v7();
    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::PayrollPayment,
        posting_date: date,
        source_type: "PAYROLL_PAYMENT".to_string(),
        source_id: payment_id,
        reversal_of_id: None,
        description: format!("Payroll payment {payment_no} — run {}", run.run_no),
        currency: Currency::AFN,
        lines: journal_lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let payment = sqlx::query_as::<_, PayrollPayment>(
        r#"
        INSERT INTO payroll.payroll_payment
            (id, company_id, payment_no, run_id, employee_id, payment_date,
             amount_minor, cash_account_id, wallet_id, journal_id, journal_source_id, method,
             reference, idempotency_key, created_by, posted_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now())
        RETURNING *
        "#,
    )
    .bind(payment_id)
    .bind(user.0.company_id)
    .bind(&payment_no)
    .bind(run.id)
    .bind(payload.employee_id)
    .bind(date)
    .bind(amount.0)
    .bind(funding_account.0)
    .bind(funding_account.2)
    .bind(journal.entry.id)
    .bind(payment_id)
    .bind(payload.method.as_deref().unwrap_or(if funding_account.2.is_some() { "WALLET" } else { "CASH" }))
    .bind(&payload.reference)
    .bind(&payload.idempotency_key)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    for allocation in &allocations {
        sqlx::query(
            r#"
            INSERT INTO payroll.payroll_payment_allocation
                (company_id, payroll_payment_id, payroll_run_id, payroll_line_id,
                 employee_id, amount_minor)
            VALUES ($1, $2, $3, $4, $5, $6)
            "#,
        )
        .bind(user.0.company_id)
        .bind(payment.id)
        .bind(run.id)
        .bind(allocation.payroll_line_id)
        .bind(allocation.employee_id)
        .bind(allocation.amount_minor)
        .execute(&mut *tx)
        .await?;

        if let Some(wallet_id) = funding_account.2 {
            let signed = if funding_account.1 == "PERSONAL" {
                allocation.amount_minor
            } else {
                -allocation.amount_minor
            };
            sqlx::query(
                r#"
                INSERT INTO wallets.wallet_transaction
                    (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                     project_id, cost_center_id, description, source_type, source_id, created_by)
                VALUES ($1, $2, 'PAYROLL_PAYMENT', $3, $4, $5, $6, $7, 'PAYROLL_PAYMENT', $8, $9)
                "#,
            )
            .bind(user.0.company_id)
            .bind(wallet_id)
            .bind(signed)
            .bind(journal.entry.id)
            .bind(allocation.project_id)
            .bind(allocation.cost_center_id)
            .bind(format!("Payroll payment {payment_no} — {}", allocation.full_name))
            .bind(payment.id)
            .bind(user.0.user_id)
            .execute(&mut *tx)
            .await?;
        }

        let line = lines.iter()
            .find(|line| line.id == allocation.payroll_line_id)
            .ok_or_else(|| AppError::Conflict("payroll line disappeared during payment".into()))?;
        let new_paid = line.paid_minor.checked_add(allocation.amount_minor)
            .ok_or_else(|| AppError::Validation("payroll paid amount overflow".into()))?;
        let new_status = if new_paid >= line.net_payable_minor {
            "PAID"
        } else if new_paid > 0 {
            "PARTIAL"
        } else {
            "UNPAID"
        };
        sqlx::query(
            "UPDATE payroll.payroll_line SET paid_minor = $2, payment_status = $3 WHERE id = $1",
        )
        .bind(line.id)
        .bind(new_paid)
        .bind(new_status)
        .execute(&mut *tx)
        .await?;
    }

    let run_paid: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(paid_minor), 0)::bigint FROM payroll.payroll_line WHERE run_id = $1",
    )
    .bind(run.id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("UPDATE payroll.payroll_run SET paid_minor = $1 WHERE id = $2")
        .bind(run_paid)
        .bind(run.id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(payment)))
}

pub async fn list_payroll_payments(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<crate::routes::contractors::ContractorQuery>,
) -> AppResult<Json<Vec<PayrollPayment>>> {
    require(&user.0, "employees:payroll:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, PayrollPayment>(
        "SELECT * FROM payroll.payroll_payment \
         WHERE company_id = $1 AND ($2::text IS NULL OR status = $3) \
         ORDER BY payment_date DESC, payment_no DESC LIMIT $4",
    )
    .bind(user.0.company_id)
    .bind(query.status.clone())
    .bind(query.status.clone())
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn reverse_payroll_payment(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<PayrollAction>,
) -> AppResult<Json<PayrollPayment>> {
    require(&user.0, "employees:payroll:reverse")?;
    require_company_wide_project_scope(&user.0)?;

    let reversal_date = payload.action_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let mut tx = state.pool.begin().await?;

    let payment = sqlx::query_as::<_, PayrollPayment>(
        "SELECT * FROM payroll.payroll_payment WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payroll payment {id}")))?;
    if payment.status != "POSTED" || payment.reversal_journal_id.is_some() || payment.reversed_at.is_some() || payment.reversal_reason.is_some() {
        return Err(AppError::Conflict("only a posted payroll payment without an existing reversal can be reversed".into()));
    }

    let run = sqlx::query_as::<_, PayrollRun>(
        "SELECT * FROM payroll.payroll_run WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(payment.run_id)
    .fetch_one(&mut *tx)
    .await?;
    if run.status != "POSTED" {
        return Err(AppError::Conflict("payroll run must remain posted while payments are reversed".into()));
    }

    let (foreign_allocations, invalid_allocations, inactive_allocations, invalid_allocation_links): (i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE a.company_id <> $2)::bigint,
            COUNT(*) FILTER (WHERE a.company_id = $2 AND a.status = 'ACTIVE' AND a.amount_minor <= 0)::bigint,
            COUNT(*) FILTER (WHERE a.company_id = $2 AND a.status <> 'ACTIVE')::bigint,
            COUNT(*) FILTER (
                WHERE a.company_id = $2 AND a.status = 'ACTIVE'
                  AND (a.payroll_run_id <> $3 OR pl.id IS NULL
                       OR pl.company_id <> $2 OR pl.run_id <> $3
                       OR pl.employee_id <> a.employee_id)
            )::bigint
        FROM payroll.payroll_payment_allocation a
        LEFT JOIN payroll.payroll_line pl ON pl.id = a.payroll_line_id
        WHERE a.payroll_payment_id = $1
        "#,
    )
    .bind(payment.id)
    .bind(user.0.company_id)
    .bind(run.id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_allocations > 0 || invalid_allocations > 0
        || inactive_allocations > 0 || invalid_allocation_links > 0
    {
        return Err(AppError::Conflict(
            "payroll payment allocations contain cross-company, inactive, invalid-amount, or mismatched payroll-line rows; manual reconciliation required".into(),
        ));
    }

    let allocations = sqlx::query_as::<_, (Uuid, Uuid, Uuid, i64, Option<Uuid>, Option<Uuid>)>(
        r#"
        SELECT a.id, a.payroll_line_id, a.employee_id, a.amount_minor,
               pl.project_id, pl.cost_center_id
        FROM payroll.payroll_payment_allocation a
        JOIN payroll.payroll_line pl
          ON pl.id = a.payroll_line_id AND pl.company_id = a.company_id
         AND pl.run_id = a.payroll_run_id AND pl.employee_id = a.employee_id
        WHERE a.company_id = $1 AND a.payroll_payment_id = $2
          AND a.payroll_run_id = $3 AND a.status = 'ACTIVE'
        ORDER BY a.payroll_line_id, a.id
        FOR UPDATE OF a, pl
        "#,
    )
    .bind(user.0.company_id)
    .bind(payment.id)
    .bind(run.id)
    .fetch_all(&mut *tx)
    .await?;
    if allocations.is_empty() {
        return Err(AppError::Conflict(
            "payroll payment has no active line allocations and cannot be safely reversed".into(),
        ));
    }
    let allocation_amounts: Vec<i64> = allocations.iter().map(|(_, _, _, amount, _, _)| *amount).collect();
    validate_payroll_payment_allocation_total(payment.amount_minor, &allocation_amounts)?;

    let journal_id = payment.journal_id
        .ok_or_else(|| AppError::Conflict("payroll payment has no journal".into()))?;
    let journal_source_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT journal_source_id FROM payroll.payroll_payment WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(payment.id)
    .fetch_one(&mut *tx)
    .await?;
    let journal_source_id = journal_source_id.ok_or_else(|| {
        AppError::Conflict("payroll payment journal source identity is missing; manual reconciliation required".into())
    })?;
    if journal_source_id != payment.id {
        return Err(AppError::Conflict(
            "payroll payment journal source does not match its payment document; manual reconciliation required".into(),
        ));
    }
    verify_source_journal(&mut tx, user.0.company_id, journal_id, "PAYROLL_PAYMENT", payment.id).await?;
    if payment.wallet_id.is_some() {
        crate::routes::wallets::verify_wallet_journal_totals(
            &mut tx, user.0.company_id, journal_id, payment.amount_minor,
        ).await?;
    } else {
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx, user.0.company_id, journal_id, payment.amount_minor,
        ).await?;
    }

    let salary_payable_account = yl_accounting::accounts::resolve_role(
        &mut tx, user.0.company_id, AccountRole::SalaryPayable,
    ).await?;
    let journal_line_mismatches: i64 = sqlx::query_scalar(
        r#"
        WITH expected AS (
            SELECT $3::uuid AS account_id, a.amount_minor AS debit_minor, 0::bigint AS credit_minor,
                   pl.project_id, pl.cost_center_id, 'EMPLOYEE'::text AS party_type,
                   a.employee_id AS party_id
            FROM payroll.payroll_payment_allocation a
            JOIN payroll.payroll_line pl
              ON pl.id = a.payroll_line_id AND pl.company_id = a.company_id
             AND pl.run_id = a.payroll_run_id AND pl.employee_id = a.employee_id
            WHERE a.company_id = $1 AND a.payroll_payment_id = $5
              AND a.payroll_run_id = $6 AND a.status = 'ACTIVE'
            UNION ALL
            SELECT $4::uuid AS account_id, 0::bigint AS debit_minor, a.amount_minor AS credit_minor,
                   pl.project_id, pl.cost_center_id, 'EMPLOYEE'::text AS party_type,
                   a.employee_id AS party_id
            FROM payroll.payroll_payment_allocation a
            JOIN payroll.payroll_line pl
              ON pl.id = a.payroll_line_id AND pl.company_id = a.company_id
             AND pl.run_id = a.payroll_run_id AND pl.employee_id = a.employee_id
            WHERE a.company_id = $1 AND a.payroll_payment_id = $5
              AND a.payroll_run_id = $6 AND a.status = 'ACTIVE'
        ),
        actual AS (
            SELECT account_id, debit_minor, credit_minor, project_id, cost_center_id,
                   party_type, party_id
            FROM accounting.journal_line
            WHERE company_id = $1 AND journal_id = $2
        ),
        missing AS (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual),
        unexpected AS (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)
        SELECT ((SELECT COUNT(*) FROM missing) + (SELECT COUNT(*) FROM unexpected))::bigint
        "#,
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .bind(salary_payable_account.id)
    .bind(payment.cash_account_id)
    .bind(payment.id)
    .bind(run.id)
    .fetch_one(&mut *tx)
    .await?;
    if journal_line_mismatches > 0 {
        return Err(AppError::Conflict(
            "payroll payment journal lines do not reconcile to each employee allocation, funding account, project, cost center, and party; manual reconciliation required".into(),
        ));
    }

    let reversal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;

    sqlx::query(
        r#"
        UPDATE payroll.payroll_payment_allocation
        SET status = 'REVERSED', reversed_at = now()
        WHERE company_id = $1 AND payroll_payment_id = $2 AND status = 'ACTIVE'
        "#,
    )
    .bind(user.0.company_id)
    .bind(payment.id)
    .execute(&mut *tx)
    .await?;

    let affected_lines: Vec<Uuid> = allocations.iter().map(|(_, line_id, _, _, _, _)| *line_id).collect();
    let mut unique_lines = affected_lines.clone();
    unique_lines.sort();
    unique_lines.dedup();
    for line_id in unique_lines {
        // Subtract only this payment's allocation. This preserves any legacy
        // payments made before allocation rows were introduced.
        let reversed_amount: i64 = allocations.iter()
            .filter(|(_, allocated_line_id, _, _, _, _)| *allocated_line_id == line_id)
            .map(|(_, _, _, amount, _, _)| *amount)
            .try_fold(0i64, |total, amount| total.checked_add(amount))
            .ok_or_else(|| AppError::Validation("payroll payment reversal total overflow".into()))?;
        let employees: std::collections::HashSet<Uuid> = allocations.iter()
            .filter(|(_, allocated_line_id, _, _, _, _)| *allocated_line_id == line_id)
            .map(|(_, _, employee_id, _, _, _)| *employee_id)
            .collect();
        if employees.len() != 1 {
            return Err(AppError::Conflict(
                "payroll payment line allocations disagree on employee identity".into(),
            ));
        }
        let (net_payable, current_paid, line_employee_id): (i64, i64, Uuid) = sqlx::query_as(
            "SELECT net_payable_minor, paid_minor, employee_id FROM payroll.payroll_line WHERE id = $1 AND run_id = $2 FOR UPDATE",
        )
        .bind(line_id)
        .bind(run.id)
        .fetch_one(&mut *tx)
        .await?;
        if !employees.contains(&line_employee_id) {
            return Err(AppError::Conflict(
                "payroll payment allocation employee does not match its payroll line".into(),
            ));
        }
        let (paid, status) = payroll_payment_balance_after_reversal(
            current_paid,
            reversed_amount,
            net_payable,
        )?;
        sqlx::query("UPDATE payroll.payroll_line SET paid_minor = $2, payment_status = $3 WHERE id = $1")
            .bind(line_id)
            .bind(paid)
            .bind(status)
            .execute(&mut *tx)
            .await?;
    }

    let payment_wallet_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE source_type = 'PAYROLL_PAYMENT' AND source_id = $1",
    )
    .bind(payment.id)
    .fetch_one(&mut *tx)
    .await?;
    if payment_wallet_rows != (if payment.wallet_id.is_some() { allocations.len() as i64 } else { 0 }) {
        return Err(AppError::Conflict(
            "payroll payment wallet ledger cardinality does not match its source document and allocations".into(),
        ));
    }

    if let Some(wallet_id) = payment.wallet_id {
        let wallet_rows = sqlx::query_as::<_, (i64, Option<Uuid>, Option<Uuid>, Option<Uuid>, String, String, Uuid)>(
            r#"
            SELECT wt.amount_minor, wt.journal_id, wt.project_id, wt.cost_center_id,
                   wt.description, w.wallet_type, wt.id
            FROM wallets.wallet_transaction wt
            JOIN wallets.wallet w ON w.company_id = wt.company_id AND w.id = wt.wallet_id
            WHERE wt.company_id = $1 AND wt.wallet_id = $2
              AND wt.source_type = 'PAYROLL_PAYMENT' AND wt.source_id = $3
              AND wt.transaction_type = 'PAYROLL_PAYMENT'
            FOR UPDATE OF wt
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(payment.id)
        .fetch_all(&mut *tx)
        .await?;
        let wallet_total = wallet_rows.iter().try_fold(0_i64, |total, row| {
            let amount = row.0.checked_abs()?;
            if !crate::routes::wallets::wallet_signed_amount_matches(
                &row.5, row.0, amount, true,
            ) {
                return None;
            }
            total.checked_add(amount)
        });
        let expected_wallet_dimensions: Vec<(i64, Option<Uuid>, Option<Uuid>)> = allocations
            .iter()
            .map(|(_, _, _, amount, project_id, cost_center_id)| (*amount, *project_id, *cost_center_id))
            .collect();
        let actual_wallet_dimensions: Option<Vec<(i64, Option<Uuid>, Option<Uuid>)>> = wallet_rows
            .iter()
            .map(|row| row.0.checked_abs().map(|amount| (amount, row.2, row.3)))
            .collect();
        if wallet_rows.len() != allocations.len()
            || wallet_rows.iter().any(|row| row.1 != Some(journal_id))
            || wallet_total != Some(payment.amount_minor)
            || actual_wallet_dimensions.as_ref().is_none_or(|actual| !payroll_payment_wallet_dimensions_match(&expected_wallet_dimensions, actual))
        {
            return Err(AppError::Conflict(
                "wallet ledger entries do not reconcile to each payroll line allocation, project, cost center, and payment journal".into(),
            ));
        }
        for (amount_minor, _journal_id, project_id, cost_center_id, description, _wallet_type, original_wallet_transaction_id) in wallet_rows {
            let reversal_amount = amount_minor.checked_neg()
                .ok_or_else(|| AppError::Validation("payroll payment wallet reversal amount overflow".into()))?;
            sqlx::query(
                r#"
                INSERT INTO wallets.wallet_transaction
                    (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                     project_id, cost_center_id, description, source_type, source_id,
                     reversal_of_transaction_id, created_by)
                VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7, 'PAYROLL_PAYMENT_REVERSAL', $8, $9, $10)
                "#,
            )
            .bind(user.0.company_id)
            .bind(wallet_id)
            .bind(reversal_amount)
            .bind(reversal.entry.id)
            .bind(project_id)
            .bind(cost_center_id)
            .bind(format!("Reversal of payroll payment {} — {}", payment.payment_no, description))
            .bind(payment.id)
            .bind(original_wallet_transaction_id)
            .bind(user.0.user_id)
            .execute(&mut *tx)
            .await?;
        }
    }

    let updated = sqlx::query_as::<_, PayrollPayment>(
        r#"
        UPDATE payroll.payroll_payment
        SET status = 'REVERSED', reversal_journal_id = $3,
            reversed_at = now(), reversal_reason = $4, version = version + 1
        WHERE company_id = $1 AND id = $2
          AND status = 'POSTED' AND reversal_journal_id IS NULL
          AND reversed_at IS NULL AND reversal_reason IS NULL
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(payment.id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("payroll payment changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'PAYROLL_PAYMENT_REVERSED', 'PAYROLL_PAYMENT', $3,
                jsonb_build_object('status', $4, 'amount_minor', $5, 'journal_id', $6),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $7, 'reason', $8))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(payment.id)
    .bind(&payment.status)
    .bind(payment.amount_minor)
    .bind(journal_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    let run_paid: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(paid_minor), 0)::bigint FROM payroll.payroll_line WHERE run_id = $1",
    )
    .bind(run.id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("UPDATE payroll.payroll_run SET paid_minor = $1 WHERE id = $2")
        .bind(run_paid)
        .bind(run.id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

#[cfg(test)]
mod attendance_payroll_policy_tests {
    use super::{
        prorated_salary_minor, validate_payroll_payment_allocation_total,
        payroll_payment_wallet_dimensions_match,
        validate_payroll_run_recovery_allocations, employee_loan_balance_after_repayment_reversal,
    };
    use chrono::NaiveDate;
    use uuid::Uuid;
    use yl_core::errors::AppError;

    #[test]
    fn payroll_run_recovery_allocations_must_match_posted_offsets_before_reversal() {
        assert!(validate_payroll_run_recovery_allocations(300, 200, 300, 200, 0, 0).is_ok());
        assert!(validate_payroll_run_recovery_allocations(0, 0, 0, 0, 0, 0).is_ok());
        assert!(validate_payroll_run_recovery_allocations(300, 200, 299, 200, 0, 0).is_err());
        assert!(validate_payroll_run_recovery_allocations(300, 200, 300, 199, 0, 0).is_err());
        assert!(validate_payroll_run_recovery_allocations(300, 200, 300, 200, 1, 0).is_err());
        assert!(validate_payroll_run_recovery_allocations(300, 200, 300, 200, 0, 1).is_err());
    }

    #[test]
    fn employee_loan_repayment_reversal_requires_reconciled_source_balance() {
        assert_eq!(
            employee_loan_balance_after_repayment_reversal(10_000, 3_000, 2_000, 5_000, 1_000).unwrap(),
            4_000
        );
        assert!(employee_loan_balance_after_repayment_reversal(10_000, 3_100, 2_000, 5_000, 1_000).is_err());
        assert!(employee_loan_balance_after_repayment_reversal(10_000, 3_000, 2_000, 4_000, 1_000).is_err());
        assert!(employee_loan_balance_after_repayment_reversal(10_000, 3_000, 2_000, 5_000, 0).is_err());
        assert!(employee_loan_balance_after_repayment_reversal(10_000, 9_500, 2_000, 5_000, 1_000).is_err());
    }

    #[test]
    fn payroll_payment_wallet_rows_must_match_each_allocation_dimension() {
        let project_a = Uuid::now_v7();
        let project_b = Uuid::now_v7();
        let cost_center = Uuid::now_v7();
        let expected = vec![(400, Some(project_a), None), (600, Some(project_b), Some(cost_center))];
        assert!(payroll_payment_wallet_dimensions_match(
            &expected,
            &[(600, Some(project_b), Some(cost_center)), (400, Some(project_a), None)]
        ));
        assert!(!payroll_payment_wallet_dimensions_match(
            &expected,
            &[(400, Some(project_b), None), (600, Some(project_a), Some(cost_center))]
        ));
        assert!(!payroll_payment_wallet_dimensions_match(
            &expected,
            &[(400, Some(project_a), None), (599, Some(project_b), Some(cost_center))]
        ));
    }

    #[test]
    fn payroll_payment_allocations_must_reconcile_before_reversal() {
        assert!(validate_payroll_payment_allocation_total(1_000, &[400, 600]).is_ok());
        assert!(validate_payroll_payment_allocation_total(1_000, &[400, 599]).is_err());
        assert!(validate_payroll_payment_allocation_total(1_000, &[400, -600]).is_err());
        assert!(validate_payroll_payment_allocation_total(1_000, &[]).is_err());
    }

    async fn isolated_test_pool() -> Option<sqlx::PgPool> {
        let url = std::env::var("YL_TEST_DATABASE_URL")
            .ok()
            .filter(|value| !value.trim().is_empty());
        let Some(url) = url else {
            let required = std::env::var("YL_TEST_DATABASE_REQUIRED")
                .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
                .unwrap_or(false);
            if required {
                panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
            }
            eprintln!("SKIP: YL_TEST_DATABASE_URL is not configured");
            return None;
        };
        Some(
            sqlx::PgPool::connect(&url)
                .await
                .expect("configured YL_TEST_DATABASE_URL must be reachable"),
        )
    }

    #[tokio::test]
    async fn payroll_payment_idempotency_lock_serializes_same_company_key() {
        use super::lock_payroll_payment_idempotency;
        use uuid::Uuid;

        let Some(pool) = isolated_test_pool().await else {
            return;
        };
        let company_id = Uuid::now_v7();
        let key = format!("concurrent-retry-{}", Uuid::now_v7());
        let mut first = pool.begin().await.expect("begin first transaction");
        let mut second = pool.begin().await.expect("begin second transaction");

        lock_payroll_payment_idempotency(&mut first, company_id, &key)
            .await
            .expect("first request acquires idempotency lock");
        let lock_key = format!(
            "yakledger:payroll-payment-idempotency:{company_id}:{key}"
        );
        let acquired_while_held: bool = sqlx::query_scalar(
            "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0))",
        )
        .bind(&lock_key)
        .fetch_one(&mut *second)
        .await
        .expect("second request probes lock");
        assert!(!acquired_while_held, "duplicate retry must wait for the first transaction");

        first.commit().await.expect("commit first request");
        lock_payroll_payment_idempotency(&mut second, company_id, &key)
            .await
            .expect("waiting request acquires lock after first commit");
        second.commit().await.expect("commit second request");
        pool.close().await;
    }

    #[test]
    fn rejected_attendance_does_not_zero_payroll_when_no_records_are_approved() {
        use super::effective_attendance_half_days;

        // No records and rejected-only records both use the explicit fallback.
        assert_eq!(effective_attendance_half_days(0, 0, 0, 20).unwrap(), 40);
        assert_eq!(effective_attendance_half_days(3, 0, 0, 20).unwrap(), 40);

        // Approved records, including an approved all-absent period, own the result.
        assert_eq!(effective_attendance_half_days(3, 2, 31, 20).unwrap(), 31);
        assert_eq!(effective_attendance_half_days(2, 2, 0, 20).unwrap(), 0);
        assert!(effective_attendance_half_days(1, 2, 2, 20).is_err());
        assert!(effective_attendance_half_days(1, 1, -1, 20).is_err());
    }

    #[test]
    fn payment_reversal_subtracts_only_its_own_allocation_and_preserves_legacy_paid_amounts() {
        use super::payroll_payment_balance_after_reversal;

        // 5,000 from another payment or a pre-allocation legacy payment stays
        // applied when the 10,000 payment being reversed is removed.
        assert_eq!(
            payroll_payment_balance_after_reversal(15_000, 10_000, 20_000).unwrap(),
            (5_000, "PARTIAL")
        );
        assert_eq!(
            payroll_payment_balance_after_reversal(10_000, 10_000, 20_000).unwrap(),
            (0, "UNPAID")
        );
        assert!(payroll_payment_balance_after_reversal(5_000, 10_000, 20_000).is_err());
    }

    #[test]
    fn payroll_payment_allocations_respect_employee_and_remaining_net_payable() {
        use super::{plan_payroll_payment_allocations, PayrollLine};
        use uuid::Uuid;

        let employee_a = Uuid::from_u128(111);
        let employee_b = Uuid::from_u128(222);
        let project_a = Uuid::from_u128(1001);
        let project_b = Uuid::from_u128(1002);
        let make_line = |id, employee_id, project_id, net_payable_minor, paid_minor| PayrollLine {
            id,
            run_id: Uuid::from_u128(999),
            employee_id,
            full_name: format!("Employee {employee_id}"),
            project_id: Some(project_id),
            cost_center_id: None,
            base_salary_minor: net_payable_minor,
            salary_snapshot_minor: net_payable_minor,
            work_days: 31,
            attendance_half_days: 62,
            allowances_minor: 0,
            bonuses_minor: 0,
            deductions_minor: 0,
            gross_minor: net_payable_minor,
            advance_offset_minor: 0,
            loan_offset_minor: 0,
            net_payable_minor,
            net_minor: net_payable_minor,
            paid_minor,
            payment_status: if paid_minor == 0 { "UNPAID" } else { "PARTIAL" }.into(),
        };
        let lines = vec![
            make_line(Uuid::from_u128(1), employee_a, project_a, 8_000, 0),
            make_line(Uuid::from_u128(2), employee_b, project_b, 12_000, 4_000),
        ];

        let allocations = plan_payroll_payment_allocations(&lines, 14_000, None)
            .expect("plan run-level payment");
        assert_eq!(
            allocations.iter().map(|allocation| allocation.amount_minor).collect::<Vec<_>>(),
            vec![8_000, 6_000]
        );
        assert_eq!(allocations[0].project_id, Some(project_a));
        assert_eq!(allocations[1].project_id, Some(project_b));

        let employee_only = plan_payroll_payment_allocations(&lines, 5_000, Some(employee_b))
            .expect("plan employee-specific payment");
        assert_eq!(employee_only.len(), 1);
        assert_eq!(employee_only[0].employee_id, employee_b);
        assert_eq!(employee_only[0].amount_minor, 5_000);
        assert_eq!(employee_only[0].project_id, Some(project_b));

        assert!(plan_payroll_payment_allocations(&lines, 16_001, None).is_err());
        assert!(plan_payroll_payment_allocations(&lines, 1, Some(Uuid::from_u128(333))).is_err());
    }

    #[tokio::test]
    async fn posted_payroll_accrual_keeps_expense_payable_and_advance_offsets_per_project() {
        use super::{
            build_payroll_accrual_journal_lines, build_payroll_payment_journal_lines,
            plan_payroll_payment_allocations, PayrollLine,
        };
        use uuid::Uuid;
        use yl_core::Currency;
        use yl_domain::{JournalCommand, JournalType};

        let Some(pool) = isolated_test_pool().await else {
            return;
        };
        let company_id = Uuid::now_v7();
        let actor_id = Uuid::now_v7();
        let project_a = Uuid::now_v7();
        let project_b = Uuid::now_v7();
        let employee_a = Uuid::now_v7();
        let employee_b = Uuid::now_v7();
        let suffix = company_id.simple().to_string();

        let mut tx = pool.begin().await.expect("begin journal fixture");
        sqlx::query("INSERT INTO core.company (id, code, name) VALUES ($1, $2, 'Payroll Dimension Test')")
            .bind(company_id)
            .bind(format!("DIM-{suffix}"))
            .execute(&mut *tx)
            .await
            .expect("insert company");
        sqlx::query("INSERT INTO core.app_user (id, company_id, email, password_hash, full_name) VALUES ($1, $2, $3, 'test-hash', 'Payroll Tester')")
            .bind(actor_id)
            .bind(company_id)
            .bind(format!("payroll-{suffix}@test.local"))
            .execute(&mut *tx)
            .await
            .expect("insert actor");
        for (project_id, code, name) in [
            (project_a, format!("A-{suffix}"), "Project A"),
            (project_b, format!("B-{suffix}"), "Project B"),
        ] {
            sqlx::query("INSERT INTO projects.project (id, company_id, code, name, currency) VALUES ($1, $2, $3, $4, 'AFN')")
                .bind(project_id)
                .bind(company_id)
                .bind(code)
                .bind(name)
                .execute(&mut *tx)
                .await
                .expect("insert project");
        }

        let cash_id = Uuid::now_v7();
        let ar_id = Uuid::now_v7();
        let ap_id = Uuid::now_v7();
        let expense_id = Uuid::now_v7();
        let salary_payable_id = Uuid::now_v7();
        let employee_advance_id = Uuid::now_v7();
        let retained_id = Uuid::now_v7();
        let accounts = [
            (cash_id, "CASH", "Cash", "ASSET", "CASH", "DEBIT"),
            (ar_id, "AR", "Receivable", "ASSET", "RECEIVABLE", "DEBIT"),
            (ap_id, "AP", "Payable", "LIABILITY", "PAYABLE", "CREDIT"),
            (expense_id, "SAL-EXP", "Salary Expense", "EXPENSE", "EXPENSE", "DEBIT"),
            (salary_payable_id, "SAL-PAY", "Salary Payable", "LIABILITY", "PAYABLE", "CREDIT"),
            (employee_advance_id, "EMP-ADV", "Employee Advance", "ASSET", "GENERAL", "DEBIT"),
            (retained_id, "RETAINED", "Retained Earnings", "EQUITY", "GENERAL", "CREDIT"),
        ];
        for (id, code, name, root, account_type, normal) in accounts {
            sqlx::query("INSERT INTO accounting.account (id, company_id, code, name, root_type, account_type, normal_balance) VALUES ($1, $2, $3, $4, $5, $6, $7)")
                .bind(id)
                .bind(company_id)
                .bind(format!("{code}-{suffix}"))
                .bind(name)
                .bind(root)
                .bind(account_type)
                .bind(normal)
                .execute(&mut *tx)
                .await
                .expect("insert chart account");
        }
        sqlx::query(
            r#"
            INSERT INTO accounting.company_account_default
                (company_id, cash_account_id, ar_account_id, ap_account_id,
                 salary_expense_account_id, salary_payable_account_id,
                 employee_advance_account_id, retained_earnings_account_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            "#,
        )
        .bind(company_id)
        .bind(cash_id)
        .bind(ar_id)
        .bind(ap_id)
        .bind(expense_id)
        .bind(salary_payable_id)
        .bind(employee_advance_id)
        .bind(retained_id)
        .execute(&mut *tx)
        .await
        .expect("insert account defaults");

        let fiscal_year_id = Uuid::now_v7();
        sqlx::query("INSERT INTO accounting.fiscal_year (id, company_id, code, start_date, end_date) VALUES ($1, $2, $3, DATE '2026-01-01', DATE '2026-12-31')")
            .bind(fiscal_year_id)
            .bind(company_id)
            .bind(format!("FY-{suffix}"))
            .execute(&mut *tx)
            .await
            .expect("insert fiscal year");
        sqlx::query("INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date, status) VALUES ($1, $2, 1, DATE '2026-01-01', DATE '2026-12-31', 'OPEN')")
            .bind(company_id)
            .bind(fiscal_year_id)
            .execute(&mut *tx)
            .await
            .expect("insert accounting period");

        for (employee_id, project_id, code, name) in [
            (employee_a, project_a, "EMP-A", "Employee A"),
            (employee_b, project_b, "EMP-B", "Employee B"),
        ] {
            sqlx::query("INSERT INTO payroll.employee (id, company_id, code, full_name, salary_minor, currency, project_id, status) VALUES ($1, $2, $3, $4, 25000, 'AFN', $5, 'ACTIVE')")
                .bind(employee_id)
                .bind(company_id)
                .bind(format!("{code}-{suffix}"))
                .bind(name)
                .bind(project_id)
                .execute(&mut *tx)
                .await
                .expect("insert employee");
        }

        let lines = vec![
            PayrollLine {
                id: Uuid::now_v7(), run_id: Uuid::now_v7(), employee_id: employee_a,
                full_name: "Employee A".into(), project_id: Some(project_a), cost_center_id: None,
                base_salary_minor: 10_000, salary_snapshot_minor: 10_000, work_days: 31,
                attendance_half_days: 62, allowances_minor: 0, bonuses_minor: 0,
                deductions_minor: 0, gross_minor: 10_000, advance_offset_minor: 2_000,
                loan_offset_minor: 0, net_payable_minor: 8_000, net_minor: 8_000,
                paid_minor: 0, payment_status: "UNPAID".into(),
            },
            PayrollLine {
                id: Uuid::now_v7(), run_id: Uuid::now_v7(), employee_id: employee_b,
                full_name: "Employee B".into(), project_id: Some(project_b), cost_center_id: None,
                base_salary_minor: 15_000, salary_snapshot_minor: 15_000, work_days: 31,
                attendance_half_days: 62, allowances_minor: 0, bonuses_minor: 0,
                deductions_minor: 0, gross_minor: 15_000, advance_offset_minor: 3_000,
                loan_offset_minor: 0, net_payable_minor: 12_000, net_minor: 12_000,
                paid_minor: 0, payment_status: "UNPAID".into(),
            },
        ];
        let journal_lines = build_payroll_accrual_journal_lines(
            &lines, salary_payable_id, expense_id, "PAY-DIM-TEST"
        );
        let command = JournalCommand {
            company_id,
            journal_type: JournalType::PayrollAccrual,
            posting_date: NaiveDate::from_ymd_opt(2026, 6, 30).unwrap(),
            source_type: "PAYROLL_DIMENSION_TEST".to_string(),
            source_id: Uuid::now_v7(),
            reversal_of_id: None,
            description: "Payroll multi-project dimension test".to_string(),
            currency: Currency::AFN,
            lines: journal_lines,
        };
        let posted = yl_accounting::posting::post(&mut *tx, actor_id, &command)
            .await
            .expect("post multi-project payroll journal");

        let rows = sqlx::query_as::<_, (Uuid, Uuid, i64, i64)>(
            r#"
            SELECT project_id, account_id,
                   COALESCE(SUM(debit_minor), 0)::bigint,
                   COALESCE(SUM(credit_minor), 0)::bigint
            FROM accounting.journal_line
            WHERE journal_id = $1
            GROUP BY project_id, account_id
            "#,
        )
        .bind(posted.entry.id)
        .fetch_all(&mut *tx)
        .await
        .expect("read posted journal dimensions");
        let lookup = |project: Uuid, account: Uuid| {
            rows.iter()
                .find(|(project_id, account_id, _, _)| *project_id == project && *account_id == account)
                .map(|(_, _, debit, credit)| (*debit, *credit))
                .unwrap_or((0, 0))
        };
        assert_eq!(lookup(project_a, expense_id), (10_000, 0));
        assert_eq!(lookup(project_a, salary_payable_id), (2_000, 10_000));
        assert_eq!(lookup(project_a, employee_advance_id), (0, 2_000));
        assert_eq!(lookup(project_b, expense_id), (15_000, 0));
        assert_eq!(lookup(project_b, salary_payable_id), (3_000, 15_000));
        assert_eq!(lookup(project_b, employee_advance_id), (0, 3_000));

        // A run-level payment must allocate against each line's net payable
        // and post both funding and salary-payable sides on those same project
        // dimensions, rather than collapsing everything onto the first line.
        let payment_allocations = plan_payroll_payment_allocations(&lines, 18_000, None)
            .expect("plan cross-project payment allocations");
        assert_eq!(
            payment_allocations.iter().map(|allocation| allocation.amount_minor).collect::<Vec<_>>(),
            vec![8_000, 10_000]
        );
        let payment_lines = build_payroll_payment_journal_lines(
            &payment_allocations,
            salary_payable_id,
            cash_id,
            "PYPAY-DIM-TEST",
            "PAY-DIM-TEST",
        );
        let payment_command = JournalCommand {
            company_id,
            journal_type: JournalType::PayrollPayment,
            posting_date: NaiveDate::from_ymd_opt(2026, 6, 30).unwrap(),
            source_type: "PAYROLL_PAYMENT_DIMENSION_TEST".to_string(),
            source_id: Uuid::now_v7(),
            reversal_of_id: None,
            description: "Payroll multi-project payment dimension test".to_string(),
            currency: Currency::AFN,
            lines: payment_lines,
        };
        let payment_posted = yl_accounting::posting::post(&mut *tx, actor_id, &payment_command)
            .await
            .expect("post multi-project payroll payment journal");
        let payment_rows = sqlx::query_as::<_, (Uuid, Uuid, i64, i64)>(
            r#"
            SELECT project_id, account_id,
                   COALESCE(SUM(debit_minor), 0)::bigint,
                   COALESCE(SUM(credit_minor), 0)::bigint
            FROM accounting.journal_line
            WHERE journal_id = $1
            GROUP BY project_id, account_id
            "#,
        )
        .bind(payment_posted.entry.id)
        .fetch_all(&mut *tx)
        .await
        .expect("read payment journal dimensions");
        let payment_lookup = |project: Uuid, account: Uuid| {
            payment_rows.iter()
                .find(|(project_id, account_id, _, _)| *project_id == project && *account_id == account)
                .map(|(_, _, debit, credit)| (*debit, *credit))
                .unwrap_or((0, 0))
        };
        assert_eq!(payment_lookup(project_a, salary_payable_id), (8_000, 0));
        assert_eq!(payment_lookup(project_a, cash_id), (0, 8_000));
        assert_eq!(payment_lookup(project_b, salary_payable_id), (10_000, 0));
        assert_eq!(payment_lookup(project_b, cash_id), (0, 10_000));

        tx.commit().await.expect("commit posted payroll journals");
        pool.close().await;
    }

    #[tokio::test]
    async fn concurrent_payroll_approvals_serialize_fifo_recovery_and_reversal() {
        use super::{allocate_employee_advances_for_run, reverse_employee_advance_allocations};
        use std::time::Duration;
        use tokio::sync::oneshot;
        use uuid::Uuid;

        let Some(pool) = isolated_test_pool().await else {
            return;
        };
        let company_id = Uuid::now_v7();
        let employee_id = Uuid::now_v7();
        let project_id = Uuid::now_v7();
        let cash_account_id = Uuid::now_v7();
        let advance_id = Uuid::now_v7();
        let run_one = Uuid::now_v7();
        let run_two = Uuid::now_v7();
        let line_one = Uuid::now_v7();
        let line_two = Uuid::now_v7();
        let suffix = company_id.simple().to_string();

        let mut setup = pool.begin().await.expect("begin fixture transaction");
        sqlx::query("INSERT INTO core.company (id, code, name) VALUES ($1, $2, $3)")
            .bind(company_id)
            .bind(format!("ADV-{suffix}"))
            .bind("Advance FIFO Test")
            .execute(&mut *setup)
            .await
            .expect("insert company");
        sqlx::query("INSERT INTO projects.project (id, company_id, code, name, currency) VALUES ($1, $2, $3, $4, 'AFN')")
            .bind(project_id)
            .bind(company_id)
            .bind(format!("P-{suffix}"))
            .bind("Payroll Project")
            .execute(&mut *setup)
            .await
            .expect("insert project");
        sqlx::query("INSERT INTO accounting.account (id, company_id, code, name, root_type, account_type, normal_balance) VALUES ($1, $2, $3, 'Cash', 'ASSET', 'CASH', 'DEBIT')")
            .bind(cash_account_id)
            .bind(company_id)
            .bind(format!("CASH-{suffix}"))
            .execute(&mut *setup)
            .await
            .expect("insert cash account");
        sqlx::query("INSERT INTO payroll.employee (id, company_id, code, full_name, salary_minor, currency, project_id, status) VALUES ($1, $2, $3, 'FIFO Employee', 14000, 'AFN', $4, 'ACTIVE')")
            .bind(employee_id)
            .bind(company_id)
            .bind(format!("EMP-{suffix}"))
            .bind(project_id)
            .execute(&mut *setup)
            .await
            .expect("insert employee");
        sqlx::query("INSERT INTO payroll.employee_advance (id, company_id, employee_id, project_id, advance_no, advance_date, amount_minor, cash_account_id, status) VALUES ($1, $2, $3, $4, $5, DATE '2026-05-01', 10000, $6, 'OPEN')")
            .bind(advance_id)
            .bind(company_id)
            .bind(employee_id)
            .bind(project_id)
            .bind(format!("EADV-{suffix}"))
            .bind(cash_account_id)
            .execute(&mut *setup)
            .await
            .expect("insert employee advance");

        for (run_id, line_id, run_no, period_end) in [
            (run_one, line_one, format!("RUN1-{suffix}"), NaiveDate::from_ymd_opt(2026, 6, 30).unwrap()),
            (run_two, line_two, format!("RUN2-{suffix}"), NaiveDate::from_ymd_opt(2026, 7, 31).unwrap()),
        ] {
            sqlx::query(
                "INSERT INTO payroll.payroll_run (id, company_id, run_no, period_start, period_end, gross_minor, net_minor, days_per_month) VALUES ($1, $2, $3, $4, $5, 7000, 7000, 31)",
            )
            .bind(run_id)
            .bind(company_id)
            .bind(run_no)
            .bind(if run_id == run_one { NaiveDate::from_ymd_opt(2026, 6, 1).unwrap() } else { NaiveDate::from_ymd_opt(2026, 7, 1).unwrap() })
            .bind(period_end)
            .execute(&mut *setup)
            .await
            .expect("insert payroll run");
            sqlx::query(
                "INSERT INTO payroll.payroll_line (id, run_id, employee_id, project_id, gross_minor, net_minor, net_payable_minor, base_salary_minor, salary_snapshot_minor, work_days, attendance_half_days, payment_status) VALUES ($1, $2, $3, $4, 7000, 7000, 7000, 7000, 7000, 31, 62, 'UNPAID')",
            )
            .bind(line_id)
            .bind(run_id)
            .bind(employee_id)
            .bind(project_id)
            .execute(&mut *setup)
            .await
            .expect("insert payroll line");
        }
        setup.commit().await.expect("commit fixtures");

        // The first transaction allocates 7,000 and retains the advance row
        // lock while a second payroll approval attempts to allocate the same
        // employee's balance.
        let mut first = pool.begin().await.expect("begin first payroll transaction");
        let first_recovered = allocate_employee_advances_for_run(
            &mut first,
            company_id,
            run_one,
            NaiveDate::from_ymd_opt(2026, 6, 30).unwrap(),
        )
        .await
        .expect("first FIFO allocation");
        assert_eq!(first_recovered, 7_000);

        let second_pool = pool.clone();
        let (started_tx, started_rx) = oneshot::channel();
        let second_task = tokio::spawn(async move {
            let mut second = second_pool.begin().await.map_err(|e| e.to_string())?;
            let _ = started_tx.send(());
            let recovered = allocate_employee_advances_for_run(
                &mut second,
                company_id,
                run_two,
                NaiveDate::from_ymd_opt(2026, 7, 31).unwrap(),
            )
            .await
            .map_err(|e| e.to_string())?;
            second.commit().await.map_err(|e| e.to_string())?;
            Ok::<i64, String>(recovered)
        });
        started_rx.await.expect("second approval started");
        tokio::time::sleep(Duration::from_millis(75)).await;
        first.commit().await.expect("commit first payroll approval");

        let second_recovered = second_task.await.expect("second task joins").expect("second allocation");
        assert_eq!(second_recovered, 3_000);

        let (recovered, status): (i64, String) = sqlx::query_as(
            "SELECT recovered_minor, status FROM payroll.employee_advance WHERE company_id = $1 AND id = $2",
        )
        .bind(company_id)
        .bind(advance_id)
        .fetch_one(&pool)
        .await
        .expect("read recovered advance");
        assert_eq!(recovered, 10_000);
        assert_eq!(status, "RECOVERED");
        let active_total: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(amount_minor), 0)::bigint FROM payroll.employee_advance_allocation WHERE company_id = $1 AND employee_advance_id = $2 AND status = 'ACTIVE'",
        )
        .bind(company_id)
        .bind(advance_id)
        .fetch_one(&pool)
        .await
        .expect("sum active allocations");
        assert_eq!(active_total, 10_000);

        // Reversing the earlier payroll must preserve the later payroll's
        // still-active 3,000 allocation rather than resetting the advance to
        // zero or making the same 3,000 available twice.
        let mut reverse_first = pool.begin().await.expect("begin first reversal");
        reverse_employee_advance_allocations(&mut reverse_first, company_id, run_one)
            .await
            .expect("reverse first run allocations");
        reverse_first.commit().await.expect("commit first reversal");
        let (after_first_reverse, status): (i64, String) = sqlx::query_as(
            "SELECT recovered_minor, status FROM payroll.employee_advance WHERE company_id = $1 AND id = $2",
        )
        .bind(company_id)
        .bind(advance_id)
        .fetch_one(&pool)
        .await
        .expect("read after first reversal");
        assert_eq!(after_first_reverse, 3_000);
        assert_eq!(status, "PARTIALLY_RECOVERED");

        let mut reverse_second = pool.begin().await.expect("begin second reversal");
        reverse_employee_advance_allocations(&mut reverse_second, company_id, run_two)
            .await
            .expect("reverse second run allocations");
        reverse_second.commit().await.expect("commit second reversal");
        let (after_all_reversed, status): (i64, String) = sqlx::query_as(
            "SELECT recovered_minor, status FROM payroll.employee_advance WHERE company_id = $1 AND id = $2",
        )
        .bind(company_id)
        .bind(advance_id)
        .fetch_one(&pool)
        .await
        .expect("read after all reversals");
        assert_eq!(after_all_reversed, 0);
        assert_eq!(status, "OPEN");

        pool.close().await;
    }

    #[test]
    fn thirty_one_day_month_pays_full_month_at_full_attendance() {
        assert_eq!(prorated_salary_minor(3_100_000, 62, 31).unwrap(), 3_100_000);
    }

    #[test]
    fn half_day_attendance_is_paid_at_fifty_percent() {
        assert_eq!(prorated_salary_minor(3_100_000, 1, 31).unwrap(), 50_000);
        assert_eq!(prorated_salary_minor(3_100_000, 31, 31).unwrap(), 1_550_000);
    }

    #[test]
    fn thirty_one_days_and_half_day_units_are_exact() {
        assert_eq!(prorated_salary_minor(31_000, 31, 31).unwrap(), 15_500);
        assert_eq!(prorated_salary_minor(31_000, 62, 31).unwrap(), 31_000);
    }

    #[test]
    fn new_payroll_runs_are_fixed_to_thirty_one_days() {
        use super::new_payroll_days_per_month;
        assert_eq!(new_payroll_days_per_month(None).unwrap(), 31);
        assert_eq!(new_payroll_days_per_month(Some(31)).unwrap(), 31);
        assert!(matches!(
            new_payroll_days_per_month(Some(30)),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            new_payroll_days_per_month(Some(28)),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn payroll_generation_rejects_pending_attendance() {
        use super::ensure_no_pending_attendance;
        assert!(ensure_no_pending_attendance(0, "EMP-1").is_ok());
        assert!(matches!(
            ensure_no_pending_attendance(1, "EMP-1"),
            Err(AppError::Conflict(_))
        ));
    }

    #[test]
    fn payroll_accrual_journals_keep_each_employees_project_dimensions() {
        use super::{build_payroll_accrual_journal_lines, PayrollLine};
        use uuid::Uuid;

        let employee_a = Uuid::from_u128(11);
        let employee_b = Uuid::from_u128(22);
        let project_a = Uuid::from_u128(101);
        let project_b = Uuid::from_u128(202);
        let line = |id, employee_id, project_id, gross_minor, advance_offset_minor| PayrollLine {
            id,
            run_id: Uuid::from_u128(999),
            employee_id,
            full_name: format!("Employee {employee_id}"),
            project_id: Some(project_id),
            cost_center_id: None,
            base_salary_minor: gross_minor,
            salary_snapshot_minor: gross_minor,
            work_days: 31,
            attendance_half_days: 62,
            allowances_minor: 0,
            bonuses_minor: 0,
            deductions_minor: 0,
            gross_minor,
            advance_offset_minor,
            loan_offset_minor: 0,
            net_payable_minor: gross_minor - advance_offset_minor,
            net_minor: gross_minor - advance_offset_minor,
            paid_minor: 0,
            payment_status: "UNPAID".to_string(),
        };
        let lines = vec![
            line(Uuid::from_u128(1), employee_a, project_a, 10_000, 2_000),
            line(Uuid::from_u128(2), employee_b, project_b, 15_000, 3_000),
        ];
        let journal = build_payroll_accrual_journal_lines(
            &lines,
            Uuid::from_u128(301),
            Uuid::from_u128(302),
            "PAY-TEST",
        );

        assert_eq!(journal.len(), 8);
        for (index, expected_project) in [
            project_a, project_a, project_a, project_a,
            project_b, project_b, project_b, project_b,
        ].into_iter().enumerate() {
            assert_eq!(journal[index].project_id, Some(expected_project));
            assert_eq!(journal[index].cost_center_id, None);
        }
        assert_eq!(journal[0].debit.0, 10_000);
        assert_eq!(journal[1].credit.0, 10_000);
        assert_eq!(journal[2].debit.0, 2_000);
        assert_eq!(journal[4].debit.0, 15_000);
        assert_eq!(journal[5].credit.0, 15_000);
        assert_eq!(journal[6].debit.0, 3_000);
    }

    #[test]
    fn employee_advance_recovery_is_fifo_and_supports_partial_allocation() {
        use super::plan_employee_advance_recovery;
        use uuid::Uuid;
        let oldest = Uuid::from_u128(1);
        let newer = Uuid::from_u128(2);
        let plan = plan_employee_advance_recovery(
            &[(oldest, 8_000, 2_000), (newer, 10_000, 0)],
            9_000,
        ).unwrap();
        assert_eq!(plan, vec![(oldest, 6_000, 8_000), (newer, 3_000, 3_000)]);
    }

    #[test]
    fn employee_advance_recovery_rejects_invalid_balances_and_negative_capacity() {
        use super::plan_employee_advance_recovery;
        use uuid::Uuid;
        let advance = Uuid::from_u128(1);
        assert!(plan_employee_advance_recovery(&[(advance, 100, 101)], 50).is_err());
        assert!(plan_employee_advance_recovery(&[(advance, 100, 0)], -1).is_err());
    }

    #[test]
    fn invalid_proration_inputs_are_rejected() {
        assert!(matches!(prorated_salary_minor(-1, 2, 31), Err(AppError::Validation(_))));
        assert!(matches!(prorated_salary_minor(1_000, -1, 31), Err(AppError::Validation(_))));
        assert!(matches!(prorated_salary_minor(1_000, 2, 0), Err(AppError::Validation(_))));
    }

    #[test]
    fn proration_rejects_results_outside_i64() {
        assert!(matches!(
            prorated_salary_minor(i64::MAX, i32::MAX, 1),
            Err(AppError::Validation(_))
        ));
    }

    #[tokio::test]
    async fn database_contains_auditable_employee_advance_allocations() {
        let Some(pool) = isolated_test_pool().await else {
            return;
        };
        let columns = sqlx::query_scalar::<_, String>(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'payroll' AND table_name = 'employee_advance_allocation'",
        )
        .fetch_all(&pool)
        .await
        .expect("read employee advance allocation schema");
        for required in [
            "company_id",
            "employee_advance_id",
            "payroll_run_id",
            "payroll_line_id",
            "amount_minor",
            "status",
            "reversed_at",
        ] {
            assert!(columns.iter().any(|column| column == required), "missing allocation column {required}");
        }
        let unique_guard: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'payroll' AND tablename = 'employee_advance_allocation' AND indexdef ILIKE '%UNIQUE%employee_advance_id%payroll_run_id%')",
        )
        .fetch_one(&pool)
        .await
        .expect("read allocation uniqueness index");
        assert!(unique_guard, "advance/run pair must be unique for replay safety");
        pool.close().await;
    }

    #[tokio::test]
    async fn database_contains_phase1c7_financial_amount_bounds() {
        let Some(pool) = isolated_test_pool().await else {
            return;
        };
        let expected = vec![
            "ck_claim_paid_not_over_net".to_string(),
            "ck_supplier_invoice_paid_not_over_total".to_string(),
            "ck_payroll_run_paid_not_over_net".to_string(),
            "ck_payroll_line_paid_not_over_net_payable".to_string(),
            "ck_fixed_asset_depreciation_not_over_depreciable".to_string(),
        ];
        let rows = sqlx::query_as::<_, (String, bool)>(
            "SELECT conname, convalidated FROM pg_constraint WHERE conname = ANY($1::text[])",
        )
        .bind(&expected)
        .fetch_all(&pool)
        .await
        .expect("read financial amount-bound constraints");
        for name in &expected {
            let constraint = rows.iter().find(|(found, _)| found == name);
            assert!(constraint.is_some(), "missing financial constraint {name}");
            assert_eq!(constraint.unwrap().1, false, "constraint {name} should preserve legacy rows as NOT VALID");
        }
        pool.close().await;
    }

    #[tokio::test]
    async fn database_contains_explicit_versioned_attendance_factors() {
        let Some(pool) = isolated_test_pool().await else {
            return;
        };
        let rows = sqlx::query_as::<_, (String, i16)>(
            "SELECT status, paid_half_days FROM payroll.attendance_pay_factor WHERE policy_version = 1",
        )
        .fetch_all(&pool)
        .await
        .expect("read attendance policy mapping");
        for (status, expected) in [
            ("PRESENT", 2),
            ("SICK", 1),
            ("HALF_DAY", 1),
            ("HOLIDAY", 2),
            ("OFF_DAY", 2),
            ("ABSENT", 0),
            ("LEAVE", 0),
        ] {
            assert_eq!(
                rows.iter().find(|(found, _)| found == status).map(|(_, factor)| *factor),
                Some(expected),
                "unexpected paid-day factor for {status}",
            );
        }
        pool.close().await;
    }


    #[tokio::test]
    async fn employee_loan_recovery_serializes_concurrent_runs_and_rolls_back_cleanly() {
        use super::{allocate_employee_loans_for_run, reverse_employee_loan_allocations};
        use chrono::NaiveDate;
        use tokio::sync::Barrier;
        use uuid::Uuid;

        let Some(pool) = isolated_test_pool().await else {
            return;
        };
        let suffix = Uuid::now_v7().simple().to_string();
        let company = Uuid::now_v7();
        let actor = Uuid::now_v7();
        let project = Uuid::now_v7();
        let employee = Uuid::now_v7();
        let cash = Uuid::now_v7();
        let loan_receivable_account = Uuid::now_v7();
        let journal = Uuid::now_v7();
        let loan = Uuid::now_v7();
        let runs = [Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7()];
        let lines = [Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7()];
        let start = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let end = NaiveDate::from_ymd_opt(2026, 1, 31).unwrap();

        let mut tx = pool.begin().await.expect("begin fixture");
        sqlx::query("INSERT INTO core.company (id, code, name) VALUES ($1,$2,'Loan Concurrency Test')")
            .bind(company).bind(format!("LC-{suffix}")).execute(&mut *tx).await.expect("company");
        sqlx::query("INSERT INTO core.app_user (id, company_id, email, password_hash, full_name) VALUES ($1,$2,$3,'test-hash','Loan Tester')")
            .bind(actor).bind(company).bind(format!("lc-{suffix}@test.local")).execute(&mut *tx).await.expect("actor");
        sqlx::query("INSERT INTO projects.project (id, company_id, code, name, currency) VALUES ($1,$2,$3,'Loan Project','AFN')")
            .bind(project).bind(company).bind(format!("LP-{suffix}")).execute(&mut *tx).await.expect("project");
        sqlx::query("INSERT INTO payroll.employee (id, company_id, code, full_name, salary_minor, currency, project_id, status) VALUES ($1,$2,$3,'Loan Employee',8000,'AFN',$4,'ACTIVE')")
            .bind(employee).bind(company).bind(format!("LE-{suffix}")).bind(project).execute(&mut *tx).await.expect("employee");
        sqlx::query("INSERT INTO accounting.account (id, company_id, code, name, root_type, account_type, normal_balance) VALUES ($1,$2,$3,'Cash','ASSET','CASH','DEBIT')")
            .bind(cash).bind(company).bind(format!("CASH-{suffix}")).execute(&mut *tx).await.expect("cash account");
        sqlx::query("INSERT INTO accounting.account (id, company_id, code, name, root_type, account_type, normal_balance) VALUES ($1,$2,$3,'Employee Loan Receivable','ASSET','RECEIVABLE','DEBIT')")
            .bind(loan_receivable_account).bind(company).bind(format!("LOAN-REC-{suffix}")).execute(&mut *tx).await.expect("loan receivable account");

        let fiscal_year = Uuid::now_v7();
        let period = Uuid::now_v7();
        sqlx::query("INSERT INTO accounting.fiscal_year (id, company_id, code, start_date, end_date) VALUES ($1,$2,$3,$4,DATE '2026-12-31')")
            .bind(fiscal_year).bind(company).bind(format!("FY-{suffix}")).bind(start).execute(&mut *tx).await.expect("fiscal year");
        sqlx::query("INSERT INTO accounting.accounting_period (id, company_id, fiscal_year_id, period_no, start_date, end_date, status) VALUES ($1,$2,$3,1,$4,DATE '2026-12-31','OPEN')")
            .bind(period).bind(company).bind(fiscal_year).bind(start).execute(&mut *tx).await.expect("period");
        sqlx::query(
            "INSERT INTO accounting.journal_entry (id, company_id, journal_no, journal_type, posting_date, period_id, status, description, currency, total_debit_minor, total_credit_minor) VALUES ($1,$2,$3,'ADVANCE',$4,$5,'DRAFT','Loan fixture','AFN',10000,10000)"
        )
            .bind(journal).bind(company).bind(format!("J-{suffix}")).bind(start).bind(period)
            .execute(&mut *tx).await.expect("draft journal");
        sqlx::query(
            "INSERT INTO accounting.journal_line (company_id, journal_id, line_no, account_id, debit_minor, credit_minor, project_id, currency) VALUES ($1,$2,1,$3,10000,0,$4,'AFN'),($1,$2,2,$5,0,10000,$4,'AFN')",
        )
            .bind(company).bind(journal).bind(loan_receivable_account).bind(project).bind(cash)
            .execute(&mut *tx).await.expect("balanced loan journal lines");
        sqlx::query(
            "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
        )
            .bind(company).bind(journal).bind(actor)
            .execute(&mut *tx).await.expect("post balanced loan journal");

        for (index, run) in runs.iter().enumerate() {
            sqlx::query(
                "INSERT INTO payroll.payroll_run (id, company_id, run_no, period_start, period_end, gross_minor, advance_offset_minor, loan_offset_minor, net_minor, created_by) VALUES ($1,$2,$3,$4,$5,8000,0,0,8000,$6)"
            )
                .bind(run).bind(company).bind(format!("PR-{suffix}-{index}")).bind(start).bind(end).bind(actor)
                .execute(&mut *tx).await.expect("payroll run");
            sqlx::query(
                "INSERT INTO payroll.payroll_line (id, run_id, employee_id, project_id, gross_minor, advance_offset_minor, loan_offset_minor, net_minor, base_salary_minor, salary_snapshot_minor, work_days, net_payable_minor) VALUES ($1,$2,$3,$4,8000,0,0,8000,8000,8000,31,8000)"
            )
                .bind(lines[index]).bind(run).bind(employee).bind(project)
                .execute(&mut *tx).await.expect("payroll line");
        }
        sqlx::query(
            "INSERT INTO payroll.employee_loan (id, company_id, employee_id, project_id, loan_no, issue_date, principal_minor, balance_minor, status, cash_account_id, journal_id, created_by, approved_by, approved_at, posted_at) VALUES ($1,$2,$3,$4,$5,$6,10000,10000,'ACTIVE',$7,$8,$9,$9,now(),now())"
        )
            .bind(loan).bind(company).bind(employee).bind(project).bind(format!("EL-{suffix}")).bind(start)
            .bind(cash).bind(journal).bind(actor)
            .execute(&mut *tx).await.expect("active loan");
        tx.commit().await.expect("commit fixture");

        let barrier = std::sync::Arc::new(Barrier::new(3));
        let spawn = |run_id| {
            let pool = pool.clone();
            let barrier = barrier.clone();
            tokio::spawn(async move {
                let mut tx = pool.begin().await.expect("begin recovery");
                barrier.wait().await;
                let amount = allocate_employee_loans_for_run(&mut tx, company, run_id, end)
                    .await.expect("allocate loan recovery");
                tx.commit().await.expect("commit recovery");
                amount
            })
        };
        let a = spawn(runs[0]);
        let b = spawn(runs[1]);
        barrier.wait().await;
        let recovered_a = a.await.expect("join run A");
        let recovered_b = b.await.expect("join run B");
        assert_eq!(recovered_a + recovered_b, 10_000);

        let (balance, active_count, active_total): (i64, i64, i64) = sqlx::query_as(
            "SELECT l.balance_minor, COUNT(a.id) FILTER (WHERE a.status='ACTIVE')::bigint, COALESCE(SUM(a.amount_minor) FILTER (WHERE a.status='ACTIVE'),0)::bigint FROM payroll.employee_loan l LEFT JOIN payroll.employee_loan_allocation a ON a.company_id=l.company_id AND a.employee_loan_id=l.id WHERE l.company_id=$1 AND l.id=$2 GROUP BY l.balance_minor"
        ).bind(company).bind(loan).fetch_one(&pool).await.expect("concurrent result");
        assert_eq!((balance, active_count, active_total), (0, 2, 10_000));

        let amount_a: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(amount_minor),0)::bigint FROM payroll.employee_loan_allocation WHERE company_id=$1 AND payroll_run_id=$2 AND status='ACTIVE'"
        ).bind(company).bind(runs[0]).fetch_one(&pool).await.expect("run A allocation");
        assert!(amount_a > 0);
        let mut reverse_a = pool.begin().await.expect("begin reverse A");
        reverse_employee_loan_allocations(&mut reverse_a, company, runs[0]).await.expect("reverse run A");
        reverse_a.commit().await.expect("commit reverse A");
        let after_a: i64 = sqlx::query_scalar("SELECT balance_minor FROM payroll.employee_loan WHERE company_id=$1 AND id=$2")
            .bind(company).bind(loan).fetch_one(&pool).await.expect("balance after A reversal");
        assert_eq!(after_a, amount_a);

        let mut rollback_reverse = pool.begin().await.expect("begin rollback reversal");
        reverse_employee_loan_allocations(&mut rollback_reverse, company, runs[1]).await.expect("stage reverse B");
        rollback_reverse.rollback().await.expect("rollback reversal B");
        let (after_rollback, active_b): (i64, i64) = sqlx::query_as(
            "SELECT l.balance_minor, COUNT(a.id) FILTER (WHERE a.status='ACTIVE')::bigint FROM payroll.employee_loan l JOIN payroll.employee_loan_allocation a ON a.company_id=l.company_id AND a.employee_loan_id=l.id WHERE l.company_id=$1 AND l.id=$2 AND a.payroll_run_id=$3 GROUP BY l.balance_minor"
        ).bind(company).bind(loan).bind(runs[1]).fetch_one(&pool).await.expect("verify reversal rollback");
        assert_eq!(after_rollback, amount_a);
        assert_eq!(active_b, 1);

        let mut reverse_b = pool.begin().await.expect("begin reverse B");
        reverse_employee_loan_allocations(&mut reverse_b, company, runs[1]).await.expect("reverse run B");
        reverse_b.commit().await.expect("commit reverse B");
        let restored: i64 = sqlx::query_scalar("SELECT balance_minor FROM payroll.employee_loan WHERE company_id=$1 AND id=$2")
            .bind(company).bind(loan).fetch_one(&pool).await.expect("restored balance");
        assert_eq!(restored, 10_000);

        let mut rollback_allocation = pool.begin().await.expect("begin allocation rollback");
        let staged = allocate_employee_loans_for_run(&mut rollback_allocation, company, runs[2], end)
            .await.expect("stage run C recovery");
        assert_eq!(staged, 8_000);
        rollback_allocation.rollback().await.expect("rollback run C recovery");
        let (balance_after_rollback, run_c_count): (i64, i64) = sqlx::query_as(
            "SELECT l.balance_minor, COUNT(a.id)::bigint FROM payroll.employee_loan l LEFT JOIN payroll.employee_loan_allocation a ON a.company_id=l.company_id AND a.employee_loan_id=l.id AND a.payroll_run_id=$3 WHERE l.company_id=$1 AND l.id=$2 GROUP BY l.balance_minor"
        ).bind(company).bind(loan).bind(runs[2]).fetch_one(&pool).await.expect("verify allocation rollback");
        assert_eq!(balance_after_rollback, 10_000);
        assert_eq!(run_c_count, 0);
        pool.close().await;
    }



    #[tokio::test]
    async fn employee_loan_issue_repayment_and_reversals_are_atomic_and_idempotent() {
        use super::{
            create_employee_loan, create_employee_loan_repayment, reverse_employee_loan,
            reverse_employee_loan_repayment, CreateEmployeeLoan, CreateEmployeeLoanRepayment,
            CurrentUser,
        };
        use axum::{extract::{Path, State}, http::StatusCode, Json};
        use chrono::NaiveDate;
        use std::time::Duration;
        use uuid::Uuid;
        use yl_core::{
            config::{Config, Environment},
            session::{AuthUser, PermissionSet, ProjectScope},
        };
        use crate::app::AppState;

        let Some(pool) = isolated_test_pool().await else {
            return;
        };
        let suffix = Uuid::now_v7().simple().to_string();
        let company = Uuid::now_v7();
        let actor = Uuid::now_v7();
        let project = Uuid::now_v7();
        let employee = Uuid::now_v7();
        let fiscal_year = Uuid::now_v7();
        let period = Uuid::now_v7();
        let start = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let end = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();

        let mut tx = pool.begin().await.expect("begin fixture");
        sqlx::query("INSERT INTO core.company (id, code, name) VALUES ($1,$2,'Loan Route Test')")
            .bind(company).bind(format!("LRT-{suffix}"))
            .execute(&mut *tx).await.expect("company");
        sqlx::query("INSERT INTO core.app_user (id, company_id, email, password_hash, full_name) VALUES ($1,$2,$3,'test-hash','Loan Route Tester')")
            .bind(actor).bind(company).bind(format!("lrt-{suffix}@test.local"))
            .execute(&mut *tx).await.expect("actor");
        sqlx::query("INSERT INTO projects.project (id, company_id, code, name, currency) VALUES ($1,$2,$3,'Loan Route Project','AFN')")
            .bind(project).bind(company).bind(format!("LRP-{suffix}"))
            .execute(&mut *tx).await.expect("project");
        sqlx::query("INSERT INTO payroll.employee (id, company_id, code, full_name, salary_minor, currency, project_id, status) VALUES ($1,$2,$3,'Loan Route Employee',25000,'AFN',$4,'ACTIVE')")
            .bind(employee).bind(company).bind(format!("LRE-{suffix}")).bind(project)
            .execute(&mut *tx).await.expect("employee");
        yl_accounting::accounts::seed_chart(&mut tx, company).await.expect("seed chart of accounts");
        sqlx::query("INSERT INTO accounting.fiscal_year (id, company_id, code, start_date, end_date) VALUES ($1,$2,$3,$4,$5)")
            .bind(fiscal_year).bind(company).bind(format!("FY-{suffix}")).bind(start).bind(end)
            .execute(&mut *tx).await.expect("fiscal year");
        sqlx::query("INSERT INTO accounting.accounting_period (id, company_id, fiscal_year_id, period_no, start_date, end_date, status) VALUES ($1,$2,$3,1,$4,$5,'OPEN')")
            .bind(period).bind(company).bind(fiscal_year).bind(start).bind(end)
            .execute(&mut *tx).await.expect("accounting period");
        tx.commit().await.expect("commit fixture");

        let database_url = std::env::var("YL_TEST_DATABASE_URL")
            .expect("configured YL_TEST_DATABASE_URL must be present");
        let state = State(AppState {
            pool: pool.clone(),
            config: Config {
                environment: Environment::Development,
                database_url,
                database_max_connections: 5,
                bind_addr: "127.0.0.1:0".into(),
                public_base_url: "http://localhost".into(),
                session_cookie_name: "test".into(),
                session_ttl: Duration::from_secs(60),
                refresh_token_ttl: Duration::from_secs(3600),
                cookie_secure: false,
                jwt_access_ttl: Duration::from_secs(60),
            },
        });
        let auth_user = AuthUser {
            user_id: actor,
            company_id: company,
            email: format!("lrt-{suffix}@test.local"),
            session_id: Uuid::now_v7(),
            is_super_admin: false,
            permissions: PermissionSet(vec![
                "cashAdvance:create".into(),
                "cashAdvance:approve".into(),
                "cashAdvance:reverse".into(),
            ]),
            project_scope: ProjectScope { all: true, ids: Vec::new() },
        };

        let issue = CreateEmployeeLoan {
            employee_id: employee,
            issue_date: Some(start),
            due_date: Some(end),
            principal_minor: 10_000,
            monthly_installment_minor: None,
            auto_deduct: Some(true),
            cash_account_code: Some("1001".into()),
            wallet_id: None,
            reference: Some("route-test".into()),
            note: Some("original issue note".into()),
            idempotency_key: Some(format!("loan-{suffix}")),
        };
        let (created_status, Json(loan)) = create_employee_loan(
            state.clone(), CurrentUser(auth_user.clone()), Json(issue.clone())
        ).await.expect("issue employee loan");
        assert_eq!(created_status, StatusCode::CREATED);
        assert_eq!(loan.status, "ACTIVE");
        assert_eq!(loan.balance_minor, 10_000);

        let (replay_status, Json(replayed_loan)) = create_employee_loan(
            state.clone(), CurrentUser(auth_user.clone()), Json(issue.clone())
        ).await.expect("replay loan issue");
        assert_eq!(replay_status, StatusCode::OK);
        assert_eq!(replayed_loan.id, loan.id);

        let mut changed_issue = issue.clone();
        changed_issue.note = Some("changed note".into());
        assert!(create_employee_loan(
            state.clone(), CurrentUser(auth_user.clone()), Json(changed_issue)
        ).await.is_err(), "same loan idempotency key with a changed note must conflict");

        let repayment_request = CreateEmployeeLoanRepayment {
            repayment_date: Some(start),
            amount_minor: 2_500,
            cash_account_code: Some("1001".into()),
            wallet_id: None,
            reference: Some("repayment-route-test".into()),
            note: Some("original repayment note".into()),
            idempotency_key: Some(format!("repayment-{suffix}")),
        };
        let (repayment_status, Json(repayment)) = create_employee_loan_repayment(
            state.clone(), CurrentUser(auth_user.clone()), Path(loan.id), Json(repayment_request.clone())
        ).await.expect("record repayment");
        assert_eq!(repayment_status, StatusCode::CREATED);
        assert_eq!(repayment.status, "POSTED");

        let (repayment_replay_status, Json(replayed_repayment)) = create_employee_loan_repayment(
            state.clone(), CurrentUser(auth_user.clone()), Path(loan.id), Json(repayment_request.clone())
        ).await.expect("replay repayment");
        assert_eq!(repayment_replay_status, StatusCode::OK);
        assert_eq!(replayed_repayment.id, repayment.id);

        let mut changed_repayment = repayment_request.clone();
        changed_repayment.note = Some("changed repayment note".into());
        assert!(create_employee_loan_repayment(
            state.clone(), CurrentUser(auth_user.clone()), Path(loan.id), Json(changed_repayment)
        ).await.is_err(), "same repayment idempotency key with a changed note must conflict");

        let balance_after_repayment: i64 = sqlx::query_scalar(
            "SELECT balance_minor FROM payroll.employee_loan WHERE company_id=$1 AND id=$2"
        ).bind(company).bind(loan.id).fetch_one(&pool).await.expect("read balance");
        assert_eq!(balance_after_repayment, 7_500);

        let reverse_payload = super::ReverseJournal {
            reversal_date: Some(end),
            reason: Some("test repayment reversal".into()),
        };
        let Json(reversed_repayment) = reverse_employee_loan_repayment(
            state.clone(), CurrentUser(auth_user.clone()), Path((loan.id, repayment.id)), Json(super::ReverseJournal { reversal_date: Some(end), reason: Some("test repayment reversal".into()) })
        ).await.expect("reverse repayment");
        assert_eq!(reversed_repayment.status, "REVERSED");

        let balance_after_reversal: i64 = sqlx::query_scalar(
            "SELECT balance_minor FROM payroll.employee_loan WHERE company_id=$1 AND id=$2"
        ).bind(company).bind(loan.id).fetch_one(&pool).await.expect("read restored balance");
        assert_eq!(balance_after_reversal, 10_000);

        assert!(reverse_employee_loan_repayment(
            state.clone(), CurrentUser(auth_user.clone()), Path((loan.id, repayment.id)), Json(reverse_payload)
        ).await.is_err(), "a repayment reversal must not be applied twice");

        let Json(cancelled_loan) = reverse_employee_loan(
            state.clone(), CurrentUser(auth_user.clone()), Path(loan.id),
            Json(super::ReverseJournal {
                reversal_date: Some(end),
                reason: Some("test loan reversal".into()),
            })
        ).await.expect("reverse fully restored loan");
        assert_eq!(cancelled_loan.status, "CANCELLED");
        assert_eq!(cancelled_loan.balance_minor, 0);

        assert!(reverse_employee_loan(
            state, CurrentUser(auth_user), Path(loan.id),
            Json(super::ReverseJournal { reversal_date: Some(end), reason: Some("duplicate".into()) })
        ).await.is_err(), "a loan reversal must not be applied twice");

        let (loan_count, repayment_count, posted_repayments, reversed_repayments): (i64, i64, i64, i64) =
            sqlx::query_as(
                "SELECT (SELECT COUNT(*) FROM payroll.employee_loan WHERE company_id=$1 AND id=$2), (SELECT COUNT(*) FROM payroll.employee_loan_repayment WHERE company_id=$1 AND id=$3), (SELECT COUNT(*) FROM payroll.employee_loan_repayment WHERE company_id=$1 AND id=$3 AND status='POSTED'), (SELECT COUNT(*) FROM payroll.employee_loan_repayment WHERE company_id=$1 AND id=$3 AND status='REVERSED')"
            ).bind(company).bind(loan.id).bind(repayment.id).fetch_one(&pool).await.expect("final lifecycle state");
        assert_eq!((loan_count, repayment_count, posted_repayments, reversed_repayments), (1, 1, 0, 1));
    }

}


#[cfg(test)]
mod payroll_run_reversal_integrity_tests {
    use super::validate_payroll_run_reversal_subledger;
    use yl_core::errors::AppError;

    #[test]
    fn payroll_run_reversal_accepts_only_fully_unwound_payment_subledgers() {
        assert!(validate_payroll_run_reversal_subledger(0, 0, 0, 0, 0, 0).is_ok());
        assert!(matches!(
            validate_payroll_run_reversal_subledger(0, 250, 1, 0, 0, 0),
            Err(AppError::Conflict(_))
        ));
        assert!(matches!(
            validate_payroll_run_reversal_subledger(0, 0, 0, 1, 0, 0),
            Err(AppError::Conflict(_))
        ));
        assert!(matches!(
            validate_payroll_run_reversal_subledger(0, 0, 0, 0, 1, 0),
            Err(AppError::Conflict(_))
        ));
        assert!(matches!(
            validate_payroll_run_reversal_subledger(0, 0, 0, 0, 0, 1),
            Err(AppError::Conflict(_))
        ));
    }
}
