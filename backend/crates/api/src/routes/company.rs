//! Company profile and tenant settings endpoints.

use axum::{extract::State, http::StatusCode, Json};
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
}
