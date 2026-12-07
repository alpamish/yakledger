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

    #[cfg(unix)]
    #[test]
    fn postgres_backup_scripts_have_valid_bash_syntax() {
        use std::process::Command;

        let scripts = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts");
        for name in [
            "pg-connection-env.sh",
            "db-backup.sh",
            "db-restore.sh",
            "db-restore-drill.sh",
        ] {
            let output = Command::new("bash")
                .arg("-n")
                .arg(scripts.join(name))
                .output()
                .expect("bash must be available in the native Linux CI runner");
            assert!(
                output.status.success(),
                "{name} has invalid shell syntax: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn postgres_connection_helper_decodes_uri_and_escapes_pgpass() {
        use std::process::Command;

        let helper = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../scripts/pg-connection-env.sh");
        let script = r#"
            source "$1"
            load_pg_connection
            [[ "$PGHOST" == "127.0.0.1" ]]
            [[ "$PGPORT" == "5432" ]]
            [[ "$PGUSER" == "testuser" ]]
            [[ "$PGDATABASE" == "override_db" ]]
            [[ "$PGSSLMODE" == "require" ]]
            grep -Fq '127.0.0.1:5432:override_db:testuser:p\:ss@word' "$PGPASSFILE"
            saved="$PG_PASSFILE_TEMP"
            cleanup_pg_connection
            [[ ! -e "$saved" ]]
        "#;
        let output = Command::new("bash")
            .arg("-c")
            .arg(script)
            .arg("pg-connection-test")
            .arg(helper)
            .env(
                "DATABASE_URL",
                "postgresql://testuser:p%3Ass%40word@127.0.0.1:5432/testdb?sslmode=require&dbname=override_db",
            )
            .output()
            .expect("run PostgreSQL connection helper test");
        assert!(
            output.status.success(),
            "connection helper failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
