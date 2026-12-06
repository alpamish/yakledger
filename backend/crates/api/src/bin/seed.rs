//! Development seed binary.
//!
//! Creates the company, admin user, permission catalog, chart of accounts,
//! fiscal calendar, and a starter project. Safe to run repeatedly.
//!
//! Usage (from `backend/`):
//!   cargo run -p yl-api --bin seed
//!
//! Environment:
//!   DATABASE_URL        required (or in backend/.env)
//!   YL_SEED_EMAIL       default admin@yakhsilger.local
//!   YL_SEED_PASSWORD    default admin123 (development only)
//!   YL_COMPANY_CODE     default YL
//!   YL_COMPANY_NAME     default Yakhshi Ledger

use yl_api::bootstrap;
use yl_core::config::Config;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "yl_api=info".into()),
        )
        .init();

    let config = Config::load()?;

    let email = std::env::var("YL_SEED_EMAIL")
        .unwrap_or_else(|_| "admin@yakhsilger.local".to_string());
    let password =
        std::env::var("YL_SEED_PASSWORD").unwrap_or_else(|_| "admin123".to_string());
    let company_code = std::env::var("YL_COMPANY_CODE").unwrap_or_else(|_| "YL".to_string());
    let company_name =
        std::env::var("YL_COMPANY_NAME").unwrap_or_else(|_| "Yakhshi Ledger".to_string());

    let pool = yl_db::connect(&config.database_url, config.database_max_connections).await?;

    let migrations_path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../migrations");
    yl_db::run_migrations(&pool, migrations_path).await?;

    let outcome = bootstrap::seed(&pool, &company_code, &company_name, &email, &password).await?;

    println!("Seed complete.");
    println!("  company:     {}", outcome.company_id);
    println!("  admin email: {}", outcome.admin_email);
    println!("  password:    {} (change immediately outside development)", password);
    println!("  project:     {}", outcome.project_id);
    println!("  cost center: {}", outcome.cost_center_id);

    Ok(())
}
