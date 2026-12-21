//! Subledger-to-GL reconciliation reports. Every subledger balance is derived
//! from its own source rows and compared to the balance of its mapped GL role
//! account. The GL is the source of truth; a subledger is "reconciled" when
//! both sides agree.

use chrono::NaiveDate;
use csv;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use yl_core::account_role::AccountRole;
use yl_core::errors::AppResult;

use crate::accounts::resolve_role;

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct SubledgerReconciliationLine {
    pub subledger: String,
    pub subledger_name: String,
    pub gl_account_code: String,
    pub gl_account_name: String,
    pub gl_balance_minor: i64,
    pub subledger_balance_minor: i64,
    pub difference_minor: i64,
    pub reconciled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubledgerReconciliationReport {
    pub as_of: NaiveDate,
    pub lines: Vec<SubledgerReconciliationLine>,
    pub reconciled: bool,
}

/// Cumulative posted balance of one GL account (debit - credit).
async fn account_balance(conn: &mut PgConnection, company_id: Uuid, account_id: Uuid) -> AppResult<i64> {
    let row = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0)::bigint
        FROM accounting.journal_line jl
        JOIN accounting.journal_entry je ON je.id = jl.journal_id
        WHERE je.company_id = $1
          AND je.status IN ('POSTED','REVERSED')
          AND jl.account_id = $2
        "#,
    )
    .bind(company_id)
    .bind(account_id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(row)
}

fn sign_for(role: AccountRole) -> i64 {
    // Liability/payable roles carry a credit balance; a positive subledger
    // balance means the company owes. GL debit-credit is negative for those,
    // so invert to compare like-for-like.
    match role {
        AccountRole::AccountsPayableContractor
        | AccountRole::AccountsPayableSupplier
        | AccountRole::RetentionPayable
        | AccountRole::SalaryPayable => -1,
        _ => 1,
    }
}

fn signed_gl_balance(gl: i64, role: AccountRole) -> AppResult<i64> {
    if sign_for(role) < 0 {
        gl.checked_neg().ok_or_else(|| {
            yl_core::errors::AppError::Validation(
                "GL balance exceeds supported money range during reconciliation".into(),
            )
        })
    } else {
        Ok(gl)
    }
}

fn reconciliation_difference(subledger: i64, signed_gl: i64) -> AppResult<i64> {
    subledger.checked_sub(signed_gl).ok_or_else(|| {
        yl_core::errors::AppError::Validation(
            "reconciliation difference exceeds supported money range".into(),
        )
    })
}

/// Reconcile signed inventory stock-movement valuation to each inventory control account.
/// Materials and fuel are separate subledgers because they resolve to separate GL roles.
pub async fn reconcile_inventory(
    conn: &mut PgConnection,
    company_id: Uuid,
    as_of: NaiveDate,
) -> AppResult<Vec<SubledgerReconciliationLine>> {
    let mut lines = Vec::with_capacity(2);
    for (role, item_role, subledger, subledger_name) in [
        (AccountRole::InventoryMaterials, "MATERIALS", "inventory_materials", "Inventory — materials"),
        (AccountRole::InventoryFuel, "FUEL", "inventory_fuel", "Inventory — fuel"),
    ] {
        let account = resolve_role(conn, company_id, role).await?;
        // This report is explicitly as-of dated. Keep both sides on the same
        // cutoff rather than using the all-time account_balance helper.
        let gl: i64 = sqlx::query_scalar::<_, i64>(
            r#"
            SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0)::bigint
            FROM accounting.journal_line jl
            JOIN accounting.journal_entry je ON je.id = jl.journal_id
            WHERE je.company_id = $1
              AND je.status IN ('POSTED','REVERSED')
              AND je.posting_date <= $2
              AND jl.account_id = $3
            "#,
        )
        .bind(company_id)
        .bind(as_of)
        .bind(account.id)
        .fetch_one(&mut *conn)
        .await?;
        let stock_value: i64 = sqlx::query_scalar::<_, i64>(
            r#"
            SELECT COALESCE(SUM(sm.value_minor), 0)::bigint
            FROM inventory.stock_move sm
            JOIN inventory.item i
              ON i.company_id = sm.company_id AND i.id = sm.item_id
            WHERE sm.company_id = $1
              AND UPPER(i.inventory_role) = $2
              AND sm.move_date <= $3
            "#,
        )
        .bind(company_id)
        .bind(item_role)
        .bind(as_of)
        .fetch_one(&mut *conn)
        .await?;
        let difference = reconciliation_difference(stock_value, gl)?;
        lines.push(SubledgerReconciliationLine {
            subledger: subledger.to_string(),
            subledger_name: subledger_name.to_string(),
            gl_account_code: account.code,
            gl_account_name: account.name,
            gl_balance_minor: gl,
            subledger_balance_minor: stock_value,
            difference_minor: difference,
            reconciled: difference == 0,
        });
    }
    Ok(lines)
}

pub async fn reconcile_supplier_payable(
    conn: &mut PgConnection,
    company_id: Uuid,
) -> AppResult<SubledgerReconciliationLine> {
    let account = resolve_role(conn, company_id, AccountRole::AccountsPayableSupplier).await?;
    let gl = account_balance(conn, company_id, account.id).await?;
    let subledger: i64 = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT COALESCE(SUM(total_minor - paid_minor), 0)::bigint
        FROM procurement.supplier_invoice
        WHERE company_id = $1 AND status = 'POSTED'
        "#,
    )
    .bind(company_id)
    .fetch_one(&mut *conn)
    .await?;
    let signed_gl = signed_gl_balance(gl, AccountRole::AccountsPayableSupplier)?;
    let difference = reconciliation_difference(subledger, signed_gl)?;
    Ok(SubledgerReconciliationLine {
        subledger: "supplier_payable".to_string(),
        subledger_name: "Supplier payables".to_string(),
        gl_account_code: account.code,
        gl_account_name: account.name,
        gl_balance_minor: gl,
        subledger_balance_minor: subledger,
        difference_minor: difference,
        reconciled: difference == 0,
    })
}

pub async fn reconcile_contractor_payable(
    conn: &mut PgConnection,
    company_id: Uuid,
) -> AppResult<SubledgerReconciliationLine> {
    let account = resolve_role(conn, company_id, AccountRole::AccountsPayableContractor).await?;
    let gl = account_balance(conn, company_id, account.id).await?;
    // Outstanding contractor payable = net amount not yet paid, for posted claims.
    let subledger: i64 = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT COALESCE(SUM(net_minor - paid_minor), 0)::bigint
        FROM contractors.claim
        WHERE company_id = $1 AND status = 'POSTED'
        "#,
    )
    .bind(company_id)
    .fetch_one(&mut *conn)
    .await?;
    let signed_gl = signed_gl_balance(gl, AccountRole::AccountsPayableContractor)?;
    let difference = reconciliation_difference(subledger, signed_gl)?;
    Ok(SubledgerReconciliationLine {
        subledger: "contractor_payable".to_string(),
        subledger_name: "Contractor payables".to_string(),
        gl_account_code: account.code,
        gl_account_name: account.name,
        gl_balance_minor: gl,
        subledger_balance_minor: subledger,
        difference_minor: difference,
        reconciled: difference == 0,
    })
}

pub async fn reconcile_retention_payable(
    conn: &mut PgConnection,
    company_id: Uuid,
) -> AppResult<SubledgerReconciliationLine> {
    let account = resolve_role(conn, company_id, AccountRole::RetentionPayable).await?;
    let gl = account_balance(conn, company_id, account.id).await?;
    // Unreleased retention on posted claims.
    let subledger: i64 = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT COALESCE(SUM(retention_minor - retention_released_minor), 0)::bigint
        FROM contractors.claim
        WHERE company_id = $1 AND status = 'POSTED'
        "#,
    )
    .bind(company_id)
    .fetch_one(&mut *conn)
    .await?;
    let signed_gl = signed_gl_balance(gl, AccountRole::RetentionPayable)?;
    let difference = reconciliation_difference(subledger, signed_gl)?;
    Ok(SubledgerReconciliationLine {
        subledger: "retention_payable".to_string(),
        subledger_name: "Retention payables".to_string(),
        gl_account_code: account.code,
        gl_account_name: account.name,
        gl_balance_minor: gl,
        subledger_balance_minor: subledger,
        difference_minor: difference,
        reconciled: difference == 0,
    })
}

pub async fn reconcile_salary_payable(
    conn: &mut PgConnection,
    company_id: Uuid,
) -> AppResult<SubledgerReconciliationLine> {
    let account = resolve_role(conn, company_id, AccountRole::SalaryPayable).await?;
    let gl = account_balance(conn, company_id, account.id).await?;
    let subledger: i64 = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT COALESCE(SUM(net_minor - paid_minor), 0)::bigint
        FROM payroll.payroll_run
        WHERE company_id = $1 AND status = 'POSTED'
        "#,
    )
    .bind(company_id)
    .fetch_one(&mut *conn)
    .await?;
    let signed_gl = signed_gl_balance(gl, AccountRole::SalaryPayable)?;
    let difference = reconciliation_difference(subledger, signed_gl)?;
    Ok(SubledgerReconciliationLine {
        subledger: "salary_payable".to_string(),
        subledger_name: "Salary payables".to_string(),
        gl_account_code: account.code,
        gl_account_name: account.name,
        gl_balance_minor: gl,
        subledger_balance_minor: subledger,
        difference_minor: difference,
        reconciled: difference == 0,
    })
}

/// Reconcile outstanding employee loans (debit-balance receivable) to the EmployeeLoan GL account.
pub async fn reconcile_employee_loans(
    conn: &mut PgConnection,
    company_id: Uuid,
) -> AppResult<SubledgerReconciliationLine> {
    let account = resolve_role(conn, company_id, AccountRole::EmployeeLoan).await?;
    let gl = account_balance(conn, company_id, account.id).await?;
    // PAID loans remain in the subledger at zero; cancelled/reversed loans are excluded.
    let subledger: i64 = sqlx::query_scalar::<_, i64>(
        r#"
        SELECT COALESCE(SUM(balance_minor), 0)::bigint
        FROM payroll.employee_loan
        WHERE company_id = $1 AND status IN ('ACTIVE', 'PAID')
        "#,
    )
    .bind(company_id)
    .fetch_one(&mut *conn)
    .await?;
    let signed_gl = signed_gl_balance(gl, AccountRole::EmployeeLoan)?;
    let difference = reconciliation_difference(subledger, signed_gl)?;
    Ok(SubledgerReconciliationLine {
        subledger: "employee_loans".to_string(),
        subledger_name: "Employee loans receivable".to_string(),
        gl_account_code: account.code,
        gl_account_name: account.name,
        gl_balance_minor: gl,
        subledger_balance_minor: subledger,
        difference_minor: difference,
        reconciled: difference == 0,
    })
}

pub async fn reconcile_advances(
    conn: &mut PgConnection,
    company_id: Uuid,
) -> AppResult<Vec<SubledgerReconciliationLine>> {
    let mut lines = Vec::new();

    // Contractor advances outstanding vs contractor advance account (asset).
    let ca_account =
        resolve_role(conn, company_id, AccountRole::ContractorAdvance).await.ok();
    if let Some(account) = &ca_account {
        let gl = account_balance(conn, company_id, account.id).await?;
        let subledger: i64 = sqlx::query_scalar::<_, i64>(
            r#"
            SELECT COALESCE(SUM(amount_minor - recovered_minor), 0)::bigint
            FROM contractors.contractor_advance
            WHERE company_id = $1 AND status IN ('OPEN','PARTIALLY_RECOVERED')
            "#,
        )
        .bind(company_id)
        .fetch_one(&mut *conn)
        .await?;
        let signed_gl = signed_gl_balance(gl, AccountRole::ContractorAdvance)?;
        lines.push(SubledgerReconciliationLine {
            subledger: "contractor_advance".to_string(),
            subledger_name: "Contractor advances".to_string(),
            gl_account_code: account.code.clone(),
            gl_account_name: account.name.clone(),
            gl_balance_minor: gl,
            subledger_balance_minor: subledger,
            difference_minor: reconciliation_difference(subledger, signed_gl)?,
            reconciled: subledger == signed_gl,
        });
    }

    // Employee advances outstanding vs employee advance account (asset).
    let ea_account =
        resolve_role(conn, company_id, AccountRole::EmployeeAdvance).await.ok();
    if let Some(account) = &ea_account {
        let gl = account_balance(conn, company_id, account.id).await?;
        let subledger: i64 = sqlx::query_scalar::<_, i64>(
            r#"
            SELECT COALESCE(SUM(amount_minor - recovered_minor), 0)::bigint
            FROM payroll.employee_advance
            WHERE company_id = $1 AND status IN ('OPEN','PARTIALLY_RECOVERED')
            "#,
        )
        .bind(company_id)
        .fetch_one(&mut *conn)
        .await?;
        let signed_gl = signed_gl_balance(gl, AccountRole::EmployeeAdvance)?;
        lines.push(SubledgerReconciliationLine {
            subledger: "employee_advance".to_string(),
            subledger_name: "Employee advances".to_string(),
            gl_account_code: account.code.clone(),
            gl_account_name: account.name.clone(),
            gl_balance_minor: gl,
            subledger_balance_minor: subledger,
            difference_minor: reconciliation_difference(subledger, signed_gl)?,
            reconciled: subledger == signed_gl,
        });
    }

    Ok(lines)
}

pub async fn reconcile_wallets(
    conn: &mut PgConnection,
    company_id: Uuid,
) -> AppResult<Vec<SubledgerReconciliationLine>> {
    // Each wallet posts to its own GL account (1140-* custodial asset or
    // 2050-* personal liability). Reconcile wallet subledger balance to GL.
    let wallets = sqlx::query_as::<_, WalletRow>(
        r#"
        SELECT w.id, w.name, w.wallet_type, w.account_id AS gl_account_id,
               a.code AS gl_account_code, a.name AS gl_account_name,
               COALESCE(SUM(wt.amount_minor), 0)::bigint AS subledger_balance_minor
        FROM wallets.wallet w
        JOIN accounting.account a ON a.id = w.account_id
        LEFT JOIN wallets.wallet_transaction wt
               ON wt.wallet_id = w.id AND wt.company_id = w.company_id
        WHERE w.company_id = $1
        GROUP BY w.id, w.name, w.wallet_type, w.account_id, a.code, a.name
        ORDER BY w.name
        "#,
    )
    .bind(company_id)
    .fetch_all(&mut *conn)
    .await?;

    let mut lines = Vec::new();
    for w in wallets {
        let gl = account_balance(conn, company_id, w.gl_account_id).await?;
        // Wallet subledger uses signed amounts; a positive balance for a
        // custodial asset is a debit balance, for a personal liability a credit
        // balance. Compare signed like-for-like using the GL account type.
        let is_liability = w.wallet_type == "PERSONAL";
        let signed_gl = if is_liability { gl.checked_neg().ok_or_else(|| yl_core::errors::AppError::Validation("wallet GL balance exceeds supported money range".into()))? } else { gl };
        let difference = reconciliation_difference(w.subledger_balance_minor, signed_gl)?;
        lines.push(SubledgerReconciliationLine {
            subledger: format!("wallet_{}", w.id),
            subledger_name: format!("Wallet — {}", w.name),
            gl_account_code: w.gl_account_code,
            gl_account_name: w.gl_account_name,
            gl_balance_minor: gl,
            subledger_balance_minor: w.subledger_balance_minor,
            difference_minor: difference,
            reconciled: difference == 0,
        });
    }
    Ok(lines)
}

#[derive(sqlx::FromRow)]
struct WalletRow {
    id: Uuid,
    name: String,
    wallet_type: String,
    gl_account_id: Uuid,
    gl_account_code: String,
    gl_account_name: String,
    subledger_balance_minor: i64,
}

pub async fn full_reconciliation(
    conn: &mut PgConnection,
    company_id: Uuid,
    as_of: NaiveDate,
) -> AppResult<SubledgerReconciliationReport> {
    let mut lines = reconcile_inventory(conn, company_id, as_of).await?;
    lines.push(reconcile_supplier_payable(conn, company_id).await?);
    lines.push(reconcile_contractor_payable(conn, company_id).await?);
    lines.push(reconcile_retention_payable(conn, company_id).await?);
    lines.push(reconcile_salary_payable(conn, company_id).await?);
    lines.push(reconcile_employee_loans(conn, company_id).await?);
    lines.extend(reconcile_advances(conn, company_id).await?);
    lines.extend(reconcile_wallets(conn, company_id).await?);

    let reconciled = lines.iter().all(|l| l.reconciled);
    Ok(SubledgerReconciliationReport {
        as_of,
        lines,
        reconciled,
    })
}

impl SubledgerReconciliationReport {
    /// Render the report as RFC 4180 CSV.
    pub fn to_csv(&self) -> String {
        let mut buf: Vec<u8> = Vec::new();
        {
            let mut wtr = csv::Writer::from_writer(&mut buf);
            let _ = wtr.write_record([
                "subledger",
                "subledger_name",
                "gl_account_code",
                "gl_account_name",
                "gl_balance_minor",
                "subledger_balance_minor",
                "difference_minor",
                "reconciled",
            ]);
            for line in &self.lines {
                let _ = wtr.write_record([
                    &line.subledger,
                    &line.subledger_name,
                    &line.gl_account_code,
                    &line.gl_account_name,
                    &line.gl_balance_minor.to_string(),
                    &line.subledger_balance_minor.to_string(),
                    &line.difference_minor.to_string(),
                    &line.reconciled.to_string(),
                ]);
            }
            let _ = wtr.flush();
        } // wtr dropped here, releasing the borrow on buf
        String::from_utf8(buf).unwrap_or_default()
    }
}

#[cfg(test)]
mod arithmetic_tests {
    use super::{reconciliation_difference, signed_gl_balance};
    use yl_core::account_role::AccountRole;

    #[test]
    fn reconciliation_arithmetic_rejects_overflow() {
        assert_eq!(signed_gl_balance(-100, AccountRole::SalaryPayable).unwrap(), 100);
        assert!(signed_gl_balance(i64::MIN, AccountRole::SalaryPayable).is_err());
        assert!(reconciliation_difference(i64::MAX, -1).is_err());
        assert!(reconciliation_difference(i64::MIN, 1).is_err());
    }
}
