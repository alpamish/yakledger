//! Development bootstrap: company, admin user, permission catalog, chart of
//! accounts, fiscal calendar, and a starter project. Idempotent.

use sqlx::PgPool;
use uuid::Uuid;

use chrono::Datelike;
use yl_core::session::hash_password;

#[derive(Debug)]
pub struct SeedOutcome {
    pub company_id: Uuid,
    pub admin_email: String,
    pub project_id: Uuid,
    pub cost_center_id: Uuid,
}

/// Permission catalog seeded for every installation.
pub const PERMISSIONS: &[(&str, &str, &str)] = &[
    ("company:view", "company", "View company profile"),
    ("company:manage", "company", "Edit company profile"),
    ("projects:view", "projects", "View projects and cost centers"),
    ("projects:manage", "projects", "Create and edit projects, cost centers, budgets"),
    ("projects:approve", "projects", "Approve project budgets"),
    ("accounting:view", "accounting", "View chart of accounts and journals"),
    ("accounting:manage", "accounting", "Manage accounts and periods"),
    ("accounting:post", "accounting", "Post journals and operational documents"),
    ("accounting:reverse", "accounting", "Reverse posted journals"),
    ("expenses:view", "expenses", "View expenses"),
    ("expenses:manage", "expenses", "Create and reverse expenses"),
    ("payments:view", "payments", "View payments"),
    ("payments:manage", "payments", "Create and reverse payments"),
    ("reports:view", "reports", "View financial statements"),
    ("wallets:view", "wallets", "View company wallets and wallet transactions"),
    ("wallets:manage", "wallets", "Create wallets, fund, reimburse, and reverse wallets"),
    ("contractors:view", "contractors", "View contractors and contracts"),
    ("contractors:manage", "contractors", "Manage contractors, contracts, and compliance"),
    ("contractors.claim.view", "contractors", "View contractor claims"),
    ("contractors.claim.create", "contractors", "Create contractor claims"),
    ("contractors.claim.submit", "contractors", "Submit contractor claims"),
    ("contractors.claim.verify", "contractors", "Verify contractor claims"),
    ("contractors.claim.finance_review", "contractors", "Finance-review contractor claims"),
    ("contractors.claim.post", "contractors", "Post contractor claims and retention releases"),
    ("contractors.claim.reverse", "contractors", "Reverse posted contractor claims"),
    ("payroll:view", "payroll", "View employees, payroll runs, and payments"),
    ("payroll:manage", "payroll", "Manage employees and payroll runs"),
    ("payroll.run.approve", "payroll", "Approve payroll runs"),
    ("payroll.payment.post", "payroll", "Post payroll accruals and payments"),
    ("suppliers:view", "procurement", "View suppliers"),
    ("suppliers:manage", "procurement", "Create and edit suppliers"),
    ("procurement:view", "procurement", "View purchase orders, receipts, and invoices"),
    ("procurement:manage", "procurement", "Create purchase orders, receipts, and invoices"),
    ("procurement.approve", "procurement", "Approve purchase orders"),
    ("inventory:view", "inventory", "View stock items, warehouses, and stock on hand"),
    ("inventory:manage", "inventory", "Manage items and post stock issues/adjustments"),
    ("assets:view", "assets", "View fixed assets and depreciation runs"),
    ("assets:manage", "assets", "Create fixed assets and categories"),
    ("assets.depreciate", "assets", "Post depreciation runs"),
    ("assets.dispose", "assets", "Dispose fixed assets"),
    ("users:view", "users", "View users and roles"),
    ("users:manage", "users", "Manage users and roles"),
    ("audit:view", "audit", "View audit trail"),
    ("settings:manage", "settings", "Manage company settings"),
];

pub async fn seed(
    pool: &PgPool,
    company_code: &str,
    company_name: &str,
    admin_email: &str,
    admin_password: &str,
) -> anyhow::Result<SeedOutcome> {
    let mut tx = pool.begin().await?;

    // ── Company ─────────────────────────────────────────────────────────
    let company_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.company (code, name, base_currency, country_code, timezone)
        VALUES ($1, $2, 'AFN', 'AF', 'Asia/Kabul')
        ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, updated_at = now()
        RETURNING id
        "#,
    )
    .bind(company_code)
    .bind(company_name)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO core.company_setting (company_id) VALUES ($1) ON CONFLICT (company_id) DO NOTHING",
    )
    .bind(company_id)
    .execute(&mut *tx)
    .await?;

    // ── Permission catalog ──────────────────────────────────────────────
    for (code, module, description) in PERMISSIONS {
        sqlx::query(
            r#"
            INSERT INTO core.permission (code, module, description)
            VALUES ($1, $2, $3)
            ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description
            "#,
        )
        .bind(code)
        .bind(module)
        .bind(description)
        .execute(&mut *tx)
        .await?;
    }

    // ── Admin role ──────────────────────────────────────────────────────
    let role_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.role (company_id, code, name, is_system)
        VALUES ($1, 'ADMIN', 'Administrator', true)
        ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
        RETURNING id
        "#,
    )
    .bind(company_id)
    .fetch_one(&mut *tx)
    .await?;

    for (code, _, _) in PERMISSIONS {
        sqlx::query(
            r#"
            INSERT INTO core.role_permission (role_id, permission_code)
            VALUES ($1, $2)
            ON CONFLICT (role_id, permission_code) DO NOTHING
            "#,
        )
        .bind(role_id)
        .bind(code)
        .execute(&mut *tx)
        .await?;
    }

    // ── Admin user ──────────────────────────────────────────────────────
    let password_hash = hash_password(admin_password)?;
    let user_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO core.app_user
            (company_id, email, password_hash, full_name, status, is_super_admin)
        VALUES ($1, $2, $3, 'Administrator', 'ACTIVE', true)
        ON CONFLICT (company_id, email) DO UPDATE
            SET password_hash = EXCLUDED.password_hash,
                is_super_admin = true,
                status = 'ACTIVE'
        RETURNING id
        "#,
    )
    .bind(company_id)
    .bind(admin_email)
    .bind(&password_hash)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO core.user_role (user_id, role_id)
        VALUES ($1, $2)
        ON CONFLICT (user_id, role_id) DO NOTHING
        "#,
    )
    .bind(user_id)
    .bind(role_id)
    .execute(&mut *tx)
    .await?;

    // ── Chart of accounts and fiscal calendar ───────────────────────────
    yl_accounting::accounts::seed_chart(&mut tx, company_id).await?;

    let current_year = chrono::Utc::now().date_naive().year();
    yl_accounting::periods::ensure_year(&mut tx, company_id, current_year).await?;
    yl_accounting::periods::ensure_year(&mut tx, company_id, current_year + 1).await?;

    // ── Starter dimensions ──────────────────────────────────────────────
    sqlx::query(
        r#"
        INSERT INTO projects.cost_center (company_id, code, name)
        VALUES ($1, 'CC-001', 'Head Office')
        ON CONFLICT (company_id, code) DO NOTHING
        "#,
    )
    .bind(company_id)
    .execute(&mut *tx)
    .await?;

    // Default cost center used when an operation has no project.
    sqlx::query(
        r#"
        INSERT INTO projects.cost_center (company_id, code, name)
        VALUES ($1, 'CC-000', 'Company-wide')
        ON CONFLICT (company_id, code) DO NOTHING
        "#,
    )
    .bind(company_id)
    .execute(&mut *tx)
    .await?;

    let cost_center_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM projects.cost_center WHERE company_id = $1 AND code = 'CC-001'",
    )
    .bind(company_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO projects.project
            (company_id, code, name, status, start_date, manager_id, contract_value_minor,
             currency, default_cost_center_id, description)
        VALUES ($1, 'PRJ-001', 'Demo Project', 'ACTIVE', CURRENT_DATE, $2, 0, 'AFN', $3,
                'Created by the development seed')
        ON CONFLICT (company_id, code) DO NOTHING
        "#,
    )
    .bind(company_id)
    .bind(user_id)
    .bind(cost_center_id)
    .execute(&mut *tx)
    .await?;

    let project_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM projects.project WHERE company_id = $1 AND code = 'PRJ-001'",
    )
    .bind(company_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(SeedOutcome {
        company_id,
        admin_email: admin_email.to_string(),
        project_id,
        cost_center_id,
    })
}
