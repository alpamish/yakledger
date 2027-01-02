//! Contractors and contracts: parties, contract lifecycle, compliance docs,
//! and contractor advances. Claims live in `claims.rs`.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};
use yl_core::{Currency, MoneyMinor};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType, PartyRef};
use crate::routes::journals::ReverseJournal;

use crate::app::AppState;
use crate::auth_ext::{require, require_company_wide_project_scope, require_project_dimensions, require_project_in_company, CurrentUser};

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Contractor {
    pub id: Uuid,
    pub company_id: Uuid,
    pub code: String,
    pub name: String,
    pub legal_name: Option<String>,
    pub contact_person: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub national_id: Option<String>,
    pub tax_id: Option<String>,
    pub address: Option<String>,
    pub status: String,
    pub payment_limit_minor: i64,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Contract {
    pub id: Uuid,
    pub company_id: Uuid,
    pub contractor_id: Uuid,
    pub project_id: Uuid,
    pub contract_no: String,
    pub title: String,
    pub start_date: NaiveDate,
    pub end_date: Option<NaiveDate>,
    pub base_value_minor: i64,
    pub value_minor: i64,
    pub retention_percent: Decimal,
    pub advance_recovery_percent: Decimal,
    pub currency: String,
    pub status: String,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ComplianceDoc {
    pub id: Uuid,
    pub company_id: Uuid,
    pub contractor_id: Uuid,
    pub doc_type: String,
    pub reference: String,
    pub issued_date: Option<NaiveDate>,
    pub expiry_date: Option<NaiveDate>,
    pub blocking: bool,
    pub status: String,
    pub document_url: Option<String>,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ContractorAdvance {
    pub id: Uuid,
    pub company_id: Uuid,
    pub contractor_id: Uuid,
    pub contract_id: Option<Uuid>,
    pub project_id: Uuid,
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
    pub reversed_at: Option<DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub reference: Option<String>,
    pub created_at: DateTime<Utc>,
    pub posted_at: Option<DateTime<Utc>>,
}

// ── DTOs ────────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateContractor {
    pub code: Option<String>,
    pub name: String,
    pub legal_name: Option<String>,
    pub contact_person: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub national_id: Option<String>,
    pub tax_id: Option<String>,
    pub address: Option<String>,
    pub payment_limit_minor: Option<i64>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateContractor {
    pub name: Option<String>,
    pub legal_name: Option<String>,
    pub contact_person: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub status: Option<String>,
    pub payment_limit_minor: Option<i64>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ContractorQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateContract {
    pub contractor_id: Uuid,
    pub project_id: Uuid,
    pub contract_no: Option<String>,
    pub title: String,
    pub start_date: NaiveDate,
    pub end_date: Option<NaiveDate>,
    pub base_value_minor: i64,
    pub retention_percent: Option<Decimal>,
    pub advance_recovery_percent: Option<Decimal>,
    pub currency: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateComplianceDoc {
    pub doc_type: String,
    pub reference: String,
    pub issued_date: Option<NaiveDate>,
    pub expiry_date: Option<NaiveDate>,
    pub blocking: Option<bool>,
    pub document_url: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateAdvance {
    pub contractor_id: Uuid,
    pub contract_id: Option<Uuid>,
    pub project_id: Uuid,
    pub cost_center_id: Option<Uuid>,
    pub advance_date: Option<NaiveDate>,
    pub amount_minor: i64,
    /// Funding source. Exactly one of `cash_account_code` or `wallet_id`.
    pub cash_account_code: Option<String>,
    pub wallet_id: Option<Uuid>,
    pub reference: Option<String>,
    pub description: Option<String>,
    pub idempotency_key: Option<String>,
}

// ── Helpers ─────────────────────────────────────────────────────────────────

pub async fn fetch_contractor(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<Contractor> {
    let row = sqlx::query_as::<_, Contractor>(
        "SELECT * FROM contractors.contractor WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("contractor {id}")))?;
    Ok(row)
}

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

/// Returns the list of expired blocking compliance documents for a contractor.
/// An empty result means the contractor is compliant as of today.
pub async fn compliance_blockers(
    conn: &mut sqlx::PgConnection,
    company_id: Uuid,
    contractor_id: Uuid,
    as_of: NaiveDate,
) -> AppResult<Vec<ComplianceDoc>> {
    let rows = sqlx::query_as::<_, ComplianceDoc>(
        r#"
        SELECT * FROM contractors.compliance_document
        WHERE company_id = $1 AND contractor_id = $2 AND blocking = true
          AND status IN ('VALID','EXPIRED')
          AND expiry_date IS NOT NULL
          AND expiry_date < $3
        "#,
    )
    .bind(company_id)
    .bind(contractor_id)
    .bind(as_of)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

fn assert_compliant(blockers: &[ComplianceDoc]) -> AppResult<()> {
    if blockers.is_empty() {
        return Ok(());
    }
    let types: Vec<&str> = blockers.iter().map(|d| d.doc_type.as_str()).collect();
    Err(AppError::Conflict(format!(
        "compliance blocked: expired {} documents",
        types.join(", ")
    )))
}

// ── Contractor handlers ─────────────────────────────────────────────────────

pub async fn create_contractor(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateContractor>,
) -> AppResult<(StatusCode, Json<Contractor>)> {
    require(&user.0, "contractors:create")?;
    require_company_wide_project_scope(&user.0)?;

    let mut tx = state.pool.begin().await?;
    let code = match payload.code.as_deref() {
        Some(c) => c.to_string(),
        None => {
            yl_accounting::posting::next_sequence(
                &mut *tx,
                user.0.company_id,
                "contractor",
                "CON-",
                5,
            )
            .await?
        }
    };

    let contractor = sqlx::query_as::<_, Contractor>(
        r#"
        INSERT INTO contractors.contractor
            (company_id, code, name, legal_name, contact_person, phone, email,
             national_id, tax_id, address, status, payment_limit_minor, notes)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ACTIVE', $11, $12)
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(&code)
    .bind(&payload.name)
    .bind(&payload.legal_name)
    .bind(&payload.contact_person)
    .bind(&payload.phone)
    .bind(&payload.email)
    .bind(&payload.national_id)
    .bind(&payload.tax_id)
    .bind(&payload.address)
    .bind(payload.payment_limit_minor.unwrap_or(0))
    .bind(&payload.notes)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(contractor)))
}

pub async fn list_contractors(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ContractorQuery>,
) -> AppResult<Json<Vec<Contractor>>> {
    require(&user.0, "contractors:view")?;
    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, Contractor>(
        "SELECT * FROM contractors.contractor \
         WHERE company_id = $1 AND ($2::text IS NULL OR status = $2) \
         ORDER BY code LIMIT $3",
    )
    .bind(user.0.company_id)
    .bind(query.status)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn get_contractor(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Contractor>> {
    require(&user.0, "contractors:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let contractor = fetch_contractor(&mut conn, user.0.company_id, id).await?;
    Ok(Json(contractor))
}

pub async fn update_contractor(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<UpdateContractor>,
) -> AppResult<Json<Contractor>> {
    require(&user.0, "contractors:edit")?;
    require_company_wide_project_scope(&user.0)?;

    let mut tx = state.pool.begin().await?;
    let _ = fetch_contractor(&mut tx, user.0.company_id, id).await?;

    let contractor = sqlx::query_as::<_, Contractor>(
        r#"
        UPDATE contractors.contractor SET
            name = COALESCE($3, name),
            legal_name = COALESCE($4, legal_name),
            contact_person = COALESCE($5, contact_person),
            phone = COALESCE($6, phone),
            email = COALESCE($7, email),
            status = COALESCE($8, status),
            payment_limit_minor = COALESCE($9, payment_limit_minor),
            notes = COALESCE($10, notes),
            updated_at = now(),
            version = version + 1
        WHERE company_id = $1 AND id = $2
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(&payload.name)
    .bind(&payload.legal_name)
    .bind(&payload.contact_person)
    .bind(&payload.phone)
    .bind(&payload.email)
    .bind(payload.status.as_deref().map(|s| s.to_ascii_uppercase()))
    .bind(payload.payment_limit_minor)
    .bind(&payload.notes)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(contractor))
}

// ── Compliance handlers ─────────────────────────────────────────────────────

pub async fn add_compliance_doc(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<CreateComplianceDoc>,
) -> AppResult<(StatusCode, Json<ComplianceDoc>)> {
    require(&user.0, "contractors:authorize")?;
    require_company_wide_project_scope(&user.0)?;

    let mut tx = state.pool.begin().await?;
    let _ = fetch_contractor(&mut tx, user.0.company_id, id).await?;

    let doc = sqlx::query_as::<_, ComplianceDoc>(
        r#"
        INSERT INTO contractors.compliance_document
            (company_id, contractor_id, doc_type, reference, issued_date,
             expiry_date, blocking, status, document_url, notes)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'VALID', $8, $9)
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(payload.doc_type.trim().to_ascii_uppercase())
    .bind(&payload.reference)
    .bind(payload.issued_date)
    .bind(payload.expiry_date)
    .bind(payload.blocking.unwrap_or(true))
    .bind(&payload.document_url)
    .bind(&payload.notes)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(doc)))
}

pub async fn list_compliance_docs(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Vec<ComplianceDoc>>> {
    require(&user.0, "contractors:view")?;
    require_company_wide_project_scope(&user.0)?;
    let rows = sqlx::query_as::<_, ComplianceDoc>(
        "SELECT * FROM contractors.compliance_document \
         WHERE company_id = $1 AND contractor_id = $2 \
         ORDER BY expiry_date NULLS LAST",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn compliance_status(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "contractors:view")?;
    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let contractor = fetch_contractor(&mut conn, user.0.company_id, id).await?;
    let today = Utc::now().date_naive();
    let blockers = compliance_blockers(&mut conn, user.0.company_id, id, today).await?;
    let expiring_soon = sqlx::query_as::<_, ComplianceDoc>(
        r#"
        SELECT * FROM contractors.compliance_document
        WHERE company_id = $1 AND contractor_id = $2 AND blocking = true
          AND status = 'VALID'
          AND expiry_date >= $3 AND expiry_date <= $3 + INTERVAL '30 days'
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(today)
    .fetch_all(&mut *conn)
    .await?;

    Ok(Json(serde_json::json!({
        "contractor_id": contractor.id,
        "status": contractor.status,
        "compliant": contractor.status == "ACTIVE" && blockers.is_empty(),
        "blockers": blockers,
        "expiring_within_30_days": expiring_soon,
    })))
}

// ── Contract handlers ───────────────────────────────────────────────────────

pub async fn create_contract(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateContract>,
) -> AppResult<(StatusCode, Json<Contract>)> {
    require(&user.0, "contracts:create")?;

    if payload.base_value_minor < 0 {
        return Err(AppError::Validation("base_value_minor must be non-negative".into()));
    }

    let mut tx = state.pool.begin().await?;
    require_project_in_company(&mut tx, &user.0, payload.project_id).await?;
    let _ = fetch_contractor(&mut tx, user.0.company_id, payload.contractor_id).await?;

    let contract_no = match payload.contract_no.as_deref() {
        Some(n) => n.to_string(),
        None => {
            yl_accounting::posting::next_sequence(
                &mut *tx,
                user.0.company_id,
                "contract",
                "CTR-",
                5,
            )
            .await?
        }
    };
    let currency = payload
        .currency
        .as_deref()
        .and_then(Currency::from_code)
        .unwrap_or(Currency::AFN);
    let retention = payload.retention_percent.unwrap_or_else(|| Decimal::new(10, 0));
    let adv_rec = payload.advance_recovery_percent.unwrap_or_else(|| Decimal::new(25, 0));

    let contract = sqlx::query_as::<_, Contract>(
        r#"
        INSERT INTO contractors.contract
            (company_id, contractor_id, project_id, contract_no, title, start_date,
             end_date, base_value_minor, value_minor, retention_percent,
             advance_recovery_percent, currency, status, notes)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, 'ACTIVE', $12)
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(payload.contractor_id)
    .bind(payload.project_id)
    .bind(&contract_no)
    .bind(&payload.title)
    .bind(payload.start_date)
    .bind(payload.end_date)
    .bind(payload.base_value_minor)
    .bind(retention)
    .bind(adv_rec)
    .bind(currency.code())
    .bind(&payload.notes)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(contract)))
}

pub async fn list_contracts(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ContractorQuery>,
) -> AppResult<Json<Vec<Contract>>> {
    require(&user.0, "contractors:view")?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, Contract>(
        "SELECT c.* FROM contractors.contract c \
         WHERE c.company_id = $1 AND ($2::text IS NULL OR c.status = $2) \
           AND EXISTS (SELECT 1 FROM projects.project p WHERE p.company_id = c.company_id AND p.id = c.project_id) \
           AND ($4::boolean OR c.project_id = ANY($5)) \
         ORDER BY contract_no DESC LIMIT $3",
    )
    .bind(user.0.company_id)
    .bind(query.status)
    .bind(limit)
    .bind(user.0.project_scope.all)
    .bind(&user.0.project_scope.ids)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn get_contract(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Contract>> {
    require(&user.0, "contractors:view")?;
    let contract = sqlx::query_as::<_, Contract>(
        "SELECT * FROM contractors.contract WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("contract {id}")))?;
    let mut conn = state.pool.acquire().await?;
    require_project_in_company(&mut conn, &user.0, contract.project_id).await?;
    Ok(Json(contract))
}

// ── Contractor advance handlers ─────────────────────────────────────────────

pub async fn create_advance(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateAdvance>,
) -> AppResult<(StatusCode, Json<ContractorAdvance>)> {
    require(&user.0, "contractors:advances:create")?;

    if payload.amount_minor <= 0 {
        return Err(AppError::Validation("amount_minor must be positive".into()));
    }
    if payload.cash_account_code.is_some() == payload.wallet_id.is_some() {
        return Err(AppError::Validation(
            "provide exactly one of cash_account_code or wallet_id".into(),
        ));
    }
    if payload.cost_center_id.is_none() {
        return Err(AppError::MissingDimension);
    }

    let date = payload.advance_date.unwrap_or_else(|| Utc::now().date_naive());
    let currency = Currency::AFN;
    let amount = MoneyMinor(payload.amount_minor);

    let mut tx = state.pool.begin().await?;
    require_project_dimensions(&mut tx, &user.0, Some(payload.project_id), payload.cost_center_id).await?;

    // Serialize same-key retries before reading the unique idempotency row.
    if let Some(key) = payload.idempotency_key.as_deref() {
        let lock_key = format!(
            "yakledger:contractor-advance-idempotency:{}:{key}",
            user.0.company_id
        );
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(lock_key)
            .execute(&mut *tx)
            .await?;

        if let Some(existing) = sqlx::query_as::<_, ContractorAdvance>(
            "SELECT * FROM contractors.contractor_advance \
             WHERE company_id = $1 AND idempotency_key = $2",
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
            if existing.contractor_id != payload.contractor_id
                || existing.contract_id != payload.contract_id
                || existing.project_id != payload.project_id
                || existing.cost_center_id != payload.cost_center_id
                || existing.amount_minor != payload.amount_minor
                || payload.advance_date.is_some_and(|requested| existing.advance_date != requested)
                || existing.wallet_id != payload.wallet_id
                || existing.reference != payload.reference
                || existing_cash_code.as_deref().is_some_and(|value| value != requested_cash_code)
            {
                return Err(AppError::Conflict(
                    "idempotency key was already used for a different contractor advance".into(),
                ));
            }
            require_project_in_company(&mut tx, &user.0, existing.project_id).await?;

            let journal_id = existing.journal_id.ok_or_else(|| {
                AppError::Conflict(
                    "contractor advance idempotency record has no journal; manual reconciliation required".into(),
                )
            })?;
            let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
                "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2",
            )
            .bind(user.0.company_id)
            .bind(journal_id)
            .fetch_optional(&mut *tx)
            .await?;
            if existing.journal_source_id != Some(existing.id)
                || !journal_identity.is_some_and(|(source_type, source_id, status)| {
                    source_type.as_deref() == Some("CONTRACTOR_ADVANCE")
                        && source_id == existing.journal_source_id
                        && status == "POSTED"
                })
            {
                return Err(AppError::Conflict(
                    "contractor advance idempotency journal identity is missing or inconsistent; manual reconciliation required".into(),
                ));
            }

            let wallet_source_rows: i64 = sqlx::query_scalar(
                "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE company_id = $1 AND source_type = 'CONTRACTOR_ADVANCE' AND source_id = $2",
            )
            .bind(user.0.company_id)
            .bind(existing.id)
            .fetch_one(&mut *tx)
            .await?;
            if wallet_source_rows != (if existing.wallet_id.is_some() { 1_i64 } else { 0_i64 }) {
                return Err(AppError::Conflict(
                    "contractor advance idempotency wallet ledger cardinality does not match its source document".into(),
                ));
            }

            if let Some(wallet_id) = existing.wallet_id {
                let wallet_rows = sqlx::query_as::<_, (i64, Option<Uuid>, Option<Uuid>, Option<Uuid>, String, String)>(
                    r#"
                    SELECT wt.amount_minor, wt.journal_id, wt.project_id, wt.cost_center_id,
                           wt.transaction_type, w.wallet_type
                    FROM wallets.wallet_transaction wt
                    JOIN wallets.wallet w ON w.company_id = wt.company_id AND w.id = wt.wallet_id
                    WHERE wt.company_id = $1 AND wt.wallet_id = $2
                      AND wt.source_type = 'CONTRACTOR_ADVANCE' AND wt.source_id = $3
                    "#,
                )
                .bind(user.0.company_id)
                .bind(wallet_id)
                .bind(existing.id)
                .fetch_all(&mut *tx)
                .await?;
                if wallet_rows.len() != 1
                    || wallet_rows[0].1 != Some(journal_id)
                    || wallet_rows[0].2 != Some(existing.project_id)
                    || wallet_rows[0].3 != existing.cost_center_id
                    || wallet_rows[0].4 != "ADVANCE"
                    || !crate::routes::wallets::wallet_signed_amount_matches(
                        &wallet_rows[0].5,
                        wallet_rows[0].0,
                        existing.amount_minor,
                        true,
                    )
                {
                    return Err(AppError::Conflict(
                        "contractor advance idempotency wallet ledger does not reconcile to its source; manual reconciliation required".into(),
                    ));
                }
                crate::routes::wallets::verify_wallet_journal_totals(
                    &mut tx,
                    user.0.company_id,
                    journal_id,
                    existing.amount_minor,
                )
                .await?;
            } else {
                yl_accounting::posting::verify_source_journal_amount(
                    &mut tx,
                    user.0.company_id,
                    journal_id,
                    existing.amount_minor,
                )
                .await?;
            }

            tx.commit().await?;
            return Ok((StatusCode::OK, Json(existing)));
        }
    }

    if let Some(contract_id) = payload.contract_id {
        let contract_project = sqlx::query_scalar::<_, Uuid>(
            "SELECT project_id FROM contractors.contract WHERE company_id = $1 AND id = $2",
        )
        .bind(user.0.company_id)
        .bind(contract_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("contract {contract_id}")))?;
        if contract_project != payload.project_id {
            return Err(AppError::Validation("advance project must match its contract project".into()));
        }
    }

    let contractor = fetch_contractor(&mut tx, user.0.company_id, payload.contractor_id).await?;
    if contractor.status != "ACTIVE" {
        return Err(AppError::Conflict(format!(
            "contractor {} is {}",
            contractor.name, contractor.status
        )));
    }
    let blockers = compliance_blockers(&mut tx, user.0.company_id, contractor.id, date).await?;
    assert_compliant(&blockers)?;

    // Resolve the funding account: wallet GL account (if wallet_id) or cash/bank.
    let funding_account = if let Some(wallet_id) = payload.wallet_id {
        let wallet = sqlx::query_as::<_, (Uuid, String, String, String)>(
            "SELECT account_id, wallet_type, status, name FROM wallets.wallet \
             WHERE company_id = $1 AND id = $2 FOR UPDATE",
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
                    "wallet {} has insufficient funds ({} < {})",
                    wallet.3, balance, amount.0
                )));
            }
        }
        wallet
    } else {
        let code = payload.cash_account_code.as_deref().unwrap_or("1001");
        let acct = yl_accounting::accounts::by_code(&mut *tx, user.0.company_id, code).await?;
        yl_accounting::accounts::validate_account(&acct, user.0.company_id)?;
        (acct.id, "CASH_ACCOUNT".to_string(), "ACTIVE".to_string(), acct.name.clone())
    };

    let advance_no = yl_accounting::posting::next_sequence(
        &mut *tx,
        user.0.company_id,
        "advance",
        "ADV-",
        6,
    )
    .await?;

    let party = PartyRef::Contractor(contractor.id);
    let desc = payload
        .description
        .clone()
        .unwrap_or_else(|| format!("Advance {advance_no} to {}", contractor.name));

    let lines = vec![
        JournalLineCommand::debit(AccountRole::ContractorAdvance, amount)
            .with_dimensions(Some(payload.project_id), payload.cost_center_id)
            .with_party(Some(party.clone()))
            .with_description(desc.clone()),
        JournalLineCommand::credit_account(funding_account.0, amount)
            .with_dimensions(Some(payload.project_id), payload.cost_center_id)
            .with_party(Some(party.clone()))
            .with_description(desc.clone()),
    ];

    let advance_id = Uuid::now_v7();
    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Advance,
        posting_date: date,
        source_type: "CONTRACTOR_ADVANCE".to_string(),
        source_id: advance_id,
        reversal_of_id: None,
        description: desc.clone(),
        currency,
        lines,
    };

    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let advance = sqlx::query_as::<_, ContractorAdvance>(
        r#"
        INSERT INTO contractors.contractor_advance
            (id, company_id, contractor_id, contract_id, project_id, cost_center_id,
             advance_no, advance_date, amount_minor, recovered_minor, status,
             cash_account_id, wallet_id, journal_id, journal_source_id, reference, idempotency_key,
             created_by, posted_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, 'OPEN', $10, $11, $12, $13, $14, $15, $16, now())
        RETURNING *
        "#,
    )
    .bind(advance_id)
    .bind(user.0.company_id)
    .bind(contractor.id)
    .bind(payload.contract_id)
    .bind(payload.project_id)
    .bind(payload.cost_center_id)
    .bind(&advance_no)
    .bind(date)
    .bind(amount.0)
    .bind(funding_account.0)
    .bind(payload.wallet_id)
    .bind(journal.entry.id)
    .bind(advance_id)
    .bind(&payload.reference)
    .bind(&payload.idempotency_key)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    // Wallet ledger mirror when funded from a wallet.
    if let Some(wallet_id) = payload.wallet_id {
        // CUSTODIAL: funds spent (negative). PERSONAL: liability increases (positive).
        let signed = if funding_account.1 == "PERSONAL" { amount.0 } else { -amount.0 };
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 created_by)
            VALUES ($1, $2, 'ADVANCE', $3, $4, $5, $6, $7, 'CONTRACTOR_ADVANCE', $8, $9)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(signed)
        .bind(journal.entry.id)
        .bind(Some(payload.project_id))
        .bind(payload.cost_center_id)
        .bind(&desc)
        .bind(advance.id)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(advance)))
}

pub async fn list_advances(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ContractorQuery>,
) -> AppResult<Json<Vec<ContractorAdvance>>> {
    require(&user.0, "contractors:view")?;
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let rows = sqlx::query_as::<_, ContractorAdvance>(
        "SELECT a.* FROM contractors.contractor_advance a \
         WHERE a.company_id = $1 AND ($2::text IS NULL OR a.status = $2) \
           AND EXISTS (SELECT 1 FROM projects.project p WHERE p.company_id = a.company_id AND p.id = a.project_id) \
           AND (a.cost_center_id IS NULL OR EXISTS (SELECT 1 FROM projects.cost_center cc WHERE cc.company_id = a.company_id AND cc.id = a.cost_center_id)) \
           AND ($4::boolean OR a.project_id = ANY($5)) \
         ORDER BY advance_date DESC, advance_no DESC LIMIT $3",
    )
    .bind(user.0.company_id)
    .bind(query.status)
    .bind(limit)
    .bind(user.0.project_scope.all)
    .bind(&user.0.project_scope.ids)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn get_advance(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<ContractorAdvance>> {
    require(&user.0, "contractors:view")?;
    let row = sqlx::query_as::<_, ContractorAdvance>(
        "SELECT * FROM contractors.contractor_advance WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("advance {id}")))?;
    let mut conn = state.pool.acquire().await?;
    require_project_dimensions(&mut conn, &user.0, Some(row.project_id), row.cost_center_id).await?;
    Ok(Json(row))
}


/// Reverse an unrecovered contractor advance through its source-document workflow.
/// The advance, its recovery rows, original journal, and optional wallet mirror are
/// locked and reconciled in one transaction.
pub async fn reverse_advance(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<ContractorAdvance>> {
    require(&user.0, "contractors:advances:reverse")?;
    require_company_wide_project_scope(&user.0)?;

    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let mut tx = state.pool.begin().await?;

    let advance = sqlx::query_as::<_, ContractorAdvance>(
        "SELECT * FROM contractors.contractor_advance WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("contractor advance {id}")))?;

    require_project_dimensions(&mut tx, &user.0, Some(advance.project_id), advance.cost_center_id).await?;

    if advance.status != "OPEN" || advance.recovered_minor != 0 {
        return Err(AppError::Conflict(
            "only an open contractor advance with no recovered amount can be reversed; reverse its claims first".into(),
        ));
    }
    if advance.reversal_journal_id.is_some() || advance.reversed_at.is_some() {
        return Err(AppError::Conflict("contractor advance already has reversal identity".into()));
    }

    #[derive(sqlx::FromRow)]
    struct AdvanceRecoveryRef {
        company_id: Uuid,
        amount_minor: i64,
        reversed_at: Option<chrono::DateTime<Utc>>,
    }
    // Discover by advance_id without tenant filtering so a corrupted
    // cross-company recovery row cannot be hidden from source reversal.
    let recovery_rows = sqlx::query_as::<_, AdvanceRecoveryRef>(
        r#"
        SELECT company_id, amount_minor, reversed_at
        FROM contractors.claim_advance_recovery
        WHERE advance_id = $1
        ORDER BY company_id, claim_id, id
        FOR UPDATE
        "#,
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    if recovery_rows.iter().any(|row| {
        row.company_id != user.0.company_id || row.amount_minor <= 0
    }) {
        return Err(AppError::Conflict(
            "contractor advance recovery history contains inconsistent tenant or amount data; manual reconciliation required".into(),
        ));
    }
    if recovery_rows.iter().any(|row| row.reversed_at.is_none()) {
        return Err(AppError::Conflict(
            "contractor advance has active claim recovery records; reverse the claims first".into(),
        ));
    }

    let journal_id = advance.journal_id
        .ok_or_else(|| AppError::Conflict("contractor advance has no journal".into()))?;
    let expected_journal_source_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT journal_source_id FROM contractors.contractor_advance WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(advance.id)
    .fetch_one(&mut *tx)
    .await?;
    let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if expected_journal_source_id.is_none()
        || !journal_identity.is_some_and(|(source_type, source_id, status)| {
            source_type.as_deref() == Some("CONTRACTOR_ADVANCE")
                && source_id == expected_journal_source_id
                && status == "POSTED"
        })
    {
        return Err(AppError::Conflict(
            "contractor advance journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }

    let wallet_source_rows: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM wallets.wallet_transaction WHERE company_id = $1 AND source_type = 'CONTRACTOR_ADVANCE' AND source_id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if wallet_source_rows != (if advance.wallet_id.is_some() { 1_i64 } else { 0_i64 }) {
        return Err(AppError::Conflict(
            "contractor advance wallet ledger cardinality does not match its source document".into(),
        ));
    }

    let wallet_original = if let Some(wallet_id) = advance.wallet_id {
        let rows = sqlx::query_as::<_, (i64, Option<Uuid>, Option<Uuid>, Option<Uuid>, String, String, Uuid)>(
            r#"
            SELECT wt.amount_minor, wt.journal_id, wt.project_id, wt.cost_center_id,
                   wt.description, w.wallet_type, wt.id
            FROM wallets.wallet_transaction wt
            JOIN wallets.wallet w ON w.company_id = wt.company_id AND w.id = wt.wallet_id
            WHERE wt.company_id = $1 AND wt.wallet_id = $2
              AND wt.transaction_type = 'ADVANCE'
              AND wt.source_type = 'CONTRACTOR_ADVANCE'
              AND wt.source_id = $3
            FOR UPDATE OF wt
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
        if rows.len() != 1
            || rows[0].1 != Some(journal_id)
            || !crate::routes::wallets::wallet_signed_amount_matches(
                &rows[0].5, rows[0].0, advance.amount_minor, true,
            )
            || rows[0].2 != Some(advance.project_id)
            || rows[0].3 != advance.cost_center_id
        {
            return Err(AppError::Conflict(
                "contractor advance wallet ledger does not reconcile to the source journal, amount, project, and cost center".into(),
            ));
        }
        Some((wallet_id, rows.into_iter().next().expect("one wallet row")))
    } else {
        None
    };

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

    if let Some((wallet_id, original)) = wallet_original {
        let reversal_amount = original.0.checked_neg()
            .ok_or_else(|| AppError::Validation("contractor advance wallet reversal amount overflow".into()))?;
        sqlx::query(
            r#"
            INSERT INTO wallets.wallet_transaction
                (company_id, wallet_id, transaction_type, amount_minor, journal_id,
                 project_id, cost_center_id, description, source_type, source_id,
                 reversal_of_transaction_id, created_by)
            VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7, 'CONTRACTOR_ADVANCE_REVERSAL', $8, $9, $10)
            "#,
        )
        .bind(user.0.company_id)
        .bind(wallet_id)
        .bind(reversal_amount)
        .bind(reversal.entry.id)
        .bind(original.2)
        .bind(original.3)
        .bind(format!("Reversal of contractor advance {} — {}", advance.advance_no, reason))
        .bind(advance.id)
        .bind(original.6)
        .bind(user.0.user_id)
        .execute(&mut *tx)
        .await?;
    }

    let updated = sqlx::query_as::<_, ContractorAdvance>(
        r#"
        UPDATE contractors.contractor_advance
        SET status = 'REVERSED', reversal_journal_id = $3,
            reversed_at = now(), reversal_reason = $4, version = version + 1
        WHERE company_id = $1 AND id = $2 AND status = 'OPEN'
          AND recovered_minor = 0 AND reversal_journal_id IS NULL AND reversed_at IS NULL
        RETURNING *
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("contractor advance changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'CONTRACTOR_ADVANCE_REVERSED', 'CONTRACTOR_ADVANCE', $3,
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
