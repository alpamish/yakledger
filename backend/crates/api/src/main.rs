//! YakhshiLedger API binary entry point.
//!
//! Sets up tracing, loads config, connects to PostgreSQL, runs migrations,
//! builds the Axum router with middleware, and starts the HTTP server.

use std::net::SocketAddr;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

use yl_api::app::create_app;
use yl_core::config::Config;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // 1. Tracing (JSON in production, pretty in dev)
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "yl_api=debug,tower_http=debug".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    // 2. Config
    let config = Config::load()?;
    tracing::info!(env = ?config.environment, "starting YakhshiLedger API");

    // 3. Database
    let pool = yl_db::connect(&config.database_url, config.database_max_connections).await?;

    // 4. Migrations (relative to this crate's manifest dir)
    let migrations_path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../migrations");
    yl_db::run_migrations(&pool, migrations_path).await?;

    // 5. Build app
    let app = create_app(pool, config.clone());

    // 6. Listen
    let addr: SocketAddr = config.bind_addr.parse()?;
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(addr = %addr, "YakhshiLedger API listening");

    axum::serve(listener, app.into_make_service()).await?;

    Ok(())
}
