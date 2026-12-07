//! Development bootstrap: company, admin user, permission catalog, chart of
//! accounts, fiscal calendar, and a starter project. Idempotent.

use sqlx::PgPool;
use uuid::Uuid;
use serde::Deserialize;
use std::collections::HashSet;

use chrono::Datelike;
use yl_core::session::hash_password;

#[derive(Debug)]
pub struct SeedOutcome {
    pub company_id: Uuid,
    pub admin_email: String,
    pub project_id: Uuid,
    pub cost_center_id: Uuid,
}

#[derive(Debug, Deserialize)]
struct SharedPermission {
    name: String,
    label: String,
    module: String,
}

#[derive(Debug, Deserialize)]
struct SharedPermissionCatalog {
    permissions: Vec<SharedPermission>,
    roles: Vec<String>,
    role_labels: std::collections::HashMap<String, String>,
    role_permissions: std::collections::HashMap<String, Vec<String>>,
    dependencies: std::collections::HashMap<String, Vec<String>>,
}

fn load_permission_catalog() -> anyhow::Result<SharedPermissionCatalog> {
    Ok(serde_json::from_str(include_str!("../../../../shared/permission-catalog.json"))?)
}

fn resolved_role_permissions(catalog: &SharedPermissionCatalog, role: &str) -> Vec<String> {
    let base = catalog.role_permissions.get(role).cloned().unwrap_or_default();
    if base.iter().any(|permission| permission == "*") {
        return catalog.permissions.iter().map(|permission| permission.name.clone()).collect();
    }

    let mut resolved = HashSet::new();
    let mut pending = base;
    while let Some(permission) = pending.pop() {
        if !resolved.insert(permission.clone()) {
            continue;
        }
        if let Some(dependencies) = catalog.dependencies.get(&permission) {
            pending.extend(dependencies.iter().cloned());
        }
    }
    resolved.into_iter().collect()
}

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

    // ── Shared canonical permission catalog ──────────────────────────────
    let permission_catalog = load_permission_catalog()?;
    for permission in &permission_catalog.permissions {
        sqlx::query(
            r#"
            INSERT INTO core.permission (code, module, description)
            VALUES ($1, $2, $3)
            ON CONFLICT (code) DO UPDATE
                SET module = EXCLUDED.module, description = EXCLUDED.description
            "#,
        )
        .bind(&permission.name)
        .bind(&permission.module)
        .bind(&permission.label)
        .execute(&mut *tx)
        .await?;
    }

    // Create company-scoped system roles and add their canonical grants.
    // Existing custom grants are preserved; this seed only adds missing defaults.
    let mut admin_role_id = None;
    for role_code in &permission_catalog.roles {
        let role_name = permission_catalog.role_labels
            .get(role_code)
            .cloned()
            .unwrap_or_else(|| role_code.clone());
        let role_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO core.role (company_id, code, name, is_system)
            VALUES ($1, $2, $3, true)
            ON CONFLICT (company_id, code) DO UPDATE SET name = EXCLUDED.name
            RETURNING id
            "#,
        )
        .bind(company_id)
        .bind(role_code)
        .bind(role_name)
        .fetch_one(&mut *tx)
        .await?;

        for permission_code in resolved_role_permissions(&permission_catalog, role_code) {
            sqlx::query(
                r#"
                INSERT INTO core.role_permission (role_id, permission_code)
                VALUES ($1, $2)
                ON CONFLICT (role_id, permission_code) DO NOTHING
                "#,
            )
            .bind(role_id)
            .bind(permission_code)
            .execute(&mut *tx)
            .await?;
        }

        if role_code == "ADMIN" {
            admin_role_id = Some(role_id);
        }
    }
    let role_id = admin_role_id.ok_or_else(|| anyhow::anyhow!(
        "shared permission catalog must define the ADMIN role"
    ))?;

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


#[cfg(test)]
mod permission_catalog_tests {
    use super::{load_permission_catalog, resolved_role_permissions};

    const RUST_ROUTE_PERMISSIONS: &[&str] = &[
        "accounting:view", "accounting:accounts:create", "accounting:periods:manage",
        "accounting:post", "accounting:reverse", "assets:view", "assets:create",
        "assets:depreciate", "assets:dispose", "company:view",
        "contractors:claims:create", "contractors:claims:view", "contractors:claims:approve",
        "contractors:claims:reverse", "contractors:create", "contractors:edit",
        "contractors:authorize", "contracts:create", "contractors:advances:create",
        "expenses:view", "expenses:create", "expenses:reverse",
        "inventory:view", "inventory:create", "inventory:edit", "inventory:issue",
        "inventory:adjust", "payments:view", "payments:create", "payments:reverse",
        "employees:view", "employees:create", "employees:payroll:view",
        "employees:payroll:manage", "employees:payroll:approve", "employees:payroll:post",
        "employees:payroll:reverse", "employees:payroll:payment:create",
        "procurement:view", "procurement:purchaseOrders:create", "procurement:approve",
        "procurement:goodsReceipts:create", "procurement:goodsReceipts:reverse",
        "procurement:invoices:create", "procurement:invoices:post",
        "procurement:invoices:reverse", "suppliers:view", "suppliers:create",
        "suppliers:edit", "projects:view", "projects:create", "projects:edit", "projects:members:manage",
        "projects:costCenters:create", "projects:budgets:create", "projects:approve",
        "reports:view", "wallets:view", "wallets:create", "wallets:edit",
        "wallets:fund", "wallets:reimburse", "wallets:reverse", "wallets:adjust",
        "wallets:transfer",
    ];

    #[test]
    fn every_rust_route_permission_exists_in_the_shared_catalogue() {
        let catalog = load_permission_catalog().expect("shared permission catalogue parses");
        let names: std::collections::HashSet<_> =
            catalog.permissions.iter().map(|permission| permission.name.as_str()).collect();

        for permission in RUST_ROUTE_PERMISSIONS {
            assert!(names.contains(permission), "missing canonical permission: {permission}");
        }
    }

    #[test]
    fn default_roles_keep_read_write_and_approval_privileges_separate() {
        let catalog = load_permission_catalog().expect("shared permission catalogue parses");
        let user = resolved_role_permissions(&catalog, "USER");
        let manager = resolved_role_permissions(&catalog, "MANAGER");
        let watcher = resolved_role_permissions(&catalog, "WATCHER");

        assert!(user.contains(&"expenses:create".to_string()));
        assert!(!user.contains(&"expenses:reverse".to_string()));
        assert!(user.contains(&"contractors:claims:view".to_string()));
        assert!(!user.contains(&"contractors:claims:create".to_string()));
        assert!(!user.contains(&"contractors:claims:approve".to_string()));
        assert!(!user.contains(&"contractors:claims:reverse".to_string()));
        assert!(!user.contains(&"wallets:reverse".to_string()));

        assert!(manager.contains(&"expenses:reverse".to_string()));
        assert!(manager.contains(&"contractors:claims:approve".to_string()));
        assert!(manager.contains(&"contractors:claims:reverse".to_string()));
        assert!(manager.contains(&"wallets:reverse".to_string()));

        assert!(watcher.contains(&"expenses:view".to_string()));
        assert!(!watcher.contains(&"expenses:create".to_string()));
        assert!(!watcher.contains(&"expenses:reverse".to_string()));
    }
}
