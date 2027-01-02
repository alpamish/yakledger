//! Procurement: suppliers, purchase orders, goods receipts, and supplier
//! invoices.
//!
//! A goods receipt posts `Dr inventory / Cr GR/IR clearing`. A supplier invoice
//! clears GR/IR (`Dr GR/IR / Cr AP supplier`) for PO invoices, or books the
//! expense directly for non-PO invoices. Supplier invoices are matched against
//! received value with a configurable tolerance before they can be posted.

use std::collections::BTreeMap;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};
use yl_core::{Currency, MoneyMinor};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType, PartyRef};

use crate::app::AppState;
use crate::auth_ext::{require, require_company_wide_project_scope, validate_project_dimensions_in_company, CurrentUser};
use crate::routes::inventory::{
    insert_move, inventory_role_for_item, item_by_id, lock_item, round_minor, stock_balance,
    NewStockMove,
};
use crate::routes::journals::ReverseJournal;

/// A goods receipt can only be reversed while its full quantity remains on hand.
fn cumulative_receipt_quantity(
    already_requested: Decimal,
    requested: Decimal,
    remaining: Decimal,
) -> AppResult<Decimal> {
    let cumulative = already_requested.checked_add(requested).ok_or_else(|| {
        AppError::Validation("cumulative receipt quantity overflow".to_string())
    })?;
    if cumulative > remaining {
        return Err(AppError::Conflict(format!(
            "cumulative receipt quantity {cumulative} exceeds remaining {remaining} on the purchase order line"
        )));
    }
    Ok(cumulative)
}

fn resolved_receipt_line_dimensions(
    line_project: Option<Uuid>,
    line_cost_center: Option<Uuid>,
    default_project: Option<Uuid>,
    default_cost_center: Option<Uuid>,
) -> (Option<Uuid>, Option<Uuid>) {
    match (line_project, line_cost_center) {
        (None, None) => (default_project, default_cost_center),
        dimensions => dimensions,
    }
}

fn receipt_source_movement_is_valid(
    journal_matches: bool,
    movement_type: &str,
    quantity: Decimal,
    value_minor: i64,
) -> bool {
    journal_matches
        && movement_type == "RECEIPT"
        && quantity > Decimal::ZERO
        && value_minor >= 0
}

fn ensure_receipt_quantity_available(on_hand: Decimal, receipt_quantity: Decimal) -> AppResult<()> {
    if on_hand < receipt_quantity {
        return Err(AppError::Conflict(format!(
            "cannot reverse goods receipt: {receipt_quantity} units must be removed, but only {on_hand} remain on hand"
        )));
    }
    Ok(())
}

fn ensure_po_line_receipt_available(received: Decimal, required: Decimal) -> AppResult<()> {
    if required <= Decimal::ZERO || received < required {
        return Err(AppError::Conflict(
            "purchase-order received quantity does not reconcile with the goods receipt; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

/// A receipt reversal must not remove value already reserved by a matched or
/// posted supplier invoice. Receipt-level allocation is not yet modeled, so
/// enforce coverage across the remaining posted receipts for the PO.
fn ensure_reversal_preserves_invoice_coverage(
    remaining_received_minor: Decimal,
    reserved_invoice_minor: Decimal,
) -> AppResult<()> {
    if reserved_invoice_minor > remaining_received_minor {
        return Err(AppError::Conflict(format!(
            "cannot reverse goods receipt: remaining posted receipts cover {remaining_received_minor} minor units, but matched or posted supplier invoices reserve {reserved_invoice_minor}"
        )));
    }
    Ok(())
}

async fn ensure_po_invoice_coverage_after_receipt_reversal(
    conn: &mut PgConnection,
    company_id: Uuid,
    po_id: Uuid,
    receipt_id: Uuid,
) -> AppResult<()> {
    let (remaining_received, reserved_invoices): (Decimal, Decimal) = sqlx::query_as(
        r#"
        SELECT
            COALESCE((
                SELECT SUM(total_value_minor)::numeric
                FROM procurement.goods_receipt
                WHERE company_id = $1 AND po_id = $2
                  AND id <> $3 AND status = 'POSTED'
            ), 0)::numeric,
            COALESCE((
                SELECT SUM(subtotal_minor)::numeric
                FROM procurement.supplier_invoice
                WHERE company_id = $1 AND po_id = $2
                  AND status IN ('MATCHED', 'POSTED')
            ), 0)::numeric
        "#,
    )
    .bind(company_id)
    .bind(po_id)
    .bind(receipt_id)
    .fetch_one(&mut *conn)
    .await?;
    ensure_reversal_preserves_invoice_coverage(remaining_received, reserved_invoices)
}

// ── Models ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Supplier {
    pub id: Uuid,
    pub company_id: Uuid,
    pub code: String,
    pub name: String,
    pub contact_person: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub tax_id: Option<String>,
    pub address: Option<String>,
    pub payment_term_days: i32,
    pub status: String,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

const SUPPLIER_COLUMNS: &str = "id, company_id, code, name, contact_person, phone, email, \
    tax_id, address, payment_term_days, status, notes, created_at, updated_at, version";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PurchaseOrder {
    pub id: Uuid,
    pub company_id: Uuid,
    pub po_no: String,
    pub supplier_id: Uuid,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub order_date: NaiveDate,
    pub expected_date: Option<NaiveDate>,
    pub status: String,
    pub currency: String,
    pub subtotal_minor: i64,
    pub tax_minor: i64,
    pub total_minor: i64,
    pub notes: Option<String>,
    pub approved_by: Option<Uuid>,
    pub approved_at: Option<DateTime<Utc>>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

const PO_COLUMNS: &str = "id, company_id, po_no, supplier_id, project_id, cost_center_id, \
    order_date, expected_date, status, currency, subtotal_minor, tax_minor, total_minor, \
    notes, approved_by, approved_at, created_by, created_at, updated_at, version";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PurchaseOrderLine {
    pub id: Uuid,
    pub company_id: Uuid,
    pub po_id: Uuid,
    pub line_no: i32,
    pub item_id: Option<Uuid>,
    pub description: String,
    pub quantity: Decimal,
    pub unit_price: Decimal,
    pub line_total_minor: i64,
    pub received_quantity: Decimal,
    pub expense_account_id: Option<Uuid>,
}

const PO_LINE_COLUMNS: &str = "id, company_id, po_id, line_no, item_id, description, quantity, \
    unit_price, line_total_minor, received_quantity, expense_account_id";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct GoodsReceipt {
    pub id: Uuid,
    pub company_id: Uuid,
    pub grn_no: String,
    pub supplier_id: Uuid,
    pub po_id: Option<Uuid>,
    pub warehouse_id: Uuid,
    pub receipt_date: NaiveDate,
    pub status: String,
    pub total_value_minor: i64,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub notes: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub version: i32,
}

const GRN_COLUMNS: &str = "id, company_id, grn_no, supplier_id, po_id, warehouse_id, \
    receipt_date, status, total_value_minor, journal_id, reversal_journal_id, reversed_at, reversal_reason, notes, created_by, created_at, version";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct GoodsReceiptLine {
    pub id: Uuid,
    pub company_id: Uuid,
    pub grn_id: Uuid,
    pub po_line_id: Option<Uuid>,
    pub item_id: Uuid,
    pub quantity: Decimal,
    pub unit_cost: Decimal,
    pub value_minor: i64,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
}

const GRN_LINE_COLUMNS: &str = "id, company_id, grn_id, po_line_id, item_id, quantity, \
    unit_cost, value_minor, project_id, cost_center_id";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct SupplierInvoice {
    pub id: Uuid,
    pub company_id: Uuid,
    pub invoice_no: String,
    pub supplier_invoice_no: String,
    pub supplier_id: Uuid,
    pub po_id: Option<Uuid>,
    pub invoice_date: NaiveDate,
    pub due_date: Option<NaiveDate>,
    pub status: String,
    pub subtotal_minor: i64,
    pub tax_minor: i64,
    pub total_minor: i64,
    pub paid_minor: i64,
    pub tolerance_percent: Decimal,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub notes: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub posted_at: Option<DateTime<Utc>>,
    pub version: i32,
}

const INVOICE_COLUMNS: &str = "id, company_id, invoice_no, supplier_invoice_no, supplier_id, \
    po_id, invoice_date, due_date, status, subtotal_minor, tax_minor, total_minor, paid_minor, \
    tolerance_percent, journal_id, reversal_journal_id, reversed_at, reversal_reason, notes, created_by, created_at, posted_at, version";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct SupplierInvoiceLine {
    pub id: Uuid,
    pub company_id: Uuid,
    pub invoice_id: Uuid,
    pub line_no: i32,
    pub item_id: Option<Uuid>,
    pub description: String,
    pub quantity: Decimal,
    pub unit_price: Decimal,
    pub amount_minor: i64,
    pub expense_account_id: Option<Uuid>,
}

const INVOICE_LINE_COLUMNS: &str = "id, company_id, invoice_id, line_no, item_id, description, \
    quantity, unit_price, amount_minor, expense_account_id";

// ── Helpers ─────────────────────────────────────────────────────────────────

async fn supplier_by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<Supplier> {
    sqlx::query_as::<_, Supplier>(&format!(
        "SELECT {SUPPLIER_COLUMNS} FROM procurement.supplier \
         WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("supplier {id}")))
}

async fn po_by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<PurchaseOrder> {
    sqlx::query_as::<_, PurchaseOrder>(&format!(
        "SELECT {PO_COLUMNS} FROM procurement.purchase_order \
         WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("purchase order {id}")))
}

async fn po_lines(
    conn: &mut PgConnection,
    company_id: Uuid,
    po_id: Uuid,
) -> AppResult<Vec<PurchaseOrderLine>> {
    Ok(sqlx::query_as::<_, PurchaseOrderLine>(&format!(
        "SELECT {PO_LINE_COLUMNS} FROM procurement.purchase_order_line \
         WHERE company_id = $1 AND po_id = $2 ORDER BY line_no"
    ))
    .bind(company_id)
    .bind(po_id)
    .fetch_all(&mut *conn)
    .await?)
}

async fn grn_by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<GoodsReceipt> {
    sqlx::query_as::<_, GoodsReceipt>(&format!(
        "SELECT {GRN_COLUMNS} FROM procurement.goods_receipt \
         WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("goods receipt {id}")))
}

async fn grn_lines(
    conn: &mut PgConnection,
    company_id: Uuid,
    grn_id: Uuid,
) -> AppResult<Vec<GoodsReceiptLine>> {
    Ok(sqlx::query_as::<_, GoodsReceiptLine>(&format!(
        "SELECT {GRN_LINE_COLUMNS} FROM procurement.goods_receipt_line \
         WHERE company_id = $1 AND grn_id = $2 ORDER BY id"
    ))
    .bind(company_id)
    .bind(grn_id)
    .fetch_all(&mut *conn)
    .await?)
}

async fn invoice_by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<SupplierInvoice> {
    sqlx::query_as::<_, SupplierInvoice>(&format!(
        "SELECT {INVOICE_COLUMNS} FROM procurement.supplier_invoice \
         WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("supplier invoice {id}")))
}

async fn invoice_lines(
    conn: &mut PgConnection,
    company_id: Uuid,
    invoice_id: Uuid,
) -> AppResult<Vec<SupplierInvoiceLine>> {
    Ok(sqlx::query_as::<_, SupplierInvoiceLine>(&format!(
        "SELECT {INVOICE_LINE_COLUMNS} FROM procurement.supplier_invoice_line \
         WHERE company_id = $1 AND invoice_id = $2 ORDER BY line_no"
    ))
    .bind(company_id)
    .bind(invoice_id)
    .fetch_all(&mut *conn)
    .await?)
}

async fn refresh_po_status(
    conn: &mut PgConnection,
    company_id: Uuid,
    po_id: Uuid,
) -> AppResult<()> {
    let (remaining, received_any) = sqlx::query_as::<_, (i64, bool)>(
        r#"
        SELECT COUNT(*) FILTER (WHERE received_quantity < quantity),
               BOOL_OR(received_quantity > 0)
        FROM procurement.purchase_order_line
        WHERE company_id = $1 AND po_id = $2
        "#,
    )
    .bind(company_id)
    .bind(po_id)
    .fetch_one(&mut *conn)
    .await?;
    let status = if remaining == 0 {
        "RECEIVED"
    } else if received_any {
        "PARTIALLY_RECEIVED"
    } else {
        "APPROVED"
    };
    sqlx::query(
        "UPDATE procurement.purchase_order SET status = $3, updated_at = now(), \
         version = version + 1 WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(po_id)
    .bind(status)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Reject separate PO invoice tax until an input-tax account is configured.
fn validate_po_invoice_tax(po_id: Option<Uuid>, tax_minor: i64) -> AppResult<()> {
    if po_id.is_some() && tax_minor != 0 {
        return Err(AppError::Validation(
            "separate tax on purchase-order invoices is not supported until an input-tax account is configured"
                .to_string(),
        ));
    }
    Ok(())
}

async fn uninvoiced_received_value(
    conn: &mut PgConnection,
    company_id: Uuid,
    po_id: Uuid,
    exclude_invoice: Option<Uuid>,
) -> AppResult<i64> {
    let received: Option<i64> = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(total_value_minor), 0)::bigint
        FROM procurement.goods_receipt
        WHERE company_id = $1 AND po_id = $2 AND status = 'POSTED'
        "#,
    )
    .bind(company_id)
    .bind(po_id)
    .fetch_one(&mut *conn)
    .await?;
    let invoiced: Option<i64> = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(subtotal_minor), 0)::bigint
        FROM procurement.supplier_invoice
        WHERE company_id = $1 AND po_id = $2
          AND status IN ('MATCHED', 'POSTED')
          AND ($3::uuid IS NULL OR id <> $3)
        "#,
    )
    .bind(company_id)
    .bind(po_id)
    .bind(exclude_invoice)
    .fetch_one(&mut *conn)
    .await?;
    Ok(received.unwrap_or(0) - invoiced.unwrap_or(0))
}

/// Default dimensions for a document header.
async fn header_dimensions(
    conn: &mut PgConnection,
    company_id: Uuid,
    project_id: Option<Uuid>,
    cost_center_id: Option<Uuid>,
) -> AppResult<(Option<Uuid>, Option<Uuid>)> {
    validate_project_dimensions_in_company(conn, company_id, project_id, cost_center_id).await?;
    if project_id.is_none() && cost_center_id.is_none() {
        let default_cost_center = crate::routes::wallets::default_cost_center(&mut *conn, company_id).await?;
        validate_project_dimensions_in_company(conn, company_id, None, Some(default_cost_center)).await?;
        Ok((None, Some(default_cost_center)))
    } else {
        Ok((project_id, cost_center_id))
    }
}

// ── Suppliers ───────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateSupplier {
    pub code: Option<String>,
    pub name: String,
    pub contact_person: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub tax_id: Option<String>,
    pub address: Option<String>,
    pub payment_term_days: Option<i32>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateSupplier {
    pub name: Option<String>,
    pub contact_person: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub tax_id: Option<String>,
    pub address: Option<String>,
    pub payment_term_days: Option<i32>,
    pub status: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SupplierQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
}

pub async fn list_suppliers(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<SupplierQuery>,
) -> AppResult<Json<Vec<Supplier>>> {
    require(&user.0, "suppliers:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(200).clamp(1, 500);
    let rows = sqlx::query_as::<_, Supplier>(&format!(
        "SELECT {SUPPLIER_COLUMNS} FROM procurement.supplier \
         WHERE company_id = $1 AND ($2::text IS NULL OR status = $2) \
         ORDER BY code LIMIT $3"
    ))
    .bind(user.0.company_id)
    .bind(query.status.map(|s| s.to_ascii_uppercase()))
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_supplier(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateSupplier>,
) -> AppResult<(StatusCode, Json<Supplier>)> {
    require(&user.0, "suppliers:create")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.name.trim().is_empty() {
        return Err(AppError::Validation("name is required".to_string()));
    }
    let mut tx = state.pool.begin().await?;
    let code = match payload.code {
        Some(code) => code,
        None => {
            yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "supplier", "SUP-", 4)
                .await?
        }
    };
    let supplier = sqlx::query_as::<_, Supplier>(&format!(
        "INSERT INTO procurement.supplier \
            (company_id, code, name, contact_person, phone, email, tax_id, address, \
             payment_term_days, notes) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) \
         RETURNING {SUPPLIER_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&code)
    .bind(&payload.name)
    .bind(&payload.contact_person)
    .bind(&payload.phone)
    .bind(&payload.email)
    .bind(&payload.tax_id)
    .bind(&payload.address)
    .bind(payload.payment_term_days.unwrap_or(30))
    .bind(&payload.notes)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(supplier)))
}

pub async fn get_supplier(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Supplier>> {
    require(&user.0, "suppliers:view")?;

    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(supplier_by_id(&mut conn, user.0.company_id, id).await?))
}

pub async fn update_supplier(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<UpdateSupplier>,
) -> AppResult<Json<Supplier>> {
    require(&user.0, "suppliers:edit")?;

    require_company_wide_project_scope(&user.0)?;
    let status = payload.status.map(|s| s.to_ascii_uppercase());
    if let Some(status) = status.as_deref() {
        if !matches!(status, "ACTIVE" | "INACTIVE" | "BLOCKED") {
            return Err(AppError::Validation(format!("unknown status {status}")));
        }
    }
    let supplier = sqlx::query_as::<_, Supplier>(&format!(
        "UPDATE procurement.supplier SET \
            name = COALESCE($3, name), \
            contact_person = COALESCE($4, contact_person), \
            phone = COALESCE($5, phone), \
            email = COALESCE($6, email), \
            tax_id = COALESCE($7, tax_id), \
            address = COALESCE($8, address), \
            payment_term_days = COALESCE($9, payment_term_days), \
            status = COALESCE($10, status), \
            notes = COALESCE($11, notes), \
            updated_at = now(), version = version + 1 \
         WHERE company_id = $1 AND id = $2 RETURNING {SUPPLIER_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(payload.name)
    .bind(payload.contact_person)
    .bind(payload.phone)
    .bind(payload.email)
    .bind(payload.tax_id)
    .bind(payload.address)
    .bind(payload.payment_term_days)
    .bind(status)
    .bind(payload.notes)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("supplier {id}")))?;
    Ok(Json(supplier))
}

// ── Purchase orders ─────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct PurchaseOrderLineInput {
    pub item_id: Option<Uuid>,
    pub description: String,
    pub quantity: Decimal,
    pub unit_price: Decimal,
    pub expense_account_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct CreatePurchaseOrder {
    pub supplier_id: Uuid,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub order_date: Option<NaiveDate>,
    pub expected_date: Option<NaiveDate>,
    pub currency: Option<String>,
    pub tax_minor: Option<i64>,
    pub notes: Option<String>,
    pub lines: Vec<PurchaseOrderLineInput>,
}

#[derive(Debug, Deserialize)]
pub struct PoQuery {
    pub supplier_id: Option<Uuid>,
    pub status: Option<String>,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub limit: Option<i64>,
}

pub async fn list_purchase_orders(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<PoQuery>,
) -> AppResult<Json<Vec<PurchaseOrder>>> {
    require(&user.0, "procurement:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(200).clamp(1, 500);
    let rows = sqlx::query_as::<_, PurchaseOrder>(&format!(
        "SELECT {PO_COLUMNS} FROM procurement.purchase_order \
         WHERE company_id = $1 \
           AND ($2::uuid IS NULL OR supplier_id = $2) \
           AND ($3::text IS NULL OR status = $3) \
           AND ($4::date IS NULL OR order_date >= $4) \
           AND ($5::date IS NULL OR order_date <= $5) \
         ORDER BY order_date DESC, po_no DESC LIMIT $6"
    ))
    .bind(user.0.company_id)
    .bind(query.supplier_id)
    .bind(query.status.map(|s| s.to_ascii_uppercase()))
    .bind(query.from)
    .bind(query.to)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_purchase_order(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreatePurchaseOrder>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    require(&user.0, "procurement:purchaseOrders:create")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.lines.is_empty() {
        return Err(AppError::Validation("a purchase order needs at least one line".to_string()));
    }
    let order_date = payload.order_date.unwrap_or_else(|| Utc::now().date_naive());
    if payload.project_id.is_none() && payload.cost_center_id.is_none() {
        return Err(AppError::MissingDimension);
    }
    let currency = payload
        .currency
        .as_deref()
        .and_then(Currency::from_code)
        .unwrap_or(Currency::AFN);

    let mut tx = state.pool.begin().await?;
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, payload.project_id, payload.cost_center_id).await?;
    let supplier = supplier_by_id(&mut tx, user.0.company_id, payload.supplier_id).await?;
    if supplier.status != "ACTIVE" {
        return Err(AppError::Conflict(format!(
            "supplier {} is {}",
            supplier.name, supplier.status
        )));
    }

    let mut computed = Vec::with_capacity(payload.lines.len());
    for line in &payload.lines {
        if line.quantity <= Decimal::ZERO {
            return Err(AppError::Validation("line quantity must be positive".to_string()));
        }
        if line.unit_price < Decimal::ZERO {
            return Err(AppError::Validation("line unit_price cannot be negative".to_string()));
        }
        let line_total = round_minor(
            line.quantity * line.unit_price * Decimal::from(currency.minor_per_unit()),
        )?;
        if line_total <= 0 {
            return Err(AppError::Validation("line total must be positive".to_string()));
        }
        computed.push((line, line_total));
    }
    let subtotal: i64 = computed
        .iter()
        .try_fold(0i64, |acc, (_, total)| acc.checked_add(*total))
        .ok_or_else(|| AppError::Validation("purchase order total overflow".to_string()))?;
    let tax = payload.tax_minor.unwrap_or(0);
    if tax < 0 {
        return Err(AppError::Validation("tax_minor cannot be negative".to_string()));
    }
    let total = subtotal
        .checked_add(tax)
        .ok_or_else(|| AppError::Validation("purchase order total overflow".to_string()))?;

    let po_no =
        yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "purchase_order", "PO-", 5)
            .await?;
    let po = sqlx::query_as::<_, PurchaseOrder>(&format!(
        "INSERT INTO procurement.purchase_order \
            (company_id, po_no, supplier_id, project_id, cost_center_id, order_date, \
             expected_date, currency, subtotal_minor, tax_minor, total_minor, notes, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) \
         RETURNING {PO_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&po_no)
    .bind(payload.supplier_id)
    .bind(payload.project_id)
    .bind(payload.cost_center_id)
    .bind(order_date)
    .bind(payload.expected_date)
    .bind(currency.code())
    .bind(subtotal)
    .bind(tax)
    .bind(total)
    .bind(&payload.notes)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    for (index, (line, line_total)) in computed.iter().enumerate() {
        sqlx::query(
            "INSERT INTO procurement.purchase_order_line \
                (company_id, po_id, line_no, item_id, description, quantity, unit_price, \
                 line_total_minor, expense_account_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(user.0.company_id)
        .bind(po.id)
        .bind((index + 1) as i32)
        .bind(line.item_id)
        .bind(&line.description)
        .bind(line.quantity)
        .bind(line.unit_price)
        .bind(*line_total)
        .bind(line.expense_account_id)
        .execute(&mut *tx)
        .await?;
    }

    let lines = po_lines(&mut tx, user.0.company_id, po.id).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({ "purchase_order": po, "lines": lines })),
    ))
}

pub async fn get_purchase_order(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "procurement:view")?;

    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let po = po_by_id(&mut conn, user.0.company_id, id).await?;
    let lines = po_lines(&mut conn, user.0.company_id, id).await?;
    Ok(Json(serde_json::json!({ "purchase_order": po, "lines": lines })))
}

pub async fn approve_purchase_order(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<PurchaseOrder>> {
    require(&user.0, "procurement:approve")?;

    require_company_wide_project_scope(&user.0)?;
    let mut tx = state.pool.begin().await?;
    let po = sqlx::query_as::<_, PurchaseOrder>(&format!(
        "SELECT {PO_COLUMNS} FROM procurement.purchase_order \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("purchase order {id}")))?;
    if po.status != "DRAFT" {
        return Err(AppError::Conflict(format!(
            "purchase order {} is {} and cannot be approved",
            po.po_no, po.status
        )));
    }
    let po = sqlx::query_as::<_, PurchaseOrder>(&format!(
        "UPDATE procurement.purchase_order \
         SET status = 'APPROVED', approved_by = $3, approved_at = now(), \
             updated_at = now(), version = version + 1 \
         WHERE company_id = $1 AND id = $2 RETURNING {PO_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(po))
}

// ── Goods receipts ──────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct ReceiptLineInput {
    pub po_line_id: Uuid,
    pub item_id: Option<Uuid>,
    pub quantity: Decimal,
    pub unit_cost: Option<Decimal>,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct CreateGoodsReceipt {
    pub po_id: Uuid,
    pub warehouse_id: Uuid,
    pub receipt_date: Option<NaiveDate>,
    pub notes: Option<String>,
    pub lines: Vec<ReceiptLineInput>,
}

#[derive(Debug, Deserialize)]
pub struct GrnQuery {
    pub po_id: Option<Uuid>,
    pub supplier_id: Option<Uuid>,
    pub status: Option<String>,
    pub limit: Option<i64>,
}

pub async fn list_goods_receipts(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<GrnQuery>,
) -> AppResult<Json<Vec<GoodsReceipt>>> {
    require(&user.0, "procurement:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(200).clamp(1, 500);
    let rows = sqlx::query_as::<_, GoodsReceipt>(&format!(
        "SELECT {GRN_COLUMNS} FROM procurement.goods_receipt \
         WHERE company_id = $1 \
           AND ($2::uuid IS NULL OR po_id = $2) \
           AND ($3::uuid IS NULL OR supplier_id = $3) \
           AND ($4::text IS NULL OR status = $4) \
         ORDER BY receipt_date DESC, grn_no DESC LIMIT $5"
    ))
    .bind(user.0.company_id)
    .bind(query.po_id)
    .bind(query.supplier_id)
    .bind(query.status)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_goods_receipt(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateGoodsReceipt>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    require(&user.0, "procurement:goodsReceipts:create")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.lines.is_empty() {
        return Err(AppError::Validation("a goods receipt needs at least one line".to_string()));
    }
    let receipt_date = payload.receipt_date.unwrap_or_else(|| Utc::now().date_naive());

    let mut tx = state.pool.begin().await?;
    let po = sqlx::query_as::<_, PurchaseOrder>(&format!(
        "SELECT {PO_COLUMNS} FROM procurement.purchase_order \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(payload.po_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("purchase order {}", payload.po_id)))?;
    if !matches!(po.status.as_str(), "APPROVED" | "PARTIALLY_RECEIVED") {
        return Err(AppError::Conflict(format!(
            "purchase order {} is {} and cannot receive goods",
            po.po_no, po.status
        )));
    }
    let rate_factor = Decimal::from(
        Currency::from_code(&po.currency)
            .unwrap_or(Currency::AFN)
            .minor_per_unit(),
    );

    // Prepare and validate lines, resolving the stock item for each PO line.
    struct PreparedLine {
        po_line_id: Uuid,
        item_id: Uuid,
        inventory_role: String,
        quantity: Decimal,
        unit_cost: Decimal,
        value_minor: i64,
        project_id: Option<Uuid>,
        cost_center_id: Option<Uuid>,
    }
    let mut prepared: Vec<PreparedLine> = Vec::with_capacity(payload.lines.len());
    let mut requested_by_po_line: BTreeMap<Uuid, Decimal> = BTreeMap::new();
    for input in &payload.lines {
        if input.quantity <= Decimal::ZERO {
            return Err(AppError::Validation("received quantity must be positive".to_string()));
        }
        let line = sqlx::query_as::<_, PurchaseOrderLine>(&format!(
            "SELECT {PO_LINE_COLUMNS} FROM procurement.purchase_order_line \
             WHERE company_id = $1 AND po_id = $2 AND id = $3 FOR UPDATE"
        ))
        .bind(user.0.company_id)
        .bind(po.id)
        .bind(input.po_line_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("purchase order line {}", input.po_line_id)))?;
        let item_id = input.item_id.or(line.item_id).ok_or_else(|| {
            AppError::Validation(format!(
                "line {} has no stock item; set item_id on the receipt",
                line.line_no
            ))
        })?;
        let item = item_by_id(&mut tx, user.0.company_id, item_id).await?;
        if let Some(expected) = line.item_id {
            if expected != item_id {
                return Err(AppError::Validation(format!(
                    "receipt item does not match purchase order line {}",
                    line.line_no
                )));
            }
        }
        let remaining = line.quantity - line.received_quantity;
        let already_requested = requested_by_po_line
            .get(&line.id)
            .copied()
            .unwrap_or(Decimal::ZERO);
        let cumulative = cumulative_receipt_quantity(
            already_requested,
            input.quantity,
            remaining,
        )
        .map_err(|error| match error {
            AppError::Conflict(_) => AppError::Conflict(format!(
                "receipt quantities exceed remaining {} on purchase order line {}",
                remaining, line.line_no
            )),
            other => other,
        })?;
        requested_by_po_line.insert(line.id, cumulative);
        let unit_cost = input.unit_cost.unwrap_or(line.unit_price);
        if unit_cost < Decimal::ZERO {
            return Err(AppError::Validation("unit_cost cannot be negative".to_string()));
        }
        let value = round_minor(input.quantity * unit_cost * rate_factor)?;
        if value <= 0 {
            return Err(AppError::Validation("receipt value must be positive".to_string()));
        }
        let project_id = input.project_id.or(po.project_id);
        let cost_center_id = input.cost_center_id.or(po.cost_center_id);
        validate_project_dimensions_in_company(&mut tx, user.0.company_id, project_id, cost_center_id).await?;
        prepared.push(PreparedLine {
            po_line_id: line.id,
            item_id,
            inventory_role: item.inventory_role,
            quantity: input.quantity,
            unit_cost,
            value_minor: value,
            project_id,
            cost_center_id,
        });
    }

    // Stock issues and receipt reversals serialize on the item row before
    // reading or changing inventory valuation. Goods receipts must participate
    // in the same lock protocol so a concurrent issue cannot calculate its
    // weighted-average cost from a snapshot that omits an in-flight receipt.
    // Sort and deduplicate to keep multi-item receipts on a stable lock order.
    let mut item_ids: Vec<Uuid> = prepared.iter().map(|line| line.item_id).collect();
    item_ids.sort_unstable();
    item_ids.dedup();
    for item_id in item_ids {
        lock_item(&mut tx, user.0.company_id, item_id).await?;
    }
    // The item details were initially read while validating PO lines, before
    // the item locks were acquired. Refresh the posting role under those locks
    // so a concurrent inventory-role update cannot leave the receipt journal
    // mapped to a stale control account.
    for line in &mut prepared {
        let item = item_by_id(&mut tx, user.0.company_id, line.item_id).await?;
        line.inventory_role = item.inventory_role;
    }

    let total_value: i64 = prepared
        .iter()
        .try_fold(0i64, |acc, line| acc.checked_add(line.value_minor))
        .ok_or_else(|| AppError::Validation("receipt total overflow".to_string()))?;
    let (default_project, default_cc) =
        header_dimensions(&mut tx, user.0.company_id, po.project_id, po.cost_center_id).await?;

    let grn_no = yl_accounting::posting::next_sequence(
        &mut tx,
        user.0.company_id,
        "goods_receipt",
        "GRN-",
        5,
    )
    .await?;
    let grn = sqlx::query_as::<_, GoodsReceipt>(&format!(
        "INSERT INTO procurement.goods_receipt \
            (company_id, grn_no, supplier_id, po_id, warehouse_id, receipt_date, \
             total_value_minor, notes, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING {GRN_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&grn_no)
    .bind(po.supplier_id)
    .bind(po.id)
    .bind(payload.warehouse_id)
    .bind(receipt_date)
    .bind(total_value)
    .bind(&payload.notes)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let description = format!("Goods receipt {grn_no} — PO {}", po.po_no);
    let mut journal_lines = Vec::new();
    for line in &prepared {
        let dims = match (line.project_id, line.cost_center_id) {
            (None, None) => (default_project, default_cc),
            other => other,
        };
        sqlx::query(
            "INSERT INTO procurement.goods_receipt_line \
                (company_id, grn_id, po_line_id, item_id, quantity, unit_cost, value_minor, \
                 project_id, cost_center_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(user.0.company_id)
        .bind(grn.id)
        .bind(line.po_line_id)
        .bind(line.item_id)
        .bind(line.quantity)
        .bind(line.unit_cost)
        .bind(line.value_minor)
        .bind(dims.0)
        .bind(dims.1)
        .execute(&mut *tx)
        .await?;

        journal_lines.push(
            JournalLineCommand::debit(
                inventory_role_for_item(&line.inventory_role),
                MoneyMinor(line.value_minor),
            )
            .with_dimensions(dims.0, dims.1)
            .with_party(Some(PartyRef::Supplier(po.supplier_id)))
            .with_description(description.clone()),
        );
    }
    journal_lines.push(
        JournalLineCommand::credit(AccountRole::GrIrClearing, MoneyMinor(total_value))
            .with_dimensions(default_project, default_cc)
            .with_party(Some(PartyRef::Supplier(po.supplier_id)))
            .with_description(description.clone()),
    );

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Stock,
        posting_date: receipt_date,
        source_type: "GOODS_RECEIPT".to_string(),
        source_id: grn.id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines: journal_lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    for line in &prepared {
        sqlx::query(
            "UPDATE procurement.purchase_order_line \
             SET received_quantity = received_quantity + $3 \
             WHERE company_id = $1 AND id = $2",
        )
        .bind(user.0.company_id)
        .bind(line.po_line_id)
        .bind(line.quantity)
        .execute(&mut *tx)
        .await?;
        insert_move(
            &mut tx,
            user.0.company_id,
            NewStockMove {
                move_date: receipt_date,
                item_id: line.item_id,
                warehouse_id: payload.warehouse_id,
                movement_type: "RECEIPT",
                quantity: line.quantity,
                unit_cost: Some(line.unit_cost),
                value_minor: line.value_minor,
                project_id: line.project_id.or(default_project),
                cost_center_id: line.cost_center_id.or(default_cc),
                journal_id: journal.entry.id,
                source_type: "GOODS_RECEIPT",
                source_id: grn.id,
                idempotency_key: None,
                request_fingerprint: None,
                description: &description,
                created_by: user.0.user_id,
            },
        )
        .await?;
    }

    sqlx::query(
        "UPDATE procurement.goods_receipt SET journal_id = $3 WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(grn.id)
    .bind(journal.entry.id)
    .execute(&mut *tx)
    .await?;
    refresh_po_status(&mut tx, user.0.company_id, po.id).await?;

    let grn = grn_by_id(&mut tx, user.0.company_id, grn.id).await?;
    let foreign_receipt_lines: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM procurement.goods_receipt_line WHERE grn_id = $1 AND company_id <> $2",
    )
    .bind(grn.id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_receipt_lines > 0 {
        return Err(AppError::Conflict(
            "goods receipt has cross-company source lines; manual reconciliation required".into(),
        ));
    }
    let lines = grn_lines(&mut tx, user.0.company_id, grn.id).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({ "goods_receipt": grn, "lines": lines })),
    ))
}

pub async fn get_goods_receipt(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "procurement:view")?;

    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let grn = grn_by_id(&mut conn, user.0.company_id, id).await?;
    let lines = grn_lines(&mut conn, user.0.company_id, id).await?;
    Ok(Json(serde_json::json!({ "goods_receipt": grn, "lines": lines })))
}

pub async fn reverse_goods_receipt(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "procurement:goodsReceipts:reverse")?;

    require_company_wide_project_scope(&user.0)?;
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }

    let mut tx = state.pool.begin().await?;

    // Receipt creation locks PO -> PO line. Reversal must use the same lock
    // order before touching the receipt, stock items, or PO lines; otherwise
    // concurrent receipt/reversal transactions can deadlock.
    let receipt_po_id = sqlx::query_scalar::<_, Option<Uuid>>(
        "SELECT po_id FROM procurement.goods_receipt WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("goods receipt {id}")))?;
    if let Some(po_id) = receipt_po_id {
        sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM procurement.purchase_order WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(po_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("purchase order {po_id}")))?;
    }

    let grn = sqlx::query_as::<_, GoodsReceipt>(&format!(
        "SELECT {GRN_COLUMNS} FROM procurement.goods_receipt WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("goods receipt {id}")))?;
    if grn.po_id != receipt_po_id {
        return Err(AppError::Conflict(
            "goods receipt purchase order changed while reversal was starting".to_string(),
        ));
    }
    if grn.status != "POSTED" || grn.reversal_journal_id.is_some() || grn.reversed_at.is_some() || grn.reversal_reason.is_some() {
        return Err(AppError::Conflict(format!(
            "goods receipt {} is {} and cannot be reversed",
            grn.grn_no, grn.status
        )));
    }
    let journal_id = grn
        .journal_id
        .ok_or_else(|| AppError::Conflict("goods receipt has no journal".to_string()))?;
    let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !journal_identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some("GOODS_RECEIPT")
            && source_id == Some(grn.id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(
            "goods receipt journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, grn.total_value_minor,
    ).await?;

    if let Some(po_id) = grn.po_id {
        let foreign_invoice_reservations: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::bigint FROM procurement.supplier_invoice WHERE po_id = $1 AND company_id <> $2",
        )
        .bind(po_id)
        .bind(user.0.company_id)
        .fetch_one(&mut *tx)
        .await?;
        if foreign_invoice_reservations > 0 {
            return Err(AppError::Conflict(
                "purchase order has cross-company supplier invoice reservations; manual reconciliation required".into(),
            ));
        }
        ensure_po_invoice_coverage_after_receipt_reversal(
            &mut tx,
            user.0.company_id,
            po_id,
            grn.id,
        )
        .await?;
    }

    let lines = grn_lines(&mut tx, user.0.company_id, grn.id).await?;
    if lines.is_empty() {
        return Err(AppError::Conflict("goods receipt has no source lines to reverse".into()));
    }
    let source_line_total = lines.iter().try_fold(0_i64, |total, line| {
        total.checked_add(line.value_minor)
    }).ok_or_else(|| AppError::Conflict("goods receipt source line total overflow".into()))?;
    if source_line_total != grn.total_value_minor {
        return Err(AppError::Conflict(
            "goods receipt line values do not reconcile with the receipt total; manual reconciliation required".into(),
        ));
    }

    // Receipt creation inherits missing line dimensions from its purchase
    // order when it writes stock movements. Reconstruct those same defaults
    // here rather than comparing movements against the nullable source-line
    // fields alone.
    let (default_project, default_cost_center) = if let Some(po_id) = grn.po_id {
        sqlx::query_as::<_, (Option<Uuid>, Option<Uuid>)>(
            "SELECT project_id, cost_center_id FROM procurement.purchase_order WHERE company_id = $1 AND id = $2",
        )
        .bind(user.0.company_id)
        .bind(po_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::Conflict(
            "goods receipt purchase order is missing during source reconciliation".into(),
        ))?
    } else {
        (None, None)
    };

    // The stock ledger is an independent source of truth. Require its original
    // receipt movements to reconcile line-by-line (aggregated by item/warehouse)
    // and to point to the same posted journal before creating compensation.
    let mut expected_stock_moves =
        BTreeMap::<(Uuid, Uuid, Option<Uuid>, Option<Uuid>), (Decimal, i64, i64)>::new();
    for line in &lines {
        let dimensions = resolved_receipt_line_dimensions(
            line.project_id,
            line.cost_center_id,
            default_project,
            default_cost_center,
        );
        let entry = expected_stock_moves
            .entry((line.item_id, grn.warehouse_id, dimensions.0, dimensions.1))
            .or_insert((Decimal::ZERO, 0, 0));
        entry.0 = entry.0.checked_add(line.quantity).ok_or_else(|| {
            AppError::Validation("goods receipt source movement quantity overflow".into())
        })?;
        entry.1 = entry.1.checked_add(line.value_minor).ok_or_else(|| {
            AppError::Validation("goods receipt source movement value overflow".into())
        })?;
        entry.2 = entry.2.checked_add(1).ok_or_else(|| {
            AppError::Validation("goods receipt source movement count overflow".into())
        })?;
    }
    let foreign_source_stock_moves: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM inventory.stock_move WHERE source_type = 'GOODS_RECEIPT' AND source_id = $1 AND company_id <> $2",
    )
    .bind(grn.id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_source_stock_moves > 0 {
        return Err(AppError::Conflict(
            "goods receipt has cross-company stock movement references; manual reconciliation required".into(),
        ));
    }

    let source_stock_moves = sqlx::query_as::<
        _,
        (Uuid, Uuid, Option<Uuid>, Option<Uuid>, String, Decimal, i64, Option<Uuid>),
    >(
        r#"
        SELECT item_id, warehouse_id, project_id, cost_center_id,
               movement_type, quantity, value_minor, journal_id
          FROM inventory.stock_move
         WHERE company_id = $1
           AND source_type = 'GOODS_RECEIPT'
           AND source_id = $2
         ORDER BY item_id, warehouse_id, project_id NULLS FIRST,
                  cost_center_id NULLS FIRST, id
        "#,
    )
    .bind(user.0.company_id)
    .bind(grn.id)
    .fetch_all(&mut *tx)
    .await?;
    let mut actual_stock_moves =
        BTreeMap::<(Uuid, Uuid, Option<Uuid>, Option<Uuid>), (Decimal, i64, i64, bool)>::new();
    for (item_id, warehouse_id, project_id, cost_center_id, movement_type, quantity, value_minor, movement_journal_id) in source_stock_moves {
        let valid_shape = receipt_source_movement_is_valid(
            movement_journal_id == Some(journal_id),
            &movement_type,
            quantity,
            value_minor,
        );
        let entry = actual_stock_moves
            .entry((item_id, warehouse_id, project_id, cost_center_id))
            .or_insert((Decimal::ZERO, 0, 0, true));
        entry.0 = entry.0.checked_add(quantity).ok_or_else(|| {
            AppError::Conflict("goods receipt stock movement quantity overflow; manual reconciliation required".into())
        })?;
        entry.1 = entry.1.checked_add(value_minor).ok_or_else(|| {
            AppError::Conflict("goods receipt stock movement value overflow; manual reconciliation required".into())
        })?;
        entry.2 = entry.2.checked_add(1).ok_or_else(|| {
            AppError::Conflict("goods receipt stock movement count overflow; manual reconciliation required".into())
        })?;
        entry.3 &= valid_shape;
    }
    if actual_stock_moves.len() != expected_stock_moves.len() {
        return Err(AppError::Conflict(
            "goods receipt stock movements do not reconcile with its source lines".into(),
        ));
    }
    for (key, (quantity, value_minor, move_count, source_matches)) in actual_stock_moves {
        if !source_matches || expected_stock_moves.remove(&key) != Some((quantity, value_minor, move_count)) {
            return Err(AppError::Conflict(
                "goods receipt stock movement identity or value is inconsistent; manual reconciliation required".into(),
            ));
        }
    }
    if !expected_stock_moves.is_empty() {
        return Err(AppError::Conflict(
            "goods receipt is missing one or more original stock movements".into(),
        ));
    }

    // Reconcile purchase-order received quantities before posting the journal
    // reversal. Lock PO lines in stable order and reject stale/corrupt totals
    // instead of clamping them to zero during reversal.
    let mut required_by_po_line = BTreeMap::<Uuid, Decimal>::new();
    for line in &lines {
        match (grn.po_id, line.po_line_id) {
            (Some(_), Some(po_line_id)) => {
                let current = required_by_po_line.entry(po_line_id).or_insert(Decimal::ZERO);
                *current = current.checked_add(line.quantity).ok_or_else(|| {
                    AppError::Validation("purchase-order receipt quantity aggregation overflow".into())
                })?;
            }
            (Some(_), None) => return Err(AppError::Conflict(
                "purchase-order goods receipt line is missing its purchase-order line reference".into(),
            )),
            (None, Some(_)) => return Err(AppError::Conflict(
                "non-purchase-order goods receipt unexpectedly references a purchase-order line".into(),
            )),
            (None, None) => {}
        }
    }
    if let Some(po_id) = grn.po_id {
        for (po_line_id, required_quantity) in &required_by_po_line {
            let po_line = sqlx::query_as::<_, (Uuid, Decimal)>(
                "SELECT po_id, received_quantity FROM procurement.purchase_order_line \
                 WHERE company_id = $1 AND id = $2 FOR UPDATE",
            )
            .bind(user.0.company_id)
            .bind(po_line_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::Conflict("goods receipt references a missing purchase-order line".into()))?;
            if po_line.0 != po_id {
                return Err(AppError::Conflict(
                    "goods receipt purchase-order line belongs to a different order".into(),
                ));
            }
            ensure_po_line_receipt_available(po_line.1, *required_quantity)?;
        }
    }

    // Aggregate duplicate item lines before checking stock, then acquire
    // item locks in stable order. This prevents both concurrent issues and
    // duplicate GRN lines from making the compensating movement overdraw stock.
    let mut required_by_item = BTreeMap::<Uuid, (Decimal, i64)>::new();
    for line in &lines {
        let current = required_by_item
            .entry(line.item_id)
            .or_insert((Decimal::ZERO, 0));
        current.0 = current.0.checked_add(line.quantity).ok_or_else(|| {
            AppError::Validation("goods receipt stock quantity aggregation overflow".into())
        })?;
        current.1 = current.1.checked_add(line.value_minor).ok_or_else(|| {
            AppError::Validation("goods receipt stock value aggregation overflow".into())
        })?;
    }
    for item_id in required_by_item.keys() {
        lock_item(&mut tx, user.0.company_id, *item_id).await?;
    }
    for (item_id, (required_quantity, required_value)) in &required_by_item {
        let (on_hand, on_value) = stock_balance(
            &mut tx,
            user.0.company_id,
            *item_id,
            grn.warehouse_id,
        )
        .await?;
        ensure_receipt_quantity_available(on_hand, *required_quantity)?;
        // Reversing a receipt removes both its units and its historical value.
        // Quantity alone is insufficient after cheaper stock replaces consumed
        // high-value stock; otherwise this compensation can make inventory GL
        // valuation negative while the quantity balance remains non-negative.
        if on_value < *required_value {
            return Err(AppError::Conflict(format!(
                "cannot reverse goods receipt {}: item {} has {} minor value available but {} is required",
                grn.grn_no, item_id, on_value, required_value
            )));
        }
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
    let reversal_journal_id = reversal.entry.id;

    for line in &lines {
        let reversal_quantity = Decimal::ZERO.checked_sub(line.quantity).ok_or_else(|| {
            AppError::Validation("goods receipt reversal quantity overflow".into())
        })?;
        let reversal_value = line.value_minor.checked_neg().ok_or_else(|| {
            AppError::Validation("goods receipt reversal value overflow".into())
        })?;
        let dimensions = resolved_receipt_line_dimensions(
            line.project_id,
            line.cost_center_id,
            default_project,
            default_cost_center,
        );
        if let (Some(po_id), Some(po_line_id)) = (grn.po_id, line.po_line_id) {
            let updated = sqlx::query(
                "UPDATE procurement.purchase_order_line \
                 SET received_quantity = received_quantity - $3 \
                 WHERE company_id = $1 AND id = $2 AND po_id = $4 \
                   AND received_quantity >= $3",
            )
            .bind(user.0.company_id)
            .bind(po_line_id)
            .bind(line.quantity)
            .bind(po_id)
            .execute(&mut *tx)
            .await?;
            if updated.rows_affected() != 1 {
                return Err(AppError::Conflict(
                    "purchase-order received quantity changed during goods receipt reversal".into(),
                ));
            }
        }
        insert_move(
            &mut tx,
            user.0.company_id,
            NewStockMove {
                move_date: reversal_date,
                item_id: line.item_id,
                warehouse_id: grn.warehouse_id,
                movement_type: "ADJUSTMENT_OUT",
                quantity: reversal_quantity,
                unit_cost: Some(line.unit_cost),
                value_minor: reversal_value,
                project_id: dimensions.0,
                cost_center_id: dimensions.1,
                journal_id: reversal_journal_id,
                source_type: "GOODS_RECEIPT_REVERSAL",
                source_id: grn.id,
                idempotency_key: None,
                request_fingerprint: None,
                description: &format!("Reversal of {}", grn.grn_no),
                created_by: user.0.user_id,
            },
        )
        .await?;
    }

    let grn = sqlx::query_as::<_, GoodsReceipt>(&format!(
        "UPDATE procurement.goods_receipt \
         SET status = 'REVERSED', reversal_journal_id = $3, reversed_at = now(), \
             reversal_reason = $4, version = version + 1 \
         WHERE company_id = $1 AND id = $2 AND status = 'POSTED' \
           AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL \
         RETURNING {GRN_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal_journal_id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("goods receipt changed while reversal was being posted".into()))?;
    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'GOODS_RECEIPT_REVERSED', 'GOODS_RECEIPT', $3,
                jsonb_build_object('status', 'POSTED', 'journal_id', $4, 'total_value_minor', $5),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $6, 'reason', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(id)
    .bind(journal_id)
    .bind(grn.total_value_minor)
    .bind(reversal_journal_id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;
    if let Some(po_id) = grn.po_id {
        refresh_po_status(&mut tx, user.0.company_id, po_id).await?;
    }
    let lines = grn_lines(&mut tx, user.0.company_id, id).await?;
    tx.commit().await?;
    Ok(Json(serde_json::json!({ "goods_receipt": grn, "lines": lines })))
}

// ── Supplier invoices ───────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct InvoiceLineInput {
    pub item_id: Option<Uuid>,
    pub description: String,
    pub quantity: Option<Decimal>,
    pub unit_price: Option<Decimal>,
    pub amount_minor: Option<i64>,
    pub expense_account_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct CreateSupplierInvoice {
    pub supplier_id: Uuid,
    pub po_id: Option<Uuid>,
    pub supplier_invoice_no: String,
    pub invoice_date: Option<NaiveDate>,
    pub due_date: Option<NaiveDate>,
    pub tax_minor: Option<i64>,
    pub tolerance_percent: Option<Decimal>,
    pub notes: Option<String>,
    pub lines: Vec<InvoiceLineInput>,
}

#[derive(Debug, Deserialize)]
pub struct InvoiceQuery {
    pub supplier_id: Option<Uuid>,
    pub po_id: Option<Uuid>,
    pub status: Option<String>,
    pub limit: Option<i64>,
}

pub async fn list_supplier_invoices(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<InvoiceQuery>,
) -> AppResult<Json<Vec<SupplierInvoice>>> {
    require(&user.0, "procurement:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(200).clamp(1, 500);
    let rows = sqlx::query_as::<_, SupplierInvoice>(&format!(
        "SELECT {INVOICE_COLUMNS} FROM procurement.supplier_invoice \
         WHERE company_id = $1 \
           AND ($2::uuid IS NULL OR supplier_id = $2) \
           AND ($3::uuid IS NULL OR po_id = $3) \
           AND ($4::text IS NULL OR status = $4) \
         ORDER BY invoice_date DESC, invoice_no DESC LIMIT $5"
    ))
    .bind(user.0.company_id)
    .bind(query.supplier_id)
    .bind(query.po_id)
    .bind(query.status)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_supplier_invoice(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateSupplierInvoice>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    require(&user.0, "procurement:invoices:create")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.lines.is_empty() {
        return Err(AppError::Validation("a supplier invoice needs at least one line".to_string()));
    }
    if payload.supplier_invoice_no.trim().is_empty() {
        return Err(AppError::Validation("supplier_invoice_no is required".to_string()));
    }
    let invoice_date = payload.invoice_date.unwrap_or_else(|| Utc::now().date_naive());

    let mut tx = state.pool.begin().await?;
    let supplier = supplier_by_id(&mut tx, user.0.company_id, payload.supplier_id).await?;
    if supplier.status != "ACTIVE" {
        return Err(AppError::Conflict(format!(
            "supplier {} is {}",
            supplier.name, supplier.status
        )));
    }
    if let Some(po_id) = payload.po_id {
        // Serialize invoice matching per PO. The received-value reservation
        // below must observe any earlier MATCHED invoice before accepting
        // another invoice against the same receipts.
        let po = sqlx::query_as::<_, PurchaseOrder>(&format!(
            "SELECT {PO_COLUMNS} FROM procurement.purchase_order \
             WHERE company_id = $1 AND id = $2 FOR UPDATE"
        ))
        .bind(user.0.company_id)
        .bind(po_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("purchase order {po_id}")))?;
        if po.supplier_id != supplier.id {
            return Err(AppError::Validation(
                "purchase order belongs to a different supplier".to_string(),
            ));
        }
    }

    let duplicate = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM procurement.supplier_invoice \
         WHERE company_id = $1 AND supplier_id = $2 AND supplier_invoice_no = $3",
    )
    .bind(user.0.company_id)
    .bind(payload.supplier_id)
    .bind(&payload.supplier_invoice_no)
    .fetch_optional(&mut *tx)
    .await?;
    if duplicate.is_some() {
        return Err(AppError::Conflict(format!(
            "supplier invoice {} already exists for this supplier",
            payload.supplier_invoice_no
        )));
    }

    let mut prepared = Vec::with_capacity(payload.lines.len());
    for line in &payload.lines {
        let amount = match (line.amount_minor, line.quantity, line.unit_price) {
            (Some(amount), _, _) => amount,
            (None, Some(quantity), Some(unit_price)) => round_minor(quantity * unit_price)?,
            _ => {
                return Err(AppError::Validation(
                    "each invoice line needs amount_minor or quantity + unit_price".to_string(),
                ));
            }
        };
        if amount <= 0 {
            return Err(AppError::Validation("line amount must be positive".to_string()));
        }
        if payload.po_id.is_none() && line.expense_account_id.is_none() {
            return Err(AppError::Validation(
                "non-PO invoice lines require expense_account_id".to_string(),
            ));
        }
        prepared.push((line, amount));
    }
    let subtotal: i64 = prepared
        .iter()
        .try_fold(0i64, |acc, (_, amount)| acc.checked_add(*amount))
        .ok_or_else(|| AppError::Validation("invoice total overflow".to_string()))?;
    let tax = payload.tax_minor.unwrap_or(0);
    if tax < 0 {
        return Err(AppError::Validation("tax_minor cannot be negative".to_string()));
    }
    validate_po_invoice_tax(payload.po_id, tax)?;
    if payload.po_id.is_none() && tax != 0 {
        return Err(AppError::Validation(
            "direct invoices must include tax in the expense lines (tax_minor = 0)".to_string(),
        ));
    }
    let total = subtotal
        .checked_add(tax)
        .ok_or_else(|| AppError::Validation("invoice total overflow".to_string()))?;
    let tolerance = payload.tolerance_percent.unwrap_or_else(|| Decimal::new(2, 0));
    if tolerance < Decimal::ZERO || tolerance > Decimal::ONE_HUNDRED {
        return Err(AppError::Validation(
            "tolerance_percent must be between 0 and 100".to_string(),
        ));
    }

    // Three-way match: an invoice against a PO may not exceed received value
    // (not already invoiced) beyond the tolerance. Partial invoices are allowed.
    if let Some(po_id) = payload.po_id {
        let remaining = uninvoiced_received_value(&mut tx, user.0.company_id, po_id, None).await?;
        if remaining <= 0 {
            return Err(AppError::Conflict(
                "no uninvoiced received value on this purchase order".to_string(),
            ));
        }
        let limit = Decimal::from(remaining)
            * (Decimal::ONE + tolerance / Decimal::ONE_HUNDRED);
        if Decimal::from(subtotal) > limit {
            return Err(AppError::Conflict(format!(
                "three-way match failed: invoice subtotal {} exceeds received value {} by more than {}%",
                subtotal, remaining, tolerance
            )));
        }
    }

    let invoice_no = yl_accounting::posting::next_sequence(
        &mut tx,
        user.0.company_id,
        "supplier_invoice",
        "SINV-",
        5,
    )
    .await?;
    let due_date = payload.due_date.or(Some(
        invoice_date + chrono::Duration::days(supplier.payment_term_days as i64),
    ));
    let status = "MATCHED";
    let invoice = sqlx::query_as::<_, SupplierInvoice>(&format!(
        "INSERT INTO procurement.supplier_invoice \
            (company_id, invoice_no, supplier_invoice_no, supplier_id, po_id, invoice_date, \
             due_date, status, subtotal_minor, tax_minor, total_minor, tolerance_percent, \
             notes, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) \
         RETURNING {INVOICE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&invoice_no)
    .bind(&payload.supplier_invoice_no)
    .bind(payload.supplier_id)
    .bind(payload.po_id)
    .bind(invoice_date)
    .bind(due_date)
    .bind(status)
    .bind(subtotal)
    .bind(tax)
    .bind(total)
    .bind(tolerance)
    .bind(&payload.notes)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        // The preflight lookup is the fast path; this handles concurrent
        // requests that both pass it before either insert commits.
        const SUPPLIER_INVOICE_NUMBER_CONSTRAINT: &str =
            "supplier_invoice_company_id_supplier_id_supplier_invoice_no_key";
        let is_duplicate_supplier_number = match &error {
            sqlx::Error::Database(database_error) => {
                database_error.is_unique_violation()
                    && database_error.constraint() == Some(SUPPLIER_INVOICE_NUMBER_CONSTRAINT)
            }
            _ => false,
        };
        if is_duplicate_supplier_number {
            AppError::Conflict(format!(
                "supplier invoice {} already exists for this supplier",
                payload.supplier_invoice_no
            ))
        } else {
            AppError::Sqlx(error)
        }
    })?;

    for (index, (line, amount)) in prepared.iter().enumerate() {
        sqlx::query(
            "INSERT INTO procurement.supplier_invoice_line \
                (company_id, invoice_id, line_no, item_id, description, quantity, \
                 unit_price, amount_minor, expense_account_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        )
        .bind(user.0.company_id)
        .bind(invoice.id)
        .bind((index + 1) as i32)
        .bind(line.item_id)
        .bind(&line.description)
        .bind(line.quantity.unwrap_or(Decimal::ONE))
        .bind(line.unit_price.unwrap_or(Decimal::ZERO))
        .bind(*amount)
        .bind(line.expense_account_id)
        .execute(&mut *tx)
        .await?;
    }

    let lines = invoice_lines(&mut tx, user.0.company_id, invoice.id).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({ "supplier_invoice": invoice, "lines": lines })),
    ))
}

pub async fn get_supplier_invoice(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "procurement:view")?;

    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let invoice = invoice_by_id(&mut conn, user.0.company_id, id).await?;
    let lines = invoice_lines(&mut conn, user.0.company_id, id).await?;
    Ok(Json(serde_json::json!({ "supplier_invoice": invoice, "lines": lines })))
}

#[derive(Debug, Deserialize)]
pub struct PostSupplierInvoice {
    pub posting_date: Option<NaiveDate>,
}

pub async fn post_supplier_invoice(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<PostSupplierInvoice>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "procurement:invoices:post")?;

    require_company_wide_project_scope(&user.0)?;
    let posting_date = payload.posting_date.unwrap_or_else(|| Utc::now().date_naive());

    let mut tx = state.pool.begin().await?;
    let invoice = sqlx::query_as::<_, SupplierInvoice>(&format!(
        "SELECT {INVOICE_COLUMNS} FROM procurement.supplier_invoice \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("supplier invoice {id}")))?;
    if invoice.status != "MATCHED" {
        return Err(AppError::Conflict(format!(
            "supplier invoice {} is {} and cannot be posted",
            invoice.invoice_no, invoice.status
        )));
    }

    let po = match invoice.po_id {
        Some(po_id) => Some(po_by_id(&mut tx, user.0.company_id, po_id).await?),
        None => None,
    };
    let lines = invoice_lines(&mut tx, user.0.company_id, invoice.id).await?;
    let (default_project, default_cc) = header_dimensions(
        &mut tx,
        user.0.company_id,
        po.as_ref().and_then(|p| p.project_id),
        po.as_ref().and_then(|p| p.cost_center_id),
    )
    .await?;

    let description = format!(
        "Supplier invoice {} ({})",
        invoice.invoice_no, invoice.supplier_invoice_no
    );
    let party = Some(PartyRef::Supplier(invoice.supplier_id));
    let mut journal_lines = Vec::new();

    if invoice.po_id.is_some() {
        journal_lines.push(
            JournalLineCommand::debit(AccountRole::GrIrClearing, MoneyMinor(invoice.total_minor))
                .with_dimensions(default_project, default_cc)
                .with_party(party.clone())
                .with_description(description.clone()),
        );
    } else {
        for line in &lines {
            let account_id = line.expense_account_id.ok_or_else(|| {
                AppError::Validation(format!(
                    "invoice line {} has no expense account",
                    line.line_no
                ))
            })?;
            let account =
                yl_accounting::accounts::by_id(&mut tx, user.0.company_id, account_id).await?;
            yl_accounting::accounts::validate_account(&account, user.0.company_id)?;
            journal_lines.push(
                JournalLineCommand::debit_account(account.id, MoneyMinor(line.amount_minor))
                    .with_dimensions(default_project, default_cc)
                    .with_party(party.clone())
                    .with_description(line.description.clone()),
            );
        }
    }
    journal_lines.push(
        JournalLineCommand::credit(
            AccountRole::AccountsPayableSupplier,
            MoneyMinor(invoice.total_minor),
        )
        .with_dimensions(default_project, default_cc)
        .with_party(party)
        .with_description(description.clone()),
    );

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Expense,
        posting_date,
        source_type: "SUPPLIER_INVOICE".to_string(),
        source_id: invoice.id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines: journal_lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let invoice = sqlx::query_as::<_, SupplierInvoice>(&format!(
        "UPDATE procurement.supplier_invoice \
         SET status = 'POSTED', journal_id = $3, posted_at = now(), version = version + 1 \
         WHERE company_id = $1 AND id = $2 RETURNING {INVOICE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(journal.entry.id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        serde_json::json!({ "supplier_invoice": invoice, "lines": lines }),
    ))
}

pub async fn reverse_supplier_invoice(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "procurement:invoices:reverse")?;

    require_company_wide_project_scope(&user.0)?;
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }

    let mut tx = state.pool.begin().await?;
    let invoice = sqlx::query_as::<_, SupplierInvoice>(&format!(
        "SELECT {INVOICE_COLUMNS} FROM procurement.supplier_invoice \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("supplier invoice {id}")))?;
    if invoice.status != "POSTED" || invoice.reversal_journal_id.is_some() || invoice.reversed_at.is_some() || invoice.reversal_reason.is_some() {
        return Err(AppError::Conflict(format!(
            "supplier invoice {} is {} and cannot be reversed",
            invoice.invoice_no, invoice.status
        )));
    }
    let (foreign_payment_allocations, posted_payment_allocations, draft_payment_allocations, invalid_payment_allocations): (i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE p.id IS NULL OR p.company_id <> $1)::bigint,
            COALESCE(SUM(pa.amount_minor) FILTER (WHERE p.company_id = $1 AND p.status = 'POSTED'), 0)::bigint,
            COUNT(*) FILTER (WHERE p.company_id = $1 AND p.status = 'DRAFT')::bigint,
            COUNT(*) FILTER (WHERE pa.amount_minor <= 0)::bigint
        FROM payments.payment_allocation pa
        LEFT JOIN payments.payment p ON p.id = pa.payment_id
        WHERE pa.target_type = 'INVOICE' AND pa.target_id = $2
        "#,
    )
    .bind(user.0.company_id)
    .bind(invoice.id)
    .fetch_one(&mut *tx)
    .await?;
    if invalid_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "supplier invoice has non-positive payment allocations; manual reconciliation required".into(),
        ));
    }
    if foreign_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "supplier invoice has payment allocations referencing a missing or cross-company payment; manual reconciliation required".into(),
        ));
    }
    if draft_payment_allocations > 0 {
        return Err(AppError::Conflict(
            "supplier invoice has draft payment allocations; remove or reallocate them before reversing the invoice".into(),
        ));
    }
    if posted_payment_allocations != invoice.paid_minor {
        return Err(AppError::Conflict(
            "supplier invoice paid balance does not reconcile with posted payment allocations; manual reconciliation required".into(),
        ));
    }
    if invoice.paid_minor > 0 {
        return Err(AppError::Conflict(
            "reverse supplier payments before reversing a paid invoice".to_string(),
        ));
    }
    let foreign_invoice_lines: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM procurement.supplier_invoice_line WHERE invoice_id = $1 AND company_id <> $2",
    )
    .bind(invoice.id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_invoice_lines > 0 {
        return Err(AppError::Conflict(
            "supplier invoice has cross-company source lines; manual reconciliation required".into(),
        ));
    }
    let source_lines = invoice_lines(&mut tx, user.0.company_id, id).await?;
    let line_subtotal = source_lines.iter().try_fold(0_i64, |total, line| {
        total.checked_add(line.amount_minor)
    }).ok_or_else(|| AppError::Conflict("supplier invoice line subtotal overflow".into()))?;
    let expected_total = invoice.subtotal_minor.checked_add(invoice.tax_minor)
        .ok_or_else(|| AppError::Conflict("supplier invoice total overflow".into()))?;
    if source_lines.is_empty()
        || line_subtotal != invoice.subtotal_minor
        || expected_total != invoice.total_minor
    {
        return Err(AppError::Conflict(
            "supplier invoice lines and tax do not reconcile with the invoice total; manual reconciliation required".into(),
        ));
    }
    let journal_id = invoice
        .journal_id
        .ok_or_else(|| AppError::Conflict("supplier invoice has no journal".to_string()))?;
    let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !journal_identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some("SUPPLIER_INVOICE")
            && source_id == Some(invoice.id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(
            "supplier invoice journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, invoice.total_minor,
    ).await?;
    let reversal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        &reason,
    )
    .await?;
    let invoice = sqlx::query_as::<_, SupplierInvoice>(&format!(
        "UPDATE procurement.supplier_invoice \
         SET status = 'REVERSED', reversal_journal_id = $3, reversed_at = now(), \
             reversal_reason = $4, version = version + 1 \
         WHERE company_id = $1 AND id = $2 AND status = 'POSTED' \
           AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL \
         RETURNING {INVOICE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("supplier invoice changed while reversal was being posted".into()))?;
    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'SUPPLIER_INVOICE_REVERSED', 'SUPPLIER_INVOICE', $3,
                jsonb_build_object('status', 'POSTED', 'journal_id', $4, 'total_minor', $5, 'paid_minor', $6),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $7, 'reason', $8))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(id)
    .bind(journal_id)
    .bind(invoice.total_minor)
    .bind(invoice.paid_minor)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;
    let lines = invoice_lines(&mut tx, user.0.company_id, id).await?;
    tx.commit().await?;
    Ok(Json(
        serde_json::json!({ "supplier_invoice": invoice, "lines": lines }),
    ))
}


#[cfg(test)]
mod goods_receipt_reversal_tests {
    use super::{
        cumulative_receipt_quantity, ensure_po_line_receipt_available,
        ensure_receipt_quantity_available, receipt_source_movement_is_valid,
        resolved_receipt_line_dimensions,
        validate_po_invoice_tax,
    };
    use rust_decimal::Decimal;
    use uuid::Uuid;

    #[test]
    fn purchase_order_invoice_tax_requires_configured_input_tax_account() {
        assert!(validate_po_invoice_tax(Some(uuid::Uuid::nil()), 0).is_ok());
        assert!(validate_po_invoice_tax(Some(uuid::Uuid::nil()), 100).is_err());
        assert!(validate_po_invoice_tax(None, 0).is_ok());
    }

    #[test]
    fn duplicate_po_line_receipt_inputs_are_checked_cumulatively() {
        let remaining = Decimal::new(10, 0);
        assert_eq!(
            cumulative_receipt_quantity(
                Decimal::new(4, 0),
                Decimal::new(6, 0),
                remaining,
            )
            .unwrap(),
            remaining
        );
        assert!(cumulative_receipt_quantity(
            Decimal::new(6, 0),
            Decimal::new(6, 0),
            remaining,
        )
        .is_err());
        assert!(cumulative_receipt_quantity(
            Decimal::MAX,
            Decimal::ONE,
            Decimal::MAX,
        )
        .is_err());
    }

    #[test]
    fn receipt_reversal_cannot_remove_value_reserved_by_supplier_invoices() {
        assert!(super::ensure_reversal_preserves_invoice_coverage(
            Decimal::new(10_000, 0),
            Decimal::new(9_500, 0),
        ).is_ok());
        assert!(matches!(
            super::ensure_reversal_preserves_invoice_coverage(
                Decimal::new(9_000, 0),
                Decimal::new(9_500, 0),
            ),
            Err(yl_core::errors::AppError::Conflict(_))
        ));
    }

    #[test]
    fn purchase_order_receipt_reversal_requires_reconciled_received_quantity() {
        assert!(ensure_po_line_receipt_available(
            Decimal::new(10, 0), Decimal::new(10, 0),
        ).is_ok());
        assert!(matches!(
            ensure_po_line_receipt_available(Decimal::new(9, 0), Decimal::new(10, 0)),
            Err(yl_core::errors::AppError::Conflict(_))
        ));
        assert!(ensure_po_line_receipt_available(
            Decimal::new(0, 0), Decimal::new(0, 0),
        ).is_err());
    }

    #[test]
    fn receipt_line_dimensions_preserve_pair_fallback_semantics() {
        let default_project = Some(Uuid::now_v7());
        let default_cost_center = Some(Uuid::now_v7());
        assert_eq!(
            resolved_receipt_line_dimensions(None, None, default_project, default_cost_center),
            (default_project, default_cost_center),
        );
        let explicit_project = Some(Uuid::now_v7());
        assert_eq!(
            resolved_receipt_line_dimensions(explicit_project, None, default_project, default_cost_center),
            (explicit_project, None),
        );
        let explicit_cost_center = Some(Uuid::now_v7());
        assert_eq!(
            resolved_receipt_line_dimensions(None, explicit_cost_center, default_project, default_cost_center),
            (None, explicit_cost_center),
        );
    }

    #[test]
    fn goods_receipt_reversal_rejects_malformed_immutable_source_movements() {
        assert!(receipt_source_movement_is_valid(
            true, "RECEIPT", Decimal::new(2, 0), 500,
        ));
        assert!(!receipt_source_movement_is_valid(
            false, "RECEIPT", Decimal::new(2, 0), 500,
        ));
        assert!(!receipt_source_movement_is_valid(
            true, "ADJUSTMENT_IN", Decimal::new(2, 0), 500,
        ));
        assert!(!receipt_source_movement_is_valid(
            true, "RECEIPT", Decimal::ZERO, 500,
        ));
        assert!(!receipt_source_movement_is_valid(
            true, "RECEIPT", Decimal::new(-1, 0), 500,
        ));
        assert!(!receipt_source_movement_is_valid(
            true, "RECEIPT", Decimal::new(2, 0), -1,
        ));
    }

    #[test]
    fn goods_receipt_reversal_requires_full_quantity_on_hand() {
        assert!(ensure_receipt_quantity_available(
            Decimal::new(10, 0),
            Decimal::new(10, 0),
        ).is_ok());
        assert!(ensure_receipt_quantity_available(
            Decimal::new(9, 0),
            Decimal::new(10, 0),
        ).is_err());
        assert!(ensure_receipt_quantity_available(
            Decimal::new(0, 0),
            Decimal::new(10, 0),
        ).is_err());
        // Duplicate receipt lines are aggregated before this guard is called.
        assert!(ensure_receipt_quantity_available(
            Decimal::new(10, 0),
            Decimal::new(12, 0),
        ).is_err());
    }
}
