//! Company profile endpoint.

use axum::extract::State;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::FromRow;
use uuid::Uuid;

use yl_core::errors::AppResult;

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
