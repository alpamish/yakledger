//! Creates deterministic, disposable browser-acceptance fixtures.
//!
//! Safety: this binary refuses every database except the explicitly named
//! yakledger_e2e database. Run only after applying backend migrations:
//! DATABASE_URL=postgresql://.../yakledger_e2e YL_E2E_SEED=1
//! YL_E2E_PASSWORD='a-long-test-only-password' cargo run -p yl-api --bin e2e-seed

use anyhow::{bail, Context, Result};
use sqlx::{postgres::PgPoolOptions, PgPool};
use std::env;
use uuid::Uuid;
use yl_core::account_role::AccountRole;

const COMPANY_A: &str = "E2E-ALPHA";
const COMPANY_B: &str = "E2E-BRAVO";
const ADMIN_A_EMAIL: &str = "e2e.admin.alpha@example.invalid";
const VIEWER_EMAIL: &str = "e2e.viewer.alpha@example.invalid";
const FINANCE_EMAIL: &str = "e2e.finance.alpha@example.invalid";
const EQUIPMENT_VIEWER_EMAIL: &str = "e2e.equipment.viewer.alpha@example.invalid";
const EQUIPMENT_NO_ISSUE_EMAIL: &str = "e2e.equipment.no-issue.alpha@example.invalid";
const EQUIPMENT_NO_ASSET_VIEW_EMAIL: &str = "e2e.equipment.no-asset-view.alpha@example.invalid";
const ADMIN_B_EMAIL: &str = "e2e.admin.bravo@example.invalid";

#[tokio::main]
async fn main() -> Result<()> {
    if env::var("YL_E2E_SEED").ok().as_deref() != Some("1") {
        bail!("refusing to seed: set YL_E2E_SEED=1 explicitly");
    }

    let database_url = env::var("DATABASE_URL").context("DATABASE_URL is required")?;
    let database_name = database_url
        .rsplit('/')
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");
    if database_name != "yakledger_e2e" {
        bail!("refusing to seed database '{database_name}'; expected exactly 'yakledger_e2e'");
    }

    let password = env::var("YL_E2E_PASSWORD")
        .context("YL_E2E_PASSWORD is required; do not use a real account password")?;
    if password.chars().count() < 12 {
        bail!("YL_E2E_PASSWORD must contain at least 12 characters");
    }

    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&database_url)
        .await
        .context("connect to isolated E2E PostgreSQL database")?;

    seed(&pool, &password).await?;
    pool.close().await;
    println!("E2E fixtures seeded successfully.");
    println!("Company A: {COMPANY_A}; Company B: {COMPANY_B}");
    println!("Alpha allowed project includes an AFN expense account, default cost center, and approved WARN/STOP/IGNORE budgets.");
    println!("Admin A: {ADMIN_A_EMAIL}; scoped viewer: {VIEWER_EMAIL}; scoped finance user: {FINANCE_EMAIL}; equipment permission fixtures: {EQUIPMENT_NO_ISSUE_EMAIL}, {EQUIPMENT_NO_ASSET_VIEW_EMAIL}; Admin B: {ADMIN_B_EMAIL}");
    println!("Test password is supplied through YL_E2E_PASSWORD and is not printed.");
    Ok(())
}

async fn seed(pool: &PgPool, password: &str) -> Result<()> {
    let mut tx = pool.begin().await?;

    let company_a = sqlx::query_scalar::<_, Uuid>(
        r#"INSERT INTO core.company (code, name, base_currency, country_code, timezone)
           VALUES ($1, 'E2E Alpha Construction', 'AFN', 'AF', 'Asia/Kabul')
           ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
           RETURNING id"#,
    )
    .bind(COMPANY_A)
    .fetch_one(&mut *tx)
    .await?;

    let company_b = sqlx::query_scalar::<_, Uuid>(
        r#"INSERT INTO core.company (code, name, base_currency, country_code, timezone)
           VALUES ($1, 'E2E Bravo Construction', 'AFN', 'AF', 'Asia/Kabul')
           ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
           RETURNING id"#,
    )
    .bind(COMPANY_B)
    .fetch_one(&mut *tx)
    .await?;

    // Real expense posting requires an OPEN accounting period. Provision
    // calendar-year periods for both disposable companies using the same
    // idempotent domain service used by the application.
    yl_accounting::periods::ensure_year(&mut tx, company_a, 2026).await?;
    yl_accounting::periods::ensure_year(&mut tx, company_b, 2026).await?;

    let admin_a = upsert_user(&mut tx, company_a, ADMIN_A_EMAIL, "E2E Alpha Admin", password, true).await?;
    let viewer = upsert_user(&mut tx, company_a, VIEWER_EMAIL, "E2E Alpha Project Viewer", password, false).await?;
    let finance = upsert_user(&mut tx, company_a, FINANCE_EMAIL, "E2E Alpha Finance User", password, false).await?;
    // Synthetic super-admin identity with a deliberately non-ADMIN UI role:
    // backend company-wide history scope is available, while the browser's
    // role permission map can exercise read-only equipment controls.
    let equipment_viewer = upsert_user(&mut tx, company_a, EQUIPMENT_VIEWER_EMAIL, "E2E Alpha Equipment Viewer", password, true).await?;
    let equipment_no_issue = upsert_user(&mut tx, company_a, EQUIPMENT_NO_ISSUE_EMAIL, "E2E Alpha Equipment Without Issue Permission", password, false).await?;
    let equipment_no_asset_view = upsert_user(&mut tx, company_a, EQUIPMENT_NO_ASSET_VIEW_EMAIL, "E2E Alpha Equipment Without Asset View Permission", password, false).await?;
    let admin_b = upsert_user(&mut tx, company_b, ADMIN_B_EMAIL, "E2E Bravo Admin", password, true).await?;

    // The browser admins must receive the same canonical ADMIN role grants
    // as real administrator accounts. is_super_admin alone is not a substitute
    // for the explicit application permission set used by the UI and API.
    ensure_role(&mut tx, company_a, "ADMIN", "Administrator").await?;
    ensure_role(&mut tx, company_b, "ADMIN", "Administrator").await?;
    ensure_role(&mut tx, company_a, "E2E_VIEWER", "E2E Project Viewer").await?;
    ensure_role(&mut tx, company_a, "E2E_FINANCE", "E2E Project Finance").await?;
    ensure_role(&mut tx, company_a, "E2E_EQUIPMENT_VIEWER", "E2E Equipment Viewer").await?;
    ensure_role(&mut tx, company_a, "E2E_EQUIPMENT_NO_ISSUE", "E2E Equipment Without Issue Permission").await?;
    ensure_role(&mut tx, company_a, "E2E_EQUIPMENT_NO_ASSET_VIEW", "E2E Equipment Without Asset View Permission").await?;

    let admin_role_a: Uuid = sqlx::query_scalar(
        "SELECT id FROM core.role WHERE company_id = $1 AND code = 'ADMIN'",
    )
    .bind(company_a)
    .fetch_one(&mut *tx)
    .await?;
    let admin_role_b: Uuid = sqlx::query_scalar(
        "SELECT id FROM core.role WHERE company_id = $1 AND code = 'ADMIN'",
    )
    .bind(company_b)
    .fetch_one(&mut *tx)
    .await?;
    let admin_permissions_exist: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.permission WHERE code IN ('accounting:view', 'expenses:create')",
    )
    .fetch_one(&mut *tx)
    .await?;
    if admin_permissions_exist != 2 {
        bail!("canonical admin permissions accounting:view and expenses:create are missing; apply all migrations first");
    }

    for admin_role_id in [admin_role_a, admin_role_b] {
        sqlx::query(
            "INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'accounting:view'), ($1, 'expenses:create') ON CONFLICT DO NOTHING",
        )
        .bind(admin_role_id)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2), ($3, $4) ON CONFLICT DO NOTHING")
        .bind(admin_a)
        .bind(admin_role_a)
        .bind(admin_b)
        .bind(admin_role_b)
        .execute(&mut *tx)
        .await?;

    // These companies are created after migrations run in the E2E workflow,
    // so migration-time default-role grants do not exist for their ADMIN roles.
    // Seed only the explicit permissions required by the exercised UI/API paths.
    sqlx::query(
        r#"INSERT INTO core.role_permission (role_id, permission_code)
           SELECT r.id, p.code
             FROM core.role r
             CROSS JOIN core.permission p
            WHERE r.id IN ($1, $2)
              AND p.code IN (
                'accounting:view',
                'expenses:view',
                'expenses:create',
                'expenses:reverse',
                'projects:view',
                'projects:create',
                'projects:edit',
                'projects:members:manage',
                'projects:costCenters:create',
                'projects:costCenters:edit',
                'projects:costCenters:archive',
                'users:view',
                'inventory:view'
              )
           ON CONFLICT (role_id, permission_code) DO NOTHING"#,
    )
    .bind(admin_role_a)
    .bind(admin_role_b)
    .execute(&mut *tx)
    .await?;

    let role_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM core.role WHERE company_id = $1 AND code = 'E2E_VIEWER'",
    )
    .bind(company_a)
    .fetch_one(&mut *tx)
    .await?;

    let permission_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM core.permission WHERE code = 'projects:view')",
    )
    .fetch_one(&mut *tx)
    .await?;
    if !permission_exists {
        bail!("canonical permission projects:view is missing; apply all migrations first");
    }

    sqlx::query(
        "INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'inventory:view') ON CONFLICT DO NOTHING",
    )
    .bind(role_id)
    .execute(&mut *tx)
    .await?;

    let equipment_viewer_role_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM core.role WHERE company_id = $1 AND code = 'E2E_EQUIPMENT_VIEWER'",
    )
    .bind(company_a)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'inventory:view') ON CONFLICT DO NOTHING",
    )
    .bind(equipment_viewer_role_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(equipment_viewer)
        .bind(equipment_viewer_role_id)
        .execute(&mut *tx)
        .await?;

    let equipment_no_issue_role_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM core.role WHERE company_id = $1 AND code = 'E2E_EQUIPMENT_NO_ISSUE'",
    )
    .bind(company_a)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'inventory:view'), ($1, 'assets:view') ON CONFLICT DO NOTHING",
    )
    .bind(equipment_no_issue_role_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(equipment_no_issue)
        .bind(equipment_no_issue_role_id)
        .execute(&mut *tx)
        .await?;

    let equipment_no_asset_view_role_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM core.role WHERE company_id = $1 AND code = 'E2E_EQUIPMENT_NO_ASSET_VIEW'",
    )
    .bind(company_a)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'inventory:view'), ($1, 'inventory:issue') ON CONFLICT DO NOTHING",
    )
    .bind(equipment_no_asset_view_role_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(equipment_no_asset_view)
        .bind(equipment_no_asset_view_role_id)
        .execute(&mut *tx)
        .await?;

    let finance_role_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM core.role WHERE company_id = $1 AND code = 'E2E_FINANCE'",
    )
    .bind(company_a)
    .fetch_one(&mut *tx)
    .await?;
    let finance_permission_count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM core.permission WHERE code IN ('projects:view', 'expenses:view', 'expenses:create', 'accounting:view')",
    )
    .fetch_one(&mut *tx)
    .await?;
    if finance_permission_count != 4 {
        bail!("canonical finance permissions are missing; apply all migrations first");
    }
    sqlx::query(
        r#"INSERT INTO core.role_permission (role_id, permission_code)
           VALUES ($1, 'projects:view'), ($1, 'expenses:view'),
                  ($1, 'expenses:create'), ($1, 'accounting:view')
           ON CONFLICT DO NOTHING"#,
    )
    .bind(finance_role_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(finance)
        .bind(finance_role_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query("INSERT INTO core.role_permission (role_id, permission_code) VALUES ($1, 'projects:view') ON CONFLICT DO NOTHING")
        .bind(role_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO core.user_role (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(viewer)
        .bind(role_id)
        .execute(&mut *tx)
        .await?;

    let project_a_allowed = upsert_project(&mut tx, company_a, "E2E-A-ALLOWED", "Alpha Allowed Project").await?;
    let _project_a_restricted = upsert_project(&mut tx, company_a, "E2E-A-RESTRICTED", "Alpha Restricted Project").await?;
    let _project_b = upsert_project(&mut tx, company_b, "E2E-B-ONLY", "Bravo Private Project").await?;

    // Seed a real company chart, posting dimension, and approved control lines
    // so Playwright exercises the actual Rust expense and budget endpoints.
    yl_accounting::accounts::seed_chart(&mut *tx, company_a)
        .await
        .context("seed Alpha chart of accounts")?;
    let expense_account_id = yl_accounting::accounts::resolve_role(
        &mut *tx,
        company_a,
        AccountRole::ConstructionCostMaterials,
    )
    .await
    .context("resolve Alpha construction materials expense account")?
    .id;

    let cost_center_id: Uuid = sqlx::query_scalar(
        r#"INSERT INTO projects.cost_center (company_id, code, name, is_group, status)
           VALUES ($1, 'E2E-CC-ROAD', 'E2E Road Works', false, 'ACTIVE')
           ON CONFLICT (company_id, code)
           DO UPDATE SET name = EXCLUDED.name, is_group = false, status = 'ACTIVE'
           RETURNING id"#,
    )
    .bind(company_a)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE projects.project SET default_cost_center_id = $3 WHERE company_id = $1 AND id = $2",
    )
    .bind(company_a)
    .bind(project_a_allowed)
    .bind(cost_center_id)
    .execute(&mut *tx)
    .await?;

    // The three approved budgets use distinct date windows so a single
    // project/account/cost-center combination can exercise each policy.
    // All test writes remain inside the guarded yakledger_e2e database.
    sqlx::query("DELETE FROM projects.project_budget WHERE company_id = $1 AND project_id = $2")
        .bind(company_a)
        .bind(project_a_allowed)
        .execute(&mut *tx)
        .await?;
    for (version, start, end, action) in [
        (1_i32, "2026-12-01", "2026-12-31", "WARN"),
        (2_i32, "2026-11-01", "2026-11-30", "STOP"),
        (3_i32, "2026-10-01", "2026-10-31", "IGNORE"),
    ] {
        let budget_id: Uuid = sqlx::query_scalar(
            r#"INSERT INTO projects.project_budget
                 (company_id, project_id, version_no, status, period_start, period_end)
               VALUES ($1, $2, $3, 'DRAFT', $4::date, $5::date)
               RETURNING id"#,
        )
        .bind(company_a)
        .bind(project_a_allowed)
        .bind(version)
        .bind(start)
        .bind(end)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            r#"INSERT INTO projects.budget_line
                 (company_id, budget_id, account_id, cost_center_id, amount_minor, control_action)
               VALUES ($1, $2, $3, $4, 10000, $5)"#,
        )
        .bind(company_a)
        .bind(budget_id)
        .bind(expense_account_id)
        .bind(cost_center_id)
        .bind(action)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE projects.project_budget SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1",
        )
        .bind(budget_id)
        .bind(admin_a)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query("DELETE FROM projects.project_member WHERE user_id = $1")
        .bind(viewer)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO projects.project_member (project_id, user_id, role) VALUES ($1, $2, 'VIEWER')",
    )
    .bind(project_a_allowed)
    .bind(viewer)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"INSERT INTO projects.project_member (project_id, user_id, role)
           VALUES ($1, $2, 'FINANCE')
           ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role"#,
    )
    .bind(project_a_allowed)
    .bind(finance)
    .execute(&mut *tx)
    .await?;

    // Admin accounts intentionally have no project membership: their
    // company-wide scope comes only from their explicit super-admin flag.
    let _ = (admin_a, admin_b);
    tx.commit().await?;
    Ok(())
}

async fn upsert_user(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    email: &str,
    full_name: &str,
    password: &str,
    is_super_admin: bool,
) -> Result<Uuid> {
    // Use the exact Argon2id implementation used by the production login flow.
    let password_hash = yl_core::session::hash_password(password)
        .map_err(|error| anyhow::anyhow!("Argon2 password hashing failed: {error}"))?;
    let id = sqlx::query_scalar::<_, Uuid>(
        r#"INSERT INTO core.app_user
             (company_id, email, password_hash, full_name, status, is_super_admin)
           VALUES ($1, $2, $3, $4, 'ACTIVE', $5)
           ON CONFLICT (company_id, email)
           DO UPDATE SET password_hash = EXCLUDED.password_hash,
                         full_name = EXCLUDED.full_name,
                         status = 'ACTIVE',
                         is_super_admin = EXCLUDED.is_super_admin
           RETURNING id"#,
    )
    .bind(company_id)
    .bind(email)
    .bind(password_hash)
    .bind(full_name)
    .bind(is_super_admin)
    .fetch_one(&mut **tx)
    .await?;
    Ok(id)
}

async fn ensure_role(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    code: &str,
    name: &str,
) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO core.role (company_id, code, name, is_system)
           VALUES ($1, $2, $3, false)
           ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name"#,
    )
    .bind(company_id)
    .bind(code)
    .bind(name)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn upsert_project(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    company_id: Uuid,
    code: &str,
    name: &str,
) -> Result<Uuid> {
    let id = sqlx::query_scalar::<_, Uuid>(
        r#"INSERT INTO projects.project (company_id, code, name, status, currency)
           VALUES ($1, $2, $3, 'ACTIVE', 'AFN')
           ON CONFLICT (company_id, code)
           DO UPDATE SET name = EXCLUDED.name, status = 'ACTIVE', currency = 'AFN'
           RETURNING id"#,
    )
    .bind(company_id)
    .bind(code)
    .bind(name)
    .fetch_one(&mut **tx)
    .await?;
    Ok(id)
}
