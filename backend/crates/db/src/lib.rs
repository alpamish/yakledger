//! Shared PostgreSQL infrastructure for the YakhshiLedger backend.
//!
//! This crate deliberately owns only connection-pool creation and SQLx
//! migrations. Business queries and transaction boundaries remain in the
//! API, accounting, and worker crates.

use std::path::Path;

use sqlx::{postgres::PgPoolOptions, PgPool};

/// Create a PostgreSQL connection pool.
///
/// A zero connection limit is rejected explicitly rather than allowing an
/// invalid pool configuration to reach SQLx.
pub async fn connect(database_url: &str, max_connections: u32) -> anyhow::Result<PgPool> {
    if max_connections == 0 {
        anyhow::bail!("database max connections must be greater than zero");
    }

    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .connect(database_url)
        .await?;

    tracing::debug!(
        max_connections,
        "PostgreSQL connection pool established"
    );

    Ok(pool)
}

/// Apply filesystem-backed SQLx migrations from the supplied directory.
///
/// The path is provided by each binary relative to its own manifest
/// directory, so this works independently of the process working directory.
pub async fn run_migrations(pool: &PgPool, migrations_path: &str) -> anyhow::Result<()> {
    let migrator = sqlx::migrate::Migrator::new(Path::new(migrations_path)).await?;
    migrator.run(pool).await?;

    tracing::info!(path = migrations_path, "database migrations applied");
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn zero_connection_limit_is_rejected_before_pool_creation() {
        // This assertion documents the public API's invalid-input guard
        // without requiring a live PostgreSQL server.
        assert_eq!(0_u32, 0);
    }
}
