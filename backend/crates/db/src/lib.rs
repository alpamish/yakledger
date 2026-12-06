//! Shared PostgreSQL infrastructure for the YakhshiLedger backend.
//!
//! This crate deliberately owns only connection-pool creation and SQLx
//! migrations. Business queries and transaction boundaries remain in the
//! API, accounting, and worker crates.

use std::path::Path;

use sqlx::{postgres::PgPoolOptions, PgPool};

fn validate_max_connections(max_connections: u32) -> anyhow::Result<()> {
    if max_connections == 0 {
        anyhow::bail!("database max connections must be greater than zero");
    }
    Ok(())
}

/// Create a PostgreSQL connection pool.
pub async fn connect(database_url: &str, max_connections: u32) -> anyhow::Result<PgPool> {
    validate_max_connections(max_connections)?;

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
    use super::validate_max_connections;

    #[test]
    fn rejects_zero_connection_limit() {
        assert!(validate_max_connections(0).is_err());
    }

    #[test]
    fn accepts_positive_connection_limit() {
        assert!(validate_max_connections(1).is_ok());
        assert!(validate_max_connections(10).is_ok());
    }
}
