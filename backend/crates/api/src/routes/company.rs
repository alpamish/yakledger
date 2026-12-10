//! Company profile and tenant settings endpoints.

use axum::{extract::{Path, State}, Json};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

use yl_core::errors::{AppError, AppResult};

use crate::app::AppState;
use crate::auth_ext::{require, CurrentUser};

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Company {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub legal_name: Option<String>,
    pub tax_id: Option<String>,
    pub base_currency: String,
    pub country_code: String,
    pub timezone: String,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCompany {
    /// Required optimistic-lock version from the latest GET /company response.
    pub expected_version: i32,
    pub name: String,
    pub legal_name: Option<String>,
    pub tax_id: Option<String>,
    pub base_currency: String,
    pub country_code: String,
    pub timezone: String,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct CompanySettings {
    pub settings: sqlx::types::Json<Value>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct PatchCompanySettings {
    /// Object properties are merged; omitted properties are left unchanged.
    pub settings: Value,
    /// Optional optimistic-lock value from GET /company/settings.
    pub expected_updated_at: Option<DateTime<Utc>>,
}

pub async fn get_company(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<Company>> {
    require(&user.0, "company:view")?;

    let company = sqlx::query_as::<_, Company>(
        r#"
        SELECT id, code, name, legal_name, tax_id, base_currency, country_code,
               timezone, status, created_at, updated_at, version
        FROM core.company
        WHERE id = $1
        "#,
    )
    .bind(user.0.company_id)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(company))
}

pub async fn update_company(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<UpdateCompany>,
) -> AppResult<Json<Company>> {
    require(&user.0, "company:edit")?;
    validate_company_update(&payload)?;

    let mut tx = state.pool.begin().await?;
    let before = sqlx::query_as::<_, Company>(
        r#"
        SELECT id, code, name, legal_name, tax_id, base_currency, country_code,
               timezone, status, created_at, updated_at, version
        FROM core.company
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;

    if before.version != payload.expected_version {
        return Err(AppError::Conflict("company profile was changed by another request; reload and retry".to_string()));
    }

    let after = sqlx::query_as::<_, Company>(
        r#"
        UPDATE core.company
        SET name = $2,
            legal_name = $3,
            tax_id = $4,
            base_currency = $5,
            country_code = $6,
            timezone = $7,
            updated_at = now(),
            version = version + 1
        WHERE id = $1 AND version = $8
        RETURNING id, code, name, legal_name, tax_id, base_currency, country_code,
                  timezone, status, created_at, updated_at, version
        "#,
    )
    .bind(user.0.company_id)
    .bind(payload.name.trim())
    .bind(normalize_optional(payload.legal_name))
    .bind(normalize_optional(payload.tax_id))
    .bind(payload.base_currency.trim().to_ascii_uppercase())
    .bind(payload.country_code.trim().to_ascii_uppercase())
    .bind(payload.timezone.trim())
    .bind(payload.expected_version)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'COMPANY_PROFILE_UPDATED', 'COMPANY', $1, $3, $4)
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(serde_json::to_value(&before).map_err(|e| AppError::Internal(e.into()))?)
    .bind(serde_json::to_value(&after).map_err(|e| AppError::Internal(e.into()))?)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(after))
}

pub async fn get_company_settings(
    State(state): State<AppState>,
    user: CurrentUser,
) -> AppResult<Json<CompanySettings>> {
    require(&user.0, "settings:view")?;

    let settings = sqlx::query_as::<_, CompanySettings>(
        "SELECT settings, updated_at FROM core.company_setting WHERE company_id = $1",
    )
    .bind(user.0.company_id)
    .fetch_optional(&state.pool)
    .await?;

    Ok(Json(settings.unwrap_or_else(|| CompanySettings {
        settings: sqlx::types::Json(serde_json::json!({})),
        updated_at: None,
    })))
}

pub async fn patch_company_settings(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<PatchCompanySettings>,
) -> AppResult<Json<CompanySettings>> {
    require(&user.0, "settings:edit")?;
    let object = payload.settings.as_object().ok_or_else(|| {
        AppError::Validation("settings must be a JSON object".to_string())
    })?;
    if object.is_empty() {
        return Err(AppError::Validation("settings patch must contain at least one property".to_string()));
    }
    if object.contains_key("allowSignup") {
        return Err(AppError::Validation(
            "allowSignup is legacy compatibility data; store it under legacyCompatibility.allowSignup and never use it for authentication decisions".to_string(),
        ));
    }

    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO core.company_setting (company_id, settings) VALUES ($1, '{}'::jsonb) ON CONFLICT (company_id) DO NOTHING",
    )
    .bind(user.0.company_id)
    .execute(&mut *tx)
    .await?;

    let before = sqlx::query_as::<_, CompanySettings>(
        "SELECT settings, updated_at FROM core.company_setting WHERE company_id = $1 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(expected) = payload.expected_updated_at {
        if before.updated_at != Some(expected) {
            return Err(AppError::Conflict("company settings changed by another request; reload and retry".to_string()));
        }
    }

    let after = sqlx::query_as::<_, CompanySettings>(
        r#"
        UPDATE core.company_setting
        SET settings = settings || $2, updated_at = now()
        WHERE company_id = $1
        RETURNING settings, updated_at
        "#,
    )
    .bind(user.0.company_id)
    .bind(sqlx::types::Json(payload.settings))
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'COMPANY_SETTINGS_UPDATED', 'COMPANY_SETTINGS', $1, $3, $4)
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(before.settings.0)
    .bind(after.settings.0.clone())
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(after))
}



/// Domain-scoped settings are versioned independently so unrelated settings
/// sections cannot overwrite one another.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct CompanySettingDomain {
    pub domain: String,
    pub settings: sqlx::types::Json<Value>,
    pub version: i32,
    pub updated_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct PutCompanySettingDomain {
    /// Use 0 when creating a domain for the first time.
    pub expected_version: i32,
    pub settings: Value,
}

const SETTING_DOMAINS: &[&str] = &[
    "company", "localization", "finance", "projects", "inventory",
    "hr", "documents", "security", "integrations", "operations",
];

fn validate_setting_domain(domain: &str, settings: &Value) -> AppResult<()> {
    if !SETTING_DOMAINS.contains(&domain) {
        return Err(AppError::Validation("unsupported settings domain".to_string()));
    }
    let object = settings.as_object().ok_or_else(|| AppError::Validation("domain settings must be a JSON object".to_string()))?;
    if object.is_empty() {
        return Err(AppError::Validation("domain settings must contain at least one property".to_string()));
    }
    fn text_value<'a>(value: &'a Value, field: &str, max: usize) -> AppResult<&'a str> {
        let text = value.as_str().ok_or_else(|| AppError::Validation(format!("{field} must be a string")))?;
        let text = text.trim();
        if text.is_empty() || text.chars().count() > max {
            return Err(AppError::Validation(format!("{field} must contain 1 to {max} characters")));
        }
        Ok(text)
    }
    fn integer(value: &Value, field: &str, min: i64, max: i64) -> AppResult<()> {
        let number = value.as_i64().ok_or_else(|| AppError::Validation(format!("{field} must be an integer")))?;
        if !(min..=max).contains(&number) {
            return Err(AppError::Validation(format!("{field} must be between {min} and {max}")));
        }
        Ok(())
    }
    fn boolean(value: &Value, field: &str) -> AppResult<()> {
        if !value.is_boolean() {
            return Err(AppError::Validation(format!("{field} must be a boolean")));
        }
        Ok(())
    }
    fn choice(value: &Value, field: &str, allowed: &[&str]) -> AppResult<()> {
        let value = text_value(value, field, 40)?;
        if !allowed.contains(&value) {
            return Err(AppError::Validation(format!("{field} has an unsupported value")));
        }
        Ok(())
    }
    for (key, value) in object {
        match (domain, key.as_str()) {
            ("company", "legalName") => { text_value(value, key, 200)?; }
            ("company", "registrationNumber") => { text_value(value, key, 80)?; }
            ("localization", "defaultCurrency") | ("finance", "baseCurrency") => {
                let currency = text_value(value, key, 3)?;
                if currency.len() != 3 || !currency.bytes().all(|b| b.is_ascii_alphabetic()) {
                    return Err(AppError::Validation(format!("{key} must be a three-letter currency code")));
                }
            }
            ("localization", "language") | ("documents", "defaultDocumentLanguage") => { text_value(value, key, 20)?; }
            ("localization", "timezone") => { text_value(value, key, 64)?; }
            ("localization", "dateFormat") => { choice(value, key, &["yyyy/MM/dd", "dd/MM/yyyy", "MM/dd/yyyy", "yyyy-MM-dd"])?; }
            ("localization", "numberFormat") => { choice(value, key, &["1,234.56", "1.234,56", "1 234,56", "1234.56"])?; }
            ("localization", "direction") => { choice(value, key, &["rtl", "ltr"])?; }
            ("finance", "fiscalYearStartMonth") => { integer(value, key, 1, 12)?; }
            ("finance", "roundingMode") => { choice(value, key, &["HALF_UP", "HALF_EVEN", "DOWN", "UP"])?; }
            ("projects", "projectCodePrefix") => {
                let prefix = text_value(value, key, 12)?;
                if prefix.len() < 2 || !prefix.bytes().all(|b| b.is_ascii_alphanumeric() || *b == b'-') {
                    return Err(AppError::Validation("projectCodePrefix must be 2 to 12 letters, numbers or hyphens".to_string()));
                }
            }
            ("projects", "budgetControlDefault") => { choice(value, key, &["STOP", "WARN", "IGNORE"])?; }
            ("inventory", "defaultWarehouseCode") => { text_value(value, key, 30)?; }
            ("inventory", "valuationMethod") => { choice(value, key, &["FIFO", "WEIGHTED_AVERAGE"])?; }
            ("inventory", "allowNegativeStock") => { boolean(value, key)?; }
            ("hr", "payrollPeriod") => { choice(value, key, &["MONTHLY", "WEEKLY", "BIWEEKLY"])?; }
            ("hr", "workingDaysPerMonth") => { integer(value, key, 1, 31)?; }
            ("documents", "pageSize") => { choice(value, key, &["A4", "A3", "LETTER"])?; }
            ("documents", "showCompanyLogo") => { boolean(value, key)?; }
            ("security", "approvalPolicy") => { choice(value, key, &["ROLE_BASED", "MANAGER", "WORKFLOW"])?; }
            ("integrations", "provider") => { text_value(value, key, 80)?; }
            ("integrations", "enabled") => { boolean(value, key)?; }
            ("operations", "backupRetentionDays") => { integer(value, key, 1, 3650)?; }
            _ => return Err(AppError::Validation(format!("unsupported setting {key} for domain {domain}"))),
        }
    }
    Ok(())
}
pub async fn get_company_setting_domain(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(domain): Path<String>,
) -> AppResult<Json<Option<CompanySettingDomain>>> {
    if !SETTING_DOMAINS.contains(&domain.as_str()) {
        return Err(AppError::NotFound("settings domain".to_string()));
    }
    require(&user.0, &format!("settings:{domain}:view"))?;
    let setting = sqlx::query_as::<_, CompanySettingDomain>(
        r#"
        SELECT domain, settings, version, updated_by, created_at, updated_at
        FROM core.company_setting_domain
        WHERE company_id = $1 AND domain = $2
        "#,
    )
    .bind(user.0.company_id)
    .bind(&domain)
    .fetch_optional(&state.pool)
    .await?;
    Ok(Json(setting))
}

pub async fn put_company_setting_domain(
    State(state): State<AppState>,
    user: CurrentUser,
    Path(domain): Path<String>,
    Json(payload): Json<PutCompanySettingDomain>,
) -> AppResult<Json<CompanySettingDomain>> {
    if !SETTING_DOMAINS.contains(&domain.as_str()) {
        return Err(AppError::NotFound("settings domain".to_string()));
    }
    require(&user.0, &format!("settings:{domain}:edit"))?;
    validate_setting_domain(&domain, &payload.settings)?;
    if payload.expected_version < 0 {
        return Err(AppError::Validation("expectedVersion cannot be negative".to_string()));
    }

    let mut tx = state.pool.begin().await?;
    let before = sqlx::query_as::<_, CompanySettingDomain>(
        r#"
        SELECT domain, settings, version, updated_by, created_at, updated_at
        FROM core.company_setting_domain
        WHERE company_id = $1 AND domain = $2
        FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .bind(&domain)
    .fetch_optional(&mut *tx)
    .await?;

    let current_version = before.as_ref().map(|row| row.version).unwrap_or(0);
    if current_version != payload.expected_version {
        return Err(AppError::Conflict(
            "settings domain changed by another request; reload and retry".to_string()
        ));
    }

    let after = sqlx::query_as::<_, CompanySettingDomain>(
        r#"
        INSERT INTO core.company_setting_domain
            (company_id, domain, settings, version, updated_by)
        VALUES ($1, $2, $3, 1, $4)
        ON CONFLICT (company_id, domain) DO UPDATE
        SET settings = EXCLUDED.settings,
            version = core.company_setting_domain.version + 1,
            updated_by = EXCLUDED.updated_by,
            updated_at = now()
        RETURNING domain, settings, version, updated_by, created_at, updated_at
        "#,
    )
    .bind(user.0.company_id)
    .bind(&domain)
    .bind(sqlx::types::Json(payload.settings))
    .bind(user.0.user_id)
    .fetch_one(&mut *tx)
    .await?;

    let before_json = before
        .map(|row| serde_json::to_value(row).unwrap_or(Value::Null))
        .unwrap_or(Value::Null);
    let after_json = serde_json::to_value(&after)
        .map_err(|error| AppError::Internal(error.into()))?;
    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'COMPANY_SETTING_DOMAIN_UPDATED', 'COMPANY_SETTING_DOMAIN', $1, $3, $4)
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(before_json)
    .bind(after_json)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(after))
}

const DEFAULT_LEGACY_SETTINGS_SOURCE: &str = "prisma-appsettings:default";

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyAppSettings {
    pub company_name: String,
    pub company_logo: Option<String>,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub website: Option<String>,
    pub tax_id: Option<String>,
    pub allow_signup: bool,
    pub updated_at: Option<DateTime<Utc>>,
    pub last_sync_timestamp: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LegacyImportMode {
    DryRun,
    Apply,
}

fn default_legacy_source_key() -> String {
    DEFAULT_LEGACY_SETTINGS_SOURCE.to_string()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportLegacyAppSettings {
    #[serde(default = "default_legacy_source_key")]
    pub source_key: String,
    pub mode: LegacyImportMode,
    pub expected_company_version: i32,
    pub expected_settings_updated_at: Option<DateTime<Utc>>,
    #[serde(default)]
    pub confirm_overwrite: bool,
    pub source: LegacyAppSettings,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct LegacyImportResult {
    pub status: String,
    pub source_key: String,
    pub source_hash: String,
    pub conflicts: Vec<String>,
    pub company_version: i32,
    pub settings_updated_at: Option<DateTime<Utc>>,
    pub imported_at: Option<DateTime<Utc>>,
}

fn legacy_settings_values(source: &LegacyAppSettings) -> Value {
    serde_json::json!({
        "companyLogo": source.company_logo,
        "address": source.address,
        "phone": source.phone,
        "email": source.email,
        "website": source.website
    })
}

fn legacy_import_hash(source: &LegacyAppSettings) -> AppResult<String> {
    let bytes = serde_json::to_vec(source)
        .map_err(|error| AppError::Internal(error.into()))?;
    Ok(blake3::hash(&bytes).to_hex().to_string())
}

fn validate_legacy_source(source_key: &str, source: &LegacyAppSettings) -> AppResult<()> {
    if source_key.trim().is_empty() || source_key.len() > 120 {
        return Err(AppError::Validation("sourceKey must contain 1 to 120 characters".to_string()));
    }
    let company_name = source.company_name.trim();
    if company_name.chars().count() < 2 || company_name.chars().count() > 160 {
        return Err(AppError::Validation("legacy companyName must contain 2 to 160 characters".to_string()));
    }
    if source.tax_id.as_deref().is_some_and(|value| value.trim().chars().count() > 80) {
        return Err(AppError::Validation("legacy taxId must not exceed 80 characters".to_string()));
    }
    if source.email.as_deref().is_some_and(|value| {
        let value = value.trim();
        !value.is_empty() && (!value.contains('@') || value.starts_with('@') || value.ends_with('@'))
    }) {
        return Err(AppError::Validation("legacy email is not a valid email address".to_string()));
    }
    for (field, value, max) in [
        ("companyLogo", source.company_logo.as_deref(), 2048usize),
        ("address", source.address.as_deref(), 1000usize),
        ("phone", source.phone.as_deref(), 80usize),
        ("email", source.email.as_deref(), 254usize),
        ("website", source.website.as_deref(), 2048usize),
    ] {
        if value.is_some_and(|value| value.chars().count() > max) {
            return Err(AppError::Validation(format!("legacy {field} exceeds the maximum length")));
        }
    }
    Ok(())
}

fn legacy_import_conflicts(company: &Company, settings: &Value, source: &LegacyAppSettings) -> Vec<String> {
    let mut conflicts = Vec::new();
    let incoming_name = source.company_name.trim();
    if !company.name.trim().is_empty() && company.name.trim() != incoming_name {
        conflicts.push("company.name".to_string());
    }
    let incoming_tax_id = source.tax_id.as_deref().map(str::trim);
    let current_tax_id = company.tax_id.as_deref().map(str::trim);
    if current_tax_id.is_some_and(|value| !value.is_empty()) && current_tax_id != incoming_tax_id {
        conflicts.push("company.taxId".to_string());
    }
    let current_settings = settings.as_object();
    for (legacy_key, target_key, incoming) in [
        ("companyLogo", "companyLogo", source.company_logo.as_deref()),
        ("address", "address", source.address.as_deref()),
        ("phone", "phone", source.phone.as_deref()),
        ("email", "email", source.email.as_deref()),
        ("website", "website", source.website.as_deref()),
    ] {
        let current = current_settings
            .and_then(|object| object.get(target_key))
            .and_then(Value::as_str)
            .map(str::trim);
        if current.is_some_and(|value| !value.is_empty()) && current != incoming.map(str::trim) {
            conflicts.push(format!("companySettings.{legacy_key}"));
        }
    }
    let current_allow_signup = current_settings
        .and_then(|object| object.get("legacyCompatibility"))
        .and_then(|value| value.get("allowSignup"))
        .and_then(Value::as_bool);
    if current_allow_signup.is_some_and(|value| value != source.allow_signup) {
        conflicts.push("companySettings.legacyCompatibility.allowSignup".to_string());
    }
    conflicts
}

pub async fn import_legacy_app_settings(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<ImportLegacyAppSettings>,
) -> AppResult<Json<LegacyImportResult>> {
    require(&user.0, "company:edit")?;
    require(&user.0, "settings:edit")?;
    validate_legacy_source(&payload.source_key, &payload.source)?;
    if payload.expected_company_version < 1 {
        return Err(AppError::Validation("expectedCompanyVersion must be a positive integer".to_string()));
    }
    let source_hash = legacy_import_hash(&payload.source)?;

    let mut tx = state.pool.begin().await?;
    let company = sqlx::query_as::<_, Company>(
        r#"
        SELECT id, code, name, legal_name, tax_id, base_currency, country_code,
               timezone, status, created_at, updated_at, version
        FROM core.company WHERE id = $1 FOR UPDATE
        "#,
    )
    .bind(user.0.company_id)
    .fetch_one(&mut *tx)
    .await?;

    let settings_row = sqlx::query_as::<_, CompanySettings>(
        "SELECT settings, updated_at FROM core.company_setting WHERE company_id = $1 FOR UPDATE",
    )
    .bind(user.0.company_id)
    .fetch_optional(&mut *tx)
    .await?;
    let current_settings = settings_row
        .as_ref()
        .map(|row| row.settings.0.clone())
        .unwrap_or_else(|| serde_json::json!({}));
    let current_settings_updated_at = settings_row.as_ref().and_then(|row| row.updated_at);

    let receipt = sqlx::query_as::<_, (String, DateTime<Utc>)>(
        "SELECT source_hash, imported_at FROM core.legacy_import_receipt WHERE company_id = $1 AND source_key = $2",
    )
    .bind(user.0.company_id)
    .bind(&payload.source_key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((existing_hash, imported_at)) = receipt {
        if existing_hash != source_hash {
            return Err(AppError::Conflict(
                "this legacy source was already imported with different contents; use a new sourceKey for a separately reviewed import".to_string(),
            ));
        }
        return Ok(Json(LegacyImportResult {
            status: "already_applied".to_string(),
            source_key: payload.source_key,
            source_hash,
            conflicts: Vec::new(),
            company_version: company.version,
            settings_updated_at: current_settings_updated_at,
            imported_at: Some(imported_at),
        }));
    }

    let conflicts = legacy_import_conflicts(&company, &current_settings, &payload.source);
    if matches!(payload.mode, LegacyImportMode::DryRun) {
        tx.rollback().await?;
        return Ok(Json(LegacyImportResult {
            status: "dry_run".to_string(),
            source_key: payload.source_key,
            source_hash,
            conflicts,
            company_version: company.version,
            settings_updated_at: current_settings_updated_at,
            imported_at: None,
        }));
    }

    if company.version != payload.expected_company_version {
        return Err(AppError::Conflict(
            "company profile changed since the import preview; run dry_run again".to_string(),
        ));
    }
    if current_settings_updated_at != payload.expected_settings_updated_at {
        return Err(AppError::Conflict(
            "company settings changed since the import preview; run dry_run again".to_string(),
        ));
    }
    if !conflicts.is_empty() && !payload.confirm_overwrite {
        return Err(AppError::Conflict(format!(
            "legacy import would overwrite existing company data ({}) ; review dry_run and set confirmOverwrite=true to proceed",
            conflicts.join(", ")
        )));
    }

    let before_company = serde_json::to_value(&company)
        .map_err(|error| AppError::Internal(error.into()))?;
    let before_settings = current_settings.clone();

    let updated_company = sqlx::query_as::<_, Company>(
        r#"
        UPDATE core.company
        SET name = $2, tax_id = $3, updated_at = now(), version = version + 1
        WHERE id = $1
        RETURNING id, code, name, legal_name, tax_id, base_currency, country_code,
                  timezone, status, created_at, updated_at, version
        "#,
    )
    .bind(user.0.company_id)
    .bind(payload.source.company_name.trim())
    .bind(normalize_optional(payload.source.tax_id.clone()))
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO core.company_setting (company_id, settings) VALUES ($1, '{}'::jsonb) ON CONFLICT (company_id) DO NOTHING",
    )
    .bind(user.0.company_id)
    .execute(&mut *tx)
    .await?;

    let updated_settings = sqlx::query_as::<_, CompanySettings>(
        r#"
        UPDATE core.company_setting
        SET settings = (settings || $2::jsonb)
              || jsonb_build_object(
                    'legacyCompatibility',
                    (CASE
                        WHEN jsonb_typeof(settings->'legacyCompatibility') = 'object'
                        THEN settings->'legacyCompatibility'
                        ELSE '{}'::jsonb
                      END) || jsonb_build_object('allowSignup', $3::boolean)
                 ),
            updated_at = now()
        WHERE company_id = $1
        RETURNING settings, updated_at
        "#,
    )
    .bind(user.0.company_id)
    .bind(sqlx::types::Json(legacy_settings_values(&payload.source)))
    .bind(payload.source.allow_signup)
    .fetch_one(&mut *tx)
    .await?;

    let after = serde_json::json!({
        "company": updated_company,
        "settings": updated_settings.settings.0
    });
    let before = serde_json::json!({
        "company": before_company,
        "settings": before_settings
    });
    sqlx::query(
        r#"
        INSERT INTO core.audit_event
            (company_id, actor_id, action, entity_type, entity_id, before, after)
        VALUES ($1, $2, 'LEGACY_APP_SETTINGS_IMPORTED', 'COMPANY', $1, $3, $4)
        "#,
    )
    .bind(user.0.company_id)
    .bind(user.0.user_id)
    .bind(before)
    .bind(after)
    .execute(&mut *tx)
    .await?;

    let imported_at: DateTime<Utc> = sqlx::query_scalar(
        r#"
        INSERT INTO core.legacy_import_receipt
            (company_id, source_key, source_hash, source_updated_at,
             source_last_sync_at, imported_by, result)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING imported_at
        "#,
    )
    .bind(user.0.company_id)
    .bind(&payload.source_key)
    .bind(&source_hash)
    .bind(payload.source.updated_at)
    .bind(payload.source.last_sync_timestamp)
    .bind(user.0.user_id)
    .bind(serde_json::json!({
        "companyVersion": updated_company.version,
        "settingsUpdatedAt": updated_settings.updated_at
    }))
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(LegacyImportResult {
        status: "applied".to_string(),
        source_key: payload.source_key,
        source_hash,
        conflicts,
        company_version: updated_company.version,
        settings_updated_at: updated_settings.updated_at,
        imported_at: Some(imported_at),
    }))
}

fn validate_company_update(payload: &UpdateCompany) -> AppResult<()> {
    if payload.expected_version < 1 {
        return Err(AppError::Validation("expected_version must be a positive integer".to_string()));
    }
    let name = payload.name.trim();
    if name.chars().count() < 2 || name.chars().count() > 160 {
        return Err(AppError::Validation("name must contain 2 to 160 characters".to_string()));
    }
    if payload.legal_name.as_deref().is_some_and(|v| v.trim().chars().count() > 200) {
        return Err(AppError::Validation("legal_name must not exceed 200 characters".to_string()));
    }
    if payload.tax_id.as_deref().is_some_and(|v| v.trim().chars().count() > 80) {
        return Err(AppError::Validation("tax_id must not exceed 80 characters".to_string()));
    }
    let currency = payload.base_currency.trim();
    if currency.len() != 3 || !currency.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(AppError::Validation("base_currency must be a three-letter ISO currency code".to_string()));
    }
    let country = payload.country_code.trim();
    if country.len() != 2 || !country.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(AppError::Validation("country_code must be a two-letter ISO country code".to_string()));
    }
    let timezone = payload.timezone.trim();
    if timezone.is_empty() || timezone.len() > 64 || timezone.chars().any(char::is_whitespace) {
        return Err(AppError::Validation("timezone must be a valid non-empty timezone identifier".to_string()));
    }
    Ok(())
}

fn normalize_optional(value: Option<String>) -> Option<String> {
    value.and_then(|v| {
        let trimmed = v.trim().to_string();
        if trimmed.is_empty() { None } else { Some(trimmed) }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_update() -> UpdateCompany {
        UpdateCompany {
            expected_version: 1,
            name: "ARIA KHAN".to_string(),
            legal_name: Some("Aria Khan Construction".to_string()),
            tax_id: None,
            base_currency: "afn".to_string(),
            country_code: "af".to_string(),
            timezone: "Asia/Kabul".to_string(),
        }
    }

    #[test]
    fn company_update_accepts_afghanistan_defaults_and_normalizes_optional_fields() {
        let payload = valid_update();
        assert!(validate_company_update(&payload).is_ok());
        assert_eq!(normalize_optional(Some("  ".to_string())), None);
        assert_eq!(normalize_optional(Some(" Legal Name ".to_string())), Some("Legal Name".to_string()));
    }

    #[test]
    fn company_update_rejects_invalid_currency_country_and_version() {
        let mut payload = valid_update();
        payload.base_currency = "AF".to_string();
        assert!(matches!(validate_company_update(&payload), Err(AppError::Validation(_))));
        payload = valid_update();
        payload.country_code = "AFG".to_string();
        assert!(matches!(validate_company_update(&payload), Err(AppError::Validation(_))));
        payload = valid_update();
        payload.expected_version = 0;
        assert!(matches!(validate_company_update(&payload), Err(AppError::Validation(_))));
    }
    #[test]
    fn domain_settings_reject_unknown_fields_invalid_types_and_ranges() {
        assert!(validate_setting_domain("finance", &serde_json::json!({"baseCurrency":"AFN","fiscalYearStartMonth":1,"roundingMode":"HALF_UP"})).is_ok());
        assert!(validate_setting_domain("inventory", &serde_json::json!({"allowNegativeStock":false,"valuationMethod":"FIFO"})).is_ok());
        for (domain, payload) in [
            ("finance", serde_json::json!({"fiscalYearStartMonth":13})),
            ("finance", serde_json::json!({"fiscalYearStartMonth":"1"})),
            ("inventory", serde_json::json!({"allowNegativeStock":"false"})),
            ("projects", serde_json::json!({"budgetControlDefault":"ALLOW"})),
            ("hr", serde_json::json!({"workingDaysPerMonth":0})),
            ("documents", serde_json::json!({"unexpectedOption":true})),
            ("integrations", serde_json::json!({"apiToken":"not-allowed"})),
            ("security", serde_json::json!({"approvalPolicy":"ANYONE"})),
        ] {
            assert!(matches!(validate_setting_domain(domain, &payload), Err(AppError::Validation(_))), "payload should be rejected: {payload}");
        }
        assert!(matches!(validate_setting_domain("finance", &serde_json::json!([])), Err(AppError::Validation(_))));
        assert!(matches!(validate_setting_domain("finance", &serde_json::json!({})), Err(AppError::Validation(_))));
    }

}
