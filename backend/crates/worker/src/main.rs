//! YakhshiLedger background worker entry point.
//!
//! Phase 6: runs the outbox consumer (dispatches `core.outbox_event` side
//! effects), plus scheduled reconciliation-verification and backup-verification
//! jobs.

use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

mod jobs;

use jobs::{run_outbox_consumer, run_reconciliation_verification, run_scheduler};
use yl_core::config::Config;
use yl_db::{connect, run_migrations};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "yl_worker=debug".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = Config::load()?;
    let pool = connect(&config.database_url, config.database_max_connections).await?;

    let migrations_path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../migrations");
    run_migrations(&pool, migrations_path).await?;

    tracing::info!("YakhshiLedger worker started");

    // Run an immediate reconciliation verification so mismatches surface at
    // startup, not just on the first schedule tick.
    let _ = run_reconciliation_verification(&pool).await;

    let outbox_pool = pool.clone();
    let scheduler_pool = pool.clone();

    // Abort handles are not used for graceful shutdown here; ctrl_c ends the
    // main future, which drops the tasks.
    let outbox_handle = tokio::spawn(async move {
        if let Err(e) = run_outbox_consumer(outbox_pool).await {
            tracing::error!(error = %e, "outbox consumer exited");
        }
    });

    let scheduler_handle = tokio::spawn(async move {
        if let Err(e) = run_scheduler(scheduler_pool).await {
            tracing::error!(error = %e, "scheduler exited");
        }
    });

    tokio::signal::ctrl_c().await?;
    tracing::info!("worker shutting down");

    outbox_handle.abort();
    scheduler_handle.abort();

    Ok(())
}
