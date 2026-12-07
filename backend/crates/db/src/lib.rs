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
    #[tokio::test]
    async fn postgres_backup_restore_drill_round_trips_an_isolated_database() {
        use sqlx::postgres::PgConnectOptions;
        use std::fs;
        use std::process::Command;
        use std::str::FromStr;
        use std::time::{SystemTime, UNIX_EPOCH};

        let Ok(base_url) = std::env::var("YL_TEST_DATABASE_URL") else {
            return;
        };
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        let source_db = format!("yl_backup_drill_{}_{}", std::process::id(), suffix);
        let admin_options = PgConnectOptions::from_str(&base_url)
            .expect("valid CI PostgreSQL URL")
            .database("postgres");
        let admin_pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect_with(admin_options)
            .await
            .expect("connect PostgreSQL maintenance database");

        let create_sql = format!("CREATE DATABASE \"{source_db}\" TEMPLATE template0");
        sqlx::query(&create_sql)
            .execute(&admin_pool)
            .await
            .expect("create isolated restore-drill source database");

        let result: anyhow::Result<()> = async {
            let source_options = PgConnectOptions::from_str(&base_url)
                .expect("valid CI PostgreSQL URL")
                .database(&source_db);
            let pool = sqlx::postgres::PgPoolOptions::new()
                .max_connections(4)
                .connect_with(source_options)
                .await?;
            let migrations = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../migrations");
            run_migrations(&pool, migrations.to_str().expect("migration path is UTF-8")).await?;

            let company_code = format!("DRILL-{}-{suffix}", std::process::id());
            sqlx::query(
                "INSERT INTO core.company (id, code, name) VALUES (gen_random_uuid(), $1, $2)",
            )
            .bind(company_code)
            .bind("PostgreSQL backup restore drill")
            .execute(&pool)
            .await?;
            pool.close().await;

            let mut drill_url = base_url.split('?').next().unwrap_or(&base_url).to_string();
            let existing_query = base_url.split_once('?').map(|(_, query)| query).unwrap_or("");
            let retained: Vec<&str> = existing_query
                .split('&')
                .filter(|item| !item.is_empty() && !item.starts_with("dbname="))
                .collect();
            drill_url.push('?');
            if !retained.is_empty() {
                drill_url.push_str(&retained.join("&"));
                drill_url.push('&');
            }
            drill_url.push_str("dbname=");
            drill_url.push_str(&source_db);

            let backup_dir = std::env::temp_dir().join(format!(
                "yakledger-pg-drill-{}-{suffix}",
                std::process::id()
            ));
            fs::create_dir_all(&backup_dir)?;
            let backend_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
            let script = backend_root.join("scripts/db-restore-drill.sh");
            let output = Command::new("bash")
                .arg(script)
                .current_dir(&backend_root)
                .env("DATABASE_URL", drill_url)
                .env("BACKUP_DIR", &backup_dir)
                .output()?;
            if !output.status.success() {
                anyhow::bail!(
                    "PostgreSQL backup/restore drill failed. stdout: {} stderr: {}",
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr)
                );
            }
            fs::remove_dir_all(&backup_dir)?;
            Ok(())
        }
        .await;

        let drop_sql = format!("DROP DATABASE IF EXISTS \"{source_db}\" WITH (FORCE)");
        let drop_result = sqlx::query(&drop_sql).execute(&admin_pool).await;
        admin_pool.close().await;
        assert!(drop_result.is_ok(), "failed to drop isolated source database: {drop_result:?}");
        assert!(result.is_ok(), "backup/restore drill failed: {result:?}");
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
