# Accounting Engine Design

| Field | Value |
|---|---|
| Purpose | Define the single financial posting authority for YakhshiLedger 2.0 |
| Scope | Chart of accounts, journals, posting rules, reversals, periods, budgets, statements |
| Authority | Rust `accounting` module; no other module writes journals or balances |
| Money | `i64` minor units; debit-positive ledger |
| Status | Target design |

---

## 1. Core principle

> Every financial event produces exactly one balanced journal entry. The general ledger is the only source of financial statements.

Operational modules own their documents and state machines. They do not own balances. When an event becomes financial, the module calls the accounting engine with a `JournalCommand` expressed in **account roles**, and the engine:

1. resolves roles to accounts,
2. validates the period and dimensions,
3. enforces debit = credit,
4. writes an immutable journal,
5. updates read models,
6. records audit and outbox events.

```mermaid
flowchart LR
  D[Operational document] -->|post command| P[Posting service]
  P --> V{Validate}
  V -->|fail| E[Problem details]
  V -->|pass| J[(Journal entry + lines)]
  J --> B[Account balance]
  J --> A[Audit event]
  J --> O[Outbox event]
  J --> S[Statements / reports]
```

---

## 2. Invariants

| # | Invariant | Enforcement |
|---|---|---|
| 1 | Total debit = total credit per journal | Service + DB check |
| 2 | Each line has debit xor credit, positive | DB check |
| 3 | A posted journal is immutable | Trigger + service |
| 4 | A source document has at most one journal | Unique `(source_type, source_id)` |
| 5 | Corrections are reversals, not updates | Service |
| 6 | Closed periods reject postings | Period check |
| 7 | Every line has a company and account | `NOT NULL` |
| 8 | Account belongs to the journal’s company | Service |
| 9 | Project and cost center are valid for the company | FK + service |
| 10 | Amounts are integer minor units | Type system |
| 11 | Reversal is equal and opposite | Service |
| 12 | Reversal happens at most once | Unique `reversal_of_id` |
| 13 | Budget is checked before commitment | Service |
| 14 | Subledger balances reconcile to control accounts | Nightly job |
| 15 | Audit and outbox are in the same transaction | Service |

---

## 3. Chart of accounts

### 3.1 Root types

| Root | Normal balance | Examples |
|---|---|---|
| `ASSET` | Debit | Cash, bank, receivable, inventory, fuel inventory, fixed assets, contractor advances |
| `LIABILITY` | Credit | Payable, retention payable, salary payable, loans, tax payable |
| `EQUITY` | Credit | Share capital, retained earnings, opening balance equity |
| `INCOME` | Credit | Contract revenue, billable fuel margin, other income |
| `EXPENSE` | Debit | Construction cost, salaries, fuel, materials, depreciation, maintenance |

### 3.2 Seed chart (v1)

```text
1000  ASSETS
1001  Cash on hand
1002  Bank — operating
1100  Accounts receivable
1110  Contractor advances
1120  Employee advances
1130  Supplier advances
1200  Inventory — materials
1210  Inventory — fuel
1300  Fixed assets
1310  Accumulated depreciation
1400  GR/IR clearing

2000  LIABILITIES
2001  Accounts payable — contractors
2002  Accounts payable — suppliers
2010  Retention payable
2020  Payroll payable
2030  Employee loans
2040  Tax payable

3000  EQUITY
3001  Share capital
3002  Retained earnings
3003  Opening balance equity

4000  INCOME
4001  Contract revenue
4010  Billable fuel income
4090  Other income

5000  EXPENSES
5001  Construction cost — labour
5002  Construction cost — materials
5003  Construction cost — subcontract
5004  Construction cost — machinery
5005  Construction cost — fuel
5010  Salaries and wages
5020  Maintenance
5030  Depreciation
5040  Fuel variance
5050  Inventory adjustment
5090  General and administrative
```

### 3.3 Account roles

Operational modules reference roles:

```rust
pub enum AccountRole {
    Cash,
    Bank,
    AccountsReceivable,
    AccountsPayableContractor,
    AccountsPayableSupplier,
    ExpensePayable,
    ContractorReceivable,
    RetentionPayable,
    ContractorAdvance,
    EmployeeAdvance,
    SupplierAdvance,
    SalaryExpense,
    SalaryPayable,
    EmployeeLoan,
    InventoryMaterials,
    InventoryFuel,
    GrIrClearing,
    FixedAsset,
    AccumulatedDepreciation,
    DepreciationExpense,
    GainOnDisposal,
    LossOnDisposal,
    ConstructionCostLabour,
    ConstructionCostMaterials,
    ConstructionCostSubcontract,
    ConstructionCostMachinery,
    ConstructionCostFuel,
    FuelVariance,
    InventoryAdjustment,
    ContractRevenue,
    BillableFuelIncome,
    OpeningBalanceEquity,
    RetainedEarnings,
    FxGain,
    FxLoss,
}
```

`company_account_default` maps roles to accounts. Changing a mapping affects future postings only; posted journals keep their account IDs.

---

## 4. Journal lifecycle

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> POSTED: post
  DRAFT --> DISCARDED: discard
  POSTED --> REVERSED: reverse
  REVERSED --> [*]
  DISCARDED --> [*]
```

Rules:

- Draft journals are invisible to statements.
- Posting is a single transaction.
- Posted journals cannot be edited or deleted.
- Reversal creates a new journal with opposite lines and a link.
- A reversed journal remains visible.
- Reversal requires a reason and permission.

---

## 5. Posting algorithm

```rust
pub async fn post(
    &self,
    tx: &mut Transaction<'_, Postgres>,
    actor: &AuthUser,
    cmd: JournalCommand,
) -> Result<PostedJournal, AccountingError> {
    // 1. Structural validation
    if cmd.lines.len() < 2 {
        return Err(AccountingError::TooFewLines);
    }

    let mut total_debit = MoneyMinor::ZERO;
    let mut total_credit = MoneyMinor::ZERO;

    for line in &cmd.lines {
        match (line.debit.is_positive(), line.credit.is_positive()) {
            (true, false) => total_debit = total_debit.checked_add(line.debit)?,
            (false, true) => total_credit = total_credit.checked_add(line.credit)?,
            _ => return Err(AccountingError::InvalidLineDirection),
        }
        if line.project_id.is_none() && line.cost_center_id.is_none() {
            return Err(AccountingError::MissingDimension);
        }
    }

    if total_debit != total_credit {
        return Err(AccountingError::Unbalanced { total_debit, total_credit });
    }

    // 2. Context validation
    let period = self.periods.resolve(tx, cmd.company_id, cmd.posting_date).await?;
    if period.status != PeriodStatus::Open {
        return Err(AccountingError::PeriodClosed(period.code));
    }

    // 3. Resolve roles and validate accounts
    let mut resolved = Vec::with_capacity(cmd.lines.len());
    for line in cmd.lines {
        let account = self.defaults.resolve(tx, cmd.company_id, line.account_role).await?;
        if account.company_id != cmd.company_id || !account.is_active || account.is_group {
            return Err(AccountingError::InvalidAccount(account.code));
        }
        resolved.push(line.with_account(account.id));
    }

    // 4. Idempotency and source uniqueness
    if let Some(existing) = self.repo.find_by_source(tx, cmd.source()).await? {
        return Ok(existing); // same payload hash checked by caller
    }

    // 5. Budget check
    self.budget.check(tx, &cmd).await?;

    // 6. Insert
    let journal = self.repo.insert_journal(tx, &cmd, &period, actor).await?;
    self.repo.insert_lines(tx, journal.id, &resolved).await?;

    // 7. Audit and outbox
    self.audit.record(tx, actor, AuditEvent::journal_posted(&journal)).await?;
    self.outbox.emit(tx, "journal.posted", &journal).await?;

    Ok(journal)
}
```

The caller owns the transaction and commits after the source document is updated. If any step fails, everything rolls back.

---

## 6. Posting rules

Notation: **Dr** debit, **Cr** credit. Amounts are minor units.

### 6.1 Expense accrual

When an expense is submitted:

| Line | Account role | Debit | Credit | Dimensions |
|---|---|---|---|---|
| 1 | Expense account by category | amount | — | project, cost center |
| 2 | Employee payable or expense payable | — | amount | project |

If the expense was paid immediately, the payable line is replaced by cash/bank:

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Expense account | amount | — |
| 2 | Cash / bank | — | amount |

Rule: one expense produces one journal. Immediate payment is a settlement, not a second accrual.

### 6.2 Expense payment

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Expense payable | amount | — |
| 2 | Cash / bank | — | amount |

Allocation links the payment to one or more expenses. A payment may be unallocated (advance).

### 6.3 Contractor claim

On claim posting:

| Line | Account role | Debit | Credit | Notes |
|---|---|---|---|---|
| 1 | Construction cost (labour/materials/subcontract/machinery) | gross | — | by project |
| 2 | Contractor payable | — | gross | party = contractor |
| 3 | Contractor payable | retention | — | retention held |
| 4 | Retention payable | — | retention | party = contractor |
| 5 | Contractor payable | advance recovery | — | recovery |
| 6 | Contractor advance | — | advance recovery | asset reduction |

Net effect:

- construction cost = gross,
- contractor payable = gross − retention − recovery,
- retention payable = retention,
- contractor advance = reduced by recovery.

If there are deductions (fuel, materials, penalties), they reduce the payable:

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 7 | Contractor payable | deduction | — |
| 8 | Relevant recovery account (fuel expense, inventory, other income) | — | deduction |

The claim’s `net_minor` equals the final payable movement.

### 6.4 Contractor advance disbursement

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Contractor advance | amount | — |
| 2 | Cash / bank | — | amount |

### 6.5 Contractor payment

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Contractor payable | amount | — |
| 2 | Cash / bank | — | amount |

Payment allocation determines which claims are settled. The GL entry does not need the claim ID per line, but the allocation table does.

### 6.6 Retention release

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Retention payable | amount | — |
| 2 | Contractor payable | — | amount |

Then a normal payment settles the payable. Alternatively, release directly to cash:

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Retention payable | amount | — |
| 2 | Cash / bank | — | amount |

The first form is preferred because it preserves the payment audit trail.

### 6.7 Payroll accrual

For each payroll run, post one journal with lines by project:

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Salary expense | gross by project | — |
| 2 | Salary payable | — | gross |
| 3 | Salary payable | advance offset | — |
| 4 | Employee advance | — | advance offset |
| 5 | Salary payable | loan offset | — |
| 6 | Employee loan | — | loan offset |

Net salary payable = gross − advances − loans.

### 6.8 Payroll payment

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Salary payable | amount | — |
| 2 | Cash / bank | — | amount |

Partial payments are allowed. Total payments cannot exceed net payable.

### 6.9 Inventory receipt

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Inventory materials | value | — |
| 2 | GR/IR clearing or supplier payable | — | value |

If paid immediately, credit cash/bank.

### 6.10 Inventory issue

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Project material cost or machinery cost | value | — |
| 2 | Inventory materials | — | value |

Dimensions: project and cost center. For machinery, the machine’s project.

### 6.11 Inventory adjustment

Gain:

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Inventory materials | gain | — |
| 2 | Inventory adjustment | — | gain |

Loss:

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Inventory adjustment | loss | — |
| 2 | Inventory materials | — | loss |

### 6.12 Fuel purchase

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Inventory fuel | cost | — |
| 2 | Cash / bank or supplier payable | — | cost |

### 6.13 Fuel issue — company machine

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Construction cost fuel | cost | — |
| 2 | Inventory fuel | — | cost |

### 6.14 Fuel issue — billable to contractor

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Contractor receivable (or contractor payable offset) | billed | — |
| 2 | Inventory fuel | — | cost |
| 3 | Billable fuel income | — | billed − cost |

If the recovery is via claim deduction, the receivable is offset against contractor payable at settlement.

### 6.15 Asset acquisition

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Fixed asset | cost | — |
| 2 | Cash / bank or supplier payable | — | cost |

### 6.16 Depreciation

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Depreciation expense | amount | — |
| 2 | Accumulated depreciation | — | amount |

Dimensions: company overhead or project if the asset is dedicated.

### 6.17 Asset disposal

Sale:

| Line | Account role | Debit | Credit |
|---|---|---|---|
| 1 | Cash / bank | proceeds | — |
| 2 | Accumulated depreciation | accumulated | — |
| 3 | Fixed asset | — | cost |
| 4 | Gain on disposal | — | gain (if proceeds + accumulated > cost) |
| 5 | Loss on disposal | loss (if cost > proceeds + accumulated) | — |

### 6.18 Opening balances

| Line | Account role | Debit | Credit |
|---|---|---|---|
| Assets | various asset accounts | total assets | — |
| Liabilities | various liability accounts | — | total liabilities |
| Equity | Opening balance equity | — | plug |

The opening journal must be balanced and posted to the first period. It is the only place a plug is acceptable, and it must be reviewed.

---

## 7. Reversal

```rust
pub async fn reverse(
    &self,
    tx: &mut Transaction<'_, Postgres>,
    actor: &AuthUser,
    journal_id: Uuid,
    reason: String,
) -> Result<PostedJournal, AccountingError> {
    let original = self.repo.lock_posted(tx, journal_id).await?;

    if self.repo.has_reversal(tx, journal_id).await? {
        return Err(AccountingError::AlreadyReversed);
    }

    let period = self.periods.resolve(tx, original.company_id, Utc::now().date_naive()).await?;
    if period.status != PeriodStatus::Open {
        return Err(AccountingError::PeriodClosed(period.code));
    }

    let lines = original.lines.iter().map(|l| JournalLineCommand {
        account_id: l.account_id,
        debit: l.credit,
        credit: l.debit,
        project_id: l.project_id,
        cost_center_id: l.cost_center_id,
        party: l.party.clone(),
        description: Some(format!("Reversal: {}", l.description.unwrap_or_default())),
    }).collect();

    let reversal = self.post(tx, actor, JournalCommand {
        journal_type: JournalType::Reversal,
        posting_date: Utc::now().date_naive(),
        source_type: SourceType::Reversal,
        source_id: journal_id,
        reversal_of_id: Some(journal_id),
        description: reason,
        lines,
        ..original.command()
    }).await?;

    self.repo.mark_reversed(tx, journal_id, reversal.id).await?;
    Ok(reversal)
}
```

Rules:

- Reversal date is today, not the original date, unless a controlled prior-period adjustment is approved.
- Reversal lines are equal and opposite.
- The original remains posted and visible.
- Reversal itself can be reversed only by a new journal, never by editing.
- Source document status becomes `REVERSED`.

---

## 8. Period control

| Status | Posting allowed | Reopen |
|---|---|---|
| `OPEN` | Yes | — |
| `CLOSED` | No | Permission `accounting.period.reopen`, reason, audit |
| `LOCKED` | No | DBA-only, documented emergency |

```rust
pub async fn ensure_open(
    &self,
    tx: &mut Transaction<'_, Postgres>,
    company_id: Uuid,
    date: NaiveDate,
) -> Result<Period, AccountingError> {
    let period = sqlx::query_as!(
        Period,
        r#"
        SELECT id, code, status
        FROM accounting.accounting_period
        WHERE company_id = $1 AND start_date <= $2 AND end_date >= $2
        "#,
        company_id,
        date
    )
    .fetch_optional(tx)
    .await?
    .ok_or(AccountingError::NoPeriod(date))?;

    if period.status != "OPEN" {
        return Err(AccountingError::PeriodClosed(period.code));
    }
    Ok(period)
}
```

No period, no posting. This is deliberate.

---

## 9. Budgets

### 9.1 Model

Budget is defined per project or cost center, per account, per period, with an action:

- `STOP` — reject the transaction.
- `WARN` — allow but emit a warning event.
- `IGNORE` — no check.

### 9.2 Consumption

Budget consumption = posted actuals + open commitments.

- Actuals: sum of posted journal lines for the budget’s account/project/cost center/period.
- Commitments: open purchase orders and approved but unposted claims, if the control point includes them.

### 9.3 Check

```rust
pub async fn check(
    &self,
    tx: &mut Transaction<'_, Postgres>,
    cmd: &JournalCommand,
) -> Result<(), AccountingError> {
    for line in &cmd.lines {
        if line.debit.is_zero() { continue; }

        let Some(budget) = self.repo.find_budget_line(
            tx,
            cmd.company_id,
            line.account_id,
            line.project_id,
            line.cost_center_id,
            cmd.posting_date,
        ).await? else { continue; };

        if budget.control_action == BudgetAction::Ignore { continue; }

        let actual = self.repo.actual_minor(tx, &budget, cmd.posting_date).await?;
        let committed = self.repo.committed_minor(tx, &budget, cmd.posting_date).await?;
        let available = budget.amount_minor - actual - committed;

        if line.debit > available {
            match budget.control_action {
                BudgetAction::Stop => return Err(AccountingError::BudgetExceeded {
                    budget: budget.id,
                    available,
                    requested: line.debit,
                }),
                BudgetAction::Warn => self.outbox.emit(tx, "budget.warning", &budget).await?,
                BudgetAction::Ignore => {}
            }
        }
    }
    Ok(())
}
```

Budget checks run inside the posting transaction, after locking the source document, to avoid two concurrent postings both passing.

---

## 10. Rounding

### 10.1 Rules

- Each document computes in `Decimal` and rounds once to minor units at the line level.
- The sum of rounded lines is the document total.
- If a percentage split produces a residual, assign it explicitly to a designated line (largest remainder or first line).
- Never round the total independently of the lines.
- FX: convert at the document rate, round to company currency, record the rate.
- Report totals sum stored integers; they never re-round.

### 10.2 Allocation residual

```rust
pub fn allocate_minor(total: i64, weights: &[Decimal]) -> Vec<i64> {
    let sum: Decimal = weights.iter().sum();
    let mut out = Vec::with_capacity(weights.len());
    let mut assigned = 0i64;

    for (i, w) in weights.iter().enumerate() {
        if i == weights.len() - 1 {
            out.push(total - assigned);
        } else {
            let part = (Decimal::from(total) * w / sum)
                .round_dp_with_strategy(0, RoundingStrategy::MidpointAwayFromZero);
            let part = part.to_i64().unwrap();
            assigned += part;
            out.push(part);
        }
    }
    out
}
```

The last line absorbs the residual. This guarantees the sum is exact without hidden rounding accounts.

---

## 11. Concurrency and idempotency

### 11.1 Source lock

Every posting service starts with:

```sql
SELECT * FROM contractors.claim WHERE id = $1 FOR UPDATE;
```

This serializes double-submit attempts.

### 11.2 Unique source

```sql
ALTER TABLE accounting.journal_entry
  ADD CONSTRAINT journal_source_unique UNIQUE (source_type, source_id);
```

Even if the lock is bypassed, the database rejects a second journal.

### 11.3 Idempotency key

For API retries:

- client sends `Idempotency-Key`,
- server stores key + request hash + response,
- same key + same hash returns the stored response,
- same key + different hash returns 409,
- keys expire after 24 hours (or per policy).

### 11.4 Concurrency tests

- Two parallel `POST /claim/{id}/post` → one 200, one 409.
- Two parallel payments against the same claim → total paid ≤ net.
- Two parallel stock issues → no negative stock.
- Two parallel depreciation runs → one journal per asset/period.
- Two parallel period closes → one winner.

---

## 12. Financial statements

### 12.1 Trial balance

```sql
SELECT
  a.code,
  a.name,
  a.root_type,
  COALESCE(SUM(jl.debit_minor), 0)  AS debit_minor,
  COALESCE(SUM(jl.credit_minor), 0) AS credit_minor,
  COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance_minor
FROM accounting.account a
LEFT JOIN accounting.journal_line jl ON jl.account_id = a.id
LEFT JOIN accounting.journal_entry je
  ON je.id = jl.journal_id
 AND je.status = 'POSTED'
 AND je.posting_date BETWEEN $2 AND $3
WHERE a.company_id = $1
  AND a.is_group = false
GROUP BY a.id, a.code, a.name, a.root_type
ORDER BY a.code;
```

Assertion: `SUM(debit_minor) = SUM(credit_minor)`.

### 12.2 Income statement

```sql
SELECT
  a.root_type,
  a.code,
  a.name,
  SUM(jl.debit_minor - jl.credit_minor) AS amount_minor
FROM accounting.journal_line jl
JOIN accounting.journal_entry je ON je.id = jl.journal_id
JOIN accounting.account a ON a.id = jl.account_id
WHERE je.company_id = $1
  AND je.status = 'POSTED'
  AND je.posting_date BETWEEN $2 AND $3
  AND a.root_type IN ('INCOME', 'EXPENSE')
GROUP BY a.root_type, a.code, a.name
ORDER BY a.root_type, a.code;
```

Income is presented as credit-positive:

```text
net_income = income_credits − expense_debits
```

### 12.3 Balance sheet

```sql
WITH balances AS (
  SELECT
    a.root_type,
    a.code,
    a.name,
    SUM(jl.debit_minor - jl.credit_minor) AS net_debit_minor
  FROM accounting.journal_line jl
  JOIN accounting.journal_entry je ON je.id = jl.journal_id
  JOIN accounting.account a ON a.id = jl.account_id
  WHERE je.company_id = $1
    AND je.status = 'POSTED'
    AND je.posting_date <= $2
  GROUP BY a.root_type, a.code, a.name
)
SELECT * FROM balances
WHERE root_type IN ('ASSET', 'LIABILITY', 'EQUITY')
ORDER BY root_type, code;
```

Balance sheet equation must hold:

```text
assets = liabilities + equity + (income − expenses)
```

The current-year earnings line is derived, not posted, until the year is closed.

### 12.4 Project P&L

```sql
SELECT
  p.code,
  p.name,
  SUM(CASE WHEN a.root_type = 'INCOME' THEN jl.credit_minor - jl.debit_minor ELSE 0 END) AS income_minor,
  SUM(CASE WHEN a.root_type = 'EXPENSE' THEN jl.debit_minor - jl.credit_minor ELSE 0 END) AS expense_minor
FROM accounting.journal_line jl
JOIN accounting.journal_entry je ON je.id = jl.journal_id
JOIN accounting.account a ON a.id = jl.account_id
JOIN projects.project p ON p.id = jl.project_id
WHERE je.company_id = $1
  AND je.status = 'POSTED'
  AND je.posting_date BETWEEN $2 AND $3
GROUP BY p.id, p.code, p.name;
```

Profit = income − expense.

### 12.5 General ledger drill-down

```sql
SELECT
  je.journal_no,
  je.posting_date,
  je.journal_type,
  je.description,
  jl.debit_minor,
  jl.credit_minor,
  jl.project_id,
  jl.party_type,
  jl.party_id
FROM accounting.journal_line jl
JOIN accounting.journal_entry je ON je.id = jl.journal_id
WHERE jl.account_id = $1
  AND je.posting_date BETWEEN $2 AND $3
  AND je.status = 'POSTED'
ORDER BY je.posting_date, je.journal_no, jl.line_no;
```

---

## 13. Subledger reconciliation

| Subledger | Control account | Check |
|---|---|---|
| Contractor payable | AP — contractors | Sum of open claims − payments = GL balance |
| Retention | Retention payable | Sum of held − released = GL balance |
| Contractor advances | Contractor advances | Sum of unrecovered advances = GL balance |
| Payroll | Salary payable | Net payable − paid = GL balance |
| Employee advances/loans | Employee advance/loan | Open balances = GL balance |
| Inventory | Inventory materials | Valuation = GL balance |
| Fuel | Inventory fuel | Valuation = GL balance |
| Supplier AP | AP — suppliers | Open invoices − payments = GL balance |

Nightly job writes a reconciliation result. Differences above tolerance alert finance and block period close.

---

## 14. Worked example: contractor claim

Input:

- Gross work: AFN 1,000,000
- Retention: 10% = 100,000
- Advance outstanding: 200,000; recovery 25% = 50,000
- Fuel deduction: 20,000
- Net payable: 1,000,000 − 100,000 − 50,000 − 20,000 = 830,000

Journal:

| # | Account | Debit | Credit |
|---|---|---|---|
| 1 | Construction cost — subcontract | 1,000,000 | |
| 2 | Contractor payable | | 1,000,000 |
| 3 | Contractor payable | 100,000 | |
| 4 | Retention payable | | 100,000 |
| 5 | Contractor payable | 50,000 | |
| 6 | Contractor advance | | 50,000 |
| 7 | Contractor payable | 20,000 | |
| 8 | Fuel expense / recovery | | 20,000 |

Totals: debit 1,170,000; credit 1,170,000.

Payable movement: 1,000,000 − 100,000 − 50,000 − 20,000 = 830,000.

Payment of 830,000:

| # | Account | Debit | Credit |
|---|---|---|---|
| 1 | Contractor payable | 830,000 | |
| 2 | Bank | | 830,000 |

Final contractor payable for this claim: 0.

---

## 15. Error codes

| Code | HTTP | Meaning |
|---|---|---|
| `ACCOUNTING_UNBALANCED` | 422 | Debit ≠ credit |
| `ACCOUNTING_INVALID_LINE` | 422 | Debit and credit both set or both zero |
| `ACCOUNTING_MISSING_DIMENSION` | 422 | No project or cost center |
| `ACCOUNTING_PERIOD_CLOSED` | 409 | Period not open |
| `ACCOUNTING_NO_PERIOD` | 409 | No period for date |
| `ACCOUNTING_INVALID_ACCOUNT` | 422 | Account inactive, group, or wrong company |
| `ACCOUNTING_DUPLICATE_SOURCE` | 409 | Source already posted |
| `ACCOUNTING_ALREADY_REVERSED` | 409 | Reversal exists |
| `ACCOUNTING_BUDGET_EXCEEDED` | 409 | Budget STOP |
| `ACCOUNTING_IDEMPOTENCY_MISMATCH` | 409 | Same key, different payload |
| `ACCOUNTING_IMMUTABLE` | 409 | Attempt to edit posted journal |

---

## 16. Acceptance tests

### Unit

- Money arithmetic overflow.
- Rounding residual sums exactly.
- Debit/credit direction validation.
- Reversal line generation.
- Period resolution boundaries.
- Account role resolution.

### Property

- Any generated journal with equal debit/credit passes.
- Any unequal journal fails.
- Reversal of a reversal yields the original net.
- Allocation sums equal the total.
- Retention release never exceeds held.
- Advance recovery never exceeds outstanding.

### Integration

- Post claim → journal balanced → trial balance balanced.
- Double post → 409 and one journal.
- Concurrent post → one journal.
- Closed period → 409.
- Budget STOP → no journal.
- Payment → payable reduced.
- Reversal → net zero and original intact.
- Subledger equals control account.

### Report

- Trial balance debit = credit.
- Balance sheet balances.
- Income statement ties to retained earnings movement.
- Project P&L ties to GL project lines.
- General ledger sums to trial balance.

---

## 17. Conclusion

The accounting engine is intentionally small and strict. It does not know about contractors, payroll, or inventory. It knows about accounts, periods, journals, lines, dimensions, and balance. Operational modules translate their events into that vocabulary.

That separation is what makes the system auditable:

- the domain owns the workflow,
- the accounting engine owns the truth,
- the database enforces the invariants,
- the reports read only the ledger.

Once this engine is in place, every additional module becomes a mapping problem rather than a new financial universe.
