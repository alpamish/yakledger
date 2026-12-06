//! Apply the backend SQLx migrations to the database in DATABASE_URL.
use std::env;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let database_url = env::var("DATABASE_URL")
        .map_err(|_| anyhow::anyhow!("DATABASE_URL must be set"))?;
    let pool = yl_db::connect(&database_url, 2).await?;
    let migrations_path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../migrations");
    yl_db::run_migrations(&pool, migrations_path).await?;
    pool.close().await;
    Ok(())
}
