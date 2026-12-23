# Database Architecture

| Field | Value |
|---|---|
| Target database | PostgreSQL 16+ |
| Migration tool | SQLx migrations for Rust-owned schemas; checked-in Prisma initial migration candidate for `public`; production baseline marking pending |
| Access layer | Rust `sqlx` plus Next.js Prisma client (PostgreSQL) |
| Money | `BIGINT` minor units for posted amounts; `NUMERIC(18,6)` for rates/quantities/FX |
| Tenancy | `company_id` from day one; database-per-tenant or RLS later |
| Status | PostgreSQL-only runtime target; Rust SQLx schemas and Prisma `public` models are distinct and require explicit ownership/cutover mapping |

---

**Current implementation distinction:** PostgreSQL is the only supported engine.
The Rust backend's SQLx migrations own the domain schemas. The Next.js
application currently uses a separate Prisma model in the PostgreSQL
`public` schema. These models are not interchangeable merely because they
share a PostgreSQL database. There is no checked-in Prisma migration baseline;
the SQLx migration history does not establish one. See
`docs/architecture/postgresql-domain-ownership-map.md` before changing
ownership or deploying schema changes.

## 1. Design principles

1. **PostgreSQL only.** No SQLite in development or CI. SQLite hides locking, `NUMERIC`, partial index, and constraint behavior.
2. **Reviewed migrations are the production schema authority.** The candidate Prisma initial migration is checked in and `migrate deploy` is tested on empty disposable PostgreSQL databases. `prisma db push` remains restricted to isolated disposable tests and the existing-schema baseline rehearsal until the real production baseline is approved; no ad hoc production DDL or unreviewed drift.
3. **Module-owned schemas.** Each module owns its tables and exposes views/functions, not cross-module writes.
4. **Company-scoped by default.** Every business table has `company_id`, even when v1 exposes one company.
5. **Immutable financial facts.** Posted journals and stock movements are append-only.
6. **Constraints in the database.** Balance, uniqueness, positive quantity, and state transitions are enforced in SQL where possible.
7. **Money as integer minor units.** Amounts are `BIGINT`; rates and quantities are `NUMERIC`.
8. **No soft-delete for financial data.** Use status and reversal.
9. **Audit in the same transaction.** An audit row is written with the mutation.
10. **Outbox for side effects.** Events are written transactionally and processed by a worker.

---

## 2. Schema layout

```mermaid
flowchart TB
  subgraph core
    company
    users
    roles
    permissions
    audit_event
    outbox_event
    idempotency_key
    attachment
  end
  subgraph projects
    project
    project_member
    cost_center
    project_budget
    budget_line
    resource_assignment
  end
  subgraph accounting
    account
    fiscal_year
    accounting_period
    journal_entry
    journal_line
    account_balance
    company_account_default
  end
  subgraph payments
    payment
    payment_allocation
    bank_account
    cash_account
  end
  subgraph operations
    expense
    contractor
    contractor_contract
    contractor_claim
    contractor_payment
    payroll_run
    payroll_line
    machinery
    fuel_transaction
    stock_ledger
    asset
    purchase_order
    goods_receipt
    purchase_invoice
  end
  company --> projects
  projects --> accounting
  accounting --> payments
  operations --> accounting
```

### Schema names

| Schema | Owner module | Contents |
|---|---|---|
| `core` | core | company, users, roles, permissions, audit, outbox, attachments, sequences |
| `projects` | projects | projects, members, cost centers, budgets, assignments |
| `accounting` | accounting | accounts, periods, journals, balances, defaults |
| `payments` | payments | payments, allocations, bank/cash accounts |
| `expenses` | expenses | expense documents and lines |
| `contractors` | contractors | contractors, contracts, claims, retention, advances |
| `workforce` | workforce | employees, attendance, leave, documents |
| `payroll` | payroll | payroll runs, lines, payments, loans, advances |
| `machinery` | machinery | machines, assignments, daily logs, rates, downtime |
| `fuel` | fuel | fuel transactions, usage, settlements |
| `inventory` | inventory | items, warehouses, stock ledger, valuation, counts |
| `procurement` | procurement | suppliers, POs, receipts, invoices |
| `assets` | assets | assets, categories, depreciation, maintenance |
| `contracts` | contracts | generic leases/service contracts |
| `workflow` | workflow | definitions, instances, transitions |
| `reporting` | reporting | saved views, report runs, snapshots |

Schemas are a documentation and ownership boundary. They do **not** imply separate databases or services.

---

## 3. Naming and type conventions

| Concern | Convention |
|---|---|
| Tables | `snake_case`, singular (`journal_entry`, not `journal_entries`) |
| Primary key | `id UUID PRIMARY KEY DEFAULT gen_random_uuid()` |
| Business key | `code TEXT NOT NULL`, unique per company |
| Company | `company_id UUID NOT NULL REFERENCES core.company(id)` |
| Timestamps | `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at` |
| Actor | `created_by UUID`, `updated_by UUID` |
| Money | `*_minor BIGINT NOT NULL` |
| Quantity | `NUMERIC(18,6)` |
| Rate | `NUMERIC(18,8)` |
| Percentage | `NUMERIC(9,6)` |
| Currency | `CHAR(3)` ISO 4217 |
| Status | Native PostgreSQL enum or `TEXT` + `CHECK` |
| JSON | `JSONB` with a documented shape |
| Soft delete | Not used for financial documents |
| Optimistic locking | `version INTEGER NOT NULL DEFAULT 1` |

### Why minor units

`BIGINT` minor units:

- eliminate binary floating-point error,
- make equality and sum exact,
- match the existing payroll and stock conventions,
- are compact and index well,
- support AFN (2 decimals) and zero-decimal currencies.

`NUMERIC` is used only where fractional precision is real: quantities, rates, percentages, exchange rates.

`FLOAT`/`DOUBLE PRECISION` is forbidden in financial tables. Add a CI check that fails if a migration introduces `FLOAT` in `accounting`, `payments`, `expenses`, `contractors`, `payroll`, `inventory`, or `assets`.

---

## 4. Core schema

Required extensions:

```sql
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
```

`gen_random_uuid()` is built into PostgreSQL 13+, but `pgcrypto` is declared for portability. `citext` is used for case-insensitive email uniqueness.

### 4.1 Company

```sql
CREATE TABLE core.company (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code                TEXT NOT NULL,
    name                TEXT NOT NULL,
    legal_name          TEXT,
    tax_id              TEXT,
    base_currency       CHAR(3) NOT NULL DEFAULT 'AFN',
    country_code        CHAR(2) NOT NULL DEFAULT 'AF',
    timezone            TEXT NOT NULL DEFAULT 'Asia/Kabul',
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE','SUSPENDED','ARCHIVED')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (code)
);
```

### 4.2 Users and roles

```sql
CREATE TABLE core.app_user (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    email           CITEXT NOT NULL,
    password_hash   TEXT NOT NULL,
    full_name       TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'ACTIVE'
                    CHECK (status IN ('ACTIVE','LOCKED','DISABLED')),
    is_super_admin  BOOLEAN NOT NULL DEFAULT false,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, email)
);

CREATE TABLE core.role (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id  UUID NOT NULL REFERENCES core.company(id),
    code        TEXT NOT NULL,
    name        TEXT NOT NULL,
    is_system   BOOLEAN NOT NULL DEFAULT false,
    UNIQUE (company_id, code)
);

CREATE TABLE core.permission (
    code        TEXT PRIMARY KEY,
    module      TEXT NOT NULL,
    description TEXT NOT NULL
);

CREATE TABLE core.role_permission (
    role_id         UUID NOT NULL REFERENCES core.role(id) ON DELETE CASCADE,
    permission_code TEXT NOT NULL REFERENCES core.permission(code),
    PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE core.user_role (
    user_id UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES core.role(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, role_id)
);

CREATE TABLE core.user_permission_override (
    user_id         UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    permission_code TEXT NOT NULL REFERENCES core.permission(code),
    effect          TEXT NOT NULL CHECK (effect IN ('GRANT','DENY')),
    PRIMARY KEY (user_id, permission_code)
);
```

### 4.3 Audit and idempotency

```sql
CREATE TABLE core.audit_event (
    id              BIGSERIAL PRIMARY KEY,
    company_id      UUID NOT NULL REFERENCES core.company(id),
    actor_id        UUID REFERENCES core.app_user(id),
    action          TEXT NOT NULL,
    entity_type     TEXT NOT NULL,
    entity_id       UUID,
    before          JSONB,
    after           JSONB,
    reason          TEXT,
    request_id      TEXT,
    ip_address      INET,
    user_agent      TEXT,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_event_entity_idx ON core.audit_event (company_id, entity_type, entity_id, occurred_at DESC);
CREATE INDEX audit_event_actor_idx ON core.audit_event (company_id, actor_id, occurred_at DESC);

CREATE TABLE core.idempotency_key (
    company_id      UUID NOT NULL REFERENCES core.company(id),
    key             TEXT NOT NULL,
    endpoint        TEXT NOT NULL,
    request_hash    TEXT NOT NULL,
    response_status INTEGER,
    response_body   JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ,
    PRIMARY KEY (company_id, key)
);
```

Audit and idempotency rows are inserted in the same transaction as the business mutation.

### 4.4 Outbox

```sql
CREATE TABLE core.outbox_event (
    id              BIGSERIAL PRIMARY KEY,
    company_id      UUID NOT NULL REFERENCES core.company(id),
    aggregate_type  TEXT NOT NULL,
    aggregate_id    UUID NOT NULL,
    event_type      TEXT NOT NULL,
    payload         JSONB NOT NULL,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at    TIMESTAMPTZ,
    attempts        INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT
);
CREATE INDEX outbox_pending_idx ON core.outbox_event (occurred_at) WHERE processed_at IS NULL;
```

---

## 5. Projects schema

```sql
CREATE TABLE projects.project (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    code                TEXT NOT NULL,
    name                TEXT NOT NULL,
    client_id           UUID,
    status              TEXT NOT NULL DEFAULT 'PLANNED'
                        CHECK (status IN ('PLANNED','ACTIVE','SUSPENDED','COMPLETED','CLOSED','CANCELLED')),
    start_date          DATE,
    end_date            DATE,
    manager_id          UUID REFERENCES core.app_user(id),
    contract_value_minor BIGINT NOT NULL DEFAULT 0,
    currency            CHAR(3) NOT NULL,
    default_cost_center_id UUID,
    description         TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, code),
    CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);

CREATE TABLE projects.project_member (
    project_id  UUID NOT NULL REFERENCES projects.project(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES core.app_user(id),
    role        TEXT NOT NULL CHECK (role IN ('MANAGER','ENGINEER','FINANCE','VIEWER')),
    PRIMARY KEY (project_id, user_id)
);

CREATE TABLE projects.cost_center (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id  UUID NOT NULL REFERENCES core.company(id),
    parent_id   UUID REFERENCES projects.cost_center(id),
    code        TEXT NOT NULL,
    name        TEXT NOT NULL,
    is_group    BOOLEAN NOT NULL DEFAULT false,
    status      TEXT NOT NULL DEFAULT 'ACTIVE',
    UNIQUE (company_id, code)
);

CREATE TABLE projects.project_budget (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    project_id      UUID NOT NULL REFERENCES projects.project(id),
    version_no      INTEGER NOT NULL,
    status          TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','APPROVED','CLOSED','SUPERSEDED')),
    period_start    DATE NOT NULL,
    period_end      DATE NOT NULL,
    approved_by     UUID REFERENCES core.app_user(id),
    approved_at     TIMESTAMPTZ,
    UNIQUE (project_id, version_no)
);

CREATE TABLE projects.budget_line (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    budget_id           UUID NOT NULL REFERENCES projects.project_budget(id) ON DELETE CASCADE,
    account_id          UUID NOT NULL,
    cost_center_id      UUID REFERENCES projects.cost_center(id),
    amount_minor        BIGINT NOT NULL CHECK (amount_minor >= 0),
    control_action      TEXT NOT NULL DEFAULT 'WARN'
                        CHECK (control_action IN ('STOP','WARN','IGNORE')),
    UNIQUE (budget_id, account_id, cost_center_id)
);
```

Budget consumption is a view over posted journal lines plus open commitments; it is not a stored mutable balance.

---

## 6. Accounting schema

### 6.1 Account

```sql
CREATE TABLE accounting.account (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    parent_id       UUID REFERENCES accounting.account(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    root_type       TEXT NOT NULL
                    CHECK (root_type IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
    account_type    TEXT NOT NULL DEFAULT 'GENERAL'
                    CHECK (account_type IN (
                      'GENERAL','CASH','BANK','RECEIVABLE','PAYABLE','STOCK',
                      'FIXED_ASSET','ACCUMULATED_DEPRECIATION','COST_OF_GOODS_SOLD',
                      'EXPENSE','INCOME','RETAINED_EARNINGS','GR_IR_CLEARING'
                    )),
    is_group        BOOLEAN NOT NULL DEFAULT false,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    normal_balance  TEXT NOT NULL CHECK (normal_balance IN ('DEBIT','CREDIT')),
    currency        CHAR(3),
    UNIQUE (company_id, code),
    CHECK (NOT is_group OR account_type = 'GENERAL')
);
CREATE INDEX account_parent_idx ON accounting.account (company_id, parent_id);
```

`normal_balance` is derived from `root_type` but stored explicitly for reporting clarity.

### 6.2 Company account defaults

```sql
CREATE TABLE accounting.company_account_default (
    company_id      UUID PRIMARY KEY REFERENCES core.company(id),
    cash_account_id UUID NOT NULL REFERENCES accounting.account(id),
    bank_account_id UUID REFERENCES accounting.account(id),
    ar_account_id   UUID NOT NULL REFERENCES accounting.account(id),
    ap_account_id   UUID NOT NULL REFERENCES accounting.account(id),
    expense_payable_account_id UUID REFERENCES accounting.account(id),
    contractor_receivable_account_id UUID REFERENCES accounting.account(id),
    retention_account_id UUID REFERENCES accounting.account(id),
    employee_advance_account_id UUID REFERENCES accounting.account(id),
    salary_expense_account_id UUID NOT NULL REFERENCES accounting.account(id),
    salary_payable_account_id UUID NOT NULL REFERENCES accounting.account(id),
    inventory_account_id UUID REFERENCES accounting.account(id),
    fuel_inventory_account_id UUID REFERENCES accounting.account(id),
    gr_ir_account_id UUID REFERENCES accounting.account(id),
    gain_on_disposal_account_id UUID REFERENCES accounting.account(id),
    loss_on_disposal_account_id UUID REFERENCES accounting.account(id),
    fx_gain_account_id UUID REFERENCES accounting.account(id),
    fx_loss_account_id UUID REFERENCES accounting.account(id),
    retained_earnings_account_id UUID NOT NULL REFERENCES accounting.account(id)
);
```

### 6.3 Fiscal year and periods

```sql
CREATE TABLE accounting.fiscal_year (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id  UUID NOT NULL REFERENCES core.company(id),
    code        TEXT NOT NULL,
    start_date  DATE NOT NULL,
    end_date    DATE NOT NULL,
    status      TEXT NOT NULL DEFAULT 'OPEN'
                CHECK (status IN ('OPEN','CLOSED','LOCKED')),
    UNIQUE (company_id, code),
    CHECK (end_date >= start_date)
);

CREATE TABLE accounting.accounting_period (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    fiscal_year_id  UUID NOT NULL REFERENCES accounting.fiscal_year(id),
    period_no       INTEGER NOT NULL,
    start_date      DATE NOT NULL,
    end_date        DATE NOT NULL,
    status          TEXT NOT NULL DEFAULT 'OPEN'
                    CHECK (status IN ('OPEN','CLOSED','LOCKED')),
    closed_at       TIMESTAMPTZ,
    closed_by       UUID REFERENCES core.app_user(id),
    UNIQUE (fiscal_year_id, period_no),
    CHECK (end_date >= start_date)
);
```

### 6.4 Journal

```sql
CREATE TABLE accounting.journal_entry (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    journal_no      TEXT NOT NULL,
    journal_type    TEXT NOT NULL
                    CHECK (journal_type IN (
                      'MANUAL','OPENING','EXPENSE','PAYMENT','RECEIPT','TRANSFER',
                      'PAYROLL_ACCRUAL','PAYROLL_PAYMENT','CLAIM','RETENTION',
                      'ADVANCE','STOCK','DEPRECIATION','DISPOSAL','CLOSING','REVERSAL'
                    )),
    posting_date    DATE NOT NULL,
    period_id       UUID NOT NULL REFERENCES accounting.accounting_period(id),
    status          TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','POSTED','REVERSED')),
    source_type     TEXT,
    source_id       UUID,
    reversal_of_id  UUID REFERENCES accounting.journal_entry(id),
    description     TEXT NOT NULL,
    currency        CHAR(3) NOT NULL,
    total_debit_minor  BIGINT NOT NULL DEFAULT 0,
    total_credit_minor BIGINT NOT NULL DEFAULT 0,
    posted_at       TIMESTAMPTZ,
    posted_by       UUID REFERENCES core.app_user(id),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, journal_no),
    UNIQUE (source_type, source_id),
    CHECK (status <> 'POSTED' OR total_debit_minor = total_credit_minor)
);

CREATE TABLE accounting.journal_line (
    id              BIGSERIAL PRIMARY KEY,
    journal_id      UUID NOT NULL REFERENCES accounting.journal_entry(id) ON DELETE RESTRICT,
    line_no         INTEGER NOT NULL,
    account_id      UUID NOT NULL REFERENCES accounting.account(id),
    debit_minor     BIGINT NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
    credit_minor    BIGINT NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
    project_id      UUID REFERENCES projects.project(id),
    cost_center_id  UUID REFERENCES projects.cost_center(id),
    party_type      TEXT CHECK (party_type IN ('CONTRACTOR','EMPLOYEE','SUPPLIER','CLIENT')),
    party_id        UUID,
    description     TEXT,
    currency        CHAR(3) NOT NULL,
    fx_rate         NUMERIC(18,8) NOT NULL DEFAULT 1,
    UNIQUE (journal_id, line_no),
    CHECK ((debit_minor > 0 AND credit_minor = 0)
        OR (credit_minor > 0 AND debit_minor = 0))
);
CREATE INDEX journal_line_account_idx ON accounting.journal_line (account_id, journal_id);
CREATE INDEX journal_line_project_idx ON accounting.journal_line (project_id, journal_id);
CREATE INDEX journal_line_party_idx ON accounting.journal_line (party_type, party_id);
```

The `UNIQUE (source_type, source_id)` constraint is the database backstop for exactly-once posting. A source document can have at most one non-reversal journal. Reversal journals use `reversal_of_id` and a distinct source type.

### 6.5 Account balance

Do not store a mutable balance. Use one of:

- aggregate over `journal_line` for reports,
- a materialized monthly `account_balance` refreshed after posting,
- a partitioned rollup for large volumes.

```sql
CREATE MATERIALIZED VIEW accounting.account_balance AS
SELECT
    je.company_id,
    jl.account_id,
    date_trunc('month', je.posting_date)::date AS period_month,
    SUM(jl.debit_minor)  AS debit_minor,
    SUM(jl.credit_minor) AS credit_minor,
    SUM(jl.debit_minor - jl.credit_minor) AS net_debit_minor
FROM accounting.journal_line jl
JOIN accounting.journal_entry je ON je.id = jl.journal_id
WHERE je.status = 'POSTED'
GROUP BY 1,2,3;
```

Refresh concurrently after posting batches; retain journal-level queries for drill-down.

---

## 7. Payments schema

```sql
CREATE TABLE payments.bank_account (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    account_id      UUID NOT NULL REFERENCES accounting.account(id),
    bank_name       TEXT,
    account_number  TEXT,
    iban            TEXT,
    currency        CHAR(3) NOT NULL,
    status          TEXT NOT NULL DEFAULT 'ACTIVE',
    UNIQUE (company_id, code)
);

CREATE TABLE payments.payment (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    payment_no      TEXT NOT NULL,
    direction       TEXT NOT NULL CHECK (direction IN ('PAY','RECEIVE','TRANSFER')),
    party_type      TEXT CHECK (party_type IN ('CONTRACTOR','EMPLOYEE','SUPPLIER','CLIENT','OTHER')),
    party_id        UUID,
    payment_date    DATE NOT NULL,
    cash_account_id UUID NOT NULL REFERENCES accounting.account(id),
    total_minor     BIGINT NOT NULL CHECK (total_minor > 0),
    unallocated_minor BIGINT NOT NULL DEFAULT 0,
    currency        CHAR(3) NOT NULL,
    method          TEXT NOT NULL,
    reference       TEXT,
    status          TEXT NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','POSTED','REVERSED')),
    journal_id      UUID REFERENCES accounting.journal_entry(id),
    idempotency_key TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (company_id, payment_no),
    UNIQUE (company_id, idempotency_key)
);

CREATE TABLE payments.payment_allocation (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id          UUID NOT NULL REFERENCES payments.payment(id) ON DELETE CASCADE,
    target_type         TEXT NOT NULL CHECK (target_type IN ('EXPENSE','CLAIM','PAYROLL','INVOICE','ADVANCE')),
    target_id            UUID NOT NULL,
    amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
    UNIQUE (payment_id, target_type, target_id)
);

ALTER TABLE payments.payment_allocation
  ADD CONSTRAINT payment_allocation_not_over
  CHECK (amount_minor > 0);
```

The allocation total must equal `total_minor − unallocated_minor`, enforced in the service inside the transaction. A deferred constraint trigger can enforce it in SQL if desired.

---

## 8. Operations schema highlights

### 8.1 Contractor claim

```sql
CREATE TABLE contractors.claim (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id          UUID NOT NULL REFERENCES core.company(id),
    claim_no            TEXT NOT NULL,
    contract_id         UUID NOT NULL,
    project_id          UUID NOT NULL REFERENCES projects.project(id),
    period_start        DATE NOT NULL,
    period_end          DATE NOT NULL,
    status              TEXT NOT NULL DEFAULT 'DRAFT'
                        CHECK (status IN ('DRAFT','SUBMITTED','VERIFIED','FINANCE_REVIEW','POSTED','REJECTED','REVERSED')),
    gross_minor         BIGINT NOT NULL DEFAULT 0,
    retention_minor     BIGINT NOT NULL DEFAULT 0,
    advance_recovery_minor BIGINT NOT NULL DEFAULT 0,
    deductions_minor    BIGINT NOT NULL DEFAULT 0,
    net_minor           BIGINT NOT NULL DEFAULT 0,
    paid_minor          BIGINT NOT NULL DEFAULT 0,
    posted_at           TIMESTAMPTZ,
    posted_by           UUID REFERENCES core.app_user(id),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, claim_no)
);
```

`posted_at` remains the exactly-once guard. The unique journal source is the database backstop.

### 8.2 Stock ledger

```sql
CREATE TABLE inventory.stock_ledger (
    id                  BIGSERIAL PRIMARY KEY,
    company_id          UUID NOT NULL REFERENCES core.company(id),
    item_id             UUID NOT NULL,
    warehouse_id        UUID NOT NULL,
    project_id          UUID REFERENCES projects.project(id),
    movement_type       TEXT NOT NULL
                        CHECK (movement_type IN ('RECEIPT','ISSUE','TRANSFER_OUT','TRANSFER_IN','RETURN','ADJUSTMENT','CONSUMPTION','REVERSAL')),
    quantity            NUMERIC(18,6) NOT NULL,
    direction           SMALLINT NOT NULL CHECK (direction IN (-1,1)),
    unit_cost_minor     BIGINT NOT NULL,
    value_minor         BIGINT NOT NULL,
    quantity_after      NUMERIC(18,6) NOT NULL,
    value_after_minor   BIGINT NOT NULL,
    source_type         TEXT NOT NULL,
    source_id           UUID NOT NULL,
    reversal_of_id      BIGINT REFERENCES inventory.stock_ledger(id),
    idempotency_key     TEXT,
    posted_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (company_id, idempotency_key),
    UNIQUE (reversal_of_id)
);
CREATE INDEX stock_ledger_item_idx ON inventory.stock_ledger (company_id, item_id, warehouse_id, id DESC);
```

`quantity_after` and `value_after_minor` are running balances written under a row lock. They support fast reconciliation. The authoritative quantity is still the sum of the ledger.

---

## 9. Index strategy

| Table | Index | Reason |
|---|---|---|
| `journal_entry` | `(company_id, posting_date)` | Period reports |
| `journal_entry` | `(company_id, status, posting_date)` | Unposted/period close |
| `journal_line` | `(account_id, journal_id)` | Trial balance |
| `journal_line` | `(project_id, journal_id)` | Project P&L |
| `journal_line` | `(party_type, party_id)` | Subledger |
| `audit_event` | `(company_id, entity_type, entity_id, occurred_at DESC)` | Entity history |
| `outbox_event` | partial `(occurred_at) WHERE processed_at IS NULL` | Worker poll |
| `stock_ledger` | `(company_id, item_id, warehouse_id, id DESC)` | Balance replay |
| `claim` | `(company_id, status, project_id)` | Work queue |
| `payment` | `(company_id, party_type, party_id, payment_date)` | Party ledger |
| `idempotency_key` | primary `(company_id, key)` | Retry safety |

Partial indexes are used for active rows. Avoid indexing low-cardinality status columns alone.

---

## 10. Constraints and invariants

Database-level:

- `journal_entry` posted rows must balance.
- `journal_line` must have exactly one of debit/credit.
- `journal_entry (source_type, source_id)` unique.
- `journal_line` debit and credit non-negative.
- `account (company_id, code)` unique.
- `project (company_id, code)` unique.
- `stock_ledger` reversal unique.
- `payment_allocation` amount positive.
- All financial tables have `company_id NOT NULL`.

Service-level (inside transaction):

- Period is open.
- Account belongs to company.
- Project access is allowed.
- Budget check passes.
- Source document is in a postable state.
- Subledger balance does not go negative where prohibited.
- Reversal does not exceed original.
- Idempotency hash matches.

Trigger-level (optional):

- Deferred constraint trigger that allocation totals match payment totals.
- Trigger that prevents `UPDATE`/`DELETE` on posted `journal_entry` and `journal_line` except status transition to `REVERSED`.
- Trigger that stamps `posted_at` when status becomes `POSTED`.

---

## 11. Migration strategy

```mermaid
flowchart LR
  M1[0001 core] --> M2[0002 projects]
  M2 --> M3[0003 accounting]
  M3 --> M4[0004 payments]
  M4 --> M5[0005 expenses]
  M5 --> M6[0006 contractors]
  M6 --> M7[0007 workforce payroll]
  M7 --> M8[0008 machinery fuel]
  M8 --> M9[0009 inventory]
  M9 --> M10[0010 procurement]
  M10 --> M11[0011 assets]
  M11 --> M12[0012 reporting views]
```

Rules:

- One migration per logical change.
- Forward-only; no down migrations in production.
- Every migration is reviewed and tested on a production-like snapshot.
- Data migrations are separate from schema migrations.
- Large backfills run in batches with progress and resumability.
- Destructive changes require a deprecation window and a backup.

### Legacy-to-target mapping

| Legacy `prisma/schema.prisma` | Target |
|---|---|
| `AppSettings` | `core.company` + settings JSON |
| free-text project fields | `projects.project` + mapping table |
| `Expense` | `expenses.expense` + journal |
| `AccountingEntry` | not migrated as a ledger; source events migrated |
| `Wallet`, `WalletTransaction` | cash account + journal |
| `EmployeeCashAccount` | employee advance subledger + journal |
| `Contractor*` | `contractors.*` with same IDs preserved where possible |
| `Payroll*` | `payroll.*` with minor units preserved |
| `StockTransaction` | `inventory.stock_ledger` |
| `InventoryBalance` | derived, not migrated as truth |
| `FuelTransaction` | `fuel.transaction` |
| `Asset` | `assets.asset` + optional machinery link |
| `AuditLog` | `core.audit_event` |

IDs: preserve legacy IDs where they are UUIDs. Otherwise create a `legacy_id` column and a mapping table. Never reuse a business number.

---

## 12. Opening balances

The legacy system has no ledger, so there is no “ledger opening balance” to migrate. Construct one:

1. Migrate contractors, employees, suppliers, projects, items, warehouses, assets.
2. Reconcile each subledger:
   - contractor payable and retention,
   - employee advances and loans,
   - payroll payable,
   - inventory quantity and value,
   - fuel quantity and value,
   - fixed assets at cost and accumulated depreciation (estimate if unavailable),
   - cash and bank balances.
3. Post one opening journal per company:
   - Dr assets (cash, bank, inventory, fuel, fixed assets, receivables),
   - Cr liabilities (contractor payable, retention, payroll payable, loans),
   - Cr equity (opening balance equity).
4. The equity line is the plug. It must be reviewed and signed off.
5. Lock the opening period.

```mermaid
flowchart TD
  S1[Contractor subledger] --> R[Reconciliation]
  S2[Payroll subledger] --> R
  S3[Inventory] --> R
  S4[Fuel] --> R
  S5[Assets] --> R
  S6[Cash and bank] --> R
  R --> O[Opening journal]
  O --> E[Equity plug]
  E --> L[Lock period]
```

Do not post legacy `AccountingEntry` rows as journals. They are memo amounts with no counter-account and would create an unbalanced ledger.

---

## 13. Multi-company and future tenancy

- `company_id` is mandatory on every business table.
- Unique business keys are scoped by company: `(company_id, code)`, `(company_id, email)`.
- Account codes are per company.
- Fiscal years are per company.
- Reports filter by company.
- Inter-company transactions are out of scope for v1.
- For SaaS, two options:
  - **database per tenant** (simplest isolation, harder operations),
  - **shared database with `tenant_id` + RLS** (harder schema, easier operations).

Recommendation: company-scoped schema now; choose tenancy at Phase 6 based on customer count and compliance requirements. Do not add `tenant_id` until the isolation model is decided, but never assume a single company in queries.

---

## 14. Backup, retention, and audit

- PostgreSQL continuous archiving (WAL) plus daily base backup.
- Point-in-time recovery tested monthly.
- Financial tables retained indefinitely; no hard delete.
- Audit events retained for the statutory period (to be confirmed by counsel).
- Attachments stored in S3/MinIO with checksum and immutable object lock.
- Restore drill required before go-live and quarterly thereafter.

---

## 15. Data integrity checklist

| Check | Frequency |
|---|---|
| Journal debit = credit | Every posting; nightly full scan |
| Trial balance sums to zero | Daily |
| Subledger = GL control | Daily |
| Stock ledger sum = valuation running balance | Daily |
| No negative stock | Every transaction |
| No duplicate source journal | Constraint + nightly |
| No posting in closed period | Constraint + nightly |
| No orphan journal lines | Nightly |
| No `FLOAT` columns in financial schemas | CI |
| No missing `company_id` | CI + nightly |
| Idempotency replay matches response | Tests + production monitor |

---

## 16. Summary

The database is where financial correctness becomes real. The target schema is deliberately conventional: company, accounts, periods, journals, lines, payments, allocations, and operational subledgers, all company-scoped and all connected to a single double-entry ledger.

The most important constraints are not performance features; they are correctness features:

- one journal per source document,
- balanced posted journals,
- one debit or credit per line,
- open periods only,
- immutable posted rows,
- subledgers tied to control accounts.

Those constraints turn YakhshiLedger from a reporting system into an accountable ERP.
