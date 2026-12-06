# Multi-Project Architecture

| Field | Value |
|---|---|
| Purpose | Make project a first-class entity, accounting dimension, and access boundary |
| Scope | Project master, budgets, cost centers, shared resources, project P&L, access, consolidation |
| Status | Target design |
| Current state | No `Project` model; free-text project strings across the schema |

---

## 1. Why this is critical

YakhshiLedger is a construction company system. Construction is project-based by nature:

- revenue is billed per project,
- costs are incurred per project,
- machinery and labour are shared across projects,
- profitability is measured per project,
- access is often restricted per project,
- contracts and claims belong to projects.

Yet the current schema has no project entity. Project is a string:

- `ContractorContract.projectName` (`prisma/schema.prisma:794`)
- `MachineryAssignment.projectName` (`:1384`)
- `Warehouse.projectName` (`:1861`)
- `EmployeeProjectAssignment.project` (`:331`)
- `PayrollLineProjectAllocation.project` (`:396`)
- `StockTransaction.projectId` (`:1972`, documented as free-form)
- `MachinerySupply.projectId` (`:2058`)
- `AssetLog.project` (`:1777`)

Consequences:

- typos create phantom projects,
- renaming breaks history,
- no project-level permissions,
- no project budget,
- no project P&L from a ledger,
- no consolidation,
- shared costs cannot be allocated reliably.

`prisma/schema.prisma:792` explicitly notes that no Project model exists.

---

## 2. Target project model

```mermaid
erDiagram
  COMPANY ||--o{ PROJECT : owns
  PROJECT ||--o{ PROJECT_MEMBER : has
  PROJECT ||--o{ PROJECT_BUDGET : budgets
  PROJECT_BUDGET ||--o{ BUDGET_LINE : contains
  PROJECT ||--o{ COST_CENTER : defaults
  PROJECT ||--o{ RESOURCE_ASSIGNMENT : uses
  PROJECT ||--o{ JOURNAL_LINE : dimensions
  PROJECT ||--o{ CONTRACT : parties
  PROJECT ||--o{ CLAIM : bills
  PROJECT ||--o{ WAREHOUSE : stores
```

### 2.1 Project fields

| Field | Type | Rule |
|---|---|---|
| `id` | UUID | PK |
| `company_id` | UUID | Required |
| `code` | text | Unique per company, immutable after first posting |
| `name` | text | Required |
| `client_id` | UUID | Optional for internal projects |
| `status` | enum | `PLANNED`, `ACTIVE`, `SUSPENDED`, `COMPLETED`, `CLOSED`, `CANCELLED` |
| `start_date` | date | Required for active |
| `end_date` | date | ≥ start |
| `manager_id` | UUID | Project manager |
| `contract_value_minor` | bigint | Approved contract value |
| `currency` | char(3) | Defaults to company currency |
| `default_cost_center_id` | UUID | Required before posting |
| `site_location` | text | Construction site |
| `description` | text | Optional |
| `parent_project_id` | UUID | For phases/subprojects |
| `created_at`, `updated_at`, `version` | | Standard |

### 2.2 Project status

```mermaid
stateDiagram-v2
  [*] --> PLANNED
  PLANNED --> ACTIVE: activate
  ACTIVE --> SUSPENDED: suspend
  SUSPENDED --> ACTIVE: resume
  ACTIVE --> COMPLETED: complete
  COMPLETED --> CLOSED: close books
  ACTIVE --> CANCELLED: cancel
  PLANNED --> CANCELLED
  CLOSED --> [*]
  CANCELLED --> [*]
```

Rules:

- A project cannot be activated without a default cost center and manager.
- `CLOSED` projects reject new postings.
- `COMPLETED` allows closing entries only.
- Code is immutable once a journal references the project.
- Deleting a project is forbidden; archive instead.

---

## 3. Project as an accounting dimension

Every financial journal line carries `project_id` unless it is explicitly company overhead.

```mermaid
flowchart LR
  J[Journal line] --> A[Account]
  J --> P[Project]
  J --> CC[Cost center]
  J --> PA[Party]
  P --> PP[Project P&L]
  CC --> DEPT[Department P&L]
  A --> FS[Financial statements]
```

### 3.1 Mandatory dimension rule

| Transaction type | Project required? | Fallback |
|---|---|---|
| Contractor claim | Yes | — |
| Project expense | Yes | — |
| Payroll allocation | Yes, split | Company overhead project |
| Inventory issue to site | Yes | — |
| Machinery timesheet | Yes | Machine’s project |
| Fuel issue to machine | Yes | Machine’s project |
| Company rent | No | Company overhead cost center |
| Depreciation — dedicated asset | Yes | Project |
| Depreciation — shared asset | No | Shared cost center, allocated |
| Opening balance | Yes for project assets/liabilities | Company |

A dedicated `OVERHEAD` project is created per company for costs that cannot be attributed. Reports show it separately. This is better than allowing nulls that hide costs.

### 3.2 Cost centers

- Company-level cost center tree.
- Each project gets a default cost center, optionally a subtree.
- Shared cost centers (plant, workshop, administration) can be allocated to projects.
- Cost center and project are independent dimensions; a line can have both.
- Cost center hierarchy supports roll-up reporting.

```text
Company
├── Administration
├── Plant & Equipment
├── Projects
│   ├── PRJ-001 — Ring Road
│   │   ├── Earthworks
│   │   ├── Pavement
│   │   └── Structures
│   └── PRJ-002 — Office Build
└── Shared Services
```

---

## 4. Budgets

### 4.1 Structure

- One approved budget version per project per period.
- Lines by account and optional cost center.
- Control action per line: `STOP`, `WARN`, `IGNORE`.
- Control points:
  - claim submission,
  - expense submission,
  - purchase order approval,
  - goods receipt,
  - journal posting.

### 4.2 Budget vs actual

```text
available = budget
          − posted actuals
          − open commitments
```

Commitments include:

- approved purchase orders not yet received/invoiced,
- approved contractor claims not yet posted,
- approved but unposted expenses.

### 4.3 Project budget view

| Column | Source |
|---|---|
| Budget | `budget_line.amount_minor` |
| Actual | posted GL debit − credit for expense accounts |
| Committed | open POs + approved unposted claims |
| Available | budget − actual − committed |
| Variance % | (actual + committed) / budget |
| Forecast | actual + committed + remaining estimate |

The forecast column requires a manual estimate or a simple burn-rate projection; it is not derived from GL alone.

### 4.4 Revision

- Budget versions are immutable once approved.
- A revision creates a new version and supersedes the old one.
- Actuals are never rewritten.
- Reports can compare versions.

---

## 5. Shared resources

Construction projects share people, machines, warehouses, and fuel. The model must support both direct assignment and allocation.

### 5.1 Employees

Current: `EmployeeProjectAssignment` with a free-text project and dates.

Target:

```sql
CREATE TABLE projects.resource_assignment (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    resource_type   TEXT NOT NULL CHECK (resource_type IN ('EMPLOYEE','MACHINERY','WAREHOUSE','VEHICLE')),
    resource_id     UUID NOT NULL,
    project_id      UUID NOT NULL REFERENCES projects.project(id),
    allocation_pct  NUMERIC(9,6) NOT NULL CHECK (allocation_pct > 0 AND allocation_pct <= 100),
    start_date      DATE NOT NULL,
    end_date        DATE,
    source          TEXT NOT NULL DEFAULT 'MANUAL',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (end_date IS NULL OR end_date >= start_date)
);
```

Rules:

- An employee’s concurrent allocations should not exceed 100% for the same period; warn or block based on policy.
- Payroll allocation can override the default assignment for a period.
- Allocation percentages must sum to 100% at payroll posting; residual assigned explicitly.
- Historical assignments are preserved; no deletion.

### 5.2 Machinery

Current: `MachineryAssignment.projectName` and `Timesheet`.

Target:

- `machinery.assignment` with `project_id`, start/end, operator, contract.
- `machinery.daily_log` with `project_id` (the project the machine worked for that day).
- `machinery.timesheet` with `project_id` and rate snapshot.
- Machine cost posts to the project of the timesheet.
- Idle time can be allocated by a rule (e.g., to the project with the most hours that day) or remain in a shared pool.

### 5.3 Warehouses

Current: `Warehouse.projectName`.

Target:

- `warehouse.project_id` nullable.
- Site warehouses belong to one project.
- Main warehouses are shared.
- Issues from a shared warehouse to a project carry the project on the stock ledger row.
- Transfers between project warehouses preserve project dimensions.

### 5.4 Fuel

Current: fuel tank is an `Asset`, usage has machinery/contractor links.

Target:

- Fuel tank has `project_id` nullable (site tank vs main tank).
- Fuel issue carries the project of the machine or the explicit project.
- Billable fuel to a contractor carries the project for revenue/margin reporting.

### 5.5 Shared cost allocation

Some costs cannot be assigned directly:

- head office rent,
- workshop overhead,
- insurance,
- shared equipment depreciation.

Options:

1. **Direct cost center** — leave in shared cost center; project P&L excludes it; company P&L includes it.
2. **Allocation journal** — monthly journal that debits projects and credits the shared cost center, using a driver (revenue, labour hours, machine hours).
3. **Activity-based rate** — machine hourly rate includes overhead; charges projects through timesheets.

Recommendation: support (1) in v1, (2) as a controlled monthly allocation document, and (3) through machinery rates where appropriate. Never allocate silently in reports; allocations must be journals.

---

## 6. Project P&L

### 6.1 Direct project P&L

Reads GL lines with `project_id`:

```sql
SELECT
  p.code,
  p.name,
  SUM(CASE WHEN a.root_type = 'INCOME' THEN jl.credit_minor - jl.debit_minor ELSE 0 END) AS revenue_minor,
  SUM(CASE WHEN a.root_type = 'EXPENSE' THEN jl.debit_minor - jl.credit_minor ELSE 0 END) AS direct_cost_minor,
  SUM(CASE WHEN a.root_type = 'INCOME' THEN jl.credit_minor - jl.debit_minor ELSE 0 END)
    - SUM(CASE WHEN a.root_type = 'EXPENSE' THEN jl.debit_minor - jl.credit_minor ELSE 0 END) AS margin_minor
FROM accounting.journal_line jl
JOIN accounting.journal_entry je ON je.id = jl.journal_id
JOIN accounting.account a ON a.id = jl.account_id
JOIN projects.project p ON p.id = jl.project_id
WHERE je.company_id = $1
  AND je.status = 'POSTED'
  AND je.posting_date BETWEEN $2 AND $3
GROUP BY p.id, p.code, p.name;
```

### 6.2 Fully loaded project P&L

Add allocated overhead:

```text
fully_loaded_cost = direct_cost + allocated_overhead
```

Allocated overhead comes from allocation journals with `project_id` and a dedicated overhead account. The report shows both direct and fully loaded columns, never mixing them.

### 6.3 Project balance sheet

Useful for large projects:

- cash received,
- receivables,
- advances,
- payables,
- retention,
- inventory at site,
- assets dedicated to the project.

This is a GL query filtered by project, with the caveat that shared assets and cash are not project-specific. Present it as “project-attributed balance,” not a legal entity balance sheet.

### 6.4 Project cash flow

Direct method from journals tagged with project:

- cash receipts from client,
- payments to contractors, suppliers, payroll, machinery, fuel,
- transfers.

Shared cash movements are not attributable unless explicitly allocated.

---

## 7. Project access control

### 7.1 Model

- `project_member(project_id, user_id, role)`.
- Roles: `MANAGER`, `ENGINEER`, `FINANCE`, `VIEWER`.
- A user with `projects.all` can access all projects in the company.
- Otherwise, access is the union of memberships.
- Service methods call `require_project(project_id)`.
- List queries filter by accessible project IDs.
- Reports filter the same way.
- API returns 403 for an inaccessible project, not 404, unless information hiding is required (configurable).

### 7.2 Permissions

| Permission | Scope |
|---|---|
| `projects.view` | View project master |
| `projects.manage` | Create/edit project |
| `projects.members.manage` | Manage members |
| `projects.budget.view` | View budget |
| `projects.budget.manage` | Create/revise budget |
| `projects.budget.approve` | Approve budget |
| `projects.pnl.view` | View P&L |
| `projects.all` | Access all projects in company |

### 7.3 Data scoping

```rust
pub struct ProjectScope {
    all: bool,
    ids: HashSet<Uuid>,
}

impl ProjectScope {
    pub fn allows(&self, project_id: Uuid) -> bool {
        self.all || self.ids.contains(&project_id)
    }

    pub fn filter_sql(&self) -> Option<Vec<Uuid>> {
        if self.all { None } else { Some(self.ids.iter().copied().collect()) }
    }
}
```

Every repository query that touches project-scoped data accepts a `ProjectScope`. This is enforced by code review and tests, not by convention.

---

## 8. Multi-company and consolidation

- Projects belong to one company.
- A project cannot be shared across companies in v1.
- Group reporting can consolidate companies later via a group company and inter-company elimination.
- `company_id` is part of every project key and report filter.
- No cross-company journal lines in v1.

```mermaid
flowchart TD
  G[Group] --> C1[Company A]
  G --> C2[Company B]
  C1 --> P1[Project A1]
  C1 --> P2[Project A2]
  C2 --> P3[Project B1]
  P1 --> R1[Project P&L]
  P2 --> R2[Project P&L]
  P3 --> R3[Project P&L]
  R1 --> CONS[Consolidated report]
  R2 --> CONS
  R3 --> CONS
```

Consolidation requires:

- same base currency or FX translation,
- inter-company elimination,
- consistent CoA mapping,
- group audit.

Defer to Phase 6.

---

## 9. Migration from free-text projects

### 9.1 Extract

Collect distinct project strings from:

- `ContractorContract.projectName`
- `MachineryAssignment.projectName`
- `Warehouse.projectName`
- `EmployeeProjectAssignment.project`
- `PayrollLineProjectAllocation.project`
- `StockTransaction.projectId`
- `MachinerySupply.projectId`
- `AssetLog.project`
- any other text field found by schema search.

### 9.2 Normalize

- Trim, collapse whitespace, case-fold for matching.
- Detect Dari/Arabic variants and transliterations.
- Group obvious duplicates.
- Do not auto-merge ambiguous names.

### 9.3 Map

```sql
CREATE TABLE migration.project_string_map (
    source_table TEXT NOT NULL,
    source_column TEXT NOT NULL,
    raw_value TEXT NOT NULL,
    project_id UUID REFERENCES projects.project(id),
    confidence NUMERIC(5,2),
    reviewed_by UUID,
    reviewed_at TIMESTAMPTZ,
    PRIMARY KEY (source_table, source_column, raw_value)
);
```

- High-confidence exact matches map automatically.
- Ambiguous values go to a review queue.
- Unmapped values map to `UNASSIGNED` and are reported.
- Every financial row must have a project before opening balances are posted.

### 9.4 Backfill

- Add nullable `project_id` columns.
- Backfill in batches.
- Validate counts.
- Add `NOT NULL` only after full mapping.
- Keep the raw string for audit.

### 9.5 Validation

| Check | Expected |
|---|---|
| All distinct strings reviewed | 100% |
| Financial rows with project | 100% |
| Mapped project exists and is active | 100% |
| Unassigned amount | Below tolerance, approved by finance |
| Project P&L vs legacy project cost | Explained variance |

---

## 10. Project lifecycle and accounting

| Stage | Accounting events |
|---|---|
| Planned | Budget draft; no postings |
| Active | Costs, claims, payroll allocation, inventory issues |
| Suspended | No new commitments; existing postings settle |
| Completed | Final claims, retention release, cost accruals |
| Closed | All subledgers zero; final P&L snapshot; no postings |
| Cancelled | Reverse open commitments; write off or transfer costs |

Closing a project:

1. Verify no open purchase orders.
2. Verify all claims posted and paid or written off.
3. Release or forfeit retention per contract.
4. Reconcile inventory at site (transfer or consume).
5. Reconcile project cash and advances.
6. Post final accruals.
7. Snapshot project P&L and balance.
8. Set status `CLOSED`.

---

## 11. Reporting model

| Report | Source | Filters |
|---|---|---|
| Project list | `projects.project` | company, status, manager |
| Project P&L | GL | company, project, period |
| Project budget vs actual | budget + GL + commitments | project, period |
| Project cost detail | GL lines | project, account, date |
| Project cash flow | GL cash lines | project, period |
| Project claim register | claims + GL | project, status |
| Project retention | retention subledger + GL | project |
| Project inventory | stock ledger | project, warehouse |
| Project machinery utilization | timesheets | project, machine |
| Project fuel variance | fuel usage | project, machine |

All financial columns come from the server. No client-side summation.

---

## 12. Data integrity rules

1. A journal line with a project must reference an active project in the same company.
2. A project cannot be deleted if referenced by any journal, claim, contract, stock row, or assignment.
3. A project code cannot change after the first posted journal.
4. A closed project rejects postings.
5. A project budget line must reference an account in the company CoA.
6. Budget actuals are GL-derived, never manually edited.
7. Resource allocations cannot overlap beyond 100% without an explicit override.
8. Cross-project transfers must be journals or stock transfers, not silent edits.
9. Project P&L must reconcile to the sum of its GL lines.
10. Every project-scoped API call enforces project access.

---

## 13. Conclusion

Making project first-class is not a reporting feature. It changes the data model, the ledger, permissions, budgets, and the user experience. It is also the single highest-leverage change for a construction ERP.

The target is:

- one project master per real project,
- one default cost center per project,
- every financial line dimensioned,
- budgets checked at commitment,
- shared resources assigned with effective dates,
- access enforced per project,
- P&L read from the ledger,
- free-text history mapped and preserved.

With that in place, YakhshiLedger can answer the question every construction owner asks: **which projects make money, and why** — with numbers that tie to the balance sheet.
