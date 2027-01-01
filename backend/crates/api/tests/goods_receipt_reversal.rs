//! PostgreSQL route-level regression coverage for goods-receipt reversal.
//! Exercises source-stock reconciliation, duplicate-line aggregation, and atomic rejection.

use axum::{extract::{Path, State}, http::StatusCode, Json};
use chrono::NaiveDate;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;
use yl_api::{
    app::AppState,
    auth_ext::CurrentUser,
    routes::{inventory, inventory::{AdjustStock, CreateOpeningStock, IssueStock, UpdateItem}, journals, journals::ReverseJournal, procurement},
};
use yl_core::{
    config::Config,
    errors::AppError,
    session::{AuthUser, PermissionSet, ProjectScope},
};

async fn test_pool() -> Option<PgPool> {
    let Some(url) = std::env::var("YL_TEST_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
    else {
        if std::env::var("YL_TEST_DATABASE_REQUIRED")
            .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
        {
            panic!("YL_TEST_DATABASE_REQUIRED is set but YL_TEST_DATABASE_URL is missing");
        }
        eprintln!("SKIP: no PostgreSQL test database configured");
        return None;
    };
    Some(
        PgPoolOptions::new()
            .max_connections(4)
            .connect(&url)
            .await
            .expect("connect isolated PostgreSQL test database"),
    )
}

#[tokio::test]
async fn reversal_rejects_duplicate_receipt_lines_when_aggregate_stock_was_consumed() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("GRN-REV-{suffix}"))
    .bind(format!("Goods receipt reversal test {suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert company");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'GRN Reversal Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("grn-reversal-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .expect("insert actor");
    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', 'GRN Reversal Supplier') RETURNING id",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("insert supplier business partner");
    let supplier_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.supplier (company_id, code, name, business_partner_id) VALUES ($1, $2, 'GRN Reversal Supplier', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("SUP-{suffix}"))
    .bind(partner_id)
    .fetch_one(&pool)
    .await
    .expect("insert supplier");
    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'GRN Reversal Warehouse') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("WH-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert warehouse");
    let item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name) VALUES ($1, $2, 'Duplicate receipt line item') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("ITEM-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert item");

    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("FY-GRN-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert fiscal year");
    let period_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 1, DATE '2026-01-01', DATE '2026-01-31') RETURNING id",
    )
    .bind(company_id)
    .bind(fiscal_year_id)
    .fetch_one(&pool)
    .await
    .expect("insert accounting period");
    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'GRN Reversal Cost Center') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("CC-GRN-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert cost center");
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'GRN Reversal Project', 'AFN', $3) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("PRJ-GRN-{suffix}"))
    .bind(cost_center_id)
    .fetch_one(&pool)
    .await
    .expect("insert project");
    let inventory_account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id, code, name, root_type, account_type, normal_balance) VALUES ($1, $2, 'GRN Inventory', 'ASSET', 'STOCK', 'DEBIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("INV-GRN-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert inventory account");
    let clearing_account_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.account (company_id, code, name, root_type, account_type, normal_balance) VALUES ($1, $2, 'GRN Clearing', 'LIABILITY', 'PAYABLE', 'CREDIT') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("GRIR-GRN-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert GRIR account");

    let grn_id = Uuid::now_v7();
    let journal_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.journal_entry (company_id, journal_no, journal_type, posting_date, period_id, status, source_type, source_id, description, currency, total_debit_minor, total_credit_minor, posted_at, posted_by) VALUES ($1, $2, 'STOCK', DATE '2026-01-15', $3, 'DRAFT', 'GOODS_RECEIPT', $4, 'Fixture receipt journal', 'AFN', 1200, 1200, now(), $5) RETURNING id",
    )
    .bind(company_id)
    .bind(format!("JE-GRN-{suffix}"))
    .bind(period_id)
    .bind(grn_id)
    .bind(user_id)
    .fetch_one(&pool)
    .await
    .expect("insert posted fixture journal");
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id, journal_id, line_no, account_id, debit_minor, credit_minor, project_id, cost_center_id, description, currency) VALUES ($1, $2, 1, $3, 1200, 0, $5, $6, 'GRN inventory debit', 'AFN'), ($1, $2, 2, $4, 0, 1200, $5, $6, 'GRN clearing credit', 'AFN')",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(inventory_account_id)
    .bind(clearing_account_id)
    .bind(project_id)
    .bind(cost_center_id)
    .execute(&pool)
    .await
    .expect("insert balanced fixture journal lines");
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("post balanced fixture journal");

    sqlx::query(
        "INSERT INTO procurement.goods_receipt (id, company_id, grn_no, supplier_id, warehouse_id, receipt_date, status, total_value_minor, journal_id, created_by) VALUES ($1, $2, $3, $4, $5, DATE '2026-01-15', 'POSTED', 1200, $6, $7)",
    )
    .bind(grn_id)
    .bind(company_id)
    .bind(format!("GRN-{suffix}"))
    .bind(supplier_id)
    .bind(warehouse_id)
    .bind(journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("insert posted goods receipt");

    // Two lines for the same item total 12 units. Only 9 remain in stock:
    // a per-line check would incorrectly accept each 6-unit line.
    for _ in 0..2 {
        sqlx::query(
            "INSERT INTO procurement.goods_receipt_line (company_id, grn_id, item_id, quantity, unit_cost, value_minor) VALUES ($1, $2, $3, 6, 1, 600)",
        )
        .bind(company_id)
        .bind(grn_id)
        .bind(item_id)
        .execute(&pool)
        .await
        .expect("insert duplicate receipt line");
    }
    sqlx::query(
        "INSERT INTO inventory.stock_move (company_id, move_no, move_date, item_id, warehouse_id, movement_type, quantity, unit_cost, value_minor, project_id, cost_center_id, journal_id, source_type, source_id, description, created_by) VALUES ($1, $2, DATE '2026-01-15', $3, $4, 'RECEIPT', 6, 1, 600, $5, $6, $7, 'GOODS_RECEIPT', $8, 'Fixture receipt line 1', $9), ($1, $10, DATE '2026-01-15', $3, $4, 'RECEIPT', 6, 1, 600, $5, $6, $7, 'GOODS_RECEIPT', $8, 'Fixture receipt line 2', $9), ($1, $11, DATE '2026-01-16', $3, $4, 'ISSUE', -3, 1, -300, $5, $6, NULL, 'STOCK_ISSUE', $8, 'Fixture partial issue', $9)",
    )
    .bind(company_id)
    .bind(format!("SM-GRN-R1-{suffix}"))
    .bind(item_id)
    .bind(warehouse_id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(journal_id)
    .bind(grn_id)
    .bind(user_id)
    .bind(format!("SM-GRN-R2-{suffix}"))
    .bind(format!("SM-GRN-I-{suffix}"))
    .execute(&pool)
    .await
    .expect("insert receipt and issue movements");

    let state = AppState { pool: pool.clone(), config: Config::default() };
    let actor = AuthUser {
        user_id,
        company_id,
        email: format!("grn-reversal-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(
            ["procurement:goodsReceipts:reverse"]
                .into_iter()
                .map(str::to_string)
                .collect(),
        ),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };
    let result = procurement::reverse_goods_receipt(
        State(state),
        CurrentUser(actor),
        Path(grn_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: Some("integration test: stock was partially consumed".to_string()),
        }),
    )
    .await;
    assert!(
        matches!(result, Err(AppError::Conflict(_))),
        "reversal must reject when aggregate receipt quantity exceeds on-hand stock: {result:?}"
    );

    let (status, version): (String, i32) = sqlx::query_as(
        "SELECT status, version FROM procurement.goods_receipt WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(grn_id)
    .fetch_one(&pool)
    .await
    .expect("read receipt after rejected reversal");
    assert_eq!(status, "POSTED");
    assert_eq!(version, 1);

    let (quantity, value): (rust_decimal::Decimal, i64) = sqlx::query_as(
        "SELECT SUM(quantity), SUM(value_minor)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3",
    )
    .bind(company_id)
    .bind(item_id)
    .bind(warehouse_id)
    .fetch_one(&pool)
    .await
    .expect("read stock after rejected reversal");
    assert_eq!(quantity, rust_decimal::Decimal::new(9, 0));
    assert_eq!(value, 900);

    let reversal_moves: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM inventory.stock_move WHERE company_id = $1 AND source_type = 'GOODS_RECEIPT_REVERSAL' AND source_id = $2",
    )
    .bind(company_id)
    .bind(grn_id)
    .fetch_one(&pool)
    .await
    .expect("count reversal movements");
    assert_eq!(reversal_moves, 0);

    // Restore enough quantity at a lower cost so the quantity guard passes,
    // while the original receipt's full historical value is no longer present.
    let low_value_replenishment_id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO inventory.stock_move (company_id, move_no, move_date, item_id, warehouse_id, movement_type, quantity, unit_cost, value_minor, project_id, cost_center_id, journal_id, source_type, source_id, description, created_by) VALUES ($1, $2, DATE '2026-01-21', $3, $4, 'ADJUSTMENT_IN', 3, 50, 150, $5, $6, NULL, 'STOCK_ADJUSTMENT', $7, 'Low-value replacement stock', $8)",
    )
    .bind(company_id)
    .bind(format!("SM-GRN-LOW-{suffix}"))
    .bind(item_id)
    .bind(warehouse_id)
    .bind(project_id)
    .bind(cost_center_id)
    .bind(low_value_replenishment_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("insert lower-value replacement stock");

    let (available_quantity, available_value): (rust_decimal::Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(value_minor), 0)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3",
    )
    .bind(company_id)
    .bind(item_id)
    .bind(warehouse_id)
    .fetch_one(&pool)
    .await
    .expect("read quantity-sufficient, value-insufficient stock");
    assert_eq!(available_quantity, rust_decimal::Decimal::new(12, 0));
    assert_eq!(available_value, 1_050);

    let insufficient_value_reversal = procurement::reverse_goods_receipt(
        State(AppState { pool: pool.clone(), config: Config::default() }),
        CurrentUser(AuthUser {
            user_id,
            company_id,
            email: format!("grn-reversal-{suffix}@test.invalid"),
            session_id: Uuid::now_v7(),
            is_super_admin: false,
            permissions: PermissionSet(["procurement:goodsReceipts:reverse".to_string()].into_iter().collect()),
            project_scope: ProjectScope { all: true, ids: Vec::new() },
        }),
        Path(grn_id),
        Json(ReverseJournal {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 22).unwrap()),
            reason: Some("reject reversal with insufficient historical stock value".to_string()),
        }),
    )
    .await;
    assert!(
        matches!(insufficient_value_reversal, Err(AppError::Conflict(_))),
        "goods receipt reversal must reject sufficient quantity with insufficient stock value: {insufficient_value_reversal:?}"
    );

    let (quantity_after_value_rejection, value_after_value_rejection): (rust_decimal::Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(value_minor), 0)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3",
    )
    .bind(company_id)
    .bind(item_id)
    .bind(warehouse_id)
    .fetch_one(&pool)
    .await
    .expect("verify value rejection leaves stock unchanged");
    assert_eq!(quantity_after_value_rejection, rust_decimal::Decimal::new(12, 0));
    assert_eq!(value_after_value_rejection, 1_050);

    let journal_status: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(journal_id)
    .fetch_one(&pool)
    .await
    .expect("read original journal");
    assert_eq!(journal_status, "POSTED");

    pool.close().await;
}


#[tokio::test]
async fn successful_reversal_posts_linked_journal_and_cannot_be_repeated() {
    let Some(pool) = test_pool().await else { return };
    let suffix = Uuid::now_v7().simple().to_string();
    let company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, $2) RETURNING id",
    )
    .bind(format!("GRN-SUCCESS-{suffix}"))
    .bind(format!("Successful reversal test {suffix}"))
    .fetch_one(&pool).await.expect("insert company");
    let user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'GRN Success Test') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("grn-success-{suffix}@test.invalid"))
    .fetch_one(&pool).await.expect("insert actor");
    let partner_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.business_partner (company_id, party_type, display_name) VALUES ($1, 'UNCLASSIFIED', 'Successful Reversal Supplier') RETURNING id",
    )
    .bind(company_id).fetch_one(&pool).await.expect("insert partner");
    let supplier_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.supplier (company_id, code, name, business_partner_id) VALUES ($1, $2, 'Successful Reversal Supplier', $3) RETURNING id",
    )
    .bind(company_id).bind(format!("SUP-SUCCESS-{suffix}")).bind(partner_id)
    .fetch_one(&pool).await.expect("insert supplier");
    let po_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.purchase_order (company_id, po_no, supplier_id, order_date, status, subtotal_minor, total_minor, created_by) VALUES ($1, $2, $3, DATE '2026-01-10', 'APPROVED', 500, 500, $4) RETURNING id",
    )
    .bind(company_id).bind(format!("PO-SUCCESS-{suffix}")).bind(supplier_id).bind(user_id)
    .fetch_one(&pool).await.expect("insert purchase order");
    let warehouse_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.warehouse (company_id, code, name) VALUES ($1, $2, 'Successful Reversal Warehouse') RETURNING id",
    )
    .bind(company_id).bind(format!("WH-SUCCESS-{suffix}"))
    .fetch_one(&pool).await.expect("insert warehouse");
    let item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, inventory_role) VALUES ($1, $2, 'Reversible item', 'MATERIALS') RETURNING id",
    )
    .bind(company_id).bind(format!("ITEM-SUCCESS-{suffix}"))
    .fetch_one(&pool).await.expect("insert item");
    let po_line_id: Uuid = sqlx::query_scalar(
        "INSERT INTO procurement.purchase_order_line (company_id, po_id, line_no, item_id, description, quantity, unit_price, line_total_minor, received_quantity) VALUES ($1, $2, 1, $3, 'Reversible item', 5, 1, 500, 5) RETURNING id",
    )
    .bind(company_id).bind(po_id).bind(item_id)
    .fetch_one(&pool).await.expect("insert received purchase-order line");
    let cost_center_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.cost_center (company_id, code, name) VALUES ($1, $2, 'Reversal Test Cost Center') RETURNING id",
    )
    .bind(company_id).bind(format!("CC-SUCCESS-{suffix}"))
    .fetch_one(&pool).await.expect("insert cost center");
    let project_id: Uuid = sqlx::query_scalar(
        "INSERT INTO projects.project (company_id, code, name, currency, default_cost_center_id) VALUES ($1, $2, 'Reversal Test Project', 'AFN', $3) RETURNING id",
    )
    .bind(company_id).bind(format!("PRJ-SUCCESS-{suffix}")).bind(cost_center_id)
    .fetch_one(&pool).await.expect("insert project");
    let fiscal_year_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.fiscal_year (company_id, code, start_date, end_date) VALUES ($1, $2, DATE '2026-01-01', DATE '2026-12-31') RETURNING id",
    )
    .bind(company_id).bind(format!("FY-SUCCESS-{suffix}"))
    .fetch_one(&pool).await.expect("insert fiscal year");
    let period_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.accounting_period (company_id, fiscal_year_id, period_no, start_date, end_date) VALUES ($1, $2, 1, DATE '2026-01-01', DATE '2026-01-31') RETURNING id",
    )
    .bind(company_id).bind(fiscal_year_id)
    .fetch_one(&pool).await.expect("insert accounting period");
    let mut chart_tx = pool.begin().await.expect("begin chart seed transaction");
    yl_accounting::accounts::seed_chart(&mut chart_tx, company_id)
        .await
        .expect("seed chart of accounts and role defaults");
    chart_tx.commit().await.expect("commit chart seed");
    // Use the actual chart accounts wired to InventoryMaterials and GR/IR.
    // This makes the fixture visible to the production reconciliation query.
    let mut account_conn = pool.acquire().await.expect("acquire account resolver connection");
    let inventory_account_id = yl_accounting::accounts::resolve_role(
        &mut account_conn,
        company_id,
        yl_core::account_role::AccountRole::InventoryMaterials,
    )
    .await
    .expect("resolve inventory materials control account")
    .id;
    let grir_account_id = yl_accounting::accounts::resolve_role(
        &mut account_conn,
        company_id,
        yl_core::account_role::AccountRole::GrIrClearing,
    )
    .await
    .expect("resolve goods-received-not-invoiced account")
    .id;
    drop(account_conn);

    let grn_id = Uuid::now_v7();
    let journal_id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounting.journal_entry (company_id, journal_no, journal_type, posting_date, period_id, status, source_type, source_id, description, currency, total_debit_minor, total_credit_minor, posted_at, posted_by) VALUES ($1, $2, 'STOCK', DATE '2026-01-15', $3, 'DRAFT', 'GOODS_RECEIPT', $4, 'Posted receipt journal', 'AFN', 500, 500, now(), $5) RETURNING id",
    )
    .bind(company_id).bind(format!("JE-SUCCESS-{suffix}")).bind(period_id).bind(grn_id).bind(user_id)
    .fetch_one(&pool).await.expect("insert posted receipt journal");
    sqlx::query(
        "INSERT INTO accounting.journal_line (company_id, journal_id, line_no, account_id, debit_minor, credit_minor, project_id, cost_center_id, description, currency) VALUES ($1, $2, 1, $3, 500, 0, $5, $6, 'Inventory receipt', 'AFN'), ($1, $2, 2, $4, 0, 500, $5, $6, 'GRIR receipt', 'AFN')",
    )
    .bind(company_id).bind(journal_id).bind(inventory_account_id).bind(grir_account_id).bind(project_id).bind(cost_center_id)
    .execute(&pool).await.expect("insert balanced receipt journal lines");
    sqlx::query(
        "UPDATE accounting.journal_entry SET status='POSTED', posted_at=now(), posted_by=$3 WHERE company_id=$1 AND id=$2 AND status='DRAFT'",
    )
    .bind(company_id)
    .bind(journal_id)
    .bind(user_id)
    .execute(&pool)
    .await
    .expect("post balanced receipt journal");

    sqlx::query(
        "INSERT INTO procurement.goods_receipt (id, company_id, grn_no, supplier_id, po_id, warehouse_id, receipt_date, status, total_value_minor, journal_id, created_by) VALUES ($1, $2, $3, $4, $8, $5, DATE '2026-01-15', 'POSTED', 500, $6, $7)",
    )
    .bind(grn_id).bind(company_id).bind(format!("GRN-SUCCESS-{suffix}")).bind(supplier_id).bind(warehouse_id).bind(journal_id).bind(user_id).bind(po_id)
    .execute(&pool).await.expect("insert posted receipt");
    // Two partial matched invoices collectively reserve the full receipt.
    let mut invoice_ids = Vec::new();
    for part in 1..=2 {
        let invoice_id: Uuid = sqlx::query_scalar(
            "INSERT INTO procurement.supplier_invoice (company_id, invoice_no, supplier_invoice_no, supplier_id, po_id, invoice_date, status, subtotal_minor, total_minor, created_by) VALUES ($1, $2, $3, $4, $5, DATE '2026-01-16', 'MATCHED', 250, 250, $6) RETURNING id",
        )
        .bind(company_id)
        .bind(format!("SINV-{suffix}-{part}"))
        .bind(format!("SUP-INV-{suffix}-{part}"))
        .bind(supplier_id)
        .bind(po_id)
        .bind(user_id)
        .fetch_one(&pool)
        .await
        .expect("insert partial matched supplier invoice");
        invoice_ids.push(invoice_id);
    }
    sqlx::query(
        "INSERT INTO procurement.goods_receipt_line (company_id, grn_id, po_line_id, item_id, quantity, unit_cost, value_minor, project_id, cost_center_id) VALUES ($1, $2, $3, $4, 5, 1, 500, $5, $6)",
    )
    .bind(company_id).bind(grn_id).bind(po_line_id).bind(item_id).bind(project_id).bind(cost_center_id)
    .execute(&pool).await.expect("insert receipt line");
    sqlx::query(
        "INSERT INTO inventory.stock_move (company_id, move_no, move_date, item_id, warehouse_id, movement_type, quantity, unit_cost, value_minor, project_id, cost_center_id, journal_id, source_type, source_id, description, created_by) VALUES ($1, $2, DATE '2026-01-15', $3, $4, 'RECEIPT', 5, 1, 500, $5, $6, $7, 'GOODS_RECEIPT', $8, 'Fixture receipt', $9)",
    )
    .bind(company_id).bind(format!("SM-SUCCESS-{suffix}")).bind(item_id).bind(warehouse_id)
    .bind(project_id).bind(cost_center_id).bind(journal_id).bind(grn_id).bind(user_id)
    .execute(&pool).await.expect("insert receipt stock movement");

    // Before reversal, the signed stock subledger value must equal the net
    // posted GL balance of the item's inventory control account.
    let opening_subledger_value: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(value_minor), 0)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2",
    ).bind(company_id).bind(item_id).fetch_one(&pool).await.expect("read pre-reversal stock valuation");
    let opening_gl_inventory_value: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0)::bigint FROM accounting.journal_line jl JOIN accounting.journal_entry je ON je.id = jl.journal_id WHERE je.company_id = $1 AND jl.account_id = $2 AND je.status IN ('POSTED','REVERSED')",
    ).bind(company_id).bind(inventory_account_id).fetch_one(&pool).await.expect("read pre-reversal inventory control balance");
    assert_eq!(opening_subledger_value, 500);
    assert_eq!(opening_gl_inventory_value, 500);
    assert_eq!(opening_subledger_value, opening_gl_inventory_value, "receipt subledger must reconcile to inventory GL before reversal");

    // Exercise the actual role-based reconciliation report, not only a
    // hand-written balance query. The receipt must appear under MATERIALS.
    let mut reconciliation_conn = pool.acquire().await.expect("acquire reconciliation connection");
    let receipt_reconciliation = yl_accounting::reconciliation::reconcile_inventory(
        &mut *reconciliation_conn,
        company_id,
    )
    .await
    .expect("reconcile posted goods receipt");
    let receipt_materials = receipt_reconciliation
        .iter()
        .find(|line| line.subledger == "inventory_materials")
        .expect("materials reconciliation line");
    assert_eq!(receipt_materials.subledger_balance_minor, 500);
    assert_eq!(receipt_materials.gl_balance_minor, 500);
    assert_eq!(receipt_materials.difference_minor, 0);
    assert!(receipt_materials.reconciled);
    drop(reconciliation_conn);

    let state = AppState { pool: pool.clone(), config: Config::default() };
    let actor = AuthUser {
        user_id,
        company_id,
        email: format!("grn-success-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(
            ["procurement:goodsReceipts:reverse", "accounting:reverse", "inventory:edit", "inventory:adjust", "inventory:issue"]
                .into_iter().map(str::to_string).collect(),
        ),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };
    let payload = || Json(ReverseJournal {
        reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
        reason: Some("integration test successful reversal".to_string()),
    });

    // A separate item with no stock history can receive a journal-backed
    // opening balance. A second opening for the same item/warehouse is rejected.
    let opening_item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, inventory_role) VALUES ($1, $2, 'Opening balance test item', 'MATERIALS') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("ITEM-OPENING-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert opening balance item");
    let opening_payload = || Json(CreateOpeningStock {
        opening_date: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
        item_id: opening_item_id,
        warehouse_id,
        quantity: rust_decimal::Decimal::new(10, 0),
        unit_cost: rust_decimal::Decimal::new(250, 0),
        project_id: Some(project_id),
        cost_center_id: Some(cost_center_id),
        description: Some("Opening stock route regression".to_string()),
    });
    let opening = inventory::create_opening_stock(
        State(state.clone()),
        CurrentUser(actor.clone()),
        opening_payload(),
    )
    .await
    .expect("create opening stock");
    assert_eq!(opening.0, StatusCode::CREATED);
    assert_eq!(opening.1.movement_type, "OPENING");
    assert_eq!(opening.1.quantity, rust_decimal::Decimal::new(10, 0));
    assert_eq!(opening.1.value_minor, 2_500);

    let duplicate_opening = inventory::create_opening_stock(
        State(state.clone()),
        CurrentUser(actor.clone()),
        opening_payload(),
    )
    .await;
    assert!(
        matches!(duplicate_opening, Err(AppError::Conflict(_))),
        "duplicate opening stock must conflict: {duplicate_opening:?}"
    );
    let (opening_gl_value, opening_equity_value): (i64, i64) = sqlx::query_as(
        r#"SELECT
             COALESCE(SUM(jl.debit_minor - jl.credit_minor) FILTER (WHERE a.code = '1200'), 0)::bigint,
             COALESCE(SUM(jl.debit_minor - jl.credit_minor) FILTER (WHERE a.code = '3003'), 0)::bigint
           FROM accounting.journal_line jl
           JOIN accounting.journal_entry je ON je.id = jl.journal_id
           JOIN accounting.account a ON a.company_id = je.company_id AND a.id = jl.account_id
           WHERE je.company_id = $1 AND je.source_type = 'STOCK_OPENING'
             AND je.source_id = $2 AND je.status = 'POSTED'"#,
    )
    .bind(company_id)
    .bind(opening.1.source_id)
    .fetch_one(&pool)
    .await
    .expect("read opening stock journal balances");
    assert_eq!(opening_gl_value, 2_500);
    assert_eq!(opening_equity_value, -2_500);

    // A different tenant must not be able to reverse this company's movement,
    // even when it has the same operation permissions and company-wide project scope.
    let foreign_company_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.company (code, name) VALUES ($1, 'Foreign reversal isolation company') RETURNING id",
    )
    .bind(format!("FOREIGN-REV-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert foreign company");
    let foreign_user_id: Uuid = sqlx::query_scalar(
        "INSERT INTO core.app_user (company_id, email, password_hash, full_name) VALUES ($1, $2, 'test-hash', 'Foreign Reversal Actor') RETURNING id",
    )
    .bind(foreign_company_id)
    .bind(format!("foreign-reversal-{suffix}@test.invalid"))
    .fetch_one(&pool)
    .await
    .expect("insert foreign actor");
    let foreign_actor = AuthUser {
        user_id: foreign_user_id,
        company_id: foreign_company_id,
        email: format!("foreign-reversal-{suffix}@test.invalid"),
        session_id: Uuid::now_v7(),
        is_super_admin: false,
        permissions: PermissionSet(
            ["inventory:adjust", "accounting:reverse"]
                .into_iter()
                .map(str::to_string)
                .collect(),
        ),
        project_scope: ProjectScope { all: true, ids: Vec::new() },
    };
    let foreign_reversal = inventory::reverse_stock_movement(
        State(state.clone()),
        CurrentUser(foreign_actor),
        Path(opening.1.id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: "Cross-company reversal attempt".to_string(),
        }),
    )
    .await;
    assert!(
        matches!(foreign_reversal, Err(AppError::NotFound(_))),
        "foreign tenant must not discover or reverse another company's stock movement: {foreign_reversal:?}"
    );
    let still_posted_after_foreign_attempt: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(opening.1.journal_id)
    .fetch_one(&pool)
    .await
    .expect("read original journal after foreign reversal attempt");
    assert_eq!(still_posted_after_foreign_attempt, "POSTED");
    let foreign_reversal_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM inventory.stock_move WHERE company_id = $1 AND source_type = 'STOCK_MOVE_REVERSAL' AND source_id = $2",
    )
    .bind(company_id)
    .bind(opening.1.id)
    .fetch_one(&pool)
    .await
    .expect("count movements after foreign reversal attempt");
    assert_eq!(foreign_reversal_count, 0);

    // The source type alone is insufficient: the original movement kind
    // and signed quantities/value must also match an opening balance.
    sqlx::query(
        "UPDATE inventory.stock_move SET movement_type = 'ADJUSTMENT_IN' WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(opening.1.id)
    .execute(&pool)
    .await
    .expect("tamper opening movement type");
    let malformed_opening_reversal = inventory::reverse_stock_movement(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Path(opening.1.id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: "Reject malformed opening source".to_string(),
        }),
    )
    .await;
    assert!(
        matches!(malformed_opening_reversal, Err(AppError::Conflict(_))),
        "opening reversal must reject an adjustment movement type: {malformed_opening_reversal:?}"
    );
    let unchanged_opening_journal: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(opening.1.journal_id)
    .fetch_one(&pool)
    .await
    .expect("read opening journal after malformed source attempt");
    assert_eq!(unchanged_opening_journal, "POSTED");
    sqlx::query(
        "UPDATE inventory.stock_move SET movement_type = 'OPENING' WHERE company_id = $1 AND id = $2",
    )
    .bind(company_id)
    .bind(opening.1.id)
    .execute(&pool)
    .await
    .expect("restore opening movement type");

    let opening_reversal = inventory::reverse_stock_movement(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Path(opening.1.id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: "Correct opening stock quantity".to_string(),
        }),
    )
    .await
    .expect("reverse opening stock through source-aware workflow");
    assert_eq!(opening_reversal.1.movement_type, "ADJUSTMENT_OUT");
    assert_eq!(opening_reversal.1.quantity, rust_decimal::Decimal::new(-10, 0));
    assert_eq!(opening_reversal.1.value_minor, -2_500);
    let (opening_qty, opening_value): (rust_decimal::Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(value_minor), 0)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3",
    )
    .bind(company_id)
    .bind(opening_item_id)
    .bind(warehouse_id)
    .fetch_one(&pool)
    .await
    .expect("read opening stock after reversal");
    assert_eq!(opening_qty, rust_decimal::Decimal::ZERO);
    assert_eq!(opening_value, 0);

    let (opening_journal_status, reversal_journal_status): (String, Option<String>) =
        sqlx::query_as(
            r#"SELECT original.status,
                      (SELECT reversal.status
                       FROM accounting.journal_entry reversal
                       WHERE reversal.company_id = original.company_id
                         AND reversal.reversal_of_id = original.id)
               FROM accounting.journal_entry original
               WHERE original.company_id = $1 AND original.id = $2"#,
        )
        .bind(company_id)
        .bind(opening.1.journal_id)
        .fetch_one(&pool)
        .await
        .expect("read opening and reversal journal statuses");
    assert_eq!(opening_journal_status, "REVERSED");
    assert_eq!(reversal_journal_status.as_deref(), Some("POSTED"));

    let (net_inventory_gl, net_opening_equity_gl): (i64, i64) = sqlx::query_as(
        r#"SELECT
             COALESCE(SUM(jl.debit_minor - jl.credit_minor) FILTER (WHERE a.code = '1200'), 0)::bigint,
             COALESCE(SUM(jl.debit_minor - jl.credit_minor) FILTER (WHERE a.code = '3003'), 0)::bigint
           FROM accounting.journal_line jl
           JOIN accounting.journal_entry je
             ON je.company_id = jl.company_id AND je.id = jl.journal_id
           JOIN accounting.account a
             ON a.company_id = je.company_id AND a.id = jl.account_id
           WHERE je.company_id = $1
             AND (je.id = $2 OR je.reversal_of_id = $2)"#,
    )
    .bind(company_id)
    .bind(opening.1.journal_id)
    .fetch_one(&pool)
    .await
    .expect("read net opening and reversal GL balances");
    assert_eq!(net_inventory_gl, 0);
    assert_eq!(net_opening_equity_gl, 0);

    let duplicate_reversal = inventory::reverse_stock_movement(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Path(opening.1.id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: "Duplicate reversal attempt".to_string(),
        }),
    )
    .await;
    assert!(
        matches!(duplicate_reversal, Err(AppError::Conflict(_))),
        "a stock movement may only be reversed once: {duplicate_reversal:?}"
    );
    // Exercise source-aware reversal for an adjustment gain, stock issue,
    // and adjustment loss. Reverse in dependency order so the positive gain
    // can be removed only after its later outbound movements are restored.
    let adjustment_gain = inventory::adjust_stock(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Json(AdjustStock {
            adjustment_date: Some(NaiveDate::from_ymd_opt(2026, 1, 2).unwrap()),
            item_id: opening_item_id,
            warehouse_id,
            direction: "GAIN".to_string(),
            quantity: rust_decimal::Decimal::new(10, 0),
            unit_cost: Some(rust_decimal::Decimal::new(250, 0)),
            project_id: Some(project_id),
            cost_center_id: Some(cost_center_id),
            reason: "Seed stock for reversal lifecycle".to_string(),
        }),
    )
    .await
    .expect("post stock adjustment gain");
    assert_eq!(adjustment_gain.1.movement_type, "ADJUSTMENT_IN");
    assert_eq!(adjustment_gain.1.value_minor, 2_500);

    let issue = inventory::issue_stock(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Json(IssueStock {
            issue_date: Some(NaiveDate::from_ymd_opt(2026, 1, 3).unwrap()),
            item_id: opening_item_id,
            warehouse_id,
            quantity: rust_decimal::Decimal::new(4, 0),
            project_id: Some(project_id),
            cost_center_id: Some(cost_center_id),
            expense_account_code: None,
            description: Some("Stock issue reversal regression".to_string()),
            idempotency_key: Some(format!("issue-reversal-{suffix}")),
        }),
    )
    .await
    .expect("post stock issue");
    assert_eq!(issue.1.movement_type, "ISSUE");
    assert_eq!(issue.1.value_minor, -1_000);

    let adjustment_loss = inventory::adjust_stock(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Json(AdjustStock {
            adjustment_date: Some(NaiveDate::from_ymd_opt(2026, 1, 4).unwrap()),
            item_id: opening_item_id,
            warehouse_id,
            direction: "LOSS".to_string(),
            quantity: rust_decimal::Decimal::new(2, 0),
            unit_cost: None,
            project_id: Some(project_id),
            cost_center_id: Some(cost_center_id),
            reason: "Stock loss reversal regression".to_string(),
        }),
    )
    .await
    .expect("post stock adjustment loss");
    assert_eq!(adjustment_loss.1.movement_type, "ADJUSTMENT_OUT");
    assert_eq!(adjustment_loss.1.value_minor, -500);

    for movement in [&adjustment_loss.1, &issue.1, &adjustment_gain.1] {
        let reversed = inventory::reverse_stock_movement(
            State(state.clone()),
            CurrentUser(actor.clone()),
            Path(movement.id),
            Json(inventory::ReverseStockMovement {
                reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
                reason: format!("Reverse {}", movement.move_no),
            }),
        )
        .await
        .unwrap_or_else(|error| panic!("reverse {}: {error:?}", movement.move_no));
        assert_eq!(reversed.1.quantity, -movement.quantity);
        assert_eq!(reversed.1.value_minor, -movement.value_minor);
        assert_eq!(reversed.1.source_type, "STOCK_MOVE_REVERSAL");
        let duplicate = inventory::reverse_stock_movement(
            State(state.clone()),
            CurrentUser(actor.clone()),
            Path(movement.id),
            Json(inventory::ReverseStockMovement {
                reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
                reason: "Duplicate reversal".to_string(),
            }),
        )
        .await;
        assert!(
            matches!(duplicate, Err(AppError::Conflict(_))),
            "duplicate stock reversal must conflict: {duplicate:?}"
        );
    }
    let (restored_qty, restored_value): (rust_decimal::Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(value_minor), 0)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3",
    )
    .bind(company_id)
    .bind(opening_item_id)
    .bind(warehouse_id)
    .fetch_one(&pool)
    .await
    .expect("read stock after issue and adjustment reversals");
    assert_eq!(restored_qty, rust_decimal::Decimal::ZERO);
    assert_eq!(restored_value, 0);
    let unbalanced_accounts: i64 = sqlx::query_scalar(
        r#"SELECT COUNT(*)::bigint
           FROM (
             SELECT jl.account_id
             FROM accounting.journal_line jl
             JOIN accounting.journal_entry je
               ON je.company_id = jl.company_id AND je.id = jl.journal_id
             WHERE je.company_id = $1
               AND (je.id IN ($2, $3, $4)
                    OR je.reversal_of_id IN ($2, $3, $4))
             GROUP BY jl.account_id
             HAVING SUM(jl.debit_minor - jl.credit_minor) <> 0
           ) unbalanced"#,
    )
    .bind(company_id)
    .bind(adjustment_gain.1.journal_id)
    .bind(issue.1.journal_id)
    .bind(adjustment_loss.1.journal_id)
    .fetch_one(&pool)
    .await
    .expect("read net GL balances after stock reversals");
    assert_eq!(unbalanced_accounts, 0, "every affected GL account must net to zero after reversal");

    // Keep quantity sufficient but deliberately lower total value than the
    // original opening movement. A quantity-only reversal guard would permit
    // this and leave a negative inventory valuation.
    let low_value_item_id: Uuid = sqlx::query_scalar(
        "INSERT INTO inventory.item (company_id, code, name, inventory_role) VALUES ($1, $2, 'Low value reversal guard item', 'MATERIALS') RETURNING id",
    )
    .bind(company_id)
    .bind(format!("ITEM-LOW-VALUE-{suffix}"))
    .fetch_one(&pool)
    .await
    .expect("insert low value reversal guard item");
    let high_opening = inventory::create_opening_stock(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Json(CreateOpeningStock {
            opening_date: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
            item_id: low_value_item_id,
            warehouse_id,
            quantity: rust_decimal::Decimal::new(10, 0),
            unit_cost: rust_decimal::Decimal::new(500, 0),
            project_id: Some(project_id),
            cost_center_id: Some(cost_center_id),
            description: Some("High-value opening for valuation guard".to_string()),
        }),
    )
    .await
    .expect("create high-value opening movement");
    inventory::adjust_stock(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Json(AdjustStock {
            adjustment_date: Some(NaiveDate::from_ymd_opt(2026, 1, 2).unwrap()),
            item_id: low_value_item_id,
            warehouse_id,
            direction: "LOSS".to_string(),
            quantity: rust_decimal::Decimal::new(9, 0),
            unit_cost: None,
            project_id: Some(project_id),
            cost_center_id: Some(cost_center_id),
            reason: "Consume high-cost stock".to_string(),
        }),
    )
    .await
    .expect("post high-cost stock loss");
    inventory::adjust_stock(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Json(AdjustStock {
            adjustment_date: Some(NaiveDate::from_ymd_opt(2026, 1, 3).unwrap()),
            item_id: low_value_item_id,
            warehouse_id,
            direction: "GAIN".to_string(),
            quantity: rust_decimal::Decimal::new(9, 0),
            unit_cost: Some(rust_decimal::Decimal::new(100, 0)),
            project_id: Some(project_id),
            cost_center_id: Some(cost_center_id),
            reason: "Replace with lower-cost stock".to_string(),
        }),
    )
    .await
    .expect("post lower-cost stock gain");
    let (available_quantity, available_value): (rust_decimal::Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(value_minor), 0)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3",
    )
    .bind(company_id)
    .bind(low_value_item_id)
    .bind(warehouse_id)
    .fetch_one(&pool)
    .await
    .expect("read lower-cost replacement stock");
    assert_eq!(available_quantity, rust_decimal::Decimal::new(10, 0));
    assert_eq!(available_value, 1_400);
    let insufficient_value_reversal = inventory::reverse_stock_movement(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Path(high_opening.1.id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: "Must not create negative inventory valuation".to_string(),
        }),
    )
    .await;
    assert!(
        matches!(insufficient_value_reversal, Err(AppError::Conflict(_))),
        "reversal must reject sufficient quantity with insufficient value: {insufficient_value_reversal:?}"
    );

    // Changing an item's inventory role after a receipt would silently
    // move its historical valuation to another GL control account.
    let role_change = inventory::update_item(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Path(item_id),
        Json(UpdateItem {
            name: None,
            category: None,
            unit: None,
            inventory_role: Some("FUEL".to_string()),
            reorder_level: None,
            is_active: None,
            notes: None,
        }),
    ).await;
    assert!(
        matches!(role_change, Err(AppError::Conflict(_))),
        "item role change with stock history must conflict: {role_change:?}"
    );
    let current_item_role: String = sqlx::query_scalar(
        "SELECT inventory_role FROM inventory.item WHERE company_id = $1 AND id = $2",
    ).bind(company_id).bind(item_id).fetch_one(&pool).await.expect("read item role after rejected change");
    assert_eq!(current_item_role, "MATERIALS");

    // The generic journal endpoint must not reverse a stock-linked journal:
    // only the goods-receipt source workflow can create the compensating move.
    let generic_reversal = journals::reverse_journal(
        State(state.clone()), CurrentUser(actor.clone()), Path(journal_id), payload(),
    ).await;
    assert!(
        matches!(generic_reversal, Err(AppError::Conflict(_))),
        "generic reversal must reject a stock-linked journal: {generic_reversal:?}"
    );
    let still_posted: String = sqlx::query_scalar(
        "SELECT status FROM accounting.journal_entry WHERE company_id = $1 AND id = $2",
    ).bind(company_id).bind(journal_id).fetch_one(&pool).await.expect("read stock journal after generic reversal rejection");
    assert_eq!(still_posted, "POSTED");
    let no_generic_reversal: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id = $1 AND reversal_of_id = $2",
    ).bind(company_id).bind(journal_id).fetch_one(&pool).await.expect("count generic stock journal reversals");
    assert_eq!(no_generic_reversal, 0);
    // Two partial matched invoices reserve the full receipt value in aggregate; reversal must fail
    // before accounting or stock mutations occur.
    let blocked = procurement::reverse_goods_receipt(
        State(state.clone()), CurrentUser(actor.clone()), Path(grn_id), payload(),
    ).await;
    assert!(
        matches!(blocked, Err(AppError::Conflict(_))),
        "receipt value reserved by a matched invoice must not be reversed: {blocked:?}"
    );
    let (blocked_status, blocked_version): (String, i32) = sqlx::query_as(
        "SELECT status, version FROM procurement.goods_receipt WHERE company_id = $1 AND id = $2",
    ).bind(company_id).bind(grn_id).fetch_one(&pool).await.expect("read receipt after invoice-protected rejection");
    assert_eq!(blocked_status, "POSTED");
    assert_eq!(blocked_version, 1);
    let blocked_reversal_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id = $1 AND reversal_of_id = $2",
    ).bind(company_id).bind(journal_id).fetch_one(&pool).await.expect("count reversals after protected rejection");
    assert_eq!(blocked_reversal_count, 0);
    for invoice_id in invoice_ids {
        sqlx::query("UPDATE procurement.supplier_invoice SET status = 'REVERSED' WHERE company_id = $1 AND id = $2")
            .bind(company_id)
            .bind(invoice_id)
            .execute(&pool)
            .await
            .expect("release partial matched invoice reservation");
    }

    // Goods receipts have their own reversal workflow; the generic
    // stock-movement endpoint must never bypass invoice reservations or GRN state.
    let receipt_stock_move_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM inventory.stock_move WHERE company_id = $1 AND source_type = 'GOODS_RECEIPT' AND source_id = $2",
    )
    .bind(company_id)
    .bind(grn_id)
    .fetch_one(&pool)
    .await
    .expect("find goods receipt stock movement");
    let generic_receipt_reversal = inventory::reverse_stock_movement(
        State(state.clone()),
        CurrentUser(actor.clone()),
        Path(receipt_stock_move_id),
        Json(inventory::ReverseStockMovement {
            reversal_date: Some(NaiveDate::from_ymd_opt(2026, 1, 20).unwrap()),
            reason: "Must use goods receipt reversal workflow".to_string(),
        }),
    )
    .await;
    assert!(
        matches!(generic_receipt_reversal, Err(AppError::Conflict(_))),
        "goods receipt movement must be reversed through its document workflow: {generic_receipt_reversal:?}"
    );

    // A corrupted PO received aggregate must block reversal rather than
    // being silently clamped to zero while the journal and stock are reversed.
    sqlx::query("UPDATE procurement.purchase_order_line SET received_quantity = 4 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(po_line_id).execute(&pool).await
        .expect("corrupt received quantity for fail-closed regression");
    let po_quantity_mismatch = procurement::reverse_goods_receipt(
        State(state.clone()), CurrentUser(actor.clone()), Path(grn_id), payload(),
    ).await;
    assert!(
        matches!(po_quantity_mismatch, Err(AppError::Conflict(_))),
        "receipt reversal must reject a mismatched PO received quantity: {po_quantity_mismatch:?}"
    );
    let (still_posted_status, still_posted_journal, still_received): (String, String, rust_decimal::Decimal) =
        sqlx::query_as(
            "SELECT grn.status, je.status, pol.received_quantity FROM procurement.goods_receipt grn JOIN accounting.journal_entry je ON je.company_id=grn.company_id AND je.id=grn.journal_id JOIN procurement.purchase_order_line pol ON pol.company_id=grn.company_id AND pol.id=$3 WHERE grn.company_id=$1 AND grn.id=$2",
        ).bind(company_id).bind(grn_id).bind(po_line_id).fetch_one(&pool).await
        .expect("read source state after PO quantity mismatch");
    assert_eq!(still_posted_status, "POSTED");
    assert_eq!(still_posted_journal, "POSTED");
    assert_eq!(still_received, rust_decimal::Decimal::new(4, 0));
    sqlx::query("UPDATE procurement.purchase_order_line SET received_quantity = 5 WHERE company_id = $1 AND id = $2")
        .bind(company_id).bind(po_line_id).execute(&pool).await
        .expect("restore received quantity for successful reversal");

    // A source movement must remain a positive RECEIPT in the same accounting
    // dimensions as its receipt line; a different movement type cannot be
    // hidden by matching aggregate quantity and value.
    sqlx::query(
        "UPDATE inventory.stock_move SET movement_type = 'ADJUSTMENT_IN' WHERE company_id = $1 AND source_type = 'GOODS_RECEIPT' AND source_id = $2",
    )
    .bind(company_id)
    .bind(grn_id)
    .execute(&pool)
    .await
    .expect("tamper original receipt movement type");
    let movement_type_mismatch = procurement::reverse_goods_receipt(
        State(state.clone()), CurrentUser(actor.clone()), Path(grn_id), payload(),
    ).await;
    assert!(
        matches!(movement_type_mismatch, Err(AppError::Conflict(_))),
        "receipt reversal must reject a source movement with the wrong movement type: {movement_type_mismatch:?}"
    );
    let (unchanged_receipt, unchanged_journal): (String, String) = sqlx::query_as(
        "SELECT grn.status, je.status FROM procurement.goods_receipt grn JOIN accounting.journal_entry je ON je.company_id=grn.company_id AND je.id=grn.journal_id WHERE grn.company_id=$1 AND grn.id=$2",
    )
    .bind(company_id)
    .bind(grn_id)
    .fetch_one(&pool)
    .await
    .expect("read source state after movement-type mismatch");
    assert_eq!(unchanged_receipt, "POSTED");
    assert_eq!(unchanged_journal, "POSTED");
    sqlx::query(
        "UPDATE inventory.stock_move SET movement_type = 'RECEIPT' WHERE company_id = $1 AND source_type = 'GOODS_RECEIPT' AND source_id = $2",
    )
    .bind(company_id)
    .bind(grn_id)
    .execute(&pool)
    .await
    .expect("restore original receipt movement type");

    // Race two independent requests against the same posted receipt. The row
    // lock must serialize them so exactly one reversal commits.
    let (first, second) = tokio::join!(
        procurement::reverse_goods_receipt(
            State(state.clone()), CurrentUser(actor.clone()), Path(grn_id), payload(),
        ),
        procurement::reverse_goods_receipt(
            State(state.clone()), CurrentUser(actor.clone()), Path(grn_id), payload(),
        ),
    );
    let response = match (first, second) {
        (Ok(response), Err(error)) | (Err(error), Ok(response)) => {
            assert!(
                matches!(error, AppError::Conflict(_)),
                "the losing concurrent reversal must conflict: {error:?}"
            );
            response.0
        }
        (Ok(_), Ok(_)) => panic!("only one concurrent reversal may succeed"),
        (Err(first_error), Err(second_error)) => panic!(
            "one concurrent reversal must succeed; got {first_error:?} and {second_error:?}"
        ),
    };
    let reversal_id = response["goods_receipt"]["id"].as_str().expect("receipt id returned");
    assert_eq!(reversal_id, grn_id.to_string());
    assert_eq!(response["goods_receipt"]["status"], "REVERSED");
    assert_eq!(response["goods_receipt"]["version"], 2);

    let (original_status, reversal_journal_id): (String, Uuid) = sqlx::query_as(
        "SELECT original.status, reversal.id FROM accounting.journal_entry original JOIN accounting.journal_entry reversal ON reversal.reversal_of_id = original.id WHERE original.company_id = $1 AND original.id = $2",
    )
    .bind(company_id).bind(journal_id).fetch_one(&pool).await.expect("load reversal journal");
    assert_eq!(original_status, "REVERSED");
    let (movement_count, linked_journal_id): (i64, Uuid) = sqlx::query_as(
        "SELECT COUNT(*)::bigint, (array_agg(journal_id))[1] FROM inventory.stock_move WHERE company_id = $1 AND source_type = 'GOODS_RECEIPT_REVERSAL' AND source_id = $2",
    )
    .bind(company_id).bind(grn_id).fetch_one(&pool).await.expect("load reversal stock moves");
    assert_eq!(movement_count, 1);
    assert_eq!(linked_journal_id, reversal_journal_id);

    let (quantity, value): (rust_decimal::Decimal, i64) = sqlx::query_as(
        "SELECT SUM(quantity), SUM(value_minor)::bigint FROM inventory.stock_move WHERE company_id = $1 AND item_id = $2 AND warehouse_id = $3",
    )
    .bind(company_id).bind(item_id).bind(warehouse_id).fetch_one(&pool).await.expect("read reversed stock");
    assert_eq!(quantity, rust_decimal::Decimal::ZERO);
    assert_eq!(value, 0);
    let materials_stock_subledger: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(sm.value_minor), 0)::bigint FROM inventory.stock_move sm JOIN inventory.item i ON i.company_id = sm.company_id AND i.id = sm.item_id WHERE sm.company_id = $1 AND UPPER(i.inventory_role) = 'MATERIALS'",
    )
    .bind(company_id)
    .fetch_one(&pool)
    .await
    .expect("read company-wide materials stock subledger");
    let reversed_gl_inventory_value: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0)::bigint FROM accounting.journal_line jl JOIN accounting.journal_entry je ON je.id = jl.journal_id WHERE je.company_id = $1 AND jl.account_id = $2 AND je.status IN ('POSTED','REVERSED')",
    ).bind(company_id).bind(inventory_account_id).fetch_one(&pool).await.expect("read reversed inventory control balance");
    assert_eq!(materials_stock_subledger, reversed_gl_inventory_value, "company-wide materials stock subledger must reconcile to inventory GL");

    // Re-run the production reconciliation after the receipt reversal and
    // after the other movement/reversal scenarios. The receipt nets to zero;
    // the deliberately retained low-value item remains at AFN minor 1,400.
    let mut reconciliation_conn = pool.acquire().await.expect("acquire final reconciliation connection");
    let final_inventory_reconciliation = yl_accounting::reconciliation::reconcile_inventory(
        &mut *reconciliation_conn,
        company_id,
    )
    .await
    .expect("reconcile inventory after goods receipt and stock reversals");
    let final_materials = final_inventory_reconciliation
        .iter()
        .find(|line| line.subledger == "inventory_materials")
        .expect("final materials reconciliation line");
    assert_eq!(final_materials.subledger_balance_minor, 1_400);
    assert_eq!(final_materials.gl_balance_minor, 1_400);
    assert_eq!(final_materials.difference_minor, 0);
    assert!(final_materials.reconciled);
    let final_fuel = final_inventory_reconciliation
        .iter()
        .find(|line| line.subledger == "inventory_fuel")
        .expect("final fuel reconciliation line");
    assert_eq!(final_fuel.subledger_balance_minor, 0);
    assert_eq!(final_fuel.gl_balance_minor, 0);
    assert!(final_fuel.reconciled);
    drop(reconciliation_conn);

    // The concurrent losing request was rejected above; the persisted state
    // below proves it did not create a second journal or stock movement.
    let (final_moves, final_reversals): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*)::bigint FROM inventory.stock_move WHERE company_id = $1 AND source_type = 'GOODS_RECEIPT_REVERSAL' AND source_id = $2), (SELECT COUNT(*)::bigint FROM accounting.journal_entry WHERE company_id = $1 AND reversal_of_id = $3)",
    )
    .bind(company_id).bind(grn_id).bind(journal_id).fetch_one(&pool).await.expect("count after repeated reversal");
    assert_eq!(final_moves, 1);
    assert_eq!(final_reversals, 1);
    pool.close().await;
}
