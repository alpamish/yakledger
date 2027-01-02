//! Warehouses, stock items, and the stock ledger.
//!
//! Every stock movement is posted together with a GL journal so inventory
//! valuation (SUM of move values) always reconciles to the inventory account:
//!
//! * receipt / adjustment gain — Dr inventory / Cr GR/IR or adjustment
//! * issue                     — Dr project cost / Cr inventory
//! * adjustment loss           — Dr inventory adjustment / Cr inventory

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use rust_decimal::RoundingStrategy;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::{AppError, AppResult};
use yl_core::{Currency, MoneyMinor};
use yl_domain::{JournalCommand, JournalLineCommand, JournalType};

use crate::app::AppState;
use crate::auth_ext::{require, require_company_wide_project_scope, validate_project_dimensions_in_company, CurrentUser};

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Warehouse {
    pub id: Uuid,
    pub company_id: Uuid,
    pub code: String,
    pub name: String,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Item {
    pub id: Uuid,
    pub company_id: Uuid,
    pub code: String,
    pub name: String,
    pub category: String,
    pub unit: String,
    pub inventory_role: String,
    pub reorder_level: Option<Decimal>,
    pub is_active: bool,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct StockMove {
    pub id: Uuid,
    pub company_id: Uuid,
    pub move_no: String,
    pub move_date: NaiveDate,
    pub item_id: Uuid,
    pub warehouse_id: Uuid,
    pub movement_type: String,
    pub quantity: Decimal,
    pub unit_cost: Option<Decimal>,
    pub value_minor: i64,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub journal_id: Option<Uuid>,
    pub source_type: String,
    pub source_id: Uuid,
    pub idempotency_key: Option<String>,
    pub request_fingerprint: Option<String>,
    pub description: String,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct OnHandRow {
    pub item_id: Uuid,
    pub item_code: String,
    pub item_name: String,
    pub unit: String,
    pub warehouse_id: Uuid,
    pub warehouse_code: String,
    pub quantity: Decimal,
    pub value_minor: i64,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ItemBalance {
    pub item_id: Uuid,
    pub code: String,
    pub name: String,
    pub unit: String,
    pub quantity: Decimal,
    pub value_minor: i64,
}

const WAREHOUSE_COLUMNS: &str = "id, company_id, code, name, project_id, cost_center_id, \
    is_active, created_at, updated_at, version";
const ITEM_COLUMNS: &str = "id, company_id, code, name, category, unit, inventory_role, \
    reorder_level, is_active, notes, created_at, updated_at, version";
const MOVE_COLUMNS: &str = "id, company_id, move_no, move_date, item_id, warehouse_id, \
    movement_type, quantity, unit_cost, value_minor, project_id, cost_center_id, journal_id, \
    source_type, source_id, idempotency_key, request_fingerprint, description, created_by, created_at";

/// Round a Decimal amount to whole minor units (half away from zero).
pub(crate) fn round_minor(value: Decimal) -> AppResult<i64> {
    value
        .round_dp_with_strategy(0, RoundingStrategy::MidpointAwayFromZero)
        .to_i64()
        .ok_or_else(|| AppError::Validation("amount overflows minor units".to_string()))
}

/// The GL account role backing an item's inventory value.
pub fn inventory_role_for_item(item_role: &str) -> AccountRole {
    if item_role == "FUEL" {
        AccountRole::InventoryFuel
    } else {
        AccountRole::InventoryMaterials
    }
}

/// Resolve the default cost account for a stock issue.
fn issue_account_role(item_role: &str) -> AccountRole {
    if item_role == "FUEL" {
        AccountRole::ConstructionCostFuel
    } else {
        AccountRole::ConstructionCostMaterials
    }
}

pub(crate) async fn item_by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<Item> {
    sqlx::query_as::<_, Item>(&format!(
        "SELECT {ITEM_COLUMNS} FROM inventory.item WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("item {id}")))
}

/// Serialize stock movements for one item.
pub(crate) async fn lock_item(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<()> {
    sqlx::query("SELECT 1 FROM inventory.item WHERE company_id = $1 AND id = $2 FOR UPDATE")
        .bind(company_id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("item {id}")))?;
    Ok(())
}

async fn warehouse_by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<Warehouse> {
    sqlx::query_as::<_, Warehouse>(&format!(
        "SELECT {WAREHOUSE_COLUMNS} FROM inventory.warehouse WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("warehouse {id}")))
}

/// Current signed stock balance and valuation for an item in a warehouse.
pub(crate) async fn stock_balance(
    conn: &mut PgConnection,
    company_id: Uuid,
    item_id: Uuid,
    warehouse_id: Uuid,
) -> AppResult<(Decimal, i64)> {
    let (quantity, value) = sqlx::query_as::<_, (Option<Decimal>, Option<i64>)>(
        r#"
        SELECT SUM(quantity), COALESCE(SUM(value_minor), 0)::bigint
        FROM inventory.stock_move
        WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3
        "#,
    )
    .bind(company_id)
    .bind(item_id)
    .bind(warehouse_id)
    .fetch_one(&mut *conn)
    .await?;
    Ok((quantity.unwrap_or(Decimal::ZERO), value.unwrap_or(0)))
}

#[derive(Debug)]
pub(crate) struct NewStockMove<'a> {
    pub move_date: NaiveDate,
    pub item_id: Uuid,
    pub warehouse_id: Uuid,
    pub movement_type: &'a str,
    pub quantity: Decimal,
    pub unit_cost: Option<Decimal>,
    pub value_minor: i64,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub journal_id: Uuid,
    pub source_type: &'a str,
    pub source_id: Uuid,
    pub idempotency_key: Option<&'a str>,
    pub request_fingerprint: Option<&'a str>,
    pub description: &'a str,
    pub created_by: Uuid,
}

/// Insert a stock-ledger row. Callers post the matching journal in the same
/// transaction and pass its id so valuation and GL stay aligned.
pub(crate) async fn insert_move(
    conn: &mut PgConnection,
    company_id: Uuid,
    new: NewStockMove<'_>,
) -> AppResult<StockMove> {
    let move_no =
        yl_accounting::posting::next_sequence(&mut *conn, company_id, "stock_move", "SM-", 6)
            .await?;
    let row = sqlx::query_as::<_, StockMove>(&format!(
        "INSERT INTO inventory.stock_move \
            (company_id, move_no, move_date, item_id, warehouse_id, movement_type, \
             quantity, unit_cost, value_minor, project_id, cost_center_id, journal_id, \
             source_type, source_id, idempotency_key, request_fingerprint, description, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) \
         RETURNING {MOVE_COLUMNS}"
    ))
    .bind(company_id)
    .bind(&move_no)
    .bind(new.move_date)
    .bind(new.item_id)
    .bind(new.warehouse_id)
    .bind(new.movement_type)
    .bind(new.quantity)
    .bind(new.unit_cost)
    .bind(new.value_minor)
    .bind(new.project_id)
    .bind(new.cost_center_id)
    .bind(new.journal_id)
    .bind(new.source_type)
    .bind(new.source_id)
    .bind(new.idempotency_key)
    .bind(new.request_fingerprint)
    .bind(new.description)
    .bind(new.created_by)
    .fetch_one(&mut *conn)
    .await?;
    Ok(row)
}

// ── Items ───────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateItem {
    pub code: Option<String>,
    pub name: String,
    pub category: Option<String>,
    pub unit: Option<String>,
    pub inventory_role: Option<String>,
    pub reorder_level: Option<Decimal>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateItem {
    pub name: Option<String>,
    pub category: Option<String>,
    pub unit: Option<String>,
    pub inventory_role: Option<String>,
    pub reorder_level: Option<Decimal>,
    pub is_active: Option<bool>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ItemQuery {
    pub category: Option<String>,
    pub active: Option<bool>,
    pub limit: Option<i64>,
}

pub async fn list_items(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<ItemQuery>,
) -> AppResult<Json<Vec<Item>>> {
    require(&user.0, "inventory:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(200).clamp(1, 500);
    let rows = sqlx::query_as::<_, Item>(&format!(
        "SELECT {ITEM_COLUMNS} FROM inventory.item \
         WHERE company_id = $1 \
           AND ($2::text IS NULL OR category = $2) \
           AND ($3::bool IS NULL OR is_active = $3) \
         ORDER BY code LIMIT $4"
    ))
    .bind(user.0.company_id)
    .bind(query.category.map(|c| c.to_ascii_uppercase()))
    .bind(query.active)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub struct CreateWarehouse {
    pub code: Option<String>,
    pub name: String,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct WarehouseQuery {
    pub active: Option<bool>,
}

pub async fn list_warehouses(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<WarehouseQuery>,
) -> AppResult<Json<Vec<Warehouse>>> {
    require(&user.0, "inventory:view")?;

    require_company_wide_project_scope(&user.0)?;
    let rows = sqlx::query_as::<_, Warehouse>(&format!(
        "SELECT {WAREHOUSE_COLUMNS} FROM inventory.warehouse \
         WHERE company_id = $1 AND ($2::bool IS NULL OR is_active = $2) \
         ORDER BY code"
    ))
    .bind(user.0.company_id)
    .bind(query.active)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_warehouse(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateWarehouse>,
) -> AppResult<(StatusCode, Json<Warehouse>)> {
    require(&user.0, "inventory:create")?;

    require_company_wide_project_scope(&user.0)?;
    let mut tx = state.pool.begin().await?;
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, payload.project_id, payload.cost_center_id).await?;
    let code = match payload.code {
        Some(code) => code,
        None => {
            yl_accounting::posting::next_sequence(
                &mut tx,
                user.0.company_id,
                "warehouse",
                "WH-",
                3,
            )
            .await?
        }
    };
    let warehouse = sqlx::query_as::<_, Warehouse>(&format!(
        "INSERT INTO inventory.warehouse (company_id, code, name, project_id, cost_center_id) \
         VALUES ($1, $2, $3, $4, $5) RETURNING {WAREHOUSE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&code)
    .bind(&payload.name)
    .bind(payload.project_id)
    .bind(payload.cost_center_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(warehouse)))
}

pub async fn create_item(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateItem>,
) -> AppResult<(StatusCode, Json<Item>)> {
    require(&user.0, "inventory:create")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.name.trim().is_empty() {
        return Err(AppError::Validation("name is required".to_string()));
    }
    let category = payload
        .category
        .unwrap_or_else(|| "MATERIAL".to_string())
        .to_ascii_uppercase();
    if !matches!(category.as_str(), "MATERIAL" | "FUEL" | "SPARE_PART" | "CONSUMABLE") {
        return Err(AppError::Validation(format!("unknown category {category}")));
    }
    let inventory_role = payload.inventory_role.unwrap_or_else(|| {
        if category == "FUEL" {
            "FUEL".to_string()
        } else {
            "MATERIALS".to_string()
        }
    });
    if !matches!(inventory_role.as_str(), "MATERIALS" | "FUEL") {
        return Err(AppError::Validation(format!(
            "unknown inventory_role {inventory_role}"
        )));
    }

    let mut tx = state.pool.begin().await?;
    let code = match payload.code {
        Some(code) => code,
        None => {
            yl_accounting::posting::next_sequence(&mut tx, user.0.company_id, "item", "ITM-", 5)
                .await?
        }
    };
    let item = sqlx::query_as::<_, Item>(&format!(
        "INSERT INTO inventory.item \
            (company_id, code, name, category, unit, inventory_role, reorder_level, notes) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING {ITEM_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&code)
    .bind(&payload.name)
    .bind(&category)
    .bind(payload.unit.as_deref().unwrap_or("UNIT"))
    .bind(&inventory_role)
    .bind(payload.reorder_level)
    .bind(&payload.notes)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(item)))
}

pub async fn get_item(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "inventory:view")?;

    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let item = item_by_id(&mut conn, user.0.company_id, id).await?;
    let balances = sqlx::query_as::<_, ItemBalance>(
        r#"
        SELECT m.item_id, i.code, i.name, i.unit,
               COALESCE(SUM(m.quantity), 0) AS quantity,
               COALESCE(SUM(m.value_minor), 0)::bigint AS value_minor
        FROM inventory.stock_move m
        JOIN inventory.item i ON i.id = m.item_id
        WHERE m.company_id = $1 AND m.item_id = $2
        GROUP BY m.item_id, i.code, i.name, i.unit
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(Json(serde_json::json!({ "item": item, "balance": balances })))
}

pub async fn update_item(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<UpdateItem>,
) -> AppResult<Json<Item>> {
    require(&user.0, "inventory:edit")?;

    require_company_wide_project_scope(&user.0)?;
    let category = payload.category.map(|value| value.to_ascii_uppercase());
    if let Some(value) = category.as_deref() {
        if !matches!(value, "MATERIAL" | "FUEL" | "SPARE_PART" | "CONSUMABLE") {
            return Err(AppError::Validation(format!("unknown category {value}")));
        }
    }
    let inventory_role = payload.inventory_role.map(|value| value.to_ascii_uppercase());
    if let Some(value) = inventory_role.as_deref() {
        if !matches!(value, "MATERIALS" | "FUEL") {
            return Err(AppError::Validation(format!("unknown inventory_role {value}")));
        }
    }

    let mut tx = state.pool.begin().await?;
    let current_role = sqlx::query_scalar::<_, String>(
        "SELECT inventory_role FROM inventory.item WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("item {id}")))?;
    if inventory_role.as_deref().is_some_and(|next| next != current_role) {
        let has_movements = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2)",
        )
        .bind(user.0.company_id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if has_movements {
            return Err(AppError::Conflict(
                "inventory role cannot change after stock movements exist; use a controlled reclassification workflow".into(),
            ));
        }
    }
    let item = sqlx::query_as::<_, Item>(&format!(
        "UPDATE inventory.item SET \
            name = COALESCE($3, name), \
            category = COALESCE($4, category), \
            unit = COALESCE($5, unit), \
            inventory_role = COALESCE($6, inventory_role), \
            reorder_level = COALESCE($7, reorder_level), \
            is_active = COALESCE($8, is_active), \
            notes = COALESCE($9, notes), \
            updated_at = now(), version = version + 1 \
         WHERE company_id = $1 AND id = $2 RETURNING {ITEM_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(payload.name)
    .bind(category)
    .bind(payload.unit)
    .bind(inventory_role)
    .bind(payload.reorder_level)
    .bind(payload.is_active)
    .bind(payload.notes)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(item))
}

// ── Stock moves ─────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct MoveQuery {
    pub item_id: Option<Uuid>,
    pub warehouse_id: Option<Uuid>,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

pub async fn list_moves(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<MoveQuery>,
) -> AppResult<Json<Vec<StockMove>>> {
    require(&user.0, "inventory:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(200).clamp(1, 500);
    let rows = sqlx::query_as::<_, StockMove>(&format!(
        "SELECT {MOVE_COLUMNS} FROM inventory.stock_move \
         WHERE company_id = $1 \
           AND ($2::uuid IS NULL OR item_id = $2) \
           AND ($3::uuid IS NULL OR warehouse_id = $3) \
           AND ($4::date IS NULL OR move_date >= $4) \
           AND ($5::date IS NULL OR move_date <= $5) \
         ORDER BY move_date DESC, move_no DESC, id DESC LIMIT $6 OFFSET $7"
    ))
    .bind(user.0.company_id)
    .bind(query.item_id)
    .bind(query.warehouse_id)
    .bind(query.from)
    .bind(query.to)
    .bind(limit)
    .bind(query.offset.unwrap_or(0).clamp(0, 1_000_000))
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn on_hand(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<MoveQuery>,
) -> AppResult<Json<Vec<OnHandRow>>> {
    require(&user.0, "inventory:view")?;

    require_company_wide_project_scope(&user.0)?;
    let rows = sqlx::query_as::<_, OnHandRow>(
        r#"
        SELECT m.item_id, i.code AS item_code, i.name AS item_name, i.unit,
               m.warehouse_id, w.code AS warehouse_code,
               SUM(m.quantity) AS quantity,
               COALESCE(SUM(m.value_minor), 0)::bigint AS value_minor
        FROM inventory.stock_move m
        JOIN inventory.item i ON i.id = m.item_id
        JOIN inventory.warehouse w ON w.id = m.warehouse_id
        WHERE m.company_id = $1
          AND ($2::uuid IS NULL OR m.item_id = $2)
          AND ($3::uuid IS NULL OR m.warehouse_id = $3)
        GROUP BY m.item_id, i.code, i.name, i.unit, m.warehouse_id, w.code
        HAVING SUM(m.quantity) <> 0
        ORDER BY i.code, w.code
        "#,
    )
    .bind(user.0.company_id)
    .bind(query.item_id)
    .bind(query.warehouse_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize, Serialize)]
pub struct IssueStock {
    pub issue_date: Option<NaiveDate>,
    pub item_id: Uuid,
    pub warehouse_id: Uuid,
    pub quantity: Decimal,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    /// Optional expense account code; otherwise the project cost role is used.
    pub expense_account_code: Option<String>,
    pub description: Option<String>,
    pub idempotency_key: Option<String>,
}

pub async fn issue_stock(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<IssueStock>,
) -> AppResult<(StatusCode, Json<StockMove>)> {
    require(&user.0, "inventory:issue")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.quantity <= Decimal::ZERO {
        return Err(AppError::Validation("quantity must be positive".to_string()));
    }
    let issue_date = payload.issue_date.unwrap_or_else(|| Utc::now().date_naive());
    let request_fingerprint = stock_issue_request_fingerprint(&payload)?;

    let mut tx = state.pool.begin().await?;

    if let Some(key) = payload.idempotency_key.as_deref() {
        // Serialize requests sharing an idempotency key before checking for an
        // existing movement. The item lock alone is insufficient: concurrent
        // retries can target different items and otherwise both pass this read.
        let lock_key = format!("stock-issue:{}:{key}", user.0.company_id);
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(lock_key)
            .execute(&mut *tx)
            .await?;

        if let Some(existing) = sqlx::query_as::<_, StockMove>(&format!(
            "SELECT {MOVE_COLUMNS} FROM inventory.stock_move \
             WHERE company_id = $1 AND idempotency_key = $2"
        ))
        .bind(user.0.company_id)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?
        {
            if existing.request_fingerprint.as_deref() != Some(request_fingerprint.as_str()) {
                return Err(AppError::IdempotencyMismatch);
            }
            tx.commit().await?;
            return Ok((StatusCode::OK, Json(existing)));
        }
    }

    // Lock before reading item attributes so a concurrent role update
    // either finishes first or observes this movement after it commits.
    lock_item(&mut tx, user.0.company_id, payload.item_id).await?;
    let item = item_by_id(&mut tx, user.0.company_id, payload.item_id).await?;
    if !item.is_active {
        return Err(AppError::Conflict("item is not active".to_string()));
    }
    let warehouse = warehouse_by_id(&mut tx, user.0.company_id, payload.warehouse_id).await?;

    let (on_hand, on_value) = stock_balance(
        &mut tx,
        user.0.company_id,
        payload.item_id,
        payload.warehouse_id,
    )
    .await?;
    if payload.quantity > on_hand {
        return Err(AppError::Conflict(format!(
            "insufficient stock: requested {} but on hand is {}",
            payload.quantity, on_hand
        )));
    }
    let avg_cost = if on_hand > Decimal::ZERO {
        Decimal::from(on_value) / on_hand
    } else {
        Decimal::ZERO
    };
    let value = round_minor(payload.quantity * avg_cost)?;
    if value <= 0 {
        return Err(AppError::Validation(
            "issued stock has zero value; check the item valuation".to_string(),
        ));
    }

    let project_id = payload.project_id.or(warehouse.project_id);
    let cost_center_id = payload.cost_center_id.or(warehouse.cost_center_id);
    let (project_id, cost_center_id) = if project_id.is_none() && cost_center_id.is_none() {
        (None, Some(crate::routes::wallets::default_cost_center(&mut tx, user.0.company_id).await?))
    } else {
        (project_id, cost_center_id)
    };
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, project_id, cost_center_id).await?;

    let description = payload
        .description
        .clone()
        .unwrap_or_else(|| format!("Stock issue — {}", item.name));
    let amount = MoneyMinor(value);
    let inventory_role = inventory_role_for_item(&item.inventory_role);

    let mut lines = Vec::new();
    if let Some(code) = payload.expense_account_code.as_deref() {
        let account = yl_accounting::accounts::by_code(&mut tx, user.0.company_id, code).await?;
        yl_accounting::accounts::validate_account(&account, user.0.company_id)?;
        lines.push(
            JournalLineCommand::debit_account(account.id, amount)
                .with_dimensions(project_id, cost_center_id)
                .with_description(description.clone()),
        );
    } else {
        lines.push(
            JournalLineCommand::debit(issue_account_role(&item.inventory_role), amount)
                .with_dimensions(project_id, cost_center_id)
                .with_description(description.clone()),
        );
    }
    lines.push(
        JournalLineCommand::credit(inventory_role, amount)
            .with_dimensions(project_id, cost_center_id)
            .with_description(description.clone()),
    );

    let source_id = Uuid::now_v7();
    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Stock,
        posting_date: issue_date,
        source_type: "STOCK_ISSUE".to_string(),
        source_id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let movement = insert_move(
        &mut tx,
        user.0.company_id,
        NewStockMove {
            move_date: issue_date,
            item_id: payload.item_id,
            warehouse_id: payload.warehouse_id,
            movement_type: "ISSUE",
            quantity: -payload.quantity,
            unit_cost: Some(avg_cost),
            value_minor: -value,
            project_id,
            cost_center_id,
            journal_id: journal.entry.id,
            source_type: "STOCK_ISSUE",
            source_id,
            idempotency_key: payload.idempotency_key.as_deref(),
            request_fingerprint: payload.idempotency_key.as_ref().map(|_| request_fingerprint.as_str()),
            description: &description,
            created_by: user.0.user_id,
        },
    )
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(movement)))
}


fn stock_issue_request_fingerprint(payload: &IssueStock) -> AppResult<String> {
    let canonical = serde_json::to_vec(payload)?;
    Ok(blake3::hash(&canonical).to_hex().to_string())
}

#[cfg(test)]
mod stock_issue_idempotency_tests {
    use super::*;

    fn payload(quantity: Decimal, item_id: Uuid) -> IssueStock {
        IssueStock {
            issue_date: Some(NaiveDate::from_ymd_opt(2026, 12, 16).unwrap()),
            item_id,
            warehouse_id: Uuid::nil(),
            quantity,
            project_id: None,
            cost_center_id: None,
            expense_account_code: None,
            description: None,
            idempotency_key: Some("request-1".to_string()),
        }
    }

    #[test]
    fn identical_requests_have_identical_fingerprints() {
        let item_id = Uuid::now_v7();
        let first = payload(Decimal::new(125, 2), item_id);
        let retry = payload(Decimal::new(125, 2), item_id);
        assert_eq!(stock_issue_request_fingerprint(&first).unwrap(), stock_issue_request_fingerprint(&retry).unwrap());
    }

    #[test]
    fn changed_quantity_or_item_changes_fingerprint() {
        let item_id = Uuid::now_v7();
        let first = payload(Decimal::new(125, 2), item_id);
        let changed_quantity = payload(Decimal::new(150, 2), item_id);
        let changed_item = payload(Decimal::new(125, 2), Uuid::now_v7());
        assert_ne!(stock_issue_request_fingerprint(&first).unwrap(), stock_issue_request_fingerprint(&changed_quantity).unwrap());
        assert_ne!(stock_issue_request_fingerprint(&first).unwrap(), stock_issue_request_fingerprint(&changed_item).unwrap());
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateOpeningStock {
    pub opening_date: NaiveDate,
    pub item_id: Uuid,
    pub warehouse_id: Uuid,
    pub quantity: Decimal,
    pub unit_cost: Decimal,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub description: Option<String>,
}

/// Record a one-time opening quantity and value for an item/warehouse pair.
/// The debit is posted to the item's inventory control account and the credit
/// to Opening Balance Equity; the stock movement and journal commit atomically.
pub async fn create_opening_stock(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateOpeningStock>,
) -> AppResult<(StatusCode, Json<StockMove>)> {
    require(&user.0, "inventory:adjust")?;
    require_company_wide_project_scope(&user.0)?;
    if payload.quantity <= Decimal::ZERO || payload.unit_cost <= Decimal::ZERO {
        return Err(AppError::Validation(
            "opening quantity and unit cost must both be positive".to_string(),
        ));
    }
    let value = round_minor(payload.quantity * payload.unit_cost)?;
    if value <= 0 {
        return Err(AppError::Validation(
            "opening stock value must be at least one minor currency unit".to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;
    // Lock before reading item attributes so a concurrent role update
    // either finishes first or observes this movement after it commits.
    lock_item(&mut tx, user.0.company_id, payload.item_id).await?;
    let item = item_by_id(&mut tx, user.0.company_id, payload.item_id).await?;
    if !item.is_active {
        return Err(AppError::Conflict("item is not active".to_string()));
    }
    let warehouse = warehouse_by_id(&mut tx, user.0.company_id, payload.warehouse_id).await?;
    if !warehouse.is_active {
        return Err(AppError::Conflict("warehouse is not active".to_string()));
    }

    // The item-row lock is shared with every stock-movement insert trigger,
    // so no receipt/issue/adjustment can race this first-opening check.
    let has_history: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3)",
    )
    .bind(user.0.company_id)
    .bind(payload.item_id)
    .bind(payload.warehouse_id)
    .fetch_one(&mut *tx)
    .await?;
    if has_history {
        return Err(AppError::Conflict(
            "opening stock can only be recorded before any movement exists for this item and warehouse".to_string(),
        ));
    }

    let project_id = payload.project_id.or(warehouse.project_id);
    let cost_center_id = payload.cost_center_id.or(warehouse.cost_center_id);
    let (project_id, cost_center_id) = if project_id.is_none() && cost_center_id.is_none() {
        (None, Some(crate::routes::wallets::default_cost_center(&mut tx, user.0.company_id).await?))
    } else {
        (project_id, cost_center_id)
    };
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, project_id, cost_center_id).await?;

    let description = payload.description.clone().filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("Opening stock — {}", item.name));
    let source_id = Uuid::now_v7();
    let amount = MoneyMinor(value);
    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Stock,
        posting_date: payload.opening_date,
        source_type: "STOCK_OPENING".to_string(),
        source_id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines: vec![
            JournalLineCommand::debit(inventory_role_for_item(&item.inventory_role), amount)
                .with_dimensions(project_id, cost_center_id)
                .with_description(description.clone()),
            JournalLineCommand::credit(AccountRole::OpeningBalanceEquity, amount)
                .with_dimensions(project_id, cost_center_id)
                .with_description(description.clone()),
        ],
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;
    let movement = insert_move(
        &mut tx,
        user.0.company_id,
        NewStockMove {
            move_date: payload.opening_date,
            item_id: payload.item_id,
            warehouse_id: payload.warehouse_id,
            movement_type: "OPENING",
            quantity: payload.quantity,
            unit_cost: Some(payload.unit_cost),
            value_minor: value,
            project_id,
            cost_center_id,
            journal_id: journal.entry.id,
            source_type: "STOCK_OPENING",
            source_id,
            idempotency_key: None,
            request_fingerprint: None,
            description: &description,
            created_by: user.0.user_id,
        },
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(movement)))
}

#[derive(Debug, Deserialize)]
pub struct AdjustStock {
    pub adjustment_date: Option<NaiveDate>,
    pub item_id: Uuid,
    pub warehouse_id: Uuid,
    /// GAIN increases stock, LOSS decreases it.
    pub direction: String,
    pub quantity: Decimal,
    pub unit_cost: Option<Decimal>,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub reason: String,
}

pub async fn adjust_stock(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<AdjustStock>,
) -> AppResult<(StatusCode, Json<StockMove>)> {
    require(&user.0, "inventory:adjust")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.quantity <= Decimal::ZERO {
        return Err(AppError::Validation("quantity must be positive".to_string()));
    }
    let direction = payload.direction.to_ascii_uppercase();
    if !matches!(direction.as_str(), "GAIN" | "LOSS") {
        return Err(AppError::Validation("direction must be GAIN or LOSS".to_string()));
    }
    let adjustment_date = payload.adjustment_date.unwrap_or_else(|| Utc::now().date_naive());

    let mut tx = state.pool.begin().await?;
    // Read the item's posting role only after acquiring the movement lock,
    // so a concurrent role update cannot leave this journal stale.
    lock_item(&mut tx, user.0.company_id, payload.item_id).await?;
    let item = item_by_id(&mut tx, user.0.company_id, payload.item_id).await?;
    let warehouse = warehouse_by_id(&mut tx, user.0.company_id, payload.warehouse_id).await?;

    let (on_hand, on_value) = stock_balance(
        &mut tx,
        user.0.company_id,
        payload.item_id,
        payload.warehouse_id,
    )
    .await?;
    let avg_cost = if on_hand > Decimal::ZERO {
        Decimal::from(on_value) / on_hand
    } else {
        Decimal::ZERO
    };
    let unit_cost = payload.unit_cost.unwrap_or(avg_cost);
    if direction == "GAIN" && unit_cost <= Decimal::ZERO {
        return Err(AppError::Validation(
            "unit_cost is required for a gain adjustment with no stock value".to_string(),
        ));
    }
    if direction == "LOSS" && payload.quantity > on_hand {
        return Err(AppError::Conflict(format!(
            "adjustment exceeds stock on hand ({})",
            on_hand
        )));
    }
    let value = round_minor(payload.quantity * unit_cost)?;
    if value <= 0 {
        return Err(AppError::Validation("adjustment value must be positive".to_string()));
    }

    let project_id = payload.project_id.or(warehouse.project_id);
    let cost_center_id = payload.cost_center_id.or(warehouse.cost_center_id);
    let (project_id, cost_center_id) = if project_id.is_none() && cost_center_id.is_none() {
        (None, Some(crate::routes::wallets::default_cost_center(&mut tx, user.0.company_id).await?))
    } else {
        (project_id, cost_center_id)
    };
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, project_id, cost_center_id).await?;

    let description = format!("Stock {} adjustment — {}", direction, payload.reason);
    let amount = MoneyMinor(value);
    let inventory_role = inventory_role_for_item(&item.inventory_role);
    let (movement_type, quantity, signed_value, lines) = if direction == "GAIN" {
        (
            "ADJUSTMENT_IN",
            payload.quantity,
            value,
            vec![
                JournalLineCommand::debit(inventory_role, amount)
                    .with_dimensions(project_id, cost_center_id)
                    .with_description(description.clone()),
                JournalLineCommand::credit(AccountRole::InventoryAdjustment, amount)
                    .with_dimensions(project_id, cost_center_id)
                    .with_description(description.clone()),
            ],
        )
    } else {
        (
            "ADJUSTMENT_OUT",
            -payload.quantity,
            -value,
            vec![
                JournalLineCommand::debit(AccountRole::InventoryAdjustment, amount)
                    .with_dimensions(project_id, cost_center_id)
                    .with_description(description.clone()),
                JournalLineCommand::credit(inventory_role, amount)
                    .with_dimensions(project_id, cost_center_id)
                    .with_description(description.clone()),
            ],
        )
    };

    let source_id = Uuid::now_v7();
    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Stock,
        posting_date: adjustment_date,
        source_type: "STOCK_ADJUSTMENT".to_string(),
        source_id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let movement = insert_move(
        &mut tx,
        user.0.company_id,
        NewStockMove {
            move_date: adjustment_date,
            item_id: payload.item_id,
            warehouse_id: payload.warehouse_id,
            movement_type,
            quantity,
            unit_cost: Some(unit_cost),
            value_minor: signed_value,
            project_id,
            cost_center_id,
            journal_id: journal.entry.id,
            source_type: "STOCK_ADJUSTMENT",
            source_id,
            idempotency_key: None,
            request_fingerprint: None,
            description: &description,
            created_by: user.0.user_id,
        },
    )
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(movement)))
}


#[derive(Debug, Deserialize)]
pub struct ReverseStockMovement {
    pub reversal_date: Option<NaiveDate>,
    pub reason: String,
}

fn validate_stock_movement_source_shape(
    source_type: &str,
    movement_type: &str,
    quantity: Decimal,
    value_minor: i64,
) -> AppResult<()> {
    let valid = match source_type {
        "STOCK_ISSUE" => {
            movement_type == "ISSUE"
                && quantity < Decimal::ZERO
                && value_minor <= 0
        }
        "STOCK_ADJUSTMENT" => match movement_type {
            "ADJUSTMENT_IN" => quantity > Decimal::ZERO && value_minor >= 0,
            "ADJUSTMENT_OUT" => quantity < Decimal::ZERO && value_minor <= 0,
            _ => false,
        },
        "STOCK_OPENING" => {
            movement_type == "OPENING"
                && quantity > Decimal::ZERO
                && value_minor >= 0
        }
        _ => false,
    };
    if !valid {
        return Err(AppError::Conflict(
            "stock movement type, quantity, and value do not match its source document; manual reconciliation required".into(),
        ));
    }
    Ok(())
}

/// Reverse an issue, adjustment, or opening balance through its source-aware
/// stock workflow. The GL reversal and compensating stock movement are atomic.
pub async fn reverse_stock_movement(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(stock_move_id): Path<Uuid>,
    Json(payload): Json<ReverseStockMovement>,
) -> AppResult<(StatusCode, Json<StockMove>)> {
    require(&user.0, "inventory:adjust")?;
    require(&user.0, "accounting:reverse")?;
    require_company_wide_project_scope(&user.0)?;
    if payload.reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".to_string()));
    }
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let mut tx = state.pool.begin().await?;
    let original = sqlx::query_as::<_, StockMove>(&format!(
        "SELECT {MOVE_COLUMNS} FROM inventory.stock_move WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(stock_move_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("stock movement {stock_move_id}")))?;

    if !matches!(original.source_type.as_str(), "STOCK_ISSUE" | "STOCK_ADJUSTMENT" | "STOCK_OPENING") {
        return Err(AppError::Conflict(
            "this stock movement must be reversed through its originating document workflow".to_string(),
        ));
    }
    validate_stock_movement_source_shape(
        &original.source_type,
        &original.movement_type,
        original.quantity,
        original.value_minor,
    )?;
    let equipment_linked: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM inventory.equipment_issue WHERE stock_move_id = $1)",
    )
    .bind(original.id)
    .fetch_one(&mut *tx)
    .await?;
    if equipment_linked {
        return Err(AppError::Conflict(
            "equipment-linked stock movements must be reversed through the equipment issue workflow".into(),
        ));
    }
    let journal_id = original.journal_id.ok_or_else(|| {
        AppError::Conflict("stock movement has no linked journal".to_string())
    })?;
    let already_reversed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM inventory.stock_move WHERE source_type = 'STOCK_MOVE_REVERSAL' AND source_id = $1)",
    )
    .bind(original.id)
    .fetch_one(&mut *tx)
    .await?;
    if already_reversed {
        return Err(AppError::Conflict("stock movement has already been reversed".to_string()));
    }

    lock_item(&mut tx, user.0.company_id, original.item_id).await?;
    let journal = yl_accounting::posting::load(&mut tx, user.0.company_id, journal_id).await?;
    if journal.entry.source_type.as_deref() != Some(original.source_type.as_str())
        || journal.entry.source_id != Some(original.source_id)
    {
        return Err(AppError::Conflict(
            "stock movement journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }
    if journal.entry.status != "POSTED" {
        return Err(AppError::Conflict("only stock movements with a posted journal can be reversed".to_string()));
    }
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, original.value_minor,
    ).await?;
    for line in &journal.lines {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            line.project_id,
            line.cost_center_id,
        )
        .await?;
    }
    let (on_hand, on_value) = stock_balance(
        &mut tx,
        user.0.company_id,
        original.item_id,
        original.warehouse_id,
    )
    .await?;
    // A quantity-only check can leave a negative inventory valuation when
    // later low-cost receipts replace the original, higher-cost stock. The
    // exact historical value must still be available before removing a
    // positive movement from both the stock and GL ledgers.
    if original.quantity > Decimal::ZERO
        && (on_hand < original.quantity || on_value < original.value_minor)
    {
        return Err(AppError::Conflict(format!(
            "cannot reverse this stock increase: {} units and {} minor value remain, but {} units and {} minor value must be removed",
            on_hand, on_value, original.quantity, original.value_minor
        )));
    }

    let reversal_journal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        payload.reason.trim(),
    )
    .await?;
    let quantity = Decimal::ZERO.checked_sub(original.quantity).ok_or_else(|| {
        AppError::Validation("stock movement reversal quantity overflow".into())
    })?;
    let value_minor = original.value_minor.checked_neg().ok_or_else(|| {
        AppError::Validation("stock movement reversal value overflow".into())
    })?;
    let movement_type = if quantity > Decimal::ZERO { "ADJUSTMENT_IN" } else { "ADJUSTMENT_OUT" };
    let description = format!("Reversal of stock movement {} — {}", original.move_no, payload.reason.trim());
    let movement = insert_move(
        &mut tx,
        user.0.company_id,
        NewStockMove {
            move_date: reversal_date,
            item_id: original.item_id,
            warehouse_id: original.warehouse_id,
            movement_type,
            quantity,
            unit_cost: original.unit_cost,
            value_minor,
            project_id: original.project_id,
            cost_center_id: original.cost_center_id,
            journal_id: reversal_journal.entry.id,
            source_type: "STOCK_MOVE_REVERSAL",
            source_id: original.id,
            idempotency_key: None,
            request_fingerprint: None,
            description: &description,
            created_by: user.0.user_id,
        },
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(movement)))
}

// ── Equipment-linked consumption ────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct EquipmentIssue {
    pub id: Uuid,
    pub company_id: Uuid,
    pub stock_move_id: Uuid,
    pub fixed_asset_id: Uuid,
    pub issue_date: NaiveDate,
    pub usage_kind: String,
    pub usage_reading: Option<Decimal>,
    pub usage_delta: Option<Decimal>,
    pub contractor_id: Option<Uuid>,
    pub settlement_mode: String,
    pub recoverable_minor: i64,
    pub settled_claim_id: Option<Uuid>,
    pub notes: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub reversed_at: Option<DateTime<Utc>>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversal_reason: Option<String>,
    pub version: i32,
}

#[derive(Debug, Deserialize)]
pub struct EquipmentIssueQuery {
    pub fixed_asset_id: Option<Uuid>,
    pub contractor_id: Option<Uuid>,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateEquipmentIssue {
    pub stock_move_id: Uuid,
    pub fixed_asset_id: Uuid,
    pub usage_kind: Option<String>,
    pub usage_reading: Option<Decimal>,
    pub contractor_id: Option<Uuid>,
    pub settlement_mode: Option<String>,
    pub recoverable_minor: Option<i64>,
    pub notes: Option<String>,
}

const EQUIPMENT_ISSUE_COLUMNS: &str = "id, company_id, stock_move_id, fixed_asset_id, \
    issue_date, usage_kind, usage_reading, usage_delta, contractor_id, settlement_mode, \
    recoverable_minor, settled_claim_id, notes, created_by, created_at, reversed_at, \
    reversal_journal_id, reversal_reason, version";

pub async fn list_equipment_issues(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<EquipmentIssueQuery>,
) -> AppResult<Json<Vec<EquipmentIssue>>> {
    require(&user.0, "inventory:view")?;
    require_company_wide_project_scope(&user.0)?;
    if let (Some(from), Some(to)) = (query.from, query.to) {
        if to < from {
            return Err(AppError::Validation("to must not be before from".to_string()));
        }
    }
    let limit = query.limit.unwrap_or(200).clamp(1, 500);
    let offset = query.offset.unwrap_or(0).clamp(0, 1_000_000);
    let rows = sqlx::query_as::<_, EquipmentIssue>(&format!(
        "SELECT {EQUIPMENT_ISSUE_COLUMNS} FROM inventory.equipment_issue \
         WHERE company_id = $1 \
           AND ($2::uuid IS NULL OR fixed_asset_id = $2) \
           AND ($3::uuid IS NULL OR contractor_id = $3) \
           AND ($4::date IS NULL OR issue_date >= $4) \
           AND ($5::date IS NULL OR issue_date <= $5) \
         ORDER BY issue_date DESC, created_at DESC, id DESC LIMIT $6 OFFSET $7"
    ))
    .bind(user.0.company_id)
    .bind(query.fixed_asset_id)
    .bind(query.contractor_id)
    .bind(query.from)
    .bind(query.to)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
pub struct EquipmentIssueReportQuery {
    pub fixed_asset_id: Option<Uuid>,
    pub contractor_id: Option<Uuid>,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct EquipmentIssueReportRow {
    pub fixed_asset_id: Uuid,
    pub asset_no: String,
    pub project_id: Option<Uuid>,
    pub project_code: Option<String>,
    pub project_name: Option<String>,
    pub contractor_id: Option<Uuid>,
    pub contractor_code: Option<String>,
    pub contractor_name: Option<String>,
    pub issue_count: i64,
    pub issued_cost_minor: i64,
    pub project_cost_minor: i64,
    pub recoverable_minor: i64,
    pub recovered_minor: i64,
    pub usage_delta: Decimal,
}

#[derive(Debug, Clone, Serialize)]
pub struct EquipmentIssueReportTotals {
    pub issue_count: i64,
    pub issued_cost_minor: i64,
    pub project_cost_minor: i64,
    pub recoverable_minor: i64,
    pub recovered_minor: i64,
    pub usage_delta: Decimal,
}

#[derive(Debug, Clone, Serialize)]
pub struct EquipmentIssueReportPage {
    pub rows: Vec<EquipmentIssueReportRow>,
    pub total_count: i64,
    pub totals: EquipmentIssueReportTotals,
}

#[derive(Debug, Clone, FromRow)]
struct EquipmentIssueReportPageRow {
    fixed_asset_id: Uuid,
    asset_no: String,
    project_id: Option<Uuid>,
    project_code: Option<String>,
    project_name: Option<String>,
    contractor_id: Option<Uuid>,
    contractor_code: Option<String>,
    contractor_name: Option<String>,
    issue_count: i64,
    issued_cost_minor: i64,
    project_cost_minor: i64,
    recoverable_minor: i64,
    recovered_minor: i64,
    usage_delta: Decimal,
    total_count: i64,
    total_issue_count: i64,
    total_issued_cost_minor: i64,
    total_project_cost_minor: i64,
    total_recoverable_minor: i64,
    total_recovered_minor: i64,
    total_usage_delta: Decimal,
}

/// Company-scoped equipment costs reconciled to posted inventory journals.
/// Contractor recovery is sourced from active claim deductions, not merely
/// the issue's settlement flag, so reversed claim history is excluded.
pub async fn equipment_issue_report(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<EquipmentIssueReportQuery>,
) -> AppResult<Json<EquipmentIssueReportPage>> {
    require(&user.0, "inventory:view")?;
    require_company_wide_project_scope(&user.0)?;
    if let (Some(from), Some(to)) = (query.from, query.to) {
        if to < from {
            return Err(AppError::Validation("to must not be before from".to_string()));
        }
    }
    if query.limit.is_some_and(|limit| limit < 1) || query.offset.is_some_and(|offset| offset < 0) {
        return Err(AppError::Validation("limit must be positive and offset cannot be negative".to_string()));
    }
    let limit = query.limit.unwrap_or(200).min(500);
    let offset = query.offset.unwrap_or(0);

    let report_sql = r#"
        WITH issue_costs AS (
            SELECT
                ei.company_id,
                ei.id AS equipment_issue_id,
                ei.fixed_asset_id,
                fa.asset_no,
                sm.project_id,
                p.code AS project_code,
                p.name AS project_name,
                ei.contractor_id,
                c.code AS contractor_code,
                c.name AS contractor_name,
                ei.recoverable_minor,
                COALESCE(ei.usage_delta, 0)::numeric AS usage_delta,
                COALESCE(journal_totals.issued_cost_minor, 0)::bigint AS issued_cost_minor,
                COALESCE(journal_totals.project_cost_minor, 0)::bigint AS project_cost_minor,
                COALESCE(active_deductions.recovered_minor, 0)::bigint AS recovered_minor
            FROM inventory.equipment_issue ei
            JOIN assets.fixed_asset fa
              ON fa.company_id = ei.company_id AND fa.id = ei.fixed_asset_id
            JOIN inventory.stock_move sm
              ON sm.company_id = ei.company_id AND sm.id = ei.stock_move_id
            LEFT JOIN LATERAL (
                SELECT
                    SUM(jl.debit_minor)::bigint AS issued_cost_minor,
                    SUM(jl.debit_minor) FILTER (WHERE sm.project_id IS NOT NULL AND jl.project_id = sm.project_id)::bigint
                        AS project_cost_minor
                FROM accounting.journal_entry je
                JOIN accounting.journal_line jl
                  ON jl.company_id = je.company_id AND jl.journal_id = je.id
                WHERE je.company_id = ei.company_id
                  AND je.id = sm.journal_id
                  AND je.status = 'POSTED'
                  AND je.posted_at IS NOT NULL
            ) journal_totals ON TRUE
            LEFT JOIN projects.project p
              ON p.company_id = ei.company_id AND p.id = sm.project_id
            LEFT JOIN contractors.contractor c
              ON c.company_id = ei.company_id AND c.id = ei.contractor_id
            LEFT JOIN LATERAL (
                SELECT SUM(cd.amount_minor)::bigint AS recovered_minor
                FROM contractors.claim_deduction cd
                JOIN contractors.claim claim
                  ON claim.company_id = cd.company_id
                 AND claim.id = cd.claim_id
                 AND claim.status = 'POSTED'
                WHERE cd.company_id = ei.company_id
                  AND cd.equipment_issue_id = ei.id
                  AND cd.reversed_at IS NULL
            ) active_deductions ON TRUE
            WHERE ei.company_id = $1
              AND ei.reversed_at IS NULL
              AND ($2::uuid IS NULL OR ei.fixed_asset_id = $2)
              AND ($3::uuid IS NULL OR ei.contractor_id = $3)
              AND ($4::date IS NULL OR ei.issue_date >= $4)
              AND ($5::date IS NULL OR ei.issue_date <= $5)
        ),
        grouped AS (
            SELECT
                fixed_asset_id,
                asset_no,
                project_id,
                project_code,
                project_name,
                contractor_id,
                contractor_code,
                contractor_name,
                COUNT(*)::bigint AS issue_count,
                SUM(issued_cost_minor)::bigint AS issued_cost_minor,
                SUM(project_cost_minor)::bigint AS project_cost_minor,
                SUM(recoverable_minor)::bigint AS recoverable_minor,
                SUM(recovered_minor)::bigint AS recovered_minor,
                COALESCE(SUM(usage_delta), 0)::numeric AS usage_delta
            FROM issue_costs
            GROUP BY fixed_asset_id, asset_no, project_id, project_code, project_name,
                     contractor_id, contractor_code, contractor_name
        )
        SELECT
            grouped.*,
            COUNT(*) OVER()::bigint AS total_count,
            SUM(issue_count) OVER()::bigint AS total_issue_count,
            SUM(issued_cost_minor) OVER()::bigint AS total_issued_cost_minor,
            SUM(project_cost_minor) OVER()::bigint AS total_project_cost_minor,
            SUM(recoverable_minor) OVER()::bigint AS total_recoverable_minor,
            SUM(recovered_minor) OVER()::bigint AS total_recovered_minor,
            SUM(usage_delta) OVER()::numeric AS total_usage_delta
        FROM grouped
        ORDER BY asset_no, project_code NULLS LAST, contractor_code NULLS LAST,
                 fixed_asset_id, project_id NULLS LAST, contractor_id NULLS LAST
        LIMIT $6 OFFSET $7
        "#;
    let page_rows = sqlx::query_as::<_, EquipmentIssueReportPageRow>(report_sql)
        .bind(user.0.company_id)
        .bind(query.fixed_asset_id)
        .bind(query.contractor_id)
        .bind(query.from)
        .bind(query.to)
        .bind(limit)
        .bind(offset)
        .fetch_all(&state.pool)
        .await?;
    // A page beyond the end still reports the full filtered count and totals.
    let metadata_rows = if page_rows.is_empty() && offset > 0 {
        sqlx::query_as::<_, EquipmentIssueReportPageRow>(report_sql)
            .bind(user.0.company_id)
            .bind(query.fixed_asset_id)
            .bind(query.contractor_id)
            .bind(query.from)
            .bind(query.to)
            .bind(1_i64)
            .bind(0_i64)
            .fetch_all(&state.pool)
            .await?
    } else {
        Vec::new()
    };
    let metadata = page_rows.first().or_else(|| metadata_rows.first());
    let total_count = metadata.map(|row| row.total_count).unwrap_or(0);
    let totals = metadata.map(|row| EquipmentIssueReportTotals {
        issue_count: row.total_issue_count,
        issued_cost_minor: row.total_issued_cost_minor,
        project_cost_minor: row.total_project_cost_minor,
        recoverable_minor: row.total_recoverable_minor,
        recovered_minor: row.total_recovered_minor,
        usage_delta: row.total_usage_delta,
    }).unwrap_or(EquipmentIssueReportTotals {
        issue_count: 0,
        issued_cost_minor: 0,
        project_cost_minor: 0,
        recoverable_minor: 0,
        recovered_minor: 0,
        usage_delta: Decimal::ZERO,
    });
    let rows = page_rows.into_iter().map(|row| EquipmentIssueReportRow {
        fixed_asset_id: row.fixed_asset_id,
        asset_no: row.asset_no,
        project_id: row.project_id,
        project_code: row.project_code,
        project_name: row.project_name,
        contractor_id: row.contractor_id,
        contractor_code: row.contractor_code,
        contractor_name: row.contractor_name,
        issue_count: row.issue_count,
        issued_cost_minor: row.issued_cost_minor,
        project_cost_minor: row.project_cost_minor,
        recoverable_minor: row.recoverable_minor,
        recovered_minor: row.recovered_minor,
        usage_delta: row.usage_delta,
    }).collect();

    Ok(Json(EquipmentIssueReportPage { rows, total_count, totals }))
}

pub async fn create_equipment_issue(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateEquipmentIssue>,
) -> AppResult<(StatusCode, Json<EquipmentIssue>)> {
    require(&user.0, "inventory:issue")?;
    require_company_wide_project_scope(&user.0)?;

    let usage_kind = payload.usage_kind.unwrap_or_else(|| "NONE".to_string()).to_ascii_uppercase();
    if !matches!(usage_kind.as_str(), "NONE" | "HOURS" | "ODOMETER" | "CYCLES") {
        return Err(AppError::Validation("usage_kind must be NONE, HOURS, ODOMETER, or CYCLES".to_string()));
    }
    let settlement_mode = payload.settlement_mode.unwrap_or_else(|| "PROJECT_COST".to_string()).to_ascii_uppercase();
    if !matches!(settlement_mode.as_str(), "PROJECT_COST" | "CONTRACTOR_DEDUCTION" | "FREE_ISSUE") {
        return Err(AppError::Validation("settlement_mode must be PROJECT_COST, CONTRACTOR_DEDUCTION, or FREE_ISSUE".to_string()));
    }
    let recoverable_minor = payload.recoverable_minor.unwrap_or(0);
    if recoverable_minor < 0 {
        return Err(AppError::Validation("recoverable_minor cannot be negative".to_string()));
    }
    if usage_kind == "NONE" {
        if payload.usage_reading.is_some() {
            return Err(AppError::Validation("usage_reading must be omitted when usage_kind is NONE".to_string()));
        }
    } else if payload.usage_reading.is_none_or(|reading| reading < Decimal::ZERO) {
        return Err(AppError::Validation("a non-negative usage_reading is required for the selected usage_kind".to_string()));
    }
    if settlement_mode == "CONTRACTOR_DEDUCTION" {
        if payload.contractor_id.is_none() || recoverable_minor <= 0 {
            return Err(AppError::Validation("contractor_id and positive recoverable_minor are required for contractor deductions".to_string()));
        }
    } else if recoverable_minor != 0 {
        return Err(AppError::Validation("recoverable_minor must be zero unless settlement_mode is CONTRACTOR_DEDUCTION".to_string()));
    }

    let mut tx = state.pool.begin().await?;
    // Lock the asset so concurrent readings for the same meter cannot both
    // calculate usage_delta from the same previous reading.
    let (asset_status, asset_project_id, asset_cost_center_id) =
        sqlx::query_as::<_, (String, Option<Uuid>, Option<Uuid>)>(
            "SELECT status, project_id, cost_center_id FROM assets.fixed_asset WHERE company_id = $1 AND id = $2 FOR UPDATE"
        )
        .bind(user.0.company_id)
        .bind(payload.fixed_asset_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("fixed asset {}", payload.fixed_asset_id)))?;
    if asset_status != "ACTIVE" {
        return Err(AppError::Conflict("equipment issues can only be assigned to active fixed assets".to_string()));
    }

    let movement = sqlx::query_as::<_, StockMove>(&format!(
        "SELECT {MOVE_COLUMNS} FROM inventory.stock_move \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(payload.stock_move_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("stock movement {}", payload.stock_move_id)))?;
    if movement.movement_type != "ISSUE"
        || movement.source_type != "STOCK_ISSUE"
        || movement.quantity >= Decimal::ZERO
        || movement.value_minor >= 0
        || movement.journal_id.is_none()
    {
        return Err(AppError::Validation(
            "equipment issue must reference a posted stock ISSUE movement".to_string(),
        ));
    }

    let already_linked: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM inventory.equipment_issue WHERE stock_move_id = $1)",
    )
    .bind(movement.id)
    .fetch_one(&mut *tx)
    .await?;
    if already_linked {
        return Err(AppError::Conflict(
            "stock ISSUE movement is already assigned to an equipment issue".into(),
        ));
    }

    // A journal reference alone is insufficient: direct or historical writes
    // can leave a movement linked to a draft/reversed journal. Lock the journal
    // while checking its posted state so it cannot be reversed concurrently.
    let journal_id = movement.journal_id.expect("validated journal reference");
    let journal = sqlx::query_as::<_, (String, Option<DateTime<Utc>>)>(
        "SELECT status, posted_at FROM accounting.journal_entry \
         WHERE company_id = $1 AND id = $2 FOR SHARE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("journal {journal_id}")))?;
    validate_equipment_issue_journal(&journal.0, journal.1)?;
    let source_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>)>(
        "SELECT source_type, source_id FROM accounting.journal_entry WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_one(&mut *tx)
    .await?;
    if source_identity.0.as_deref() != Some("STOCK_ISSUE")
        || source_identity.1 != Some(movement.source_id)
    {
        return Err(AppError::Conflict(
            "equipment issue stock journal source identity is missing or inconsistent".into(),
        ));
    }
    // Do not attach an equipment-usage record to a stock issue whose GL
    // journal is balanced but does not represent the movement's actual value.
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx,
        user.0.company_id,
        journal_id,
        movement.value_minor,
    )
    .await?;

    validate_project_dimensions_in_company(&mut tx, user.0.company_id, movement.project_id, movement.cost_center_id).await?;
    validate_equipment_issue_asset_dimensions(
        asset_project_id,
        asset_cost_center_id,
        movement.project_id,
        movement.cost_center_id,
    )?;

    if let Some(contractor_id) = payload.contractor_id {
        let exists = sqlx::query_scalar::<_, i32>(
            "SELECT 1 FROM contractors.contractor WHERE company_id = $1 AND id = $2"
        )
        .bind(user.0.company_id)
        .bind(contractor_id)
        .fetch_optional(&mut *tx)
        .await?;
        if exists.is_none() {
            return Err(AppError::NotFound(format!("contractor {contractor_id}")));
        }
    }

    let usage_delta = if usage_kind == "NONE" {
        None
    } else {
        let reading = payload.usage_reading.expect("validated usage reading");
        let previous = sqlx::query_scalar::<_, Decimal>(
            "SELECT usage_reading FROM inventory.equipment_issue \
             WHERE company_id = $1 AND fixed_asset_id = $2 AND usage_kind = $3 \
               AND reversed_at IS NULL AND usage_reading IS NOT NULL \
             ORDER BY issue_date DESC, created_at DESC, id DESC LIMIT 1"
        )
        .bind(user.0.company_id)
        .bind(payload.fixed_asset_id)
        .bind(&usage_kind)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(previous) = previous {
            if reading < previous {
                return Err(AppError::Validation("usage_reading cannot be lower than the previous reading for this asset and meter".to_string()));
            }
            Some(reading - previous)
        } else {
            Some(Decimal::ZERO)
        }
    };

    let issue = sqlx::query_as::<_, EquipmentIssue>(&format!(
        "INSERT INTO inventory.equipment_issue \
            (company_id, stock_move_id, fixed_asset_id, issue_date, usage_kind, \
             usage_reading, usage_delta, contractor_id, settlement_mode, \
             recoverable_minor, notes, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) \
         RETURNING {EQUIPMENT_ISSUE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(movement.id)
    .bind(payload.fixed_asset_id)
    .bind(movement.move_date)
    .bind(&usage_kind)
    .bind(payload.usage_reading)
    .bind(usage_delta)
    .bind(payload.contractor_id)
    .bind(&settlement_mode)
    .bind(recoverable_minor)
    .bind(payload.notes)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(issue)))
}

/// Require the journal backing an equipment issue to be posted and timestamped.
fn validate_equipment_issue_journal(
    status: &str,
    posted_at: Option<DateTime<Utc>>,
) -> AppResult<()> {
    if status != "POSTED" || posted_at.is_none() {
        return Err(AppError::Validation(
            "equipment issue must reference a stock ISSUE with a posted journal".to_string(),
        ));
    }
    Ok(())
}

/// Enforce the accounting dimensions of an explicitly project-assigned asset.
/// Unassigned assets may be used by movements carrying their own dimensions.
fn validate_equipment_issue_asset_dimensions(
    asset_project_id: Option<Uuid>,
    asset_cost_center_id: Option<Uuid>,
    movement_project_id: Option<Uuid>,
    movement_cost_center_id: Option<Uuid>,
) -> AppResult<()> {
    if asset_project_id.is_some() && asset_project_id != movement_project_id {
        return Err(AppError::Validation(
            "stock movement project must match the fixed asset's assigned project".to_string(),
        ));
    }
    if asset_cost_center_id.is_some() && asset_cost_center_id != movement_cost_center_id {
        return Err(AppError::Validation(
            "stock movement cost center must match the fixed asset's assigned cost center".to_string(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod equipment_issue_dimension_tests {
    use super::validate_equipment_issue_asset_dimensions;
    use yl_core::errors::AppError;
    use uuid::Uuid;

    #[test]
    fn equipment_issue_requires_posted_journal() {
        use chrono::Utc;
        let now = Utc::now();
        assert!(super::validate_equipment_issue_journal("POSTED", Some(now)).is_ok());
        assert!(matches!(
            super::validate_equipment_issue_journal("DRAFT", None),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            super::validate_equipment_issue_journal("REVERSED", Some(now)),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            super::validate_equipment_issue_journal("POSTED", None),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn unassigned_asset_accepts_movement_dimensions() {
        assert!(validate_equipment_issue_asset_dimensions(None, None, Some(Uuid::now_v7()), Some(Uuid::now_v7())).is_ok());
    }

    #[test]
    fn assigned_asset_requires_matching_project_and_cost_center() {
        let project = Uuid::now_v7();
        let cost_center = Uuid::now_v7();
        assert!(validate_equipment_issue_asset_dimensions(Some(project), Some(cost_center), Some(project), Some(cost_center)).is_ok());
        assert!(matches!(
            validate_equipment_issue_asset_dimensions(Some(project), None, None, None),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            validate_equipment_issue_asset_dimensions(None, Some(cost_center), None, None),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn stock_movement_reversal_requires_source_consistent_movement_shape() {
        use rust_decimal::Decimal;
        let positive = Decimal::new(10, 0);
        let negative = Decimal::new(-10, 0);

        assert!(super::validate_stock_movement_source_shape("STOCK_OPENING", "OPENING", positive, 2_500).is_ok());
        assert!(matches!(
            super::validate_stock_movement_source_shape("STOCK_OPENING", "ADJUSTMENT_IN", positive, 2_500),
            Err(AppError::Conflict(_))
        ));
        assert!(matches!(
            super::validate_stock_movement_source_shape("STOCK_OPENING", "OPENING", negative, -2_500),
            Err(AppError::Conflict(_))
        ));

        assert!(super::validate_stock_movement_source_shape("STOCK_ISSUE", "ISSUE", negative, -2_500).is_ok());
        assert!(matches!(
            super::validate_stock_movement_source_shape("STOCK_ISSUE", "ADJUSTMENT_OUT", negative, -2_500),
            Err(AppError::Conflict(_))
        ));

        assert!(super::validate_stock_movement_source_shape("STOCK_ADJUSTMENT", "ADJUSTMENT_IN", positive, 2_500).is_ok());
        assert!(super::validate_stock_movement_source_shape("STOCK_ADJUSTMENT", "ADJUSTMENT_OUT", negative, -2_500).is_ok());
        assert!(matches!(
            super::validate_stock_movement_source_shape("STOCK_ADJUSTMENT", "OPENING", positive, 2_500),
            Err(AppError::Conflict(_))
        ));
    }
}


/// Reverse an equipment issue atomically with its stock movement and journal.
/// A settled issue must first be released by reversing its contractor claim.
pub async fn reverse_equipment_issue(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(issue_id): Path<Uuid>,
    Json(payload): Json<ReverseStockMovement>,
) -> AppResult<(StatusCode, Json<EquipmentIssue>)> {
    require(&user.0, "inventory:adjust")?;
    require(&user.0, "accounting:reverse")?;
    require_company_wide_project_scope(&user.0)?;
    if payload.reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let mut tx = state.pool.begin().await?;

    let (asset_id, stock_move_id): (Uuid, Uuid) = sqlx::query_as(
        "SELECT fixed_asset_id, stock_move_id FROM inventory.equipment_issue WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(issue_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("equipment issue {issue_id}")))?;

    // Match create_equipment_issue lock order: asset, equipment issue, stock move.
    let asset_status: String = sqlx::query_scalar(
        "SELECT status FROM assets.fixed_asset WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(asset_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("fixed asset {asset_id}")))?;
    if asset_status != "ACTIVE" {
        return Err(AppError::Conflict("equipment issue can only be reversed while its fixed asset is active".into()));
    }

    let issue = sqlx::query_as::<_, EquipmentIssue>(&format!(
        "SELECT {EQUIPMENT_ISSUE_COLUMNS} FROM inventory.equipment_issue WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(issue_id)
    .fetch_one(&mut *tx)
    .await?;
    // Reconcile the references read before locking the issue row with the
    // locked row itself. A concurrent or out-of-band reassignment must not
    // let this reversal act on a stale asset or stock-movement reference.
    if issue.fixed_asset_id != asset_id || issue.stock_move_id != stock_move_id {
        return Err(AppError::Conflict(
            "equipment issue asset or stock movement changed while reversal was starting; manual reconciliation required".into(),
        ));
    }
    let duplicate_issue_links: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM inventory.equipment_issue WHERE stock_move_id = $1 AND id <> $2",
    )
    .bind(stock_move_id)
    .bind(issue_id)
    .fetch_one(&mut *tx)
    .await?;
    if duplicate_issue_links > 0 {
        return Err(AppError::Conflict(
            "stock movement is linked to multiple equipment issue records; manual reconciliation required".into(),
        ));
    }
    if issue.reversed_at.is_some() || issue.reversal_journal_id.is_some() || issue.reversal_reason.is_some() {
        return Err(AppError::Conflict("equipment issue has already been reversed".into()));
    }
    if issue.settled_claim_id.is_some() {
        return Err(AppError::Conflict("reverse the settled contractor claim before reversing this equipment issue".into()));
    }
    let active_deductions: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM contractors.claim_deduction WHERE equipment_issue_id = $1 AND reversed_at IS NULL",
    )
    .bind(issue_id)
    .fetch_one(&mut *tx)
    .await?;
    if active_deductions > 0 {
        return Err(AppError::Conflict("equipment issue still has active contractor claim deductions".into()));
    }
    // Usage deltas are calculated from the previous active meter reading.
    // Reversing an older reading while a later reading remains active would
    // leave that later row's persisted delta based on a reading that no longer
    // belongs to the active history. Require later readings to be reversed first.
    if issue.usage_reading.is_some() && issue.usage_kind != "NONE" {
        let later_active_reading: bool = sqlx::query_scalar(
            r#"
            SELECT EXISTS (
                SELECT 1
                FROM inventory.equipment_issue later
                WHERE later.company_id = $1
                  AND later.fixed_asset_id = $2
                  AND later.usage_kind = $3
                  AND later.usage_reading IS NOT NULL
                  AND later.reversed_at IS NULL
                  AND (later.issue_date, later.created_at, later.id)
                      > ($4, $5, $6)
            )
            "#,
        )
        .bind(user.0.company_id)
        .bind(issue.fixed_asset_id)
        .bind(&issue.usage_kind)
        .bind(issue.issue_date)
        .bind(issue.created_at)
        .bind(issue.id)
        .fetch_one(&mut *tx)
        .await?;
        if later_active_reading {
            return Err(AppError::Conflict(
                "reverse later active equipment usage readings for this asset and meter first".into(),
            ));
        }
    }

    let original = sqlx::query_as::<_, StockMove>(&format!(
        "SELECT {MOVE_COLUMNS} FROM inventory.stock_move WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(stock_move_id)
    .fetch_one(&mut *tx)
    .await?;
    if original.source_type != "STOCK_ISSUE"
        || original.movement_type != "ISSUE"
        || original.quantity >= Decimal::ZERO
        || original.value_minor >= 0
    {
        return Err(AppError::Conflict("equipment issue no longer matches its original stock ISSUE movement".into()));
    }
    let journal_id = original.journal_id
        .ok_or_else(|| AppError::Conflict("equipment issue stock movement has no journal".into()))?;
    let journal = yl_accounting::posting::load(&mut tx, user.0.company_id, journal_id).await?;
    if journal.entry.source_type.as_deref() != Some("STOCK_ISSUE")
        || journal.entry.source_id != Some(original.source_id)
        || journal.entry.status != "POSTED"
    {
        return Err(AppError::Conflict("equipment issue stock journal identity is missing or inconsistent".into()));
    }
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, original.value_minor,
    ).await?;
    for line in &journal.lines {
        validate_project_dimensions_in_company(
            &mut tx,
            user.0.company_id,
            line.project_id,
            line.cost_center_id,
        )
        .await?;
    }

    // Mark the issue reversed first so the database's journal-protection
    // trigger permits this source-owned reversal. The whole sequence is one
    // transaction, so any later error rolls this marker back.
    sqlx::query(
        "UPDATE inventory.equipment_issue SET reversed_at = now(), version = version + 1 WHERE company_id = $1 AND id = $2 AND reversed_at IS NULL",
    )
    .bind(user.0.company_id)
    .bind(issue_id)
    .execute(&mut *tx)
    .await?;

    let reversal = yl_accounting::posting::reverse(
        &mut tx,
        user.0.company_id,
        user.0.user_id,
        journal_id,
        reversal_date,
        payload.reason.trim(),
    )
    .await?;
    let reversal_quantity = Decimal::ZERO.checked_sub(original.quantity).ok_or_else(|| {
        AppError::Validation("equipment issue reversal quantity overflow".into())
    })?;
    let reversal_value = original.value_minor.checked_neg().ok_or_else(|| {
        AppError::Validation("equipment issue reversal value overflow".into())
    })?;
    let description = format!(
        "Reversal of equipment issue {} — {}",
        original.move_no,
        payload.reason.trim()
    );
    let reversal_move = insert_move(
        &mut tx,
        user.0.company_id,
        NewStockMove {
            move_date: reversal_date,
            item_id: original.item_id,
            warehouse_id: original.warehouse_id,
            movement_type: "ADJUSTMENT_IN",
            quantity: reversal_quantity,
            unit_cost: original.unit_cost,
            value_minor: reversal_value,
            project_id: original.project_id,
            cost_center_id: original.cost_center_id,
            journal_id: reversal.entry.id,
            source_type: "STOCK_MOVE_REVERSAL",
            source_id: original.id,
            idempotency_key: None,
            request_fingerprint: None,
            description: &description,
            created_by: user.0.user_id,
        },
    )
    .await?;
    let _ = reversal_move;

    let updated = sqlx::query_as::<_, EquipmentIssue>(&format!(
        "UPDATE inventory.equipment_issue SET reversal_journal_id = $3, reversal_reason = $4 WHERE company_id = $1 AND id = $2 AND reversed_at IS NOT NULL AND reversal_journal_id IS NULL AND reversal_reason IS NULL RETURNING {EQUIPMENT_ISSUE_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(issue_id)
    .bind(reversal.entry.id)
    .bind(payload.reason.trim())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("equipment issue reversal marker changed while posting".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'EQUIPMENT_ISSUE_REVERSED', 'EQUIPMENT_ISSUE', $3,
                jsonb_build_object('stock_move_id', $4, 'settled_claim_id', $5),
                jsonb_build_object('reversal_journal_id', $6, 'reason', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(issue.id)
    .bind(issue.stock_move_id)
    .bind(issue.settled_claim_id)
    .bind(reversal.entry.id)
    .bind(payload.reason.trim())
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(updated)))
}
