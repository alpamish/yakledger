//! Serialisable accounting models shared by services and the HTTP layer.

use chrono::{DateTime, NaiveDate, Utc};
use csv;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct Account {
    pub id: Uuid,
    pub company_id: Uuid,
    pub parent_id: Option<Uuid>,
    pub code: String,
    pub name: String,
    pub root_type: String,
    pub account_type: String,
    pub is_group: bool,
    pub is_active: bool,
    pub normal_balance: String,
    pub currency: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct FiscalYear {
    pub id: Uuid,
    pub company_id: Uuid,
    pub code: String,
    pub start_date: NaiveDate,
    pub end_date: NaiveDate,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct AccountingPeriod {
    pub id: Uuid,
    pub company_id: Uuid,
    pub fiscal_year_id: Uuid,
    pub period_no: i32,
    pub start_date: NaiveDate,
    pub end_date: NaiveDate,
    pub status: String,
    pub closed_at: Option<DateTime<Utc>>,
    pub closed_by: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct JournalEntry {
    pub id: Uuid,
    pub company_id: Uuid,
    pub journal_no: String,
    pub journal_type: String,
    pub posting_date: NaiveDate,
    pub period_id: Uuid,
    pub status: String,
    pub source_type: Option<String>,
    pub source_id: Option<Uuid>,
    pub reversal_of_id: Option<Uuid>,
    pub description: String,
    pub currency: String,
    pub total_debit_minor: i64,
    pub total_credit_minor: i64,
    pub posted_at: Option<DateTime<Utc>>,
    pub posted_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub version: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct JournalLine {
    pub id: i64,
    pub journal_id: Uuid,
    pub line_no: i32,
    pub account_id: Uuid,
    pub account_code: String,
    pub account_name: String,
    pub debit_minor: i64,
    pub credit_minor: i64,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub party_type: Option<String>,
    pub party_id: Option<Uuid>,
    pub description: Option<String>,
    pub currency: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostedJournal {
    pub entry: JournalEntry,
    pub lines: Vec<JournalLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct TrialBalanceRow {
    pub account_id: Uuid,
    pub code: String,
    pub name: String,
    pub root_type: String,
    pub debit_minor: i64,
    pub credit_minor: i64,
    pub balance_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct StatementRow {
    pub account_id: Uuid,
    pub code: String,
    pub name: String,
    pub root_type: String,
    pub amount_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct ProjectPnlRow {
    pub project_id: Uuid,
    pub project_code: String,
    pub project_name: String,
    pub income_minor: i64,
    pub expense_minor: i64,
    pub net_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct GeneralLedgerRow {
    pub journal_id: Uuid,
    pub journal_no: String,
    pub posting_date: NaiveDate,
    pub journal_type: String,
    pub journal_status: String,
    pub journal_description: String,
    pub line_no: i32,
    pub account_id: Uuid,
    pub account_code: String,
    pub account_name: String,
    pub debit_minor: i64,
    pub credit_minor: i64,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub party_type: Option<String>,
    pub party_id: Option<Uuid>,
    pub line_description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IncomeStatement {
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub income: Vec<StatementRow>,
    pub expenses: Vec<StatementRow>,
    pub total_income_minor: i64,
    pub total_expense_minor: i64,
    pub net_income_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BalanceSheet {
    pub as_of: NaiveDate,
    pub assets: Vec<StatementRow>,
    pub liabilities: Vec<StatementRow>,
    pub equity: Vec<StatementRow>,
    pub current_earnings_minor: i64,
    pub total_assets_minor: i64,
    pub total_liabilities_minor: i64,
    pub total_equity_minor: i64,
    pub total_equity_and_earnings_minor: i64,
    pub balanced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrialBalance {
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub rows: Vec<TrialBalanceRow>,
    pub total_debit_minor: i64,
    pub total_credit_minor: i64,
    pub balanced: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectPnl {
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub projects: Vec<ProjectPnlRow>,
}

/// Key performance indicators computed from posted GL lines.
///
/// All figures are derived from posted journal lines — no mutable balance
/// column is read. Amounts are in minor units.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardKpi {
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub total_income_minor: i64,
    pub total_expense_minor: i64,
    pub net_income_minor: i64,
    pub total_assets_minor: i64,
    pub total_liabilities_minor: i64,
    pub total_equity_minor: i64,
    pub cash_balance_minor: i64,
}

/// Render a UTF-8 RFC 4180 CSV string from a header and rows.
fn csv_render(header: &[&str], rows: &[Vec<String>]) -> String {
    let mut buf: Vec<u8> = Vec::new();
    {
        let mut wtr = csv::Writer::from_writer(&mut buf);
        let _ = wtr.write_record(header);
        for row in rows {
            let refs: Vec<&str> = row.iter().map(|s| s.as_str()).collect();
            let _ = wtr.write_record(refs);
        }
        let _ = wtr.flush();
    }
    String::from_utf8(buf).unwrap_or_default()
}

impl TrialBalance {
    /// Render as CSV: one row per account plus a totals row.
    pub fn to_csv(&self) -> String {
        let header = [
            "account_code",
            "account_name",
            "root_type",
            "debit_minor",
            "credit_minor",
            "balance_minor",
        ];
        let mut rows: Vec<Vec<String>> = self
            .rows
            .iter()
            .map(|r| {
                vec![
                    r.code.clone(),
                    r.name.clone(),
                    r.root_type.clone(),
                    r.debit_minor.to_string(),
                    r.credit_minor.to_string(),
                    r.balance_minor.to_string(),
                ]
            })
            .collect();
        rows.push(vec![
            "TOTAL".to_string(),
            String::new(),
            String::new(),
            self.total_debit_minor.to_string(),
            self.total_credit_minor.to_string(),
            String::new(),
        ]);
        csv_render(&header, &rows)
    }
}

impl IncomeStatement {
    /// Render as CSV: income rows, expense rows, then summary rows.
    pub fn to_csv(&self) -> String {
        let header = ["section", "account_code", "account_name", "amount_minor"];
        let mut rows: Vec<Vec<String>> = Vec::new();
        for r in &self.income {
            rows.push(vec![
                "income".to_string(),
                r.code.clone(),
                r.name.clone(),
                r.amount_minor.to_string(),
            ]);
        }
        for r in &self.expenses {
            rows.push(vec![
                "expense".to_string(),
                r.code.clone(),
                r.name.clone(),
                r.amount_minor.to_string(),
            ]);
        }
        rows.push(vec![
            "total_income".to_string(),
            String::new(),
            String::new(),
            self.total_income_minor.to_string(),
        ]);
        rows.push(vec![
            "total_expense".to_string(),
            String::new(),
            String::new(),
            self.total_expense_minor.to_string(),
        ]);
        rows.push(vec![
            "net_income".to_string(),
            String::new(),
            String::new(),
            self.net_income_minor.to_string(),
        ]);
        csv_render(&header, &rows)
    }
}

impl BalanceSheet {
    /// Render as CSV: asset/liability/equity rows plus totals and balance flag.
    pub fn to_csv(&self) -> String {
        let header = ["section", "account_code", "account_name", "amount_minor"];
        let mut rows: Vec<Vec<String>> = Vec::new();
        for r in &self.assets {
            rows.push(vec![
                "asset".to_string(),
                r.code.clone(),
                r.name.clone(),
                r.amount_minor.to_string(),
            ]);
        }
        for r in &self.liabilities {
            rows.push(vec![
                "liability".to_string(),
                r.code.clone(),
                r.name.clone(),
                r.amount_minor.to_string(),
            ]);
        }
        for r in &self.equity {
            rows.push(vec![
                "equity".to_string(),
                r.code.clone(),
                r.name.clone(),
                r.amount_minor.to_string(),
            ]);
        }
        rows.push(vec![
            "current_earnings".to_string(),
            String::new(),
            String::new(),
            self.current_earnings_minor.to_string(),
        ]);
        rows.push(vec![
            "total_assets".to_string(),
            String::new(),
            String::new(),
            self.total_assets_minor.to_string(),
        ]);
        rows.push(vec![
            "total_liabilities".to_string(),
            String::new(),
            String::new(),
            self.total_liabilities_minor.to_string(),
        ]);
        rows.push(vec![
            "total_equity_and_earnings".to_string(),
            String::new(),
            String::new(),
            self.total_equity_and_earnings_minor.to_string(),
        ]);
        rows.push(vec![
            "balanced".to_string(),
            String::new(),
            String::new(),
            self.balanced.to_string(),
        ]);
        csv_render(&header, &rows)
    }
}
