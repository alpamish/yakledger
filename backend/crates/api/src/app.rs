//! Application assembly: router, middleware layers, and shared state.

use axum::{
    http::{header, HeaderName, HeaderValue, Method},
    routing::get,
    Router,
};
use tower_http::{cors::CorsLayer, trace::TraceLayer};

use yl_core::config::Config;

use crate::middleware::{AuthLayer, RequestIdLayer};
use crate::openapi;
use crate::routes;

/// Shared application state handed to every handler.
#[derive(Clone, Debug)]
pub struct AppState {
    pub pool: sqlx::Pool<sqlx::Postgres>,
    pub config: Config,
}

pub fn create_app(pool: sqlx::Pool<sqlx::Postgres>, config: Config) -> Router<()> {
    let state = AppState { pool, config };

    let api_routes = routes::router();

    axum::Router::new()
        // Top-level health (no auth, no versioning).
        .route("/health", get(routes::health::check))
        .route("/health/live", get(routes::health::live))
        .route("/health/ready", get(routes::health::ready))
        .nest("/api/v1", api_routes)
        // OpenAPI document + Swagger UI (no auth).
        .merge(openapi::router())
        .layer(RequestIdLayer)
        .layer(AuthLayer::new(state.clone()))
        .layer(cors_layer())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// CORS for the Next.js frontend. Credentials cannot be combined with `*`,
/// so origins and headers are explicit. Override with `YL_CORS_ORIGINS`
/// (comma-separated).
fn cors_layer() -> CorsLayer {
    let origins = std::env::var("YL_CORS_ORIGINS").unwrap_or_else(|_| {
        "http://localhost:3000,http://127.0.0.1:3000".to_string()
    });
    let allowed: Vec<HeaderValue> = origins
        .split(',')
        .filter_map(|origin| origin.trim().parse::<HeaderValue>().ok())
        .collect();

    CorsLayer::new()
        .allow_origin(allowed)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PATCH,
            Method::PUT,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::ACCEPT,
            HeaderName::from_static("x-request-id"),
            HeaderName::from_static("idempotency-key"),
        ])
        .allow_credentials(true)
}
