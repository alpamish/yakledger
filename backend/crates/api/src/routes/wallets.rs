//! Wallets owned by partners/employees who pay company obligations on the
//! company's behalf.
//!
//! Funding model:
//! - `CUSTODIAL`: company-funded cash wallet (asset). Funding increases the
//!   wallet; payments spend wallet funds. No reimbursement is owed.
//! - `PERSONAL`: employee/partner paid personally and the company owes them.
//!   A payment from a personal wallet increases the company's liability;
//!   reimbursement settles it against cash/bank.
//!
//! Every wallet has its own GL account; its balance is derived from the ledger
//! (and mirrored in `wallet_transaction` for audit/traceability).

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use yl_core::errors::{AppError, AppResult};
use yl_core::{Currency, MoneyMinor};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType};

use crate::app::AppState;
use crate::auth_ext::{require, require_company_wide_project_scope, CurrentUser};
use crate::routes::journals::ReverseJournal;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Wallet {
    pub id: Uuid,
    pub company_id: Uuid,
    pub code: String,
    pub name: String,
    pub wallet_type: String,
    pub holder_type: String,
    pub holder_id: Option<Uuid>,
    pub holder_user_id: Option<Uuid>,
    pub holder_name: String,
    pub account_id: Uuid,
    pub account_code: String,
    pub account_name: String,
    pub currency: String,
    pub status: String,
    pub notes: Option<String>,
    pub balance_minor: i64,
}

/// Validate the signed wallet-ledger amount against the wallet's normal
/// direction for a source operation. The source's absolute amount alone is
/// insufficient: a sign-flipped row can otherwise pass reversal reconciliation.
pub(crate) fn wallet_signed_amount_matches(
    wallet_type: &str,
    actual_minor: i64,
    amount_minor: i64,
    personal_positive: bool,
) -> bool {
    let expected_positive = match wallet_type {
        "PERSONAL" => personal_positive,
        "CUSTODIAL" => !personal_positive,
        _ => return false,
    };
    let expected = if expected_positive {
        amount_minor
    } else {
        let Some(negative) = amount_minor.checked_neg() else {
            return false;
        };
        negative
    };
    actual_minor == expected
}

/// Verify that the posted source journal header agrees with the wallet
/// subledger amount before reversing it. The reversal engine mirrors journal
/// header totals, so a balanced-but-wrong header could otherwise create a
/// reversal whose GL amount differs from the wallet compensation row.
pub(crate) async fn verify_wallet_journal_totals(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    journal_id: Uuid,
    amount_minor: i64,
) -> AppResult<()> {
    let expected = amount_minor.checked_abs().ok_or_else(|| {
        AppError::Conflict("wallet source amount is outside the supported reversal range".into())
    })?;
    let journal = sqlx::query_as::<_, (String, i64, i64, i64, i64)>(
        r#"
        SELECT je.status, je.total_debit_minor, je.total_credit_minor,
               COALESCE((SELECT SUM(jl.debit_minor)::bigint
                           FROM accounting.journal_line jl
                          WHERE jl.company_id = je.company_id AND jl.journal_id = je.id), 0),
               COALESCE((SELECT SUM(jl.credit_minor)::bigint
                           FROM accounting.journal_line jl
                          WHERE jl.company_id = je.company_id AND jl.journal_id = je.id), 0)
          FROM accounting.journal_entry je
         WHERE je.company_id = $1 AND je.id = $2
         FOR UPDATE
        "#
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_optional(&mut *conn)
    .await?;
    if !journal.is_some_and(|(status, debit, credit, line_debit, line_credit)| {
        status == "POSTED"
            && debit == expected
            && credit == expected
            && line_debit == debit
            && line_credit == credit
    }) {
        return Err(AppError::Conflict(
            "wallet source journal totals do not reconcile to the wallet transaction amount; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod wallet_signed_amount_tests {
    use super::wallet_signed_amount_matches;

    #[test]
    fn validates_direction_for_personal_and_custodial_wallets() {
        // Disbursements: PERSONAL increases the liability; CUSTODIAL cash falls.
        assert!(wallet_signed_amount_matches("PERSONAL", 125, 125, true));
        assert!(wallet_signed_amount_matches("CUSTODIAL", -125, 125, true));
        assert!(!wallet_signed_amount_matches("PERSONAL", -125, 125, true));
        assert!(!wallet_signed_amount_matches("CUSTODIAL", 125, 125, true));

        // Repayments reverse the direction.
        assert!(wallet_signed_amount_matches("PERSONAL", -75, 75, false));
        assert!(wallet_signed_amount_matches("CUSTODIAL", 75, 75, false));
        assert!(!wallet_signed_amount_matches("PERSONAL", 75, 75, false));
        assert!(!wallet_signed_amount_matches("CUSTODIAL", -75, 75, false));
    }

    #[test]
    fn rejects_unknown_wallet_types_and_unrepresentable_negative_amounts() {
        assert!(!wallet_signed_amount_matches("UNKNOWN", 10, 10, true));
        assert!(!wallet_signed_amount_matches("CUSTODIAL", 0, i64::MIN, true));
    }
}

/// Deterministic identity for a wallet mutation. Optional dates and dimensions
/// remain optional in the fingerprint, so retries without an explicit date do
/// not change identity when the calendar day changes.
fn wallet_request_fingerprint(
    operation: &str,
    wallet_id: Uuid,
    amount_minor: i64,
    date: Option<NaiveDate>,
    cash_account_code: Option<&str>,
    description: Option<&str>,
    cost_center_id: Option<Uuid>,
) -> String {
    let canonical = format!(
        "{:?}",
        (
            operation.trim().to_ascii_uppercase(),
            wallet_id,
            amount_minor,
            date,
            cash_account_code
                .map(|value| value.trim().to_ascii_uppercase())
                .unwrap_or_else(|| "1001".to_string()),
            description.map(str::trim),
            cost_center_id,
        )
    );
    blake3::hash(canonical.as_bytes()).to_hex().to_string()
}

/// Serialize a wallet operation's idempotency key and reject any replay whose
/// stored operation identity does not exactly match the new request.
async fn lock_and_check_wallet_idempotency(
    tx: &mut Transaction<'_, Postgres>,
    company_id: Uuid,
    key: &str,
    wallet_id: Uuid,
    transaction_type: &str,
    source_type: &str,
    amount_minor: i64,
    fingerprint: &str,
) -> AppResult<bool> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("wallet-operation:{company_id}:{key}"))
        .execute(&mut **tx)
        .await?;

    let existing = sqlx::query_as::<_, (Uuid, String, i64, Option<String>, Option<Uuid>, String, Uuid)>(
        "SELECT wallet_id, transaction_type, amount_minor, request_fingerprint, journal_id, source_type, source_id
         FROM wallets.wallet_transaction
         WHERE company_id = $1 AND idempotency_key = $2",
    )
    .bind(company_id)
    .bind(key)
    .fetch_optional(&mut **tx)
    .await?;

    let Some((existing_wallet, existing_type, existing_amount, existing_fingerprint, journal_id, existing_source_type, existing_source_id)) = existing
    else {
        return Ok(false);
    };

    if existing_wallet != wallet_id
        || existing_type != transaction_type
        || existing_amount != amount_minor
        || existing_fingerprint.as_deref() != Some(fingerprint)
        || existing_source_type != source_type
        || existing_source_id != wallet_id
    {
        return Err(AppError::Conflict(
            "wallet idempotency key was already used for a different or unverifiable request"
                .into(),
        ));
    }

    let journal_is_valid = if let Some(journal_id) = journal_id {
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM accounting.journal_entry
             WHERE company_id = $1 AND id = $2 AND source_type = $3
               AND source_id = $4 AND status = 'POSTED')"
        )
        .bind(company_id)
        .bind(journal_id)
        .bind(source_type)
        .bind(wallet_id)
        .fetch_one(&mut **tx)
        .await?
    } else {
        false
    };
    if !journal_is_valid {
        return Err(AppError::Conflict(
            "wallet operation journal is missing or inconsistent; manual reconciliation required".into(),
        ));
    }

    Ok(true)
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct WalletTransaction {
    pub id: Uuid,
    pub wallet_id: Uuid,
    pub transaction_type: String,
    pub amount_minor: i64,
    pub journal_id: Option<Uuid>,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub description: String,
    pub source_type: String,
    pub source_id: Uuid,
    pub reversal_of_transaction_id: Option<Uuid>,
    pub occurred_at: chrono::DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateWallet {
    pub name: String,
    pub wallet_type: String,      // CUSTODIAL | PERSONAL
    pub holder_type: String,      // PARTNER | EMPLOYEE | OTHER
    pub holder_id: Option<Uuid>,
    pub holder_user_id: Option<Uuid>,
    pub holder_name: String,
    pub currency: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FundWallet {
    /// Optional for compatibility; the route path is authoritative.
    pub wallet_id: Option<Uuid>,
    pub date: Option<NaiveDate>,
    pub cash_account_code: Option<String>,
    pub amount_minor: i64,
    pub description: Option<String>,
    pub cost_center_id: Option<Uuid>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ReimburseWallet {
    /// Optional for compatibility; the route path is authoritative.
    pub wallet_id: Option<Uuid>,
    pub date: Option<NaiveDate>,
    pub cash_account_code: Option<String>,
    pub amount_minor: i64,
    pub description: Option<String>,
    pub cost_center_id: Option<Uuid>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateWallet {
    pub name: Option<String>,
    pub notes: Option<String>,
    pub status: Option<String>, // ACTIVE | INACTIVE
}

#[derive(Debug, Deserialize)]
pub struct AdjustWallet {
    // wallet_id is supplied in the URL path; accepted (and ignored) in the body
    // for callers that echo it.
    #[serde(default)]
    pub wallet_id: Option<Uuid>,
    pub date: Option<NaiveDate>,
    pub amount_minor: i64, // positive increases wallet balance; negative decreases
    pub description: Option<String>,
    pub cost_center_id: Option<Uuid>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TransferWallet {
    pub from_wallet_id: Uuid,
    pub to_wallet_id: Uuid,
    pub date: Option<NaiveDate>,
    pub amount_minor: i64, // positive amount moved from -> to
    pub description: Option<String>,
    pub cost_center_id: Option<Uuid>,
    pub idempotency_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct WalletQuery {
    pub status: Option<String>,
    pub wallet_type: Option<String>,
    pub holder_type: Option<String>,
    pub holder_id: Option<Uuid>,
    pub limit: Option<i64>,
}

const WALLET_COLUMNS: &str = "w.id, w.company_id, w.code, w.name, w.wallet_type, \
    w.holder_type, w.holder_id, w.holder_user_id, w.holder_name, w.account_id, \
    a.code AS account_code, a.name AS account_name, w.currency, w.status, \
    w.notes, w.created_at, 0::bigint AS balance_minor";

async fn wallet_balance(
    conn: &mut sqlx::PgConnection,
    account_id: Uuid,
) -> AppResult<i64> {
    let row = sqlx::query_scalar::<_, Option<i64>>(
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
    Ok(row.unwrap_or(0))
}

/// Default company-wide cost center, used when a wallet operation has no
/// project/cost center of its own.
pub async fn default_cost_center(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
) -> AppResult<Uuid> {
    sqlx::query_scalar(
        "SELECT id FROM projects.cost_center WHERE company_id = $1 AND code = 'CC-000'",
    )
    .bind(company_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(AppError::MissingDimension)
}

async fn fetch_wallet(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    wallet_id: Uuid,
) -> AppResult<Wallet> {
    let wallet = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w \
         JOIN accounting.account a ON a.id = w.account_id \
         WHERE w.company_id = $1 AND w.id = $2"
    ))
    .bind(company_id)
    .bind(wallet_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;
    let balance = wallet_balance(&mut *conn, wallet.account_id).await?;
    Ok(Wallet { balance_minor: balance, ..wallet })
}

pub async fn create_wallet(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateWallet>,
) -> AppResult<(StatusCode, Json<Wallet>)> {
    require(&user.0, "wallets:create")?;
    require_company_wide_project_scope(&user.0)?;

    let wallet_type = payload.wallet_type.trim().to_ascii_uppercase();
    if !matches!(wallet_type.as_str(), "CUSTODIAL" | "PERSONAL") {
        return Err(AppError::Validation(
            "wallet_type must be CUSTODIAL or PERSONAL".into(),
        ));
    }
    let holder_type = payload.holder_type.trim().to_ascii_uppercase();
    if !matches!(holder_type.as_str(), "PARTNER" | "EMPLOYEE" | "OTHER") {
        return Err(AppError::Validation(
            "holder_type must be PARTNER, EMPLOYEE or OTHER".into(),
        ));
    }
    let currency = payload
        .currency
        .as_deref()
        .and_then(Currency::from_code)
        .unwrap_or(Currency::AFN);
    let root_type = if wallet_type == "CUSTODIAL" { "ASSET" } else { "LIABILITY" };
    let account_type = if wallet_type == "CUSTODIAL" { "CASH" } else { "PAYABLE" };

    let parent_group_code = if wallet_type == "CUSTODIAL" { "1140" } else { "2050" };
    let parent_group_name = if wallet_type == "CUSTODIAL" {
        "Partner and employee wallets"
    } else {
        "Wallet payables — partners and employees"
    };

    let mut tx = state.pool.begin().await?;

    let group_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM accounting.account WHERE company_id = $1 AND code = $2",
    )
    .bind(user.0.company_id)
    .bind(parent_group_code)
    .fetch_optional(&mut *tx)
    .await?;

    let group_id = match group_id {
        Some(id) => id,
        None => yl_accounting::accounts::create(
            &mut *tx,
            user.0.company_id,
            yl_accounting::accounts::NewAccount {
                code: parent_group_code,
                name: parent_group_name,
                root_type,
                account_type: "GENERAL",
                parent_id: None,
                is_group: true,
                currency: None,
            },
        )
        .await?
        .id,
    };

    let seq = yl_accounting::posting::next_sequence(
        &mut *tx,
        user.0.company_id,
        &format!("wallet_{root_type}"),
        "",
        4,
    )
    .await?;
    let account_code = format!("{parent_group_code}-{seq}");

    let wallet_account = yl_accounting::accounts::create(
        &mut *tx,
        user.0.company_id,
        yl_accounting::accounts::NewAccount {
            code: &account_code,
            name: &format!("Wallet — {}", payload.name),
            root_type,
            account_type,
            parent_id: Some(group_id),
            is_group: false,
            currency: Some(currency.code()),
        },
    )
    .await?;

    let wallet_no =
        yl_accounting::posting::next_sequence(&mut *tx, user.0.company_id, "wallet", "WLT-", 6)
            .await?;

    let wallet_id = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO wallets.wallet \
            (company_id, code, name, wallet_type, holder_type, holder_id, \
             holder_user_id, holder_name, account_id, currency, status, notes, \
             created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ACTIVE', $11, $12) \
         RETURNING id",
    )
    .bind(user.0.company_id)
    .bind(&wallet_no)
    .bind(&payload.name)
    .bind(&wallet_type)
    .bind(&holder_type)
    .bind(payload.holder_id)
    .bind(payload.holder_user_id)
    .bind(&payload.holder_name)
    .bind(wallet_account.id)
    .bind(currency.code())
    .bind(&payload.notes)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(wallet)))
}

pub async fn list_wallets(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<WalletQuery>,
) -> AppResult<Json<Vec<Wallet>>> {
    require(&user.0, "wallets:view")?;
    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);

    let mut conn = state.pool.acquire().await?;
    let rows = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w \
         JOIN accounting.account a ON a.id = w.account_id \
         WHERE w.company_id = $1 \
           AND ($2::text IS NULL OR w.status = $2) \
           AND ($3::text IS NULL OR w.wallet_type = $3) \
           AND ($4::text IS NULL OR w.holder_type = $4) \
           AND ($5::uuid IS NULL OR w.holder_id = $5) \
         ORDER BY w.created_at DESC, w.code DESC \
         LIMIT $6"
    ))
    .bind(user.0.company_id)
    .bind(query.status)
    .bind(query.wallet_type)
    .bind(query.holder_type)
    .bind(query.holder_id)
    .bind(limit)
    .fetch_all(&mut *conn)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let balance = wallet_balance(&mut *conn, row.account_id).await?;
        out.push(Wallet { balance_minor: balance, ..row });
    }
    Ok(Json(out))
}

pub async fn get_wallet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(wallet_id): Path<Uuid>,
) -> AppResult<Json<Wallet>> {
    require(&user.0, "wallets:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let wallet = fetch_wallet(&mut conn, user.0.company_id, wallet_id).await?;
    Ok(Json(wallet))
}

pub async fn list_wallet_transactions(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(wallet_id): Path<Uuid>,
) -> AppResult<Json<Vec<WalletTransaction>>> {
    require(&user.0, "wallets:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    fetch_wallet(&mut conn, user.0.company_id, wallet_id).await?;
    let rows = sqlx::query_as::<_, WalletTransaction>(
        r#"
        SELECT id, wallet_id, transaction_type, amount_minor, journal_id,
               project_id, cost_center_id, description, source_type, source_id,
               reversal_of_transaction_id, occurred_at
        FROM wallets.wallet_transaction
        WHERE wallet_id = $1
        ORDER BY occurred_at DESC, id DESC
        "#,
    )
    .bind(wallet_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Json(rows))
}

fn resolve_wallet_path_id(path_wallet_id: Uuid, body_wallet_id: Option<Uuid>) -> AppResult<Uuid> {
    if body_wallet_id.is_some_and(|body_id| body_id != path_wallet_id) {
        return Err(AppError::Validation(
            "wallet_id in request body must match the wallet ID in the route".into(),
        ));
    }
    Ok(path_wallet_id)
}

pub async fn fund_wallet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(path_wallet_id): Path<Uuid>,
    Json(payload): Json<FundWallet>,
) -> AppResult<(StatusCode, Json<Wallet>)> {
    require(&user.0, "wallets:fund")?;
    require_company_wide_project_scope(&user.0)?;

    let wallet_id = resolve_wallet_path_id(path_wallet_id, payload.wallet_id)?;

    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".into()));
    }
    let date = payload.date.unwrap_or_else(|| Utc::now().date_naive());
    let currency = Currency::AFN;
    let amount = MoneyMinor(payload.amount_minor);

    let mut tx = state.pool.begin().await?;

    let request_fingerprint = wallet_request_fingerprint(
        "FUNDING",
        wallet_id,
        amount.0,
        payload.date,
        payload.cash_account_code.as_deref(),
        payload.description.as_deref(),
        payload.cost_center_id,
    );

    let wallet = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w \
         JOIN accounting.account a ON a.id = w.account_id \
         WHERE w.company_id = $1 AND w.id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(wallet_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("wallet {}", wallet_id)))?;

    if let Some(key) = payload.idempotency_key.as_deref() {
        if lock_and_check_wallet_idempotency(
            &mut tx,
            user.0.company_id,
            key,
            wallet_id,
            "FUNDING",
            "WALLET_FUNDING",
            amount.0,
            &request_fingerprint,
        )
        .await?
        {
            let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(wallet)));
        }
    }

    if wallet.wallet_type != "CUSTODIAL" {
        return Err(AppError::Validation(
            "funding is only allowed for CUSTODIAL wallets".into(),
        ));
    }
    if wallet.status != "ACTIVE" {
        return Err(AppError::Conflict("wallet is not active".into()));
    }

    let cost_center = Some(match payload.cost_center_id {
        Some(id) => id,
        None => default_cost_center(&mut tx, user.0.company_id).await?,
    });
    let cash_code = payload.cash_account_code.as_deref().unwrap_or("1001");
    let cash_account = yl_accounting::accounts::by_code(&mut *tx, user.0.company_id, cash_code).await?;
    yl_accounting::accounts::validate_account(&cash_account, user.0.company_id)?;

    let tx_no =
        yl_accounting::posting::next_sequence(&mut *tx, user.0.company_id, "wallet_tx", "WT-", 6)
            .await?;

    // Dr wallet account (asset increases) / Cr cash/bank.
    let desc = payload
        .description
        .clone()
        .unwrap_or_else(|| format!("Wallet funding {tx_no} — {}", wallet.name));
    let lines = vec![
        JournalLineCommand::debit_account(wallet.account_id, amount)
            .with_dimensions(None, cost_center)
            .with_description(desc.clone()),
        JournalLineCommand::credit_account(cash_account.id, amount)
            .with_dimensions(None, cost_center)
            .with_description(desc.clone()),
    ];

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Transfer,
        posting_date: date,
        source_type: "WALLET_FUNDING".to_string(),
        source_id: wallet.id,
        reversal_of_id: None,
        description: format!("Wallet funding {tx_no} — {}", wallet.name),
        currency,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id,
             idempotency_key, request_fingerprint, created_by)
        VALUES ($1, $2, 'FUNDING', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        "#,
    )
    .bind(user.0.company_id)
    .bind(wallet.id)
    .bind(amount.0)
    .bind(journal.entry.id)
    .bind(None::<Uuid>)
    .bind(cost_center)
    .bind(&desc)
    .bind("WALLET_FUNDING")
    .bind(wallet.id)
    .bind(&payload.idempotency_key)
    .bind(&request_fingerprint)
    .bind(user.0.user_id)
    .execute(&mut *tx)
    .await?;

    let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(wallet)))
}

pub async fn reimburse_wallet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(path_wallet_id): Path<Uuid>,
    Json(payload): Json<ReimburseWallet>,
) -> AppResult<(StatusCode, Json<Wallet>)> {
    require(&user.0, "wallets:reimburse")?;
    require_company_wide_project_scope(&user.0)?;

    let wallet_id = resolve_wallet_path_id(path_wallet_id, payload.wallet_id)?;

    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".into()));
    }
    let date = payload.date.unwrap_or_else(|| Utc::now().date_naive());
    let currency = Currency::AFN;
    let amount = MoneyMinor(payload.amount_minor);

    let mut tx = state.pool.begin().await?;

    let request_fingerprint = wallet_request_fingerprint(
        "REIMBURSEMENT",
        wallet_id,
        -amount.0,
        payload.date,
        payload.cash_account_code.as_deref(),
        payload.description.as_deref(),
        payload.cost_center_id,
    );

    let wallet = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w \
         JOIN accounting.account a ON a.id = w.account_id \
         WHERE w.company_id = $1 AND w.id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(wallet_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("wallet {}", wallet_id)))?;

    if let Some(key) = payload.idempotency_key.as_deref() {
        if lock_and_check_wallet_idempotency(
            &mut tx,
            user.0.company_id,
            key,
            wallet_id,
            "REIMBURSEMENT",
            "WALLET_REIMBURSEMENT",
            -amount.0,
            &request_fingerprint,
        )
        .await?
        {
            let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(wallet)));
        }
    }

    if wallet.wallet_type != "PERSONAL" {
        return Err(AppError::Validation(
            "reimbursement is only allowed for PERSONAL wallets".into(),
        ));
    }
    if wallet.status != "ACTIVE" {
        return Err(AppError::Conflict("wallet is not active".into()));
    }

    // A personal wallet is a liability: only reimburse the outstanding amount.
    let outstanding = wallet_balance(&mut tx, wallet.account_id).await?;
    if amount.0 > outstanding {
        return Err(AppError::Conflict(format!(
            "reimbursement {} exceeds outstanding wallet balance {}",
            amount.0, outstanding
        )));
    }

    let cost_center = Some(match payload.cost_center_id {
        Some(id) => id,
        None => default_cost_center(&mut tx, user.0.company_id).await?,
    });
    let cash_code = payload.cash_account_code.as_deref().unwrap_or("1001");
    let cash_account = yl_accounting::accounts::by_code(&mut *tx, user.0.company_id, cash_code).await?;
    yl_accounting::accounts::validate_account(&cash_account, user.0.company_id)?;

    let tx_no =
        yl_accounting::posting::next_sequence(&mut *tx, user.0.company_id, "wallet_tx", "WT-", 6)
            .await?;

    // Dr wallet account (liability decreases) / Cr cash/bank.
    let desc = payload
        .description
        .clone()
        .unwrap_or_else(|| format!("Wallet reimbursement {tx_no} — {}", wallet.name));
    let lines = vec![
        JournalLineCommand::debit_account(wallet.account_id, amount)
            .with_dimensions(None, cost_center)
            .with_description(desc.clone()),
        JournalLineCommand::credit_account(cash_account.id, amount)
            .with_dimensions(None, cost_center)
            .with_description(desc.clone()),
    ];

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Transfer,
        posting_date: date,
        source_type: "WALLET_REIMBURSEMENT".to_string(),
        source_id: wallet.id,
        reversal_of_id: None,
        description: format!("Wallet reimbursement {tx_no} — {}", wallet.name),
        currency,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    // Wallet transaction amount is negative for PERSONAL: liability reduced.
    sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id,
             idempotency_key, request_fingerprint, created_by)
        VALUES ($1, $2, 'REIMBURSEMENT', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        "#,
    )
    .bind(user.0.company_id)
    .bind(wallet.id)
    .bind(-amount.0)
    .bind(journal.entry.id)
    .bind(None::<Uuid>)
    .bind(cost_center)
    .bind(&desc)
    .bind("WALLET_REIMBURSEMENT")
    .bind(wallet.id)
    .bind(&payload.idempotency_key)
    .bind(&request_fingerprint)
    .bind(user.0.user_id)
    .execute(&mut *tx)
    .await?;

    let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(wallet)))
}

pub async fn reverse_wallet_transaction(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(wallet_id): Path<Uuid>,
    Path(transaction_id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<(StatusCode, Json<Wallet>)> {
    require(&user.0, "wallets:reverse")?;
    require_company_wide_project_scope(&user.0)?;

    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }

    let mut tx = state.pool.begin().await?;

    // Match wallet-operation lock order: wallet row before its ledger row.
    // This serializes reversal against funding, reimbursement, and adjustments.
    let wallet = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w JOIN accounting.account a ON a.id = w.account_id WHERE w.company_id = $1 AND w.id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(wallet_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;

    let trx = sqlx::query_as::<_, WalletTransaction>(
        "SELECT * FROM wallets.wallet_transaction WHERE company_id = $1 AND id = $2 AND wallet_id = $3 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(transaction_id)
    .bind(wallet_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("wallet transaction {transaction_id}")))?;

    // Only wallet-owned operations may use this single-wallet reversal path.
    // Source-document transactions (payments, advances, payroll, etc.) must use
    // their own reversal workflow so their subledgers are updated atomically.
    // Transfers are paired across two wallets and cannot be reversed one leg at a time.
    let wallet_managed = matches!(
        (trx.transaction_type.as_str(), trx.source_type.as_str()),
        ("ADJUSTMENT", "WALLET_ADJUSTMENT")
            | ("FUNDING", "WALLET_FUNDING")
            | ("REIMBURSEMENT", "WALLET_REIMBURSEMENT")
    );
    if !wallet_managed {
        return Err(AppError::Conflict(
            "source-linked and paired wallet transactions must be reversed through their source-document workflow".into(),
        ));
    }
    let source_shape_valid = match trx.source_type.as_str() {
        "WALLET_FUNDING" => wallet.wallet_type == "CUSTODIAL" && trx.amount_minor > 0,
        "WALLET_REIMBURSEMENT" => wallet.wallet_type == "PERSONAL" && trx.amount_minor < 0,
        "WALLET_ADJUSTMENT" => matches!(wallet.wallet_type.as_str(), "CUSTODIAL" | "PERSONAL")
            && trx.amount_minor != 0,
        _ => false,
    };
    if !source_shape_valid {
        return Err(AppError::Conflict(
            "wallet transaction type, source, and wallet funding model do not reconcile; manual reconciliation required".into(),
        ));
    }
    let already_reversed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM wallets.wallet_transaction WHERE reversal_of_transaction_id = $1)",
    )
    .bind(trx.id)
    .fetch_one(&mut *tx)
    .await?;
    if already_reversed {
        return Err(AppError::Conflict("wallet transaction has already been reversed".into()));
    }

    let journal_id = trx
        .journal_id
        .ok_or_else(|| AppError::Conflict("wallet transaction has no journal".into()))?;
    let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !journal_identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some(trx.source_type.as_str())
            && source_id == Some(trx.source_id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(
            "wallet transaction journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }

    verify_wallet_journal_totals(&mut tx, user.0.company_id, journal_id, trx.amount_minor).await?;

    let reversal_journal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;

    // Mirroring reversal row in the wallet ledger (opposite sign of the original).
    // The subledger must reference the newly-created reversal journal, not the
    // original journal that has just been marked REVERSED.
    let reversal_amount = trx.amount_minor.checked_neg()
        .ok_or_else(|| AppError::Validation("wallet reversal amount exceeds supported money range".into()))?;
    let reversal_wallet_transaction_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id,
             idempotency_key, reversal_of_transaction_id, created_by)
        VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING id
        "#,
    )
    .bind(user.0.company_id)
    .bind(wallet_id)
    .bind(reversal_amount)
    .bind(reversal_journal.entry.id)
    .bind(trx.project_id)
    .bind(trx.cost_center_id)
    .bind(&format!("Reversal of {} — {}", trx.transaction_type, reason))
    .bind("WALLET_REVERSAL")
    .bind(trx.source_id)
    .bind(None::<String>)
    .bind(trx.id)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'WALLET_TRANSACTION_REVERSED', 'WALLET_TRANSACTION', $3,
                jsonb_build_object('journal_id', $4, 'transaction_type', $5,
                                   'amount_minor', $6),
                jsonb_build_object('reversal_journal_id', $7,
                                   'reversal_wallet_transaction_id', $8,
                                   'reason', $9))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(trx.id)
    .bind(journal_id)
    .bind(&trx.transaction_type)
    .bind(trx.amount_minor)
    .bind(reversal_journal.entry.id)
    .bind(reversal_wallet_transaction_id)
    .bind(reason.trim())
    .execute(&mut *tx)
    .await?;

    let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
    tx.commit().await?;
    Ok((StatusCode::OK, Json(wallet)))
}

/// Update wallet details (name, notes, status). Uses optimistic concurrency via
/// the `version` column; callers should send back the version they read.
pub async fn update_wallet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(wallet_id): Path<Uuid>,
    Json(payload): Json<UpdateWallet>,
) -> AppResult<Json<Wallet>> {
    require(&user.0, "wallets:edit")?;
    require_company_wide_project_scope(&user.0)?;

    let mut tx = state.pool.begin().await?;

    let wallet = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w \
         JOIN accounting.account a ON a.id = w.account_id \
         WHERE w.company_id = $1 AND w.id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(wallet_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;

    let new_status = payload
        .status
        .as_deref()
        .unwrap_or(wallet.status.as_str())
        .trim()
        .to_ascii_uppercase();
    if !matches!(new_status.as_str(), "ACTIVE" | "INACTIVE" | "CLOSED") {
        return Err(AppError::Validation(
            "status must be ACTIVE, INACTIVE or CLOSED".into(),
        ));
    }

    sqlx::query(
        r#"
        UPDATE wallets.wallet
        SET name = COALESCE($3, name),
            notes = COALESCE($4, notes),
            status = $5,
            updated_at = now(),
            version = version + 1
        WHERE id = $1 AND company_id = $2
        "#,
    )
    .bind(wallet_id)
    .bind(user.0.company_id)
    .bind(payload.name.as_deref())
    .bind(payload.notes.as_deref())
    .bind(new_status)
    .execute(&mut *tx)
    .await?;

    let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
    tx.commit().await?;
    Ok(Json(wallet))
}

/// Deactivate a wallet (sets status to INACTIVE). Wallets are never hard-deleted
/// to preserve the audit trail of posted wallet transactions.
pub async fn deactivate_wallet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(wallet_id): Path<Uuid>,
) -> AppResult<Json<Wallet>> {
    require(&user.0, "wallets:edit")?;
    require_company_wide_project_scope(&user.0)?;

    let mut tx = state.pool.begin().await?;

    let wallet = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w \
         JOIN accounting.account a ON a.id = w.account_id \
         WHERE w.company_id = $1 AND w.id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(wallet_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;

    if wallet.status == "CLOSED" {
        return Err(AppError::Conflict("wallet is already closed".into()));
    }

    sqlx::query(
        r#"
        UPDATE wallets.wallet
        SET status = 'INACTIVE', updated_at = now(), version = version + 1
        WHERE id = $1 AND company_id = $2
        "#,
    )
    .bind(wallet_id)
    .bind(user.0.company_id)
    .execute(&mut *tx)
    .await?;

    let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
    tx.commit().await?;
    Ok(Json(wallet))
}

/// Post an adjustment to a wallet. Positive `amount_minor` increases the wallet
/// balance; negative decreases it. A balancing journal is posted to a default
/// P&L account so the GL stays in sync, and a wallet_transaction row is
/// mirrored for traceability.
pub async fn adjust_wallet(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(wallet_id): Path<Uuid>,
    Json(payload): Json<AdjustWallet>,
) -> AppResult<(StatusCode, Json<Wallet>)> {
    require(&user.0, "wallets:adjust")?;
    require_company_wide_project_scope(&user.0)?;

    if payload.amount_minor == 0 {
        return Err(AppError::Validation("amount_minor must be non-zero".into()));
    }
    let date = payload.date.unwrap_or_else(|| Utc::now().date_naive());
    let currency = yl_core::Currency::AFN;
    let amount = yl_core::MoneyMinor(payload.amount_minor);

    let mut tx = state.pool.begin().await?;

    let request_fingerprint = wallet_request_fingerprint(
        "ADJUSTMENT",
        wallet_id,
        amount.0,
        payload.date,
        None,
        payload.description.as_deref(),
        payload.cost_center_id,
    );

    let wallet = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w \
         JOIN accounting.account a ON a.id = w.account_id \
         WHERE w.company_id = $1 AND w.id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(wallet_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("wallet {wallet_id}")))?;

    if let Some(key) = payload.idempotency_key.as_deref() {
        if lock_and_check_wallet_idempotency(
            &mut tx,
            user.0.company_id,
            key,
            wallet_id,
            "ADJUSTMENT",
            "WALLET_ADJUSTMENT",
            amount.0,
            &request_fingerprint,
        )
        .await?
        {
            let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(wallet)));
        }
    }

    if wallet.status != "ACTIVE" {
        return Err(AppError::Conflict("wallet is not active".into()));
    }

    let cost_center = Some(match payload.cost_center_id {
        Some(id) => id,
        None => default_cost_center(&mut tx, user.0.company_id).await?,
    });
    // Leaf P&L expense account used to balance wallet adjustments so the GL
    // stays in sync (debits == credits).
    let balance_account = yl_accounting::accounts::by_code(
        &mut *tx,
        user.0.company_id,
        "5002",
    )
    .await?;
    yl_accounting::accounts::validate_account(&balance_account, user.0.company_id)?;

    let tx_no =
        yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "wallet_adj", "WA-", 6)
            .await?;

    let desc = payload
        .description
        .clone()
        .unwrap_or_else(|| format!("Wallet adjustment {tx_no} — {}", wallet.name));

    let (dr_account, cr_account) = if wallet.wallet_type == "CUSTODIAL" {
        (wallet.account_id, balance_account.id)
    } else {
        (balance_account.id, wallet.account_id)
    };

    let lines = vec![
        yl_domain::JournalLineCommand::debit_account(dr_account, amount)
            .with_dimensions(None, cost_center)
            .with_description(desc.clone()),
        yl_domain::JournalLineCommand::credit_account(cr_account, amount)
            .with_dimensions(None, cost_center)
            .with_description(desc.clone()),
    ];

    let cmd = yl_domain::JournalCommand {
        company_id: user.0.company_id,
        journal_type: yl_domain::JournalType::Transfer,
        posting_date: date,
        source_type: "WALLET_ADJUSTMENT".to_string(),
        source_id: wallet.id,
        reversal_of_id: None,
        description: format!("Wallet adjustment {tx_no} — {}", wallet.name),
        currency,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    sqlx::query(
        r#"
        INSERT INTO wallets.wallet_transaction
            (company_id, wallet_id, transaction_type, amount_minor, journal_id,
             project_id, cost_center_id, description, source_type, source_id,
             idempotency_key, request_fingerprint, created_by)
        VALUES ($1, $2, 'ADJUSTMENT', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        "#,
    )
    .bind(user.0.company_id)
    .bind(wallet.id)
    .bind(amount.0)
    .bind(journal.entry.id)
    .bind(None::<Uuid>)
    .bind(cost_center)
    .bind(&desc)
    .bind("WALLET_ADJUSTMENT")
    .bind(wallet.id)
    .bind(&payload.idempotency_key)
    .bind(&request_fingerprint)
    .bind(user.0.user_id)
    .execute(&mut *tx)
    .await?;

    let wallet = fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(wallet)))
}

/// Transfer an amount from one wallet to another. Posts two journal lines per
/// wallet (source decreases, destination increases) and mirrors both sides in
/// the wallet transaction ledger.
pub async fn transfer_wallet(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<TransferWallet>,
) -> AppResult<(StatusCode, Json<Vec<Wallet>>)> {
    require(&user.0, "wallets:transfer")?;
    require_company_wide_project_scope(&user.0)?;

    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".into()));
    }
    if payload.from_wallet_id == payload.to_wallet_id {
        return Err(AppError::Validation("from and to wallets must differ".into()));
    }
    let amount = yl_core::MoneyMinor(payload.amount_minor);

    let mut tx = state.pool.begin().await?;

    // Bind a retry key to the complete transfer request, not merely its amount
    // and wallet pair. Omitted dates remain omitted so retries are stable.
    let transfer_fingerprint = blake3::hash(
        format!(
            "{:?}",
            (
                payload.from_wallet_id,
                payload.to_wallet_id,
                payload.amount_minor,
                payload.date,
                payload.description.as_deref(),
                payload.cost_center_id,
            )
        )
        .as_bytes(),
    )
    .to_hex()
    .to_string();

    // Serialize retries for the same company/idempotency key before checking
    // either mirrored transfer leg.
    let idem_out = payload.idempotency_key.as_deref().map(|k| format!("{k}:out"));
    let idem_in = payload.idempotency_key.as_deref().map(|k| format!("{k}:in"));
    if let (Some(key), Some(out), Some(input)) =
        (payload.idempotency_key.as_deref(), idem_out.as_deref(), idem_in.as_deref())
    {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!("wallet-transfer:{}:{key}", user.0.company_id))
            .execute(&mut *tx)
            .await?;

        let existing_legs = sqlx::query_as::<_, (Uuid, String, Uuid, i64, String, Option<String>, String, Option<Uuid>)>(
            "SELECT wallet_id, source_type, source_id, amount_minor, idempotency_key, \
                    request_fingerprint, transaction_type, journal_id \
             FROM wallets.wallet_transaction \
             WHERE company_id = $1 AND idempotency_key IN ($2, $3)"
        )
        .bind(user.0.company_id)
        .bind(out)
        .bind(input)
        .fetch_all(&mut *tx)
        .await?;
        match existing_legs.len() {
            2 => {
                let out_leg = existing_legs.iter().find(|row| row.4.as_str() == out);
                let in_leg = existing_legs.iter().find(|row| row.4.as_str() == input);
                let same_journal = out_leg.and_then(|row| row.7)
                    .zip(in_leg.and_then(|row| row.7))
                    .filter(|(out_journal, in_journal)| out_journal == in_journal);
                let same_transfer = out_leg.is_some_and(|row|
                        row.0 == payload.from_wallet_id
                            && row.1 == "WALLET_TRANSFER"
                            && row.3 == -payload.amount_minor
                            && row.6 == "TRANSFER_OUT")
                    && in_leg.is_some_and(|row|
                        row.0 == payload.to_wallet_id
                            && row.1 == "WALLET_TRANSFER"
                            && row.3 == payload.amount_minor
                            && row.6 == "TRANSFER_IN")
                    && existing_legs[0].2 == existing_legs[1].2
                    && existing_legs.iter().all(|row| row.5.as_deref() == Some(&transfer_fingerprint))
                    && same_journal.is_some();
                if !same_transfer {
                    return Err(AppError::Conflict(
                        "wallet transfer idempotency key belongs to a different operation".into()
                    ));
                }
                let (journal_id, _) = same_journal.expect("same_transfer requires a shared journal");
                let journal_identity = sqlx::query_as::<_, (String, Uuid, String)>(
                    "SELECT source_type, source_id, status FROM accounting.journal_entry \
                     WHERE company_id = $1 AND id = $2"
                )
                .bind(user.0.company_id)
                .bind(journal_id)
                .fetch_optional(&mut *tx)
                .await?;
                if !journal_identity.is_some_and(|(source_type, source_id, status)|
                    source_type == "WALLET_TRANSFER"
                        && source_id == existing_legs[0].2
                        && status == "POSTED")
                {
                    return Err(AppError::Conflict(
                        "wallet transfer journal identity is missing or inconsistent; manual reconciliation required".into()
                    ));
                }
                verify_wallet_journal_totals(
                    &mut tx,
                    user.0.company_id,
                    journal_id,
                    payload.amount_minor,
                )
                .await?;
                let from = fetch_wallet(&mut tx, user.0.company_id, payload.from_wallet_id).await?;
                let to = fetch_wallet(&mut tx, user.0.company_id, payload.to_wallet_id).await?;
                tx.commit().await?;
                return Ok((StatusCode::OK, Json(vec![from, to])));
            }
            1 => return Err(AppError::Conflict(
                "wallet transfer idempotency record is incomplete; manual reconciliation required".into()
            )),
            _ => {}
        }
    }

    let cost_center = Some(match payload.cost_center_id {
        Some(id) => id,
        None => default_cost_center(&mut tx, user.0.company_id).await?,
    });

    // Lock both wallets in a stable UUID order to prevent opposite-direction
    // transfers from deadlocking while acquiring the same pair.
    let locked_wallets = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w \
         JOIN accounting.account a ON a.id = w.account_id \
         WHERE w.company_id = $1 AND w.id = ANY($2) ORDER BY w.id FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(vec![payload.from_wallet_id, payload.to_wallet_id])
    .fetch_all(&mut *tx)
    .await?;
    if locked_wallets.len() != 2 {
        return Err(AppError::NotFound("one or both transfer wallets were not found".into()));
    }
    let from_wallet = locked_wallets.iter()
        .find(|wallet| wallet.id == payload.from_wallet_id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(format!("wallet {}", payload.from_wallet_id)))?;
    let to_wallet = locked_wallets.iter()
        .find(|wallet| wallet.id == payload.to_wallet_id)
        .cloned()
        .ok_or_else(|| AppError::NotFound(format!("wallet {}", payload.to_wallet_id)))?;

    for w in &[&from_wallet, &to_wallet] {
        if w.status != "ACTIVE" {
            return Err(AppError::Conflict(format!("wallet {} is not active", w.id)));
        }
    }

    // A transfer moves value the same way on both sides, regardless of wallet
    // type: the destination wallet's balance increases, the source wallet's
    // balance decreases. A cross-type (CUSTODIAL <-> PERSONAL) transfer is a
    // settlement, not a simple value move, so reject it explicitly rather than
    // inverting one side's balance.
    if from_wallet.currency != to_wallet.currency {
        return Err(AppError::Conflict(
            "wallet transfers require both wallets to use the same currency; use an FX workflow for conversion".into(),
        ));
    }
    let currency = Currency::from_code(&from_wallet.currency)
        .ok_or_else(|| AppError::Validation(format!("unsupported wallet currency: {}", from_wallet.currency)))?;
    let date = payload.date.unwrap_or_else(|| Utc::now().date_naive());

    if from_wallet.wallet_type != to_wallet.wallet_type {
        return Err(AppError::Conflict(
            "transfers between CUSTODIAL and PERSONAL wallets are not supported; use a settlement".into(),
        ));
    }

    // Both wallet types expose a positive normal-balance amount. Moving value
    // out must never create a negative custodial asset or over-settle a
    // personal-wallet liability. Wallet rows are already locked above.
    let source_balance = wallet_balance(&mut tx, from_wallet.account_id).await?;
    if source_balance < amount.0 {
        return Err(AppError::Conflict(format!(
            "wallet {} has insufficient available balance ({} < {})",
            from_wallet.name, source_balance, amount.0
        )));
    }

    let tx_no =
        yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "wallet_xfer", "WX-", 6)
            .await?;

    let desc = payload
        .description
        .clone()
        .unwrap_or_else(|| format!("Wallet transfer {tx_no}"));

    // For a DEBIT-normal account (e.g. CUSTODIAL/asset), a debit increases the
    // wallet; for a CREDIT-normal account (e.g. PERSONAL/liability), a credit
    // increases it. This keeps the destination increasing and the source
    // decreasing regardless of type, while debits still equal credits.
    let from_normal = sqlx::query_scalar::<_, String>(
        "SELECT normal_balance FROM accounting.account WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(from_wallet.account_id)
    .fetch_one(&mut *tx)
    .await?;
    let to_normal = sqlx::query_scalar::<_, String>(
        "SELECT normal_balance FROM accounting.account WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(to_wallet.account_id)
    .fetch_one(&mut *tx)
    .await?;

    let to_line = if to_normal == "DEBIT" {
        yl_domain::JournalLineCommand::debit_account(to_wallet.account_id, amount)
    } else {
        yl_domain::JournalLineCommand::credit_account(to_wallet.account_id, amount)
    }
    .with_dimensions(None, cost_center.clone())
    .with_description(format!("{desc} — into {}", to_wallet.name));

    let from_line = if from_normal == "DEBIT" {
        yl_domain::JournalLineCommand::credit_account(from_wallet.account_id, amount)
    } else {
        yl_domain::JournalLineCommand::debit_account(from_wallet.account_id, amount)
    }
    .with_dimensions(None, cost_center)
    .with_description(format!("{desc} — from {}", from_wallet.name));

    let lines = vec![to_line, from_line];

    // Each transfer is its own document: use a fresh source id so the
    // exactly-once guard in `posting::post` (keyed on source_type + source_id)
    // never collapses a later transfer into an earlier one. Retries are handled
    // by the `idempotency_key` check above.
    let transfer_source_id = Uuid::new_v4();

    let cmd = yl_domain::JournalCommand {
        company_id: user.0.company_id,
        journal_type: yl_domain::JournalType::Transfer,
        posting_date: date,
        source_type: "WALLET_TRANSFER".to_string(),
        source_id: transfer_source_id,
        reversal_of_id: None,
        description: format!("Wallet transfer {tx_no}"),
        currency,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    macro_rules! insert_wallet_tx {
        ($wallet:expr, $amt:expr, $tx_type:expr, $idem:expr) => {{
            sqlx::query(
                r#"
                INSERT INTO wallets.wallet_transaction
                    (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                     project_id, cost_center_id, description, source_type, source_id,
                     idempotency_key, request_fingerprint, created_by)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                "#,
            )
            .bind(user.0.company_id)
            .bind($wallet.id)
            .bind($tx_type)
            .bind($amt)
            .bind(journal.entry.id)
            .bind(None::<Uuid>)
            .bind(cost_center)
            .bind(&desc)
            .bind("WALLET_TRANSFER")
            .bind(transfer_source_id)
            .bind($idem)
            .bind(&transfer_fingerprint)
            .bind(user.0.user_id)
            .execute(&mut *tx)
            .await?
        }};
    }

    insert_wallet_tx!(from_wallet, -amount.0, "TRANSFER_OUT", idem_out.as_deref());
    insert_wallet_tx!(to_wallet, amount.0, "TRANSFER_IN", idem_in.as_deref());

    let updated_from = fetch_wallet(&mut tx, user.0.company_id, payload.from_wallet_id).await?;
    let updated_to = fetch_wallet(&mut tx, user.0.company_id, payload.to_wallet_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(vec![updated_from, updated_to])))
}

#[cfg(test)]
mod wallet_path_contract_tests {
    use super::{resolve_wallet_path_id, FundWallet, ReimburseWallet};
    use chrono::NaiveDate;
    use uuid::Uuid;

    #[test]
    fn funding_and_reimbursement_payloads_do_not_require_redundant_wallet_id() {
        let fund: FundWallet = serde_json::from_str(r#"{"amount_minor":1000}"#).unwrap();
        let reimburse: ReimburseWallet =
            serde_json::from_str(r#"{"amount_minor":1000}"#).unwrap();
        assert_eq!(fund.wallet_id, None);
        assert_eq!(reimburse.wallet_id, None);
    }

    #[test]
    fn wallet_route_id_is_authoritative_and_matching_body_id_is_accepted() {
        let route_id = Uuid::from_u128(1);
        assert_eq!(resolve_wallet_path_id(route_id, None).unwrap(), route_id);
        assert_eq!(resolve_wallet_path_id(route_id, Some(route_id)).unwrap(), route_id);
    }

    #[test]
    fn mismatched_body_wallet_id_is_rejected() {
        let route_id = Uuid::from_u128(1);
        let body_id = Uuid::from_u128(2);
        assert!(resolve_wallet_path_id(route_id, Some(body_id)).is_err());
    }
    #[test]
    fn wallet_request_fingerprint_normalizes_operation_and_cash_account() {
        use super::wallet_request_fingerprint;
        let wallet_id = Uuid::from_u128(7);
        let first = wallet_request_fingerprint(
            "funding", wallet_id, 500, None, Some(" 1001 "), Some(" note "), None,
        );
        let normalized = wallet_request_fingerprint(
            "FUNDING", wallet_id, 500, None, Some("1001"), Some("note"), None,
        );
        assert_eq!(first, normalized);
        assert_ne!(
            first,
            wallet_request_fingerprint("REIMBURSEMENT", wallet_id, 500, None, Some("1001"), Some("note"), None)
        );
    }

    #[test]
    fn wallet_request_fingerprint_keeps_explicit_date_and_dimensions() {
        use super::wallet_request_fingerprint;
        let wallet_id = Uuid::from_u128(7);
        let base = wallet_request_fingerprint(
            "ADJUSTMENT",
            wallet_id,
            500,
            Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            None,
            Some("count correction"),
            Some(Uuid::from_u128(8)),
        );
        assert_ne!(
            base,
            wallet_request_fingerprint(
                "ADJUSTMENT",
                wallet_id,
                500,
                Some(NaiveDate::from_ymd_opt(2026, 1, 21).unwrap()),
                None,
                Some("count correction"),
                Some(Uuid::from_u128(8)),
            )
        );
        assert_ne!(
            base,
            wallet_request_fingerprint(
                "ADJUSTMENT",
                wallet_id,
                500,
                Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
                None,
                Some("count correction"),
                Some(Uuid::from_u128(9)),
            )
        );
    }

}


/// Reverse both mirrored legs of one wallet transfer under a single journal
/// reversal. A transfer is never reversible through the single-wallet endpoint.
pub async fn reverse_wallet_transfer(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(transfer_id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<(StatusCode, Json<Vec<Wallet>>)> {
    require(&user.0, "wallets:reverse")?;
    require_company_wide_project_scope(&user.0)?;
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let mut tx = state.pool.begin().await?;

    // Read the two wallet IDs first, then lock wallet rows in stable order,
    // matching transfer_wallet's lock order.
    let initial_legs = sqlx::query_as::<_, (Uuid, Uuid, String, i64, Option<Uuid>, Option<Uuid>, Option<Uuid>)>(
        r#"
        SELECT id, wallet_id, transaction_type, amount_minor, journal_id, project_id, cost_center_id
        FROM wallets.wallet_transaction
        WHERE company_id = $1 AND source_type = 'WALLET_TRANSFER' AND source_id = $2
        ORDER BY wallet_id, id
        "#,
    )
    .bind(user.0.company_id)
    .bind(transfer_id)
    .fetch_all(&mut *tx)
    .await?;
    let foreign_transfer_legs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE source_type = 'WALLET_TRANSFER' AND source_id = $1 AND company_id <> $2",
    )
    .bind(transfer_id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_transfer_legs > 0 {
        return Err(AppError::Conflict(
            "wallet transfer has cross-company ledger legs; manual reconciliation required".into(),
        ));
    }
    if initial_legs.len() != 2 {
        return Err(AppError::Conflict(
            "wallet transfer must have exactly two mirrored ledger legs; manual reconciliation required".into(),
        ));
    }
    let wallet_ids = vec![initial_legs[0].1, initial_legs[1].1];
    if wallet_ids[0] == wallet_ids[1] {
        return Err(AppError::Conflict("wallet transfer legs reference the same wallet".into()));
    }

    let locked_wallets = sqlx::query_as::<_, Wallet>(&format!(
        "SELECT {WALLET_COLUMNS} FROM wallets.wallet w JOIN accounting.account a ON a.id = w.account_id WHERE w.company_id = $1 AND w.id = ANY($2) ORDER BY w.id FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(wallet_ids.clone())
    .fetch_all(&mut *tx)
    .await?;
    if locked_wallets.len() != 2 {
        return Err(AppError::Conflict("one or both wallet transfer wallets are missing".into()));
    }

    let legs = sqlx::query_as::<_, (Uuid, Uuid, String, i64, Option<Uuid>, Option<Uuid>, Option<Uuid>)>(
        r#"
        SELECT id, wallet_id, transaction_type, amount_minor, journal_id, project_id, cost_center_id
        FROM wallets.wallet_transaction
        WHERE company_id = $1 AND source_type = 'WALLET_TRANSFER' AND source_id = $2
        ORDER BY wallet_id, id
        FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .bind(transfer_id)
    .fetch_all(&mut *tx)
    .await?;
    if legs.len() != 2
        || legs[0].1 != initial_legs[0].1
        || legs[1].1 != initial_legs[1].1
        || legs[0].0 != initial_legs[0].0
        || legs[1].0 != initial_legs[1].0
    {
        return Err(AppError::Conflict("wallet transfer legs changed while acquiring locks".into()));
    }

    let out_leg = legs.iter().find(|leg| leg.2 == "TRANSFER_OUT" && leg.3 < 0);
    let in_leg = legs.iter().find(|leg| leg.2 == "TRANSFER_IN" && leg.3 > 0);
    let Some(out_leg) = out_leg else {
        return Err(AppError::Conflict("wallet transfer is missing its negative TRANSFER_OUT leg".into()));
    };
    let Some(in_leg) = in_leg else {
        return Err(AppError::Conflict("wallet transfer is missing its positive TRANSFER_IN leg".into()));
    };
    if out_leg.3.checked_neg() != Some(in_leg.3) || out_leg.4.is_none() || out_leg.4 != in_leg.4 {
        return Err(AppError::Conflict("wallet transfer legs do not reconcile to one journal and amount".into()));
    }
    if out_leg.1 == in_leg.1
        || out_leg.5 != in_leg.5
        || out_leg.6 != in_leg.6
    {
        return Err(AppError::Conflict(
            "wallet transfer legs do not reconcile to distinct wallets and shared project dimensions".into(),
        ));
    }
    let from_wallet = locked_wallets.iter().find(|wallet| wallet.id == out_leg.1)
        .ok_or_else(|| AppError::Conflict("wallet transfer source wallet is missing".into()))?;
    let to_wallet = locked_wallets.iter().find(|wallet| wallet.id == in_leg.1)
        .ok_or_else(|| AppError::Conflict("wallet transfer destination wallet is missing".into()))?;
    if from_wallet.currency != to_wallet.currency
        || from_wallet.wallet_type != to_wallet.wallet_type
    {
        return Err(AppError::Conflict(
            "wallet transfer legs reference wallets with incompatible currency or funding models".into(),
        ));
    }
    let journal_id = out_leg.4.expect("validated transfer journal id");
    let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !journal_identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some("WALLET_TRANSFER")
            && source_id == Some(transfer_id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(
            "wallet transfer journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }

    verify_wallet_journal_totals(&mut tx, user.0.company_id, journal_id, out_leg.3).await?;

    let existing_reversals: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE source_type = 'WALLET_TRANSFER_REVERSAL' AND source_id = $1 AND transaction_type = 'REVERSAL'",
    )
    .bind(transfer_id)
    .fetch_one(&mut *tx)
    .await?;
    if existing_reversals != 0 {
        return Err(AppError::Conflict("wallet transfer has already been reversed".into()));
    }

    let reversal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        reason.trim(),
    )
    .await?;

    for leg in &legs {
        let reversal_amount = leg.3.checked_neg()
            .ok_or_else(|| AppError::Validation("wallet transfer reversal amount overflow".into()))?;
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 reversal_of_transaction_id, created_by)
            VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7,
                    'WALLET_TRANSFER_REVERSAL', $8, $9, $10)
            "#,
        )
        .bind(user.0.company_id)
        .bind(leg.1)
        .bind(reversal_amount)
        .bind(reversal.entry.id)
        .bind(leg.5)
        .bind(leg.6)
        .bind(format!("Reversal of wallet transfer {transfer_id} — {}", reason.trim()))
        .bind(transfer_id)
        .bind(leg.0)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'WALLET_TRANSFER_REVERSED', 'WALLET_TRANSFER', $3,
                jsonb_build_object('journal_id', $4, 'wallet_ids', $5),
                jsonb_build_object('reversal_journal_id', $6, 'reason', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(transfer_id)
    .bind(journal_id)
    .bind(&wallet_ids)
    .bind(reversal.entry.id)
    .bind(reason.trim())
    .execute(&mut *tx)
    .await?;

    let mut updated = Vec::with_capacity(2);
    for wallet_id in wallet_ids {
        updated.push(fetch_wallet(&mut tx, user.0.company_id, wallet_id).await?);
    }
    tx.commit().await?;
    Ok((StatusCode::OK, Json(updated)))
}
