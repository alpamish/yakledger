//! Fixed assets: categories, acquisition, straight-line depreciation runs,
//! disposal, and the asset register.
//!
//! * Acquisition  — Dr fixed assets / Cr cash or AP supplier
//! * Depreciation — Dr depreciation expense / Cr accumulated depreciation
//! * Disposal     — Dr cash + Dr accumulated depreciation + Dr loss
//!                  / Cr fixed assets + Cr gain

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
use crate::routes::inventory::round_minor;
use crate::routes::journals::ReverseJournal;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AssetCategory {
    pub id: Uuid,
    pub company_id: Uuid,
    pub code: String,
    pub name: String,
    pub useful_life_months: i32,
    pub salvage_percent: Decimal,
    pub depreciation_method: String,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

const CATEGORY_COLUMNS: &str = "id, company_id, code, name, useful_life_months, \
    salvage_percent, depreciation_method, is_active, created_at, updated_at, version";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct FixedAsset {
    pub id: Uuid,
    pub company_id: Uuid,
    pub asset_no: String,
    pub name: String,
    pub category_id: Uuid,
    pub serial_no: Option<String>,
    pub acquisition_date: NaiveDate,
    pub cost_minor: i64,
    pub salvage_minor: i64,
    pub useful_life_months: i32,
    pub accumulated_depreciation_minor: i64,
    pub status: String,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub funding_type: String,
    pub cash_account_id: Option<Uuid>,
    pub supplier_id: Option<Uuid>,
    pub acquisition_journal_id: Option<Uuid>,
    pub acquisition_reversal_reason: Option<String>,
    pub disposed_at: Option<NaiveDate>,
    pub disposal_proceeds_minor: Option<i64>,
    pub disposal_journal_id: Option<Uuid>,
    pub disposal_reversal_reason: Option<String>,
    pub notes: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

const ASSET_COLUMNS: &str = "id, company_id, asset_no, name, category_id, serial_no, \
    acquisition_date, cost_minor, salvage_minor, useful_life_months, \
    accumulated_depreciation_minor, status, project_id, cost_center_id, funding_type, \
    cash_account_id, supplier_id, acquisition_journal_id, acquisition_reversal_reason, disposed_at, \
    disposal_proceeds_minor, disposal_journal_id, disposal_reversal_reason, notes, created_by, created_at, \
    updated_at, version";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DepreciationRun {
    pub id: Uuid,
    pub company_id: Uuid,
    pub run_no: String,
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub status: String,
    pub total_minor: i64,
    pub journal_id: Option<Uuid>,
    pub reversal_journal_id: Option<Uuid>,
    pub reversed_at: Option<DateTime<Utc>>,
    pub reversal_reason: Option<String>,
    pub notes: Option<String>,
    pub created_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub version: i32,
}

const RUN_COLUMNS: &str = "id, company_id, run_no, period_start, period_end, status, \
    total_minor, journal_id, reversal_journal_id, reversed_at, reversal_reason, notes, created_by, created_at, version";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DepreciationLine {
    pub id: Uuid,
    pub company_id: Uuid,
    pub run_id: Uuid,
    pub asset_id: Uuid,
    pub amount_minor: i64,
    pub accumulated_after_minor: i64,
}

const RUN_LINE_COLUMNS: &str = "id, company_id, run_id, asset_id, amount_minor, \
    accumulated_after_minor";

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AssetRegisterRow {
    pub id: Uuid,
    pub asset_no: String,
    pub name: String,
    pub category_code: String,
    pub category_name: String,
    pub acquisition_date: NaiveDate,
    pub cost_minor: i64,
    pub salvage_minor: i64,
    pub accumulated_depreciation_minor: i64,
    pub net_book_value_minor: i64,
    pub status: String,
}

async fn category_by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<AssetCategory> {
    sqlx::query_as::<_, AssetCategory>(&format!(
        "SELECT {CATEGORY_COLUMNS} FROM assets.asset_category \
         WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("asset category {id}")))
}

async fn asset_by_id(
    conn: &mut PgConnection,
    company_id: Uuid,
    id: Uuid,
) -> AppResult<FixedAsset> {
    sqlx::query_as::<_, FixedAsset>(&format!(
        "SELECT {ASSET_COLUMNS} FROM assets.fixed_asset WHERE company_id = $1 AND id = $2"
    ))
    .bind(company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("fixed asset {id}")))
}

async fn run_lines(
    conn: &mut PgConnection,
    company_id: Uuid,
    run_id: Uuid,
) -> AppResult<Vec<DepreciationLine>> {
    Ok(sqlx::query_as::<_, DepreciationLine>(&format!(
        "SELECT {RUN_LINE_COLUMNS} FROM assets.depreciation_line \
         WHERE company_id = $1 AND run_id = $2 ORDER BY asset_id"
    ))
    .bind(company_id)
    .bind(run_id)
    .fetch_all(&mut *conn)
    .await?)
}

// ── Categories ──────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateCategory {
    pub code: Option<String>,
    pub name: String,
    pub useful_life_months: i32,
    pub salvage_percent: Option<Decimal>,
}

#[derive(Debug, Deserialize)]
pub struct CategoryQuery {
    pub active: Option<bool>,
}

pub async fn list_categories(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<CategoryQuery>,
) -> AppResult<Json<Vec<AssetCategory>>> {
    require(&user.0, "assets:view")?;

    require_company_wide_project_scope(&user.0)?;
    let rows = sqlx::query_as::<_, AssetCategory>(&format!(
        "SELECT {CATEGORY_COLUMNS} FROM assets.asset_category \
         WHERE company_id = $1 AND ($2::bool IS NULL OR is_active = $2) ORDER BY code"
    ))
    .bind(user.0.company_id)
    .bind(query.active)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_category(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateCategory>,
) -> AppResult<(StatusCode, Json<AssetCategory>)> {
    require(&user.0, "assets:create")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.useful_life_months <= 0 {
        return Err(AppError::Validation(
            "useful_life_months must be positive".to_string(),
        ));
    }
    let salvage = payload.salvage_percent.unwrap_or(Decimal::ZERO);
    if salvage < Decimal::ZERO || salvage > Decimal::ONE_HUNDRED {
        return Err(AppError::Validation(
            "salvage_percent must be between 0 and 100".to_string(),
        ));
    }
    let mut tx = state.pool.begin().await?;
    let code = match payload.code {
        Some(code) => code,
        None => {
            yl_accounting::posting::next_sequence(
                &mut tx,
                user.0.company_id,
                "asset_category",
                "AC-",
                3,
            )
            .await?
        }
    };
    let category = sqlx::query_as::<_, AssetCategory>(&format!(
        "INSERT INTO assets.asset_category \
            (company_id, code, name, useful_life_months, salvage_percent) \
         VALUES ($1, $2, $3, $4, $5) RETURNING {CATEGORY_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&code)
    .bind(&payload.name)
    .bind(payload.useful_life_months)
    .bind(salvage)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(category)))
}

// ── Assets ──────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateAsset {
    pub asset_no: Option<String>,
    pub name: String,
    pub category_id: Uuid,
    pub serial_no: Option<String>,
    pub acquisition_date: Option<NaiveDate>,
    pub cost_minor: i64,
    pub salvage_minor: Option<i64>,
    pub useful_life_months: Option<i32>,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub funding_type: Option<String>,
    pub cash_account_code: Option<String>,
    pub supplier_id: Option<Uuid>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AssetQuery {
    pub status: Option<String>,
    pub category_id: Option<Uuid>,
    pub limit: Option<i64>,
}

pub async fn list_assets(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<AssetQuery>,
) -> AppResult<Json<Vec<FixedAsset>>> {
    require(&user.0, "assets:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(200).clamp(1, 500);
    let rows = sqlx::query_as::<_, FixedAsset>(&format!(
        "SELECT {ASSET_COLUMNS} FROM assets.fixed_asset \
         WHERE company_id = $1 \
           AND ($2::text IS NULL OR status = $2) \
           AND ($3::uuid IS NULL OR category_id = $3) \
         ORDER BY asset_no LIMIT $4"
    ))
    .bind(user.0.company_id)
    .bind(query.status.map(|s| s.to_ascii_uppercase()))
    .bind(query.category_id)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn create_asset(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateAsset>,
) -> AppResult<(StatusCode, Json<FixedAsset>)> {
    require(&user.0, "assets:create")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.cost_minor <= 0 {
        return Err(AppError::Validation("cost_minor must be positive".to_string()));
    }
    let acquisition_date = payload.acquisition_date.unwrap_or_else(|| Utc::now().date_naive());
    let funding = payload
        .funding_type
        .unwrap_or_else(|| "CASH".to_string())
        .to_ascii_uppercase();
    if !matches!(funding.as_str(), "CASH" | "SUPPLIER") {
        return Err(AppError::Validation("funding_type must be CASH or SUPPLIER".to_string()));
    }

    let mut tx = state.pool.begin().await?;
    let category = category_by_id(&mut tx, user.0.company_id, payload.category_id).await?;
    if !category.is_active {
        return Err(AppError::Conflict("asset category is not active".to_string()));
    }
    let useful_life = payload
        .useful_life_months
        .unwrap_or(category.useful_life_months);
    if useful_life <= 0 {
        return Err(AppError::Validation(
            "useful_life_months must be positive".to_string(),
        ));
    }
    let salvage = match payload.salvage_minor {
        Some(value) => value,
        None => round_minor(
            Decimal::from(payload.cost_minor) * category.salvage_percent / Decimal::ONE_HUNDRED,
        )?,
    };
    if salvage < 0 || salvage >= payload.cost_minor {
        return Err(AppError::Validation(
            "salvage_minor must be non-negative and less than cost_minor".to_string(),
        ));
    }

    // Resolve the credit side.
    let (cash_account_id, supplier_id, party) = if funding == "SUPPLIER" {
        let supplier_id = payload.supplier_id.ok_or_else(|| {
            AppError::Validation("supplier_id is required for supplier-funded assets".to_string())
        })?;
        let exists = sqlx::query_scalar::<_, i32>(
            "SELECT 1 FROM procurement.supplier WHERE company_id = $1 AND id = $2",
        )
        .bind(user.0.company_id)
        .bind(supplier_id)
        .fetch_optional(&mut *tx)
        .await?;
        if exists.is_none() {
            return Err(AppError::NotFound(format!("supplier {supplier_id}")));
        }
        (None, Some(supplier_id), Some(PartyRef::Supplier(supplier_id)))
    } else {
        let code = payload.cash_account_code.as_deref().unwrap_or("1002");
        let account = yl_accounting::accounts::by_code(&mut tx, user.0.company_id, code).await?;
        yl_accounting::accounts::validate_account(&account, user.0.company_id)?;
        (Some(account.id), None, None)
    };

    let (project_id, cost_center_id) =
        if payload.project_id.is_none() && payload.cost_center_id.is_none() {
            (None, Some(
                crate::routes::wallets::default_cost_center(&mut tx, user.0.company_id).await?,
            ))
        } else {
            (payload.project_id, payload.cost_center_id)
        };
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, project_id, cost_center_id).await?;

    let asset_no = match payload.asset_no {
        Some(no) => no,
        None => {
            yl_accounting::posting::next_sequence(
                &mut tx,
                user.0.company_id,
                "fixed_asset",
                "FA-",
                5,
            )
            .await?
        }
    };
    let asset = sqlx::query_as::<_, FixedAsset>(&format!(
        "INSERT INTO assets.fixed_asset \
            (company_id, asset_no, name, category_id, serial_no, acquisition_date, \
             cost_minor, salvage_minor, useful_life_months, project_id, cost_center_id, \
             funding_type, cash_account_id, supplier_id, notes, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) \
         RETURNING {ASSET_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&asset_no)
    .bind(&payload.name)
    .bind(category.id)
    .bind(&payload.serial_no)
    .bind(acquisition_date)
    .bind(payload.cost_minor)
    .bind(salvage)
    .bind(useful_life)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(&funding)
    .bind(cash_account_id)
    .bind(supplier_id)
    .bind(&payload.notes)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let description = format!("Asset acquisition {} — {}", asset.asset_no, asset.name);
    let amount = MoneyMinor(asset.cost_minor);
    let credit = match (cash_account_id, supplier_id) {
        (Some(account_id), _) => JournalLineCommand::credit_account(account_id, amount),
        (_, Some(supplier_id)) => {
            JournalLineCommand::credit(AccountRole::AccountsPayableSupplier, amount)
                .with_party(Some(PartyRef::Supplier(supplier_id)))
        }
        _ => return Err(AppError::Validation("asset has no funding account".to_string())),
    };
    let lines = vec![
        JournalLineCommand::debit(AccountRole::FixedAsset, amount)
            .with_dimensions(project_id, cost_center_id)
            .with_description(description.clone()),
        credit
            .with_dimensions(project_id, cost_center_id)
            .with_description(description.clone())
            .with_party(party),
    ];
    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Manual,
        posting_date: acquisition_date,
        source_type: "ASSET_ACQUISITION".to_string(),
        source_id: asset.id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let asset = sqlx::query_as::<_, FixedAsset>(&format!(
        "UPDATE assets.fixed_asset SET acquisition_journal_id = $3 \
         WHERE company_id = $1 AND id = $2 RETURNING {ASSET_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(asset.id)
    .bind(journal.entry.id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(asset)))
}

pub async fn get_asset(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<FixedAsset>> {
    require(&user.0, "assets:view")?;

    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(asset_by_id(&mut conn, user.0.company_id, id).await?))
}

pub async fn asset_register(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<AssetQuery>,
) -> AppResult<Json<Vec<AssetRegisterRow>>> {
    require(&user.0, "assets:view")?;

    require_company_wide_project_scope(&user.0)?;
    let rows = sqlx::query_as::<_, AssetRegisterRow>(
        r#"
        SELECT a.id, a.asset_no, a.name, c.code AS category_code, c.name AS category_name,
               a.acquisition_date, a.cost_minor, a.salvage_minor,
               a.accumulated_depreciation_minor,
               CASE WHEN a.status = 'DISPOSED' THEN 0
                    ELSE a.cost_minor - a.accumulated_depreciation_minor END AS net_book_value_minor,
               a.status
        FROM assets.fixed_asset a
        JOIN assets.asset_category c ON c.id = a.category_id
        WHERE a.company_id = $1
          AND ($2::text IS NULL OR a.status = $2)
          AND ($3::uuid IS NULL OR a.category_id = $3)
        ORDER BY a.asset_no
        "#,
    )
    .bind(user.0.company_id)
    .bind(query.status.map(|s| s.to_ascii_uppercase()))
    .bind(query.category_id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

// ── Depreciation ────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateDepreciationRun {
    pub period_start: NaiveDate,
    pub period_end: NaiveDate,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RunQuery {
    pub limit: Option<i64>,
}

pub async fn list_depreciation_runs(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<RunQuery>,
) -> AppResult<Json<Vec<DepreciationRun>>> {
    require(&user.0, "assets:view")?;

    require_company_wide_project_scope(&user.0)?;
    let limit = query.limit.unwrap_or(60).clamp(1, 240);
    let rows = sqlx::query_as::<_, DepreciationRun>(&format!(
        "SELECT {RUN_COLUMNS} FROM assets.depreciation_run \
         WHERE company_id = $1 ORDER BY period_end DESC LIMIT $2"
    ))
    .bind(user.0.company_id)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows))
}

pub async fn get_depreciation_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "assets:view")?;

    require_company_wide_project_scope(&user.0)?;
    let mut conn = state.pool.acquire().await?;
    let run = sqlx::query_as::<_, DepreciationRun>(&format!(
        "SELECT {RUN_COLUMNS} FROM assets.depreciation_run WHERE company_id = $1 AND id = $2"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("depreciation run {id}")))?;
    let lines = run_lines(&mut conn, user.0.company_id, id).await?;
    Ok(Json(serde_json::json!({ "run": run, "lines": lines })))
}

pub async fn create_depreciation_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<CreateDepreciationRun>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    require(&user.0, "assets:depreciate")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.period_end < payload.period_start {
        return Err(AppError::Validation(
            "period_end must not be before period_start".to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;
    if sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM assets.depreciation_run \
         WHERE company_id = $1 AND period_end = $2 AND status = 'POSTED'",
    )
    .bind(user.0.company_id)
    .bind(payload.period_end)
    .fetch_optional(&mut *tx)
    .await?
    .is_some()
    {
        return Err(AppError::Conflict(format!(
            "a depreciation run already exists for period ending {}",
            payload.period_end
        )));
    }

    #[derive(FromRow)]
    struct DepreciableAsset {
        id: Uuid,
        name: String,
        cost_minor: i64,
        salvage_minor: i64,
        useful_life_months: i32,
        accumulated_depreciation_minor: i64,
        project_id: Option<Uuid>,
        cost_center_id: Option<Uuid>,
    }

    let assets = sqlx::query_as::<_, DepreciableAsset>(
        r#"
        SELECT id, name, cost_minor, salvage_minor, useful_life_months,
               accumulated_depreciation_minor, project_id, cost_center_id
        FROM assets.fixed_asset
        WHERE company_id = $1
          AND status = 'ACTIVE'
          AND acquisition_date <= $2
          AND accumulated_depreciation_minor < cost_minor - salvage_minor
        ORDER BY asset_no
        FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .bind(payload.period_end)
    .fetch_all(&mut *tx)
    .await?;

    let mut charges: Vec<(Uuid, String, i64, i64, Option<Uuid>, Option<Uuid>)> = Vec::new();
    let mut total = 0i64;
    for asset in &assets {
        validate_project_dimensions_in_company(&mut tx, user.0.company_id, asset.project_id, asset.cost_center_id).await?;
        let depreciable = asset.cost_minor - asset.salvage_minor;
        let monthly = round_minor(
            Decimal::from(depreciable) / Decimal::from(asset.useful_life_months),
        )?;
        let remaining = depreciable - asset.accumulated_depreciation_minor;
        let amount = monthly.min(remaining);
        if amount <= 0 {
            continue;
        }
        total = total
            .checked_add(amount)
            .ok_or_else(|| AppError::Validation("depreciation total overflow".to_string()))?;
        charges.push((
            asset.id,
            asset.name.clone(),
            amount,
            asset.accumulated_depreciation_minor + amount,
            asset.project_id,
            asset.cost_center_id,
        ));
    }
    if charges.is_empty() {
        return Err(AppError::Conflict(
            "no depreciable assets for this period".to_string(),
        ));
    }

    let run_no = yl_accounting::posting::next_sequence(
        &mut tx,
        user.0.company_id,
        "depreciation_run",
        "DEP-",
        4,
    )
    .await?;
    let default_cc = crate::routes::wallets::default_cost_center(&mut tx, user.0.company_id).await?;
    let description = format!("Depreciation run {run_no} ({} .. {})", payload.period_start, payload.period_end);

    let mut journal_lines = Vec::new();
    for (_, name, amount, _, project_id, cost_center_id) in &charges {
        let dims = if project_id.is_none() && cost_center_id.is_none() {
            (None, Some(default_cc))
        } else {
            (*project_id, *cost_center_id)
        };
        let money = MoneyMinor(*amount);
        journal_lines.push(
            JournalLineCommand::debit(AccountRole::DepreciationExpense, money)
                .with_dimensions(dims.0, dims.1)
                .with_description(format!("{description} — {name}")),
        );
        journal_lines.push(
            JournalLineCommand::credit(AccountRole::AccumulatedDepreciation, money)
                .with_dimensions(dims.0, dims.1)
                .with_description(format!("{description} — {name}")),
        );
    }

    // Header-level run id is needed as the journal source; create the row first
    // with a provisional total, then update it after the journal exists.
    let run = sqlx::query_as::<_, DepreciationRun>(&format!(
        "INSERT INTO assets.depreciation_run \
            (company_id, run_no, period_start, period_end, total_minor, notes, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING {RUN_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(&run_no)
    .bind(payload.period_start)
    .bind(payload.period_end)
    .bind(total)
    .bind(&payload.notes)
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Depreciation,
        posting_date: payload.period_end,
        source_type: "DEPRECIATION_RUN".to_string(),
        source_id: run.id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines: journal_lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    for (asset_id, _, amount, accumulated_after, _, _) in &charges {
        sqlx::query(
            "INSERT INTO assets.depreciation_line \
                (company_id, run_id, asset_id, amount_minor, accumulated_after_minor) \
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(user.0.company_id)
        .bind(run.id)
        .bind(asset_id)
        .bind(*amount)
        .bind(*accumulated_after)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE assets.fixed_asset \
             SET accumulated_depreciation_minor = $3, updated_at = now(), version = version + 1 \
             WHERE company_id = $1 AND id = $2",
        )
        .bind(user.0.company_id)
        .bind(asset_id)
        .bind(*accumulated_after)
        .execute(&mut *tx)
        .await?;
    }

    let run = sqlx::query_as::<_, DepreciationRun>(&format!(
        "UPDATE assets.depreciation_run SET journal_id = $3 \
         WHERE company_id = $1 AND id = $2 RETURNING {RUN_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(run.id)
    .bind(journal.entry.id)
    .fetch_one(&mut *tx)
    .await?;
    let lines = run_lines(&mut tx, user.0.company_id, run.id).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::json!({ "run": run, "lines": lines })),
    ))
}

pub async fn reverse_depreciation_run(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<serde_json::Value>> {
    require(&user.0, "assets:depreciate")?;

    require_company_wide_project_scope(&user.0)?;
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }

    let mut tx = state.pool.begin().await?;
    let run = sqlx::query_as::<_, DepreciationRun>(&format!(
        "SELECT {RUN_COLUMNS} FROM assets.depreciation_run \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("depreciation run {id}")))?;
    if run.status != "POSTED" || run.reversal_journal_id.is_some() || run.reversed_at.is_some() || run.reversal_reason.is_some() {
        return Err(AppError::Conflict(format!(
            "depreciation run {} is {} and cannot be reversed",
            run.run_no, run.status
        )));
    }
    let foreign_depreciation_lines: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM assets.depreciation_line WHERE run_id = $1 AND company_id <> $2",
    )
    .bind(id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_depreciation_lines > 0 {
        return Err(AppError::Conflict(
            "depreciation run contains cross-company source lines; manual reconciliation required".into(),
        ));
    }
    let disposed: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM assets.depreciation_line l \
         JOIN assets.fixed_asset a ON a.id = l.asset_id \
         WHERE l.company_id = $1 AND l.run_id = $2 AND a.status <> 'ACTIVE'",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if disposed > 0 {
        return Err(AppError::Conflict(
            "cannot reverse a depreciation run that includes a disposed asset".to_string(),
        ));
    }
    let later_runs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM assets.depreciation_run \
         WHERE company_id = $1 AND period_end > $2 AND status = 'POSTED' AND id <> $3",
    )
    .bind(user.0.company_id)
    .bind(run.period_end)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if later_runs > 0 {
        return Err(AppError::Conflict(
            "reverse later depreciation runs first".to_string(),
        ));
    }
    let journal_id = run
        .journal_id
        .ok_or_else(|| AppError::Conflict("depreciation run has no journal".to_string()))?;
    let journal_identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .bind(journal_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !journal_identity.is_some_and(|(source_type, source_id, status)| {
        source_type.as_deref() == Some("DEPRECIATION_RUN")
            && source_id == Some(run.id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(
            "depreciation journal identity is missing or inconsistent; manual reconciliation required".into(),
        ));
    }
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, run.total_minor,
    ).await?;
    // Reconcile the source lines and lock each affected asset in stable
    // asset-id order before touching the journal. A stale/corrupt accumulated
    // balance must fail closed rather than being silently clamped to zero.
    let lines = run_lines(&mut tx, user.0.company_id, id).await?;
    let lines_total = lines.iter().try_fold(0_i64, |total, line| {
        total.checked_add(line.amount_minor)
    }).ok_or_else(|| AppError::Conflict("depreciation line total overflows the supported money range".into()))?;
    if lines.is_empty() || lines_total != run.total_minor {
        return Err(AppError::Conflict(
            "depreciation run lines do not reconcile with the posted run total".into(),
        ));
    }
    for line in &lines {
        if line.amount_minor <= 0 {
            return Err(AppError::Conflict(
                "depreciation run contains a non-positive asset charge".into(),
            ));
        }
        let current = sqlx::query_as::<_, (String, i64)>(
            "SELECT status, accumulated_depreciation_minor FROM assets.fixed_asset \
             WHERE company_id = $1 AND id = $2 FOR UPDATE",
        )
        .bind(user.0.company_id)
        .bind(line.asset_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::Conflict("depreciation line references a missing asset".into()))?;
        if current.0 != "ACTIVE" || current.1 != line.accumulated_after_minor {
            return Err(AppError::Conflict(
                "asset accumulated depreciation does not reconcile with the depreciation run; manual reconciliation required".into(),
            ));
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

    for line in &lines {
        let expected_before = line.accumulated_after_minor.checked_sub(line.amount_minor)
            .ok_or_else(|| AppError::Conflict("depreciation line has an invalid accumulated balance".into()))?;
        let updated = sqlx::query(
            "UPDATE assets.fixed_asset \
             SET accumulated_depreciation_minor = $3, \
                 updated_at = now(), version = version + 1 \
             WHERE company_id = $1 AND id = $2 \
               AND accumulated_depreciation_minor = $4 AND status = 'ACTIVE'",
        )
        .bind(user.0.company_id)
        .bind(line.asset_id)
        .bind(expected_before)
        .bind(line.accumulated_after_minor)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() != 1 {
            return Err(AppError::Conflict(
                "asset accumulated depreciation changed during run reversal".into(),
            ));
        }
    }

    let run = sqlx::query_as::<_, DepreciationRun>(&format!(
        "UPDATE assets.depreciation_run \
         SET status = 'REVERSED', reversal_journal_id = $3, reversed_at = now(), \
             reversal_reason = $4, version = version + 1 \
         WHERE company_id = $1 AND id = $2 AND status = 'POSTED' \
           AND reversal_journal_id IS NULL AND reversed_at IS NULL AND reversal_reason IS NULL \
         RETURNING {RUN_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("depreciation run changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'DEPRECIATION_RUN_REVERSED', 'DEPRECIATION_RUN', $3,
                jsonb_build_object('status', 'POSTED', 'journal_id', $4, 'total_minor', $5),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $6, 'reason', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(id)
    .bind(journal_id)
    .bind(run.total_minor)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(
        serde_json::json!({ "run": run, "lines": lines }),
    ))
}

// ── Disposal ────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct DisposeAsset {
    pub disposal_date: Option<NaiveDate>,
    pub proceeds_minor: i64,
    pub cash_account_code: Option<String>,
    pub reason: Option<String>,
}

pub async fn dispose_asset(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<DisposeAsset>,
) -> AppResult<Json<FixedAsset>> {
    require(&user.0, "assets:dispose")?;

    require_company_wide_project_scope(&user.0)?;
    if payload.proceeds_minor < 0 {
        return Err(AppError::Validation(
            "proceeds_minor cannot be negative".to_string(),
        ));
    }
    let disposal_date = payload.disposal_date.unwrap_or_else(|| Utc::now().date_naive());

    let mut tx = state.pool.begin().await?;
    let asset = sqlx::query_as::<_, FixedAsset>(&format!(
        "SELECT {ASSET_COLUMNS} FROM assets.fixed_asset \
         WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("fixed asset {id}")))?;
    validate_project_dimensions_in_company(&mut tx, user.0.company_id, asset.project_id, asset.cost_center_id).await?;
    if asset.status != "ACTIVE" {
        return Err(AppError::Conflict(format!(
            "fixed asset {} is {} and cannot be disposed",
            asset.asset_no, asset.status
        )));
    }
    let active_equipment_issues: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM inventory.equipment_issue WHERE company_id = $1 AND fixed_asset_id = $2 AND reversed_at IS NULL",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if active_equipment_issues > 0 {
        return Err(AppError::Conflict(
            "reverse active equipment issues before disposing this fixed asset".into(),
        ));
    }
    let prior_disposal_reversed: bool = sqlx::query_scalar(
        "SELECT disposal_reversal_journal_id IS NOT NULL OR disposal_reversed_at IS NOT NULL OR disposal_reversal_reason IS NOT NULL FROM assets.fixed_asset WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if prior_disposal_reversed {
        return Err(AppError::Conflict(
            "a reversed disposal cannot be reposted because the current asset schema supports one disposal event per asset".into(),
        ));
    }

    let cash = if payload.proceeds_minor > 0 {
        let code = payload.cash_account_code.as_deref().unwrap_or("1002");
        let account = yl_accounting::accounts::by_code(&mut tx, user.0.company_id, code).await?;
        yl_accounting::accounts::validate_account(&account, user.0.company_id)?;
        Some(account)
    } else {
        None
    };
    let (project_id, cost_center_id) =
        if asset.project_id.is_none() && asset.cost_center_id.is_none() {
            (None, Some(
                crate::routes::wallets::default_cost_center(&mut tx, user.0.company_id).await?,
            ))
        } else {
            (asset.project_id, asset.cost_center_id)
        };

    let net_book_value = asset.cost_minor.checked_sub(asset.accumulated_depreciation_minor)
        .ok_or_else(|| AppError::Validation("asset net book value exceeds supported money range".into()))?;
    let gain = payload.proceeds_minor.checked_sub(net_book_value)
        .ok_or_else(|| AppError::Validation("asset disposal gain/loss exceeds supported money range".into()))?;
    let description = format!(
        "Disposal {} — {}{}",
        asset.asset_no,
        asset.name,
        payload
            .reason
            .as_deref()
            .map(|r| format!(" ({r})"))
            .unwrap_or_default()
    );

    let mut lines = Vec::new();
    if let Some(account) = &cash {
        lines.push(
            JournalLineCommand::debit_account(account.id, MoneyMinor(payload.proceeds_minor))
                .with_dimensions(project_id, cost_center_id)
                .with_description(description.clone()),
        );
    }
    if asset.accumulated_depreciation_minor > 0 {
        lines.push(
            JournalLineCommand::debit(
                AccountRole::AccumulatedDepreciation,
                MoneyMinor(asset.accumulated_depreciation_minor),
            )
            .with_dimensions(project_id, cost_center_id)
            .with_description(description.clone()),
        );
    }
    if gain > 0 {
        lines.push(
            JournalLineCommand::credit(AccountRole::GainOnDisposal, MoneyMinor(gain))
                .with_dimensions(project_id, cost_center_id)
                .with_description(description.clone()),
        );
    } else if gain < 0 {
        lines.push(
            JournalLineCommand::debit(AccountRole::LossOnDisposal, MoneyMinor(-gain))
                .with_dimensions(project_id, cost_center_id)
                .with_description(description.clone()),
        );
    }
    lines.push(
        JournalLineCommand::credit(AccountRole::FixedAsset, MoneyMinor(asset.cost_minor))
            .with_dimensions(project_id, cost_center_id)
            .with_description(description.clone()),
    );

    let cmd = JournalCommand {
        company_id: user.0.company_id,
        journal_type: JournalType::Disposal,
        posting_date: disposal_date,
        source_type: "ASSET_DISPOSAL".to_string(),
        source_id: asset.id,
        reversal_of_id: None,
        description: description.clone(),
        currency: Currency::AFN,
        lines,
    };
    let journal = yl_accounting::posting::post(&mut tx, user.0.user_id, &cmd).await?;

    let asset = sqlx::query_as::<_, FixedAsset>(&format!(
        "UPDATE assets.fixed_asset SET \
            status = 'DISPOSED', disposed_at = $3, disposal_proceeds_minor = $4, \
            disposal_journal_id = $5, updated_at = now(), version = version + 1 \
         WHERE company_id = $1 AND id = $2 RETURNING {ASSET_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(disposal_date)
    .bind(payload.proceeds_minor)
    .bind(journal.entry.id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(asset))
}


async fn verify_asset_source_journal(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    journal_id: Uuid,
    source_type: &str,
    source_id: Uuid,
) -> AppResult<()> {
    let identity = sqlx::query_as::<_, (Option<String>, Option<Uuid>, String)>(
        "SELECT source_type, source_id, status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_optional(&mut **tx)
    .await?;
    if !identity.is_some_and(|(actual_type, actual_id, status)| {
        actual_type.as_deref() == Some(source_type)
            && actual_id == Some(source_id)
            && status == "POSTED"
    }) {
        return Err(AppError::Conflict(format!(
            "{source_type} journal identity is missing or inconsistent; manual reconciliation required"
        )));
    }
    Ok(())
}

/// Reverse a cash-funded asset acquisition only when no depreciation or
/// disposal remains active. Supplier-funded acquisitions need an AP source
/// document and are deliberately rejected until that relationship exists.
pub async fn reverse_asset_acquisition(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<FixedAsset>> {
    require(&user.0, "assets:reverse")?;
    require_company_wide_project_scope(&user.0)?;
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let mut tx = state.pool.begin().await?;

    let asset = sqlx::query_as::<_, FixedAsset>(&format!(
        "SELECT {ASSET_COLUMNS} FROM assets.fixed_asset WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("fixed asset {id}")))?;
    validate_project_dimensions_in_company(
        &mut tx,
        user.0.company_id,
        asset.project_id,
        asset.cost_center_id,
    )
    .await?;

    let acquisition_already_reversed: bool = sqlx::query_scalar(
        "SELECT acquisition_reversal_journal_id IS NOT NULL OR acquisition_reversed_at IS NOT NULL OR acquisition_reversal_reason IS NOT NULL FROM assets.fixed_asset WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if acquisition_already_reversed {
        return Err(AppError::Conflict("asset acquisition already has reversal identity".into()));
    }
    if asset.status != "ACTIVE" || asset.accumulated_depreciation_minor != 0 {
        return Err(AppError::Conflict(
            "only an active asset with zero accumulated depreciation can have its acquisition reversed".into(),
        ));
    }
    if asset.funding_type != "CASH" {
        return Err(AppError::Conflict(
            "supplier-funded asset acquisition cannot be reversed safely until it is linked to a supplier payable document".into(),
        ));
    }
    let posted_depreciation: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
        FROM assets.depreciation_line l
        JOIN assets.depreciation_run r ON r.company_id = l.company_id AND r.id = l.run_id
        WHERE l.company_id = $1 AND l.asset_id = $2 AND r.status = 'POSTED'
        "#,
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if posted_depreciation > 0 {
        return Err(AppError::Conflict(
            "reverse active depreciation runs before reversing the asset acquisition".into(),
        ));
    }
    let foreign_depreciation_history: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
        FROM assets.depreciation_line l
        JOIN assets.depreciation_run r ON r.id = l.run_id
        WHERE l.asset_id = $1 AND r.status = 'POSTED'
          AND (l.company_id <> $2 OR r.company_id <> $2)
        "#,
    )
    .bind(id)
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;
    if foreign_depreciation_history > 0 {
        return Err(AppError::Conflict(
            "asset has cross-company posted depreciation history; manual reconciliation required".into(),
        ));
    }
    let equipment_issue_history: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM inventory.equipment_issue WHERE fixed_asset_id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if equipment_issue_history > 0 {
        return Err(AppError::Conflict(
            "asset acquisition cannot be reversed while equipment issue history references the asset".into(),
        ));
    }

    let journal_id = asset.acquisition_journal_id
        .ok_or_else(|| AppError::Conflict("asset acquisition has no journal".into()))?;
    verify_asset_source_journal(
        &mut tx,
        user.0.company_id,
        journal_id,
        "ASSET_ACQUISITION",
        asset.id,
    )
    .await?;
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, asset.cost_minor,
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

    let updated = sqlx::query_as::<_, FixedAsset>(&format!(
        "UPDATE assets.fixed_asset
         SET status = 'REVERSED', acquisition_reversal_journal_id = $3,
             acquisition_reversed_at = now(), acquisition_reversal_reason = $4,
             updated_at = now(), version = version + 1
         WHERE company_id = $1 AND id = $2 AND status = 'ACTIVE'
           AND acquisition_reversal_journal_id IS NULL AND acquisition_reversed_at IS NULL AND acquisition_reversal_reason IS NULL
         RETURNING {ASSET_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("asset acquisition changed while reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'ASSET_ACQUISITION_REVERSED', 'FIXED_ASSET', $3,
                jsonb_build_object('status', $4, 'acquisition_journal_id', $5),
                jsonb_build_object('status', 'REVERSED', 'reversal_journal_id', $6, 'reason', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(asset.id)
    .bind(&asset.status)
    .bind(journal_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

/// Reverse a disposal journal and restore the asset to ACTIVE. The current
/// schema models one disposal event per asset; after a disposal is reversed,
/// another disposal is intentionally blocked rather than overwriting history.
pub async fn reverse_asset_disposal(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(payload): Json<ReverseJournal>,
) -> AppResult<Json<FixedAsset>> {
    require(&user.0, "assets:reverse")?;
    require_company_wide_project_scope(&user.0)?;
    let reversal_date = payload.reversal_date.unwrap_or_else(|| Utc::now().date_naive());
    let reason = payload.reason.unwrap_or_default();
    if reason.trim().is_empty() {
        return Err(AppError::Validation("a reversal reason is required".into()));
    }
    let mut tx = state.pool.begin().await?;

    let asset = sqlx::query_as::<_, FixedAsset>(&format!(
        "SELECT {ASSET_COLUMNS} FROM assets.fixed_asset WHERE company_id = $1 AND id = $2 FOR UPDATE"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("fixed asset {id}")))?;
    validate_project_dimensions_in_company(
        &mut tx,
        user.0.company_id,
        asset.project_id,
        asset.cost_center_id,
    )
    .await?;
    if asset.status != "DISPOSED" {
        return Err(AppError::Conflict("only disposed assets can have their disposal reversed".into()));
    }
    let already_reversed: bool = sqlx::query_scalar(
        "SELECT disposal_reversal_journal_id IS NOT NULL OR disposal_reversed_at IS NOT NULL OR disposal_reversal_reason IS NOT NULL FROM assets.fixed_asset WHERE company_id = $1 AND id = $2",
    )
    .bind(user.0.company_id)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if already_reversed {
        return Err(AppError::Conflict("asset disposal is already reversed".into()));
    }

    let journal_id = asset.disposal_journal_id
        .ok_or_else(|| AppError::Conflict("asset disposal has no journal".into()))?;
    verify_asset_source_journal(
        &mut tx,
        user.0.company_id,
        journal_id,
        "ASSET_DISPOSAL",
        asset.id,
    )
    .await?;
    let disposal_proceeds = asset.disposal_proceeds_minor.ok_or_else(|| {
        AppError::Conflict("asset disposal proceeds are missing; manual reconciliation required".into())
    })?;
    let disposal_cash_and_accumulated = asset.accumulated_depreciation_minor
        .checked_add(disposal_proceeds)
        .ok_or_else(|| AppError::Conflict("asset disposal journal amount overflow".into()))?;
    let expected_disposal_journal_amount = asset.cost_minor.max(disposal_cash_and_accumulated);
    yl_accounting::posting::verify_source_journal_amount(
        &mut tx, user.0.company_id, journal_id, expected_disposal_journal_amount,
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

    let updated = sqlx::query_as::<_, FixedAsset>(&format!(
        "UPDATE assets.fixed_asset
         SET status = 'ACTIVE', disposed_at = NULL, disposal_proceeds_minor = NULL,
             disposal_reversal_journal_id = $3, disposal_reversed_at = now(),
             disposal_reversal_reason = $4, updated_at = now(), version = version + 1
         WHERE company_id = $1 AND id = $2 AND status = 'DISPOSED'
           AND disposal_reversal_journal_id IS NULL AND disposal_reversed_at IS NULL AND disposal_reversal_reason IS NULL
         RETURNING {ASSET_COLUMNS}"
    ))
    .bind(user.0.company_id)
    .bind(id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("asset changed while disposal reversal was being posted".into()))?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'ASSET_DISPOSAL_REVERSED', 'FIXED_ASSET', $3,
                jsonb_build_object('status', $4, 'disposal_journal_id', $5),
                jsonb_build_object('status', 'ACTIVE', 'reversal_journal_id', $6, 'reason', $7))
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(asset.id)
    .bind(&asset.status)
    .bind(journal_id)
    .bind(reversal.entry.id)
    .bind(&reason)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}
