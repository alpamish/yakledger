//! Payments: cash/bank/wallet movements that settle expense payables, contractor
//! claims, and other targets. Each posted payment produces exactly one journal.
//!
//! A payment may be funded from cash/bank (`cash_account_code`) or from a
//! company wallet (`wallet_id`). Wallet payments credit the wallet's GL
//! account; a `PERSONAL` wallet is a liability, so paying from it increases the
//! amount the company owes the holder until it is reimbursed.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};
use yl_core::{Currency, MoneyMinor};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType, PartyRef};

use crate::app::AppState;
use crate::auth_ext::{require, require_company_wide_project_scope, validate_project_dimensions_in_company, CurrentUser};
use crate::routes::journals::ReverseJournal;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Payment {
    pub id: Uuid,
    pub company_id: Uuid,
    pub payment_no: String,
    pub direction: String,
    pub party_type: Option<String>,
    pub party_id: Option<Uuid>,
    pub payment_date: NaiveDate,
    pub cash_account_id: Uuid,
    pub wallet_id: Option<Uuid>,
    pub total_minor: i64,
    pub unallocated_minor: i64,
    pub currency: String,
    pub method: String,
    pub reference: Option<String>,
    pub status: String,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub idempotency_key: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub posted_at: Option<DateTime<Utc>>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PaymentAllocation {
    pub id: Uuid,
    pub payment_id: Uuid,
    pub target_type: String,
    pub target_id: Uuid,
    pub amount_minor: i64,
}

fn validate_persisted_payment_allocations(
    total_minor: i64,
    unallocated_minor: i64,
    allocations: &[PaymentAllocation],
) -> AppResult<()> {
    if total_minor <= 0 || unallocated_minor < 0 {
        return Err(AppError::Conflict(
            "payment total or unallocated balance is invalid; manual reconciliation required".into(),
        ));
    }
    let allocated = allocations.iter().try_fold(0_i64, |total, allocation| {
        if allocation.amount_minor <= 0
            || !matches!(allocation.target_type.as_str(), "EXPENSE" | "CLAIM" | "INVOICE")
        {
            return None;
        }
        total.checked_add(allocation.amount_minor)
    }).ok_or_else(|| AppError::Conflict(
        "payment allocation rows contain an unsupported target, non-positive amount, or overflow".into(),
    ))?;
    let reconciled = allocated.checked_add(unallocated_minor);
    if reconciled != Some(total_minor) {
        return Err(AppError::Conflict(
            "payment allocations and unallocated balance do not reconcile to the payment total".into(),
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct PaymentWithAllocations {
    #[serde(flatten)]
    pub payment: Payment,
    pub allocations: Vec<PaymentAllocation>,
}

const PAYMENT_COLUMNS: &str = "id, company_id, payment_no, direction, party_type, party_id, \
    payment_date, cash_account_id, wallet_id, total_minor, unallocated_minor, currency, method, \
    reference, status, journal_id, reversal_journal_id, reversed_at, reversal_reason, idempotency_key, created_by, created_at, posted_at, version";

#[derive(Debug, Deserialize, Serialize)]
pub struct AllocationRequest {
    pub target_type: String,
    pub target_id: Uuid,
    pub amount_minor: i64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct CreatePayment {
    pub direction: Option<String>,
    pub party_type: Option<String>,
    pub party_id: Option<Uuid>,
    pub payment_date: Option<NaiveDate>,
    pub cash_account_code: Option<String>,
    /// When set, the payment is funded from this wallet instead of cash/bank.
    pub wallet_id: Option<Uuid>,
    pub total_minor: i64,
    pub unallocated_minor: Option<i64>,
    pub currency: Option<String>,
    pub method: Option<String>,
    pub reference: Option<String>,
    pub idempotency_key: Option<String>,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub description: Option<String>,
    pub allocations: Vec<AllocationRequest>,
}

/// Stable request identity for idempotent payment creation. Allocation order is
/// not semantically meaningful, so normalize target types and sort the tuples
/// before hashing. Optional fields are retained so materially different
/// requests cannot silently reuse a key.
fn payment_request_fingerprint(payload: &CreatePayment) -> String {
    let mut allocations: Vec<(String, Uuid, i64)> = payload
        .allocations
        .iter()
        .map(|a| (a.target_type.trim().to_ascii_uppercase(), a.target_id, a.amount_minor))
        .collect();
    allocations.sort_unstable();

    // Keep the canonical tuple nested: Rust's tuple Debug implementations
    // are limited to a fixed arity, while this fingerprint covers every
    // financially meaningful request field.
    let canonical = format!(
        "{:?}",
        (
            (
                payload.direction.as_deref().unwrap_or("PAY").trim().to_ascii_uppercase(),
                payload.party_type.as_deref().map(|v| v.trim().to_ascii_uppercase()),
                payload.party_id,
                payload.payment_date,
                payload.cash_account_code.as_deref().unwrap_or("1001").trim(),
                payload.wallet_id,
                payload.total_minor,
                payload.unallocated_minor,
            ),
            (
                payload.currency.as_deref().unwrap_or("AFN").trim().to_ascii_uppercase(),
                payload.method.as_deref().unwrap_or("CASH").trim().to_ascii_uppercase(),
                payload.reference.as_deref().map(str::trim),
                payload.project_id,
                payload.cost_center_id,
                payload.description.as_deref(),
                allocations,
            ),
        )
    );
    blake3::hash(canonical.as_bytes()).to_hex().to_string()
}

#[derive(Debug, Deserialize)]
pub struct PaymentQuery {
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub party_type: Option<String>,
    pub party_id: Option<Uuid>,
    pub status: Option<String>,
    pub wallet_id: Option<Uuid>,
    pub limit: Option<i64>,
}

fn parse_party(party_type: Option<&str>, party_id: Option<Uuid>) -> AppResult<Option<PartyRef>> {
    let Some(kind) = party_type.filter(|k| !k.trim().is_empty()) else {
        if party_id.is_some() {
            return Err(AppError::Validation(
                "party_type is required when party_id is set".into(),
            ));
        }
        return Ok(None);
    };
    let id = party_id
        .ok_or_else(|| AppError::Validation("party_id is required when party_type is set".into()))?;
    Ok(Some(match kind.trim().to_ascii_uppercase().as_str() {
        "CONTRACTOR" => PartyRef::Contractor(id),
        "EMPLOYEE" => PartyRef::Employee(id),
        "SUPPLIER" => PartyRef::Supplier(id),
        "CLIENT" => PartyRef::Client(id),
        "OTHER" => PartyRef::Other(id),
        other => return Err(AppError::Validation(format!("unknown party_type {other}"))),
    }))
}

fn validate_expense_outstanding(
    expense_total_minor: i64,
    active_allocations_minor: i64,
    requested_minor: i64,
) -> AppResult<()> {
    if expense_total_minor <= 0 || active_allocations_minor < 0 || requested_minor <= 0 {
        return Err(AppError::Conflict(
            "expense payable balance is invalid; manual reconciliation required".into(),
        ));
    }
    let outstanding = expense_total_minor.checked_sub(active_allocations_minor)
        .ok_or_else(|| AppError::Conflict(
            "expense payment allocations exceed the expense total; manual reconciliation required".into(),
        ))?;
    if requested_minor > outstanding {
        return Err(AppError::Validation(format!(
            "expense payment exceeds outstanding ({outstanding})"
        )));
    }
    Ok(())
}

fn validate_expense_reversal_source(
    status: &str,
    expense_total_minor: i64,
    active_allocations_minor: i64,
    reversing_allocation_minor: i64,
) -> AppResult<()> {
    if status != "POSTED"
        || expense_total_minor <= 0
        || active_allocations_minor <= 0
        || reversing_allocation_minor <= 0
        || active_allocations_minor < reversing_allocation_minor
        || active_allocations_minor > expense_total_minor
    {
        return Err(AppError::Conflict(
            "expense status or active payment allocations do not reconcile with the expense total; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

fn ensure_unique_allocation_targets(allocations: &[AllocationRequest]) -> AppResult<()> {
    let mut seen = std::collections::HashSet::with_capacity(allocations.len());
    for allocation in allocations {
        let target_type = allocation.target_type.trim().to_ascii_uppercase();
        if !seen.insert((target_type.clone(), allocation.target_id)) {
            return Err(AppError::Validation(format!(
                "payment contains more than one allocation for {target_type} {}",
                allocation.target_id
            )));
        }
    }
    Ok(())
}

fn validate_supported_payment_shape(
    direction: &str,
    allocations: &[AllocationRequest],
) -> AppResult<()> {
    if direction != "PAY" {
        return Err(AppError::Validation(format!(
            "payment direction {direction} is not supported by this posting workflow; only PAY is currently supported"
        )));
    }

    if allocations
        .iter()
        .any(|allocation| allocation.target_type.trim().eq_ignore_ascii_case("ADVANCE"))
    {
        return Err(AppError::Validation(
            "direct ADVANCE allocations are not supported; contractor advance recovery is recorded through claim posting"
                .into(),
        ));
    }

    let mut allocation_family: Option<String> = None;
    for allocation in allocations {
        let target_type = allocation.target_type.trim().to_ascii_uppercase();
        if target_type == "PAYROLL" {
            return Err(AppError::Validation(
                "PAYROLL allocations must use the dedicated payroll payment workflow so employee-line balances and reversals remain auditable".into(),
            ));
        }
        if !matches!(target_type.as_str(), "EXPENSE" | "CLAIM" | "INVOICE") {
            return Err(AppError::Validation(format!(
                "unsupported payment allocation target type {target_type}"
            )));
        }
        if let Some(existing) = allocation_family.as_deref() {
            if existing != target_type {
                return Err(AppError::Validation(
                    "a payment cannot mix allocation target types because each type uses a different payable account".into(),
                ));
            }
        } else {
            allocation_family = Some(target_type);
        }
    }

    Ok(())
}

fn payment_debit_role(party_type: Option<&str>) -> AccountRole {
    match party_type.map(|p| p.to_ascii_uppercase()).as_deref() {
        Some("CONTRACTOR") => AccountRole::AccountsPayableContractor,
        Some("SUPPLIER") => AccountRole::AccountsPayableSupplier,
        _ => AccountRole::ExpensePayable,
    }
}

fn persisted_party_fields(
    party_type: Option<&str>,
    party_id: Option<Uuid>,
    inferred_party: Option<(String, Uuid)>,
) -> (Option<String>, Option<Uuid>) {
    if let Some((kind, id)) = inferred_party {
        return (Some(kind), Some(id));
    }
    (
        party_type
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_ascii_uppercase),
        party_id,
    )
}

async fn allocations_for(
    conn: &mut PgConnection,
    payment_id: Uuid,
) -> AppResult<Vec<PaymentAllocation>> {
    let rows = sqlx::query_as::<_, PaymentAllocation>(
        r#"
        SELECT id, payment_id, target_type, target_id, amount_minor
        FROM payments.payment_allocation
        WHERE payment_id = $1
        ORDER BY id
        "#,
    )
    .bind(payment_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

async fn payment_with_allocations(
    conn: &mut PgConnection,
    company_id: Uuid,
    payment_id: Uuid,
) -> AppResult<PaymentWithAllocations> {
    let payment = sqlx::query_as::<_, Payment>(&format!(
        "SELECT {PAYMENT_COLUMNS} FROM payments.payment WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(payment_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payment {payment_id}")))?;
    let allocations = allocations_for(conn, payment_id).await?;
    Ok(PaymentWithAllocations { payment, allocations })
}

/// Wallet GL account balance (debit − credit) as of now.
async fn wallet_balance(conn: &mut PgConnection, account_id: Uuid) -> AppResult<i64> {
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

/// Resolve the payment's funding account. Returns
/// `(account_id, wallet_type_option, wallet_name_option)`.
async fn resolve_funding(
    conn: &mut PgConnection,
    company_id: Uuid,
    wallet_id: Option<Uuid>,
    cash_code: &str,
) -> AppResult<(Uuid, Option<String>, Option<String>)> {
    if let Some(wallet_id) = wallet_id {
        let wallet = sqlx::query_as::<_, (Uuid, String, String, String)>(
            "SELECT account_id, wallet_type, status, name FROM wallets.wallet \
             WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(company_id)
        .bind(wallet_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;
        if wallet.2 != "ACTIVE" {
            return Err(AppError::Conflict(format!("wallet {} is {}", wallet.3, wallet.2)));
        }
        Ok((wallet.0, Some(wallet.1), Some(wallet.3)))
    } else {
        let account = yl_accounting::accounts::by_code(&mut *conn, company_id, cash_code).await?;
        yl_accounting::accounts::validate_account(&account, company_id)?;
        Ok((account.id, None, None))
    }
}

pub async fn create_payment(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreatePayment>,
) -> AppResult<(StatusCode, Json<PaymentWithAllocations>)> {
    require(&user.0, "payments:create")?;
    require_company_wide_project_scope(&user.0)?;

    if payload.total_minor <= 0 {
        return Err(AppError::Validation("total_minor must be positive".to_string()));
    }
    let unallocated = payload.unallocated_minor.unwrap_or(0);
    if unallocated < 0 || unallocated > payload.total_minor {
        return Err(AppError::Validation("invalid unallocated_minor".to_string()));
    }
    let allocation_total = payload
        .allocations
        .iter()
        .try_fold(0i64, |acc, a| acc.checked_add(a.amount_minor))
        .ok_or_else(|| AppError::Validation("allocation total overflow".to_string()))?;
    let allocated_with_unallocated = allocation_total.checked_add(unallocated)
        .ok_or_else(|| AppError::Validation("allocation total overflow".to_string()))?;
    if allocated_with_unallocated != payload.total_minor {
        return Err(AppError::Validation(
            "allocations + unallocated_minor must equal total_minor".to_string(),
        ));
    }
    for allocation in &payload.allocations {
        if allocation.amount_minor <= 0 {
            return Err(AppError::Validation(
                "allocation amounts must be positive".to_string(),
            ));
        }
    }
    ensure_unique_allocation_targets(&payload.allocations)?;

    let direction = payload
        .direction
        .clone()
        .unwrap_or_else(|| "PAY".to_string())
        .to_ascii_uppercase();
    if !matches!(direction.as_str(), "PAY" | "RECEIVE" | "TRANSFER") {
        return Err(AppError::Validation(format!("unknown direction {direction}")));
    }
    validate_supported_payment_shape(&direction, &payload.allocations)?;

    let mut party = parse_party(payload.party_type.as_deref(), payload.party_id)?;
    let mut debit_role = payment_debit_role(payload.party_type.as_deref());
    let currency = payload
        .currency
        .as_deref()
        .and_then(Currency::from_code)
        .unwrap_or(Currency::AFN);
    let payment_date = payload.payment_date.unwrap_or_else(|| Utc::now().date_naive());
    let cash_code = payload.cash_account_code.as_deref().unwrap_or("1001");
    let amount = MoneyMinor(payload.total_minor);

    let mut tx = state.pool.begin().await?;

    // Serialize requests sharing an idempotency key, including requests that
    // race while creating their first payment.
    if let Some(key) = payload.idempotency_key.as_deref() {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("payment:{}:{key}", user.0.company_id))
            .execute(&mut *tx)
            .await?;

        if let Some((existing_id, existing_fingerprint)) =
            sqlx::query_as::<_, (Uuid, Option<String>)>(
                "SELECT id, request_fingerprint FROM payments.payment WHERE company_id = $1 AND idempotency_key = $2 FOR UPDATE",
            )
            .bind(user.0.company_id)
            .bind(key)
            .fetch_optional(&mut *tx)
            .await?
        {
            let fingerprint = payment_request_fingerprint(&payload);
            if existing_fingerprint.as_deref() != Some(fingerprint.as_str()) {
                return Err(AppError::Conflict(
                    "payment idempotency key was already used for a different or unverifiable request".into(),
                ));
            }
            let existing =
                payment_with_allocations(&mut tx, user.0.company_id, existing_id).await?;
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(existing)));
        }
    }

    let (funding_account_id, wallet_type, wallet_name) =
        resolve_funding(&mut tx, user.0.company_id, payload.wallet_id, cash_code).await?;

    if wallet_type.as_deref() == Some("CUSTODIAL") {
        let balance = wallet_balance(&mut tx, funding_account_id).await?;
        if balance < amount.0 {
            return Err(AppError::Conflict(format!(
                "wallet {} has insufficient funds ({} < {})",
                wallet_name.unwrap_or_default(),
                balance,
                amount.0
            )));
        }
    }

    // Lock allocation targets in a deterministic order before validating them.
    // The funding wallet is already locked above, so both creation and
    // reversal acquire locks in the same wallet → sorted source → journal order.
    // This prevents cross-payment deadlocks when payload allocation order
    // differs from reversal order.
    let mut lock_targets: Vec<(String, Uuid)> = payload
        .allocations
        .iter()
        .map(|allocation| {
            (
                allocation.target_type.trim().to_ascii_uppercase(),
                allocation.target_id,
            )
        })
        .collect();
    lock_targets.sort_unstable();
    for (target_type, target_id) in lock_targets {
        let lock_sql = match target_type.as_str() {
            "EXPENSE" => {
                "SELECT id FROM expenses.expense WHERE company_id = $1 AND id = $2 FOR UPDATE"
            }
            "CLAIM" => {
                "SELECT id FROM contractors.claim WHERE company_id = $1 AND id = $2 FOR UPDATE"
            }
            "INVOICE" => {
                "SELECT id FROM procurement.supplier_invoice WHERE company_id = $1 AND id = $2 FOR UPDATE"
            }
            _ => continue,
        };
        // Missing rows are reported by the validation loop below with its
        // type-specific error message.
        let _ = sqlx::query_scalar::<_, Uuid>(lock_sql)
            .bind(user.0.company_id)
            .bind(target_id)
            .fetch_optional(&mut *tx)
            .await?;
    }

    // Validate allocation targets and infer dimensions when not supplied.
    // A single payment has one party dimension; all party-bearing allocations
    // must therefore resolve to the same legal counterparty.
    let mut inferred_party: Option<(String, Uuid)> = None;
    let mut dimensions = (payload.project_id, payload.cost_center_id);
    for allocation in &payload.allocations {
        let target = allocation.target_type.trim().to_ascii_uppercase();
        match target.as_str() {
            "EXPENSE" => {
                let (project_id, cost_center_id, status, expense_total_minor) = sqlx::query_as::<
                    _,
                    (Option<Uuid>, Option<Uuid>, String, i64),
                >(
                    r#"
                    SELECT project_id, cost_center_id, status, amount_minor
                    FROM expenses.expense
                    WHERE company_id = $1 AND id = $2
                    FOR UPDATE
                    "#,
                )
                .bind(user.0.company_id)
                .bind(allocation.target_id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("expense {}", allocation.target_id)))?;
                if status != "POSTED" {
                    return Err(AppError::Conflict(format!(
                        "expense {} is not posted",
                        allocation.target_id
                    )));
                }
                // The expense row lock serializes all payment creators for this
                // expense. Count both draft reservations and posted settlements;
                // reversed payments no longer consume the payable balance.
                let active_allocations_minor: i64 = sqlx::query_scalar(
                    r#"
                    SELECT COALESCE(SUM(pa.amount_minor), 0)::bigint
                    FROM payments.payment_allocation pa
                    JOIN payments.payment p ON p.company_id = $1 AND p.id = pa.payment_id
                    WHERE pa.target_type = 'EXPENSE'
                      AND pa.target_id = $2
                      AND p.status IN ('DRAFT', 'POSTED')
                    "#,
                )
                .bind(user.0.company_id)
                .bind(allocation.target_id)
                .fetch_one(&mut *tx)
                .await?;
                validate_expense_outstanding(
                    expense_total_minor,
                    active_allocations_minor,
                    allocation.amount_minor,
                )?;
                if dimensions.0.is_none() && dimensions.1.is_none() {
                    dimensions = (project_id, cost_center_id);
                }
            }
            "CLAIM" => {
                let (status, contractor_id, project_id, cost_center_id, net_minor, paid_minor) =
                    sqlx::query_as::<_, (String, Uuid, Uuid, Option<Uuid>, i64, i64)>(
                        r#"
                        SELECT status, contractor_id, project_id, cost_center_id,
                               net_minor, paid_minor
                        FROM contractors.claim
                        WHERE company_id = $1 AND id = $2
                        FOR UPDATE
                        "#,
                    )
                    .bind(user.0.company_id)
                    .bind(allocation.target_id)
                    .fetch_optional(&mut *tx)
                    .await?
                    .ok_or_else(|| AppError::NotFound(format!("claim {}", allocation.target_id)))?;
                if status != "POSTED" {
                    return Err(AppError::Conflict(format!(
                        "claim {} is not posted",
                        allocation.target_id
                    )));
                }
                let outstanding = net_minor.checked_sub(paid_minor)
                    .ok_or_else(|| AppError::Conflict("invalid claim outstanding balance".into()))?;
                if allocation.amount_minor > outstanding {
                    return Err(AppError::Validation(format!(
                        "claim {} payment exceeds outstanding ({})",
                        allocation.target_id, outstanding
                    )));
                }
                if dimensions.0.is_none() && dimensions.1.is_none() {
                    dimensions = (Some(project_id), cost_center_id);
                }
                // Claim payments settle contractor payable. A single journal
                // cannot safely represent claims belonging to different contractors.
                if inferred_party.as_ref().is_some_and(|(kind, id)| {
                    kind != "CONTRACTOR" || *id != contractor_id
                }) {
                    return Err(AppError::Validation(
                        "all claim allocations in one payment must belong to the same contractor".into(),
                    ));
                }
                inferred_party = Some(("CONTRACTOR".to_string(), contractor_id));
                debit_role = AccountRole::AccountsPayableContractor;
                if party.is_none() {
                    party = Some(PartyRef::Contractor(contractor_id));
                }
            }
            "PAYROLL" => {
                let status = sqlx::query_scalar::<_, String>(
                    "SELECT status FROM payroll.payroll_run WHERE company_id = $1 AND id = $2 FOR UPDATE",
                )
                .bind(user.0.company_id)
                .bind(allocation.target_id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::NotFound(format!("payroll run {}", allocation.target_id)))?;
                if status != "POSTED" {
                    return Err(AppError::Conflict(format!(
                        "payroll run {} is not posted",
                        allocation.target_id
                    )));
                }
                debit_role = AccountRole::SalaryPayable;
            }
            "INVOICE" => {
                let (status, supplier_id, total_minor, paid_minor) =
                    sqlx::query_as::<_, (String, Uuid, i64, i64)>(
                        r#"
                        SELECT status, supplier_id, total_minor, paid_minor
                        FROM procurement.supplier_invoice
                        WHERE company_id = $1 AND id = $2
                        FOR UPDATE
                        "#,
                    )
                    .bind(user.0.company_id)
                    .bind(allocation.target_id)
                    .fetch_optional(&mut *tx)
                    .await?
                    .ok_or_else(|| {
                        AppError::NotFound(format!("supplier invoice {}", allocation.target_id))
                    })?;
                if status != "POSTED" {
                    return Err(AppError::Conflict(format!(
                        "supplier invoice {} is not posted",
                        allocation.target_id
                    )));
                }
                let outstanding = total_minor.checked_sub(paid_minor)
                    .ok_or_else(|| AppError::Conflict("invalid supplier invoice outstanding balance".into()))?;
                if allocation.amount_minor > outstanding {
                    return Err(AppError::Validation(format!(
                        "supplier invoice {} payment exceeds outstanding ({})",
                        allocation.target_id, outstanding
                    )));
                }
                if inferred_party.as_ref().is_some_and(|(kind, id)| {
                    kind != "SUPPLIER" || *id != supplier_id
                }) {
                    return Err(AppError::Validation(
                        "all invoice allocations in one payment must belong to the same supplier".into(),
                    ));
                }
                inferred_party = Some(("SUPPLIER".to_string(), supplier_id));
                debit_role = AccountRole::AccountsPayableSupplier;
                if party.is_none() {
                    party = Some(PartyRef::Supplier(supplier_id));
                }
            }
            _ => {
                return Err(AppError::Validation(format!(
                    "unsupported payment allocation target type {target}"
                )));
            }
        }
    }
    if let Some((expected_type, expected_id)) = inferred_party.as_ref() {
        let supplied_type = payload.party_type.as_deref()
            .map(|value| value.trim().to_ascii_uppercase());
        if supplied_type.as_deref().is_some_and(|kind| kind != expected_type)
            || payload.party_id.is_some_and(|id| id != *expected_id)
        {
            return Err(AppError::Validation(format!(
                "payment party must match the {expected_type} referenced by its allocations"
            )));
        }
    }
    // Persist the same inferred counterparty used by the journal. Otherwise
    // the ledger line has a party while the payment header appears unassigned.
    let (stored_party_type, stored_party_id) = persisted_party_fields(
        payload.party_type.as_deref(),
        payload.party_id,
        inferred_party,
    );
    if dimensions.0.is_none() && dimensions.1.is_none() {
        dimensions = (
            None,
            Some(
                crate::routes::wallets::default_cost_center(&mut tx, user.0.company_id).await?,
            ),
        );
    }
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, dimensions.0, dimensions.1).await?;

    let payment_no =
        yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "payment", "PAY-", 6)
            .await?;
    let request_fingerprint = payload
        .idempotency_key
        .as_ref()
        .map(|_| payment_request_fingerprint(&payload));

    let payment = sqlx::query_as::<_, Payment>(&format!(
        "INSERT INTO payments.payment \
            (company_id, payment_no, direction, party_type, party_id, payment_date, \
             cash_account_id, wallet_id, total_minor, unallocated_minor, currency, method, \
             reference, status, idempotency_key, request_fingerprint, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'DRAFT', $14, $15, $16) \
         RETURNING {PAYMENT_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&payment_no)
    .bind(&direction)
    .bind(&stored_party_type)
    .bind(stored_party_id)
    .bind(payment_date)
    .bind(funding_account_id)
    .bind(payload.wallet_id)
    .bind(payload.total_minor)
    .bind(unallocated)
    .bind(currency.code())
    .bind(payload.method.as_deref().unwrap_or("CASH"))
    .bind(&payload.reference)
    .bind(&payload.idempotency_key)
    .bind(&request_fingerprint)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    for allocation in &payload.allocations {
        sqlx::query(
            r#"
            INSERT INTO payments.payment_allocation
                (payment_id, target_type, target_id, amount_minor)
            VALUES ($1, $2, $3, $4)
            "#,
        )
        .bind(payment.id)
        .bind(allocation.target_type.trim().to_ascii_uppercase())
        .bind(allocation.target_id)
        .bind(allocation.amount_minor)
        .execute(&mut *tx)
        .await?;
    }

    let description = payload
        .description
        .clone()
        .unwrap_or_else(|| format!("Payment {payment_no}"));

    let lines = vec![
        JournalLineCommand::debit(debit_role, amount)
            .with_dimensions(dimensions.0, dimensions.1)
            .with_party(party.clone())
            .with_description(description.clone()),
        JournalLineCommand::credit_account(funding_account_id, amount)
            .with_dimensions(dimensions.0, dimensions.1)
            .with_party(party)
            .with_description(description.clone()),
    ];

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Payment,
        posting_date: payment_date,
        source_type: "PAYMENT".to_string(),
        source_id: payment.id,
        reversal_of_id: None,
        description: description.clone(),
        currency,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    // Wallet subledger mirror. PERSONAL wallets are liabilities: paying from
    // them increases what the company owes the holder. CUSTODIAL wallets hold
    // company cash: paying from them reduces the balance.
    if let Some(wallet_id) = payload.wallet_id {
        let signed = if wallet_type.as_deref() == Some("PERSONAL") {
            amount.0
        } else {
            -amount.0
        };
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 created_by)
            VALUES ($1, $2, 'PAYMENT', $3, $4, $5, $6, $7, 'PAYMENT', $8, $9)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(signed)
        .bind(journal.entry.id)
        .bind(dimensions.0)
        .bind(dimensions.1)
        .bind(&description)
        .bind(payment.id)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }

    // Advance claim paid amounts.
    for allocation in &payload.allocations {
        if allocation.target_type.eq_ignore_ascii_case("CLAIM") {
            sqlx::query(
                "UPDATE contractors.claim SET paid_minor = paid_minor + $1, \
                 updated_at = now(), version = version + 1 WHERE company_id = $2 AND id = $3",
            )
            .bind(allocation.amount_minor)
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .execute(&mut *tx)
            .await?;
        } else if allocation.target_type.eq_ignore_ascii_case("INVOICE") {
            sqlx::query(
                "UPDATE procurement.supplier_invoice \
                 SET paid_minor = paid_minor + $1, version = version + 1 \
                 WHERE company_id = $2 AND id = $3",
            )
            .bind(allocation.amount_minor)
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .execute(&mut *tx)
            .await?;
        }
    }

    sqlx::query(&format!(
        "UPDATE payments.payment \
         SET status = 'POSTED', journal_id = $3, posted_at = now(), version = version + 1 \
         WHERE company_id = $1 AND id = $2 \
         RETURNING {PAYMENT_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(payment.id)
    .bind(journal.entry.id)
    .execute(&mut *tx)
    .await?;

    let result = payment_with_allocations(&mut tx, user.0.company_id, payment.id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

pub async fn list_payments(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<PaymentQuery>,
) -> AppResult<Json<Vec<Payment>>> {
    require(&user.0, "payments:view")?;
    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);

    let rows = sqlx::query_as::<_, Payment>(&format!(
        "SELECT {PAYMENT_COLUMNS} FROM payments.payment \
         WHERE company_id = $1 \
           AND ($2::date IS NULL OR payment_date >= $2) \
           AND ($3::date IS NULL OR payment_date <= $3) \
           AND ($4::text IS NULL OR party_type = $4) \
           AND ($5::uuid IS NULL OR party_id = $5) \
           AND ($6::text IS NULL OR status = $6) \
           AND ($7::uuid IS NULL OR wallet_id = $7) \
         ORDER BY payment_date DESC, payment_no DESC \
         LIMIT $8"
    ))
    .bind(user.0.company_id)
    .bind(query.from)
    .bind(query.to)
    .bind(query.party_type)
    .bind(query.party_id)
    .bind(query.status)
    .bind(query.wallet_id)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows))
}

pub async fn get_payment(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(payment_id): Path<Uuid>,
) -> AppResult<Json<PaymentWithAllocations>> {
    require(&user.0, "payments:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let payment = payment_with_allocations(&mut conn, user.0.company_id, payment_id).await?;
    Ok(Json(payment))
}

pub async fn reverse_payment(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(payment_id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<PaymentWithAllocations>> {
    require(&user.0, "payments:reverse")?;
    require_company_wide_project_scope(&user.0)?;

    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }

    let mut tx = state.pool.begin().await?;

    let payment = sqlx::query_as::<_, Payment>(&format!(
        "SELECT {PAYMENT_COLUMNS} FROM payments.payment \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(payment_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("payment {payment_id}")))?;

    if payment.status != "POSTED" {
        return Err(AppError::Conflict(format!(
            "payment {} is {} and cannot be reversed",
            payment.payment_no, payment.status
        )));
    }
    if payment.reversal_journal_id.is_some() || payment.reversed_at.is_some() || payment.reversal_reason.is_some() {
        return Err(AppError::Conflict("payment already has reversal identity".into()));
    }

    // Match create_payment's funding-wallet → sorted source → journal lock
    // order. The reversal later writes a wallet transaction whose FK takes a
    // key-share lock on the wallet row; acquiring the wallet lock first avoids
    // a deadlock against a concurrent payment that already holds the wallet
    // and is waiting for one of these source rows.
    if let Some(wallet_id) = payment.wallet_id {
        let locked_wallet = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM wallets.wallet WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .fetch_optional(&mut *tx)
        .await?;
        if locked_wallet.is_none() {
            return Err(AppError::Conflict(format!(
                "payment {} funding wallet is missing; manual reconciliation required",
                payment.payment_no
            )));
        }
    }

    // Lock payable sources before the journal, matching the source→journal
    // ordering used by the corresponding source-document reversal workflows.
    let paid_allocations = sqlx::query_as::<_, PaymentAllocation>(
        r#"
        SELECT pa.id, pa.payment_id, pa.target_type, pa.target_id, pa.amount_minor
          FROM payments.payment_allocation pa
          JOIN payments.payment p ON p.id = pa.payment_id AND p.company_id = $1
         WHERE pa.payment_id = $2
         ORDER BY pa.target_type, pa.target_id
        "#,
    )
    .bind(user.0.company_id)
    .bind(payment.id)
    .fetch_all(&mut *tx)
    .await?;
    if payment.direction != "PAY" {
        return Err(AppError::Conflict(
            "only PAY payments can be reversed through this workflow".into(),
        ));
    }
    validate_persisted_payment_allocations(payment.total_minor, payment.unallocated_minor, &paid_allocations)?;
    for allocation in &paid_allocations {
        let locked_id = match allocation.target_type.as_str() {
            "EXPENSE" => sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM expenses.expense WHERE company_id = $1 AND id = $2 FOR UPDATE",
            ).bind(user.0.company_id).bind(allocation.target_id).fetch_optional(&mut *tx).await?,
            "CLAIM" => sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM contractors.claim WHERE company_id = $1 AND id = $2 FOR UPDATE",
            ).bind(user.0.company_id).bind(allocation.target_id).fetch_optional(&mut *tx).await?,
            "INVOICE" => sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM procurement.supplier_invoice WHERE company_id = $1 AND id = $2 FOR UPDATE",
            ).bind(user.0.company_id).bind(allocation.target_id).fetch_optional(&mut *tx).await?,
            _ => None,
        };
        if locked_id.is_none() {
            return Err(AppError::Conflict(format!(
                "payment allocation target {} is missing; manual reconciliation required",
                allocation.target_id
            )));
        }
    }

    let journal_id = payment
        .journal_id
        .ok_or_else(|| AppError::Conflict("payment has no journal".to_string()))?;
    let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !journal_identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some("PAYMENT")
            && source_id == Some(payment.id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(
            "payment journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }

    if payment.wallet_id.is_some() {
        crate::routes::wallets::verify_wallet_journal_totals(
            &mut tx, user.0.company_id, journal_id, payment.total_minor,
        ).await?;
    } else {
        yl_accounting::posting::verify_source_journal_amount(
            &mut tx, user.0.company_id, journal_id, payment.total_minor,
        ).await?;
    }

    let reversal_journal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;

    // Verify the complete source mirror cardinality across tenants before
    // writing any compensation; a foreign-company row must not be hidden.
    let wallet_source_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE source_type = 'PAYMENT' AND source_id = $1",
    )
    .bind(payment.id)
    .fetch_one(&mut *tx)
    .await?;
    if wallet_source_rows != (if payment.wallet_id.is_some() { 1_i64 } else { 0_i64 }) {
        return Err(AppError::Conflict(
            "payment wallet ledger cardinality does not match its source document; manual reconciliation required".into(),
        ));
    }

    // Mirror the reversal in the wallet subledger.
    if let Some(wallet_id) = payment.wallet_id {
        #[derive(sqlx::FromRow)]
        struct WalletTx {
            id: Uuid,
            amount_minor: i64,
            journal_id: Option<Uuid>,
            project_id: Option<Uuid>,
            cost_center_id: Option<Uuid>,
            description: String,
            source_id: Uuid,
            wallet_type: String,
        }

        let originals = sqlx::query_as::<_, WalletTx>(
            "SELECT wt.id, wt.amount_minor, wt.journal_id, wt.project_id, wt.cost_center_id, wt.description, wt.source_id, w.wallet_type \
             FROM wallets.wallet_transaction wt \
             JOIN wallets.wallet w ON w.company_id = wt.company_id AND w.id = wt.wallet_id \
             WHERE wt.company_id = $1 AND wt.wallet_id = $2 AND wt.transaction_type = 'PAYMENT' \
               AND wt.source_type = 'PAYMENT' AND wt.source_id = $3 \
             FOR UPDATE OF wt",
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(payment.id)
        .fetch_all(&mut *tx)
        .await?;

        if originals.len() != 1
            || originals[0].journal_id != Some(journal_id)
            || !crate::routes::wallets::wallet_signed_amount_matches(
                &originals[0].wallet_type, originals[0].amount_minor, payment.total_minor, true,
            )
        {
            return Err(AppError::Conflict(format!(
                "payment {} wallet ledger does not contain exactly one matching original entry",
                payment.payment_no
            )));
        }
        let original = originals.into_iter().next().ok_or_else(|| {
            AppError::Conflict("payment wallet transaction is missing".into())
        })?;
        let reversal_amount = original.amount_minor.checked_neg()
            .ok_or_else(|| AppError::Validation("payment wallet reversal amount overflow".into()))?;

        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 reversal_of_transaction_id, created_by)
            VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7, 'PAYMENT_REVERSAL', $8, $9, $10)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(reversal_amount)
        .bind(reversal_journal.entry.id)
        .bind(original.project_id)
        .bind(original.cost_center_id)
        .bind(&format!("Reversal of {} — {}", original.description, reason))
        .bind(original.source_id)
        .bind(original.id)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }

    // Update the already-locked payable sources. All mutations remain atomic
    // with the journal, wallet mirror, payment status, and audit event.
    for allocation in paid_allocations {
        if allocation.target_type == "EXPENSE" {
            let (expense_status, expense_total_minor) =
                sqlx::query_as::<_, (String, i64)>(
                    "SELECT status, amount_minor FROM expenses.expense WHERE company_id = $1 AND id = $2 FOR UPDATE",
                )
                .bind(user.0.company_id)
                .bind(allocation.target_id)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::Conflict(format!(
                    "expense {} is missing; manual reconciliation required",
                    allocation.target_id
                )))?;
            let active_allocations_minor = sqlx::query_scalar::<_, i64>(
                "SELECT COALESCE(SUM(pa.amount_minor), 0)::bigint FROM payments.payment_allocation pa JOIN payments.payment p ON p.company_id = $1 AND p.id = pa.payment_id WHERE pa.target_type = 'EXPENSE' AND pa.target_id = $2 AND p.status IN ('DRAFT', 'POSTED')",
            )
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .fetch_one(&mut *tx)
            .await?;
            validate_expense_reversal_source(
                &expense_status,
                expense_total_minor,
                active_allocations_minor,
                allocation.amount_minor,
            )?;
        } else if allocation.target_type == "CLAIM" {
            let (claim_status, contractor_id, current_paid) = sqlx::query_as::<_, (String, Uuid, i64)>(
                "SELECT status, contractor_id, paid_minor FROM contractors.claim WHERE company_id = $1 AND id = $2 FOR UPDATE",
            )
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::Conflict(format!(
                "claim {} is missing; manual reconciliation required",
                allocation.target_id
            )))?;
            if claim_status != "POSTED"
                || payment.party_type.as_deref() != Some("CONTRACTOR")
                || payment.party_id != Some(contractor_id)
            {
                return Err(AppError::Conflict(format!(
                    "claim {} status or contractor does not match the posted payment; manual reconciliation required",
                    allocation.target_id
                )));
            }
            let posted_allocations = sqlx::query_scalar::<_, i64>(
                "SELECT COALESCE(SUM(pa.amount_minor), 0)::bigint FROM payments.payment_allocation pa JOIN payments.payment p ON p.company_id = $1 AND p.id = pa.payment_id WHERE pa.target_type = 'CLAIM' AND pa.target_id = $2 AND p.status = 'POSTED'",
            )
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .fetch_one(&mut *tx)
            .await?;
            if current_paid != posted_allocations {
                return Err(AppError::Conflict(format!(
                    "claim {} paid balance does not reconcile with posted payment allocations; manual reconciliation required",
                    allocation.target_id
                )));
            }
            let updated = sqlx::query_scalar::<_, Uuid>(
                "UPDATE contractors.claim \
                 SET paid_minor = paid_minor - $1, updated_at = now(), version = version + 1 \
                 WHERE company_id = $2 AND id = $3 AND paid_minor >= $1 \
                 RETURNING id",
            )
            .bind(allocation.amount_minor)
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .fetch_optional(&mut *tx)
            .await?;
            if updated.is_none() {
                return Err(AppError::Conflict(format!(
                    "claim {} is missing or its paid balance is below the payment allocation",
                    allocation.target_id
                )));
            }
        } else if allocation.target_type == "INVOICE" {
            let (invoice_status, supplier_id, current_paid) = sqlx::query_as::<_, (String, Uuid, i64)>(
                "SELECT status, supplier_id, paid_minor FROM procurement.supplier_invoice WHERE company_id = $1 AND id = $2 FOR UPDATE",
            )
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::Conflict(format!(
                "supplier invoice {} is missing; manual reconciliation required",
                allocation.target_id
            )))?;
            if invoice_status != "POSTED"
                || payment.party_type.as_deref() != Some("SUPPLIER")
                || payment.party_id != Some(supplier_id)
            {
                return Err(AppError::Conflict(format!(
                    "supplier invoice {} status or supplier does not match the posted payment; manual reconciliation required",
                    allocation.target_id
                )));
            }
            let posted_allocations = sqlx::query_scalar::<_, i64>(
                "SELECT COALESCE(SUM(pa.amount_minor), 0)::bigint FROM payments.payment_allocation pa JOIN payments.payment p ON p.company_id = $1 AND p.id = pa.payment_id WHERE pa.target_type = 'INVOICE' AND pa.target_id = $2 AND p.status = 'POSTED'",
            )
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .fetch_one(&mut *tx)
            .await?;
            if current_paid != posted_allocations {
                return Err(AppError::Conflict(format!(
                    "supplier invoice {} paid balance does not reconcile with posted payment allocations; manual reconciliation required",
                    allocation.target_id
                )));
            }
            let updated = sqlx::query_scalar::<_, Uuid>(
                "UPDATE procurement.supplier_invoice \
                 SET paid_minor = paid_minor - $1, version = version + 1 \
                 WHERE company_id = $2 AND id = $3 AND paid_minor >= $1 \
                 RETURNING id",
            )
            .bind(allocation.amount_minor)
            .bind(user.0.company_id)
            .bind(allocation.target_id)
            .fetch_optional(&mut *tx)
            .await?;
            if updated.is_none() {
                return Err(AppError::Conflict(format!(
                    "supplier invoice {} is missing or its paid balance is below the payment allocation",
                    allocation.target_id
                )));
            }
        }
    }

    let updated = sqlx::query(
        "UPDATE payments.payment \
         SET status = 'REVERSED', reversal_journal_id = $3, reversed_at = now(), \
             reversal_reason = $4, version = version + 1 \
         WHERE company_id = $1 AND id = $2 AND status = 'POSTED' \
           AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL",
    )
    .bind(user.0.company_id)
    .bind(payment_id)
    .bind(reversal_journal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() != 1 {
        return Err(AppError::Conflict("payment changed while reversal was being posted".into()));
    }

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'PAYMENT_REVERSED', 'PAYMENT', $3,
                jsonb_build_object('status', 'POSTED', 'journal_id', $4, 'total_minor', $5),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $6, 'reason', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(payment_id)
    .bind(journal_id)
    .bind(payment.total_minor)
    .bind(reversal_journal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    let result = payment_with_allocations(&mut tx, user.0.company_id, payment_id).await?;
    tx.commit().await?;
    Ok(Json(result))
}


#[cfg(test)]
mod allocation_validation_tests {
    use super::{ensure_unique_allocation_targets, parse_party, payment_request_fingerprint, validate_expense_reversal_source, validate_persisted_payment_allocations, validate_supported_payment_shape, AllocationRequest, CreatePayment, PaymentAllocation};
    use chrono::NaiveDate;
    use uuid::Uuid;

    #[test]
    fn rejects_duplicate_targets_case_insensitively() {
        let target_id = Uuid::now_v7();
        let allocations = vec![
            AllocationRequest {
                target_type: "invoice".to_string(),
                target_id,
                amount_minor: 60,
            },
            AllocationRequest {
                target_type: " INVOICE ".to_string(),
                target_id,
                amount_minor: 60,
            },
        ];

        let error = ensure_unique_allocation_targets(&allocations)
            .expect_err("duplicate invoice allocations must be rejected");
        assert!(error.to_string().contains("more than one allocation"));
    }

    #[test]
    fn persisted_payment_allocations_must_reconcile_before_reversal() {
        let allocations = vec![
            PaymentAllocation {
                id: Uuid::now_v7(),
                payment_id: Uuid::now_v7(),
                target_type: "CLAIM".into(),
                target_id: Uuid::now_v7(),
                amount_minor: 600,
            },
            PaymentAllocation {
                id: Uuid::now_v7(),
                payment_id: Uuid::now_v7(),
                target_type: "CLAIM".into(),
                target_id: Uuid::now_v7(),
                amount_minor: 300,
            },
        ];
        assert!(validate_persisted_payment_allocations(1_000, 100, &allocations).is_ok());
        assert!(validate_persisted_payment_allocations(1_000, 0, &allocations).is_err());
        assert!(validate_persisted_payment_allocations(1_000, -100, &allocations).is_err());

        let mut corrupt = allocations.clone();
        corrupt[0].amount_minor = -600;
        assert!(validate_persisted_payment_allocations(1_000, 1_300, &corrupt).is_err());

        let mut unsupported = allocations;
        unsupported[0].target_type = "UNKNOWN".into();
        assert!(validate_persisted_payment_allocations(1_000, 100, &unsupported).is_err());
    }

    #[test]
    fn rejects_receive_and_transfer_until_their_posting_rules_exist() {
        assert!(validate_supported_payment_shape("RECEIVE", &[])
            .expect_err("RECEIVE must not use PAY accounting")
            .to_string()
            .contains("only PAY is currently supported"));
        assert!(validate_supported_payment_shape("TRANSFER", &[])
            .expect_err("TRANSFER must not use PAY accounting")
            .to_string()
            .contains("only PAY is currently supported"));
    }

    #[test]
    fn rejects_direct_advance_allocations() {
        let allocations = vec![AllocationRequest {
            target_type: "ADVANCE".to_string(),
            target_id: Uuid::now_v7(),
            amount_minor: 100,
        }];
        let error = validate_supported_payment_shape("PAY", &allocations)
            .expect_err("advance recovery must use claim posting");
        assert!(error.to_string().contains("contractor advance recovery"));
    }

    #[test]
    fn rejects_mixed_allocation_families() {
        let allocations = vec![
            AllocationRequest { target_type: "CLAIM".into(), target_id: Uuid::now_v7(), amount_minor: 50 },
            AllocationRequest { target_type: "INVOICE".into(), target_id: Uuid::now_v7(), amount_minor: 50 },
        ];
        let error = validate_supported_payment_shape("PAY", &allocations)
            .expect_err("one payment cannot post different payable account families");
        assert!(error.to_string().contains("cannot mix allocation target types"));
    }

    #[test]
    fn expense_reversal_requires_posted_source_and_reconciled_active_allocations() {
        assert!(validate_expense_reversal_source("POSTED", 500, 300, 100).is_ok());
        assert!(validate_expense_reversal_source("DRAFT", 500, 300, 100).is_err());
        assert!(validate_expense_reversal_source("POSTED", 500, 50, 100).is_err());
        assert!(validate_expense_reversal_source("POSTED", 500, 501, 100).is_err());
        assert!(validate_expense_reversal_source("POSTED", 0, 100, 100).is_err());
        assert!(validate_expense_reversal_source("POSTED", 500, 100, 0).is_err());
    }

    #[test]
    fn expense_outstanding_rejects_overpayment_and_accepts_exact_balance() {
        assert!(super::validate_expense_outstanding(500, 300, 200).is_ok());
        let error = super::validate_expense_outstanding(500, 300, 201)
            .expect_err("allocation above the remaining expense payable must fail");
        assert!(error.to_string().contains("exceeds outstanding (200)"));
    }

    #[test]
    fn expense_outstanding_fails_closed_on_inconsistent_or_overflowed_balances() {
        assert!(super::validate_expense_outstanding(500, 501, 1).is_err());
        assert!(super::validate_expense_outstanding(500, -1, 1).is_err());
        assert!(super::validate_expense_outstanding(500, 0, 0).is_err());
    }

    #[test]
    fn persists_inferred_supplier_and_contractor_parties() {
        let supplier_id = Uuid::now_v7();
        assert_eq!(
            super::persisted_party_fields(None, None, Some(("SUPPLIER".into(), supplier_id))),
            (Some("SUPPLIER".into()), Some(supplier_id)),
        );
        let contractor_id = Uuid::now_v7();
        assert_eq!(
            super::persisted_party_fields(None, None, Some(("CONTRACTOR".into(), contractor_id))),
            (Some("CONTRACTOR".into()), Some(contractor_id)),
        );
    }

    #[test]
    fn normalizes_explicit_party_fields() {
        let party_id = Uuid::now_v7();
        assert_eq!(
            super::persisted_party_fields(Some(" supplier "), Some(party_id), None),
            (Some("SUPPLIER".into()), Some(party_id)),
        );
    }

    #[test]
    fn rejects_party_id_without_party_type() {
        let error = parse_party(None, Some(Uuid::now_v7()))
            .expect_err("party_id without party_type must not be silently discarded");
        assert!(error.to_string().contains("party_type is required"));
    }

    #[test]
    fn rejects_payroll_allocations_outside_dedicated_payroll_workflow() {
        let allocations = vec![AllocationRequest {
            target_type: "PAYROLL".into(), target_id: Uuid::now_v7(), amount_minor: 100,
        }];
        let error = validate_supported_payment_shape("PAY", &allocations)
            .expect_err("payroll payments require line-level allocations and reversal state");
        assert!(error.to_string().contains("dedicated payroll payment workflow"));
    }

    #[test]
    fn rejects_unknown_allocation_family() {
        let allocations = vec![AllocationRequest {
            target_type: "UNKNOWN".into(), target_id: Uuid::now_v7(), amount_minor: 100,
        }];
        let error = validate_supported_payment_shape("PAY", &allocations)
            .expect_err("unknown allocation target must fail closed");
        assert!(error.to_string().contains("unsupported payment allocation target type"));
    }

    #[test]
    fn permits_distinct_targets_within_one_allocation_family() {
        let first = Uuid::now_v7();
        let second = Uuid::now_v7();
        let allocations = vec![
            AllocationRequest {
                target_type: "INVOICE".to_string(),
                target_id: first,
                amount_minor: 60,
            },
            AllocationRequest {
                target_type: "INVOICE".to_string(),
                target_id: second,
                amount_minor: 40,
            },
        ];

        ensure_unique_allocation_targets(&allocations)
            .expect("distinct invoice targets must remain valid");
        validate_supported_payment_shape("PAY", &allocations)
            .expect("same-family invoice allocations must remain valid");
    }
    #[test]
    fn payment_request_fingerprint_normalizes_allocation_order_and_target_case() {
        let first_id = Uuid::now_v7();
        let second_id = Uuid::now_v7();
        let base = CreatePayment {
            direction: Some(" pay ".into()),
            party_type: Some(" supplier ".into()),
            party_id: Some(Uuid::now_v7()),
            payment_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            cash_account_code: Some("1001".into()),
            wallet_id: None,
            total_minor: 1_000,
            unallocated_minor: Some(0),
            currency: Some("afn".into()),
            method: Some("cash".into()),
            reference: Some("REF-1".into()),
            idempotency_key: Some("idem-1".into()),
            project_id: None,
            cost_center_id: Some(Uuid::now_v7()),
            description: Some("Supplier settlement".into()),
            allocations: vec![
                AllocationRequest { target_type: "invoice".into(), target_id: first_id, amount_minor: 600 },
                AllocationRequest { target_type: "INVOICE".into(), target_id: second_id, amount_minor: 400 },
            ],
        };
        let mut reordered = CreatePayment {
            direction: Some("PAY".into()),
            party_type: Some("SUPPLIER".into()),
            party_id: base.party_id,
            payment_date: base.payment_date,
            cash_account_code: base.cash_account_code.clone(),
            wallet_id: base.wallet_id,
            total_minor: base.total_minor,
            unallocated_minor: base.unallocated_minor,
            currency: Some("AFN".into()),
            method: Some("CASH".into()),
            reference: base.reference.clone(),
            idempotency_key: base.idempotency_key.clone(),
            project_id: base.project_id,
            cost_center_id: base.cost_center_id,
            description: base.description.clone(),
            allocations: vec![
                AllocationRequest { target_type: "INVOICE".into(), target_id: second_id, amount_minor: 400 },
                AllocationRequest { target_type: "invoice".into(), target_id: first_id, amount_minor: 600 },
            ],
        };
        assert_eq!(payment_request_fingerprint(&base), payment_request_fingerprint(&reordered));
        reordered.allocations[0].amount_minor += 1;
        assert_ne!(payment_request_fingerprint(&base), payment_request_fingerprint(&reordered));
    }

}
