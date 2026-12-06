//! Shared domain primitives: journal types, account roles, parties, periods,
//! document statuses, and audit actions.

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// The accounting boundary. Every business table references a company.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct CompanyId(pub Uuid);

/// A type-safe party reference used on journal lines.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PartyRef {
    Contractor(Uuid),
    Employee(Uuid),
    Supplier(Uuid),
    Client(Uuid),
    Other(Uuid),
}

/// Direction of a stock movement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MovementDirection {
    In,
    Out,
}

/// Status of an accounting period.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PeriodStatus {
    Open,
    Closed,
    Locked,
}

/// Type of journal entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum JournalType {
    Manual,
    Opening,
    Expense,
    Payment,
    Receipt,
    Transfer,
    PayrollAccrual,
    PayrollPayment,
    Claim,
    Retention,
    Advance,
    Stock,
    Depreciation,
    Disposal,
    Closing,
    Reversal,
}

/// Action taken on a document lifecycle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DocumentAction {
    Draft,
    Submit,
    Verify,
    Approve,
    Post,
    Reject,
    Reverse,
    Pay,
    Close,
}

/// Budget control action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BudgetAction {
    Stop,
    Warn,
    Ignore,
}

/// How a journal line names its account: by stable role or by concrete id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AccountSelector {
    Role(yl_core::account_role::AccountRole),
    Account(Uuid),
}

/// A single journal line command expressed in account roles (preferred) or a
/// concrete account id (used by operational documents that pick an account).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JournalLineCommand {
    pub account: AccountSelector,
    pub debit: yl_core::MoneyMinor,
    pub credit: yl_core::MoneyMinor,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub party: Option<PartyRef>,
    pub description: Option<String>,
}

impl JournalLineCommand {
    pub fn debit(
        account_role: yl_core::account_role::AccountRole,
        amount: yl_core::MoneyMinor,
    ) -> Self {
        Self::debit_selector(AccountSelector::Role(account_role), amount)
    }

    pub fn credit(
        account_role: yl_core::account_role::AccountRole,
        amount: yl_core::MoneyMinor,
    ) -> Self {
        Self::credit_selector(AccountSelector::Role(account_role), amount)
    }

    pub fn debit_account(account_id: Uuid, amount: yl_core::MoneyMinor) -> Self {
        Self::debit_selector(AccountSelector::Account(account_id), amount)
    }

    pub fn credit_account(account_id: Uuid, amount: yl_core::MoneyMinor) -> Self {
        Self::credit_selector(AccountSelector::Account(account_id), amount)
    }

    fn debit_selector(account: AccountSelector, amount: yl_core::MoneyMinor) -> Self {
        Self {
            account,
            debit: amount,
            credit: yl_core::MoneyMinor::ZERO,
            project_id: None,
            cost_center_id: None,
            party: None,
            description: None,
        }
    }

    fn credit_selector(account: AccountSelector, amount: yl_core::MoneyMinor) -> Self {
        Self {
            account,
            debit: yl_core::MoneyMinor::ZERO,
            credit: amount,
            project_id: None,
            cost_center_id: None,
            party: None,
            description: None,
        }
    }

    pub fn with_dimensions(mut self, project_id: Option<Uuid>, cost_center_id: Option<Uuid>) -> Self {
        self.project_id = project_id;
        self.cost_center_id = cost_center_id;
        self
    }

    pub fn with_party(mut self, party: Option<PartyRef>) -> Self {
        self.party = party;
        self
    }

    pub fn with_description(mut self, description: impl Into<String>) -> Self {
        self.description = Some(description.into());
        self
    }
}

/// A full journal command issued by an operational module.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JournalCommand {
    pub company_id: Uuid,
    pub journal_type: JournalType,
    pub posting_date: chrono::NaiveDate,
    pub source_type: String,
    pub source_id: Uuid,
    pub reversal_of_id: Option<Uuid>,
    pub description: String,
    pub currency: yl_core::Currency,
    pub lines: Vec<JournalLineCommand>,
}

/// Re-export money type for convenience.
pub use yl_core::MoneyMinor;
