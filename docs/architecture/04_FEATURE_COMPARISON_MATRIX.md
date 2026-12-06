# Feature Comparison Matrix

| Field | Value |
|---|---|
| Comparison | YakhshiLedger current vs ERPNext v16.60.0 vs YakhshiLedger 2.0 target |
| Date | 2026-11-20 |
| Status | Research baseline |
| Legend | ✅ implemented · ◐ partial · ✗ absent · ➕ target addition |

Scores describe **capability**, not code quality. A ✅ in YakhshiLedger means the feature exists, even if it uses `Float` or lacks GL integration.

---

## 1. Master data

| # | Feature | YakhshiLedger today | ERPNext | YakhshiLedger 2.0 | Phase | Decision |
|---|---|---|---|---|---|---|
| 1 | Company entity | ✗ singleton `AppSettings` | ✅ multi-company | ➕ `company` table, `company_id` everywhere | 2 | Adopt |
| 2 | Chart of Accounts | ✗ | ✅ tree with root types | ➕ `account` adjacency tree | 3 | Adopt |
| 3 | Project master | ✗ free-text | ◐ task-driven project | ➕ construction project + cost center | 2 | Adopt with construction fields |
| 4 | Cost centers | ✗ | ✅ tree | ➕ `cost_center` scoped to company | 2 | Adopt |
| 5 | Customers | ✗ | ✅ | ➕ client table for project billing | 4 | Adopt (minimal) |
| 6 | Suppliers | ✗ string payee | ✅ | ➕ `supplier` | 5 | Adopt |
| 7 | Employees | ✅ | ◐ via Frappe HR | ✅ preserved | 1–4 | Keep |
| 8 | Contractors | ✅ strong | ✗ (supplier proxy) | ✅ preserved + GL | 4 | Keep |
| 9 | Machinery | ✅ strong | ◐ via Asset | ✅ preserved + asset link | 4 | Keep |
| 10 | Warehouses | ✅ with project string | ✅ tree, company | ✅ + project FK | 5 | Adapt |
| 11 | Items / UoM | ✅ three dimensions | ✅ broad | ✅ preserved | 5 | Keep |
| 12 | Fixed assets | ◐ register only | ✅ full lifecycle | ➕ category, depreciation, disposal | 5 | Adopt |
| 13 | Contracts | ◐ contractor only | ◐ buying/selling | ➕ generic non-contractor contracts | 5 | Extend |

---

## 2. Accounting and finance

| # | Feature | YakhshiLedger today | ERPNext | YakhshiLedger 2.0 | Phase | Decision |
|---|---|---|---|---|---|---|
| 14 | Double-entry GL | ✗ `AccountingEntry` memo | ✅ `GL Entry` | ➕ `journal_entry` + `journal_line` | 3 | Adopt |
| 15 | Debit/credit validation | ✗ | ✅ | ➕ posting engine invariant | 3 | Adopt |
| 16 | Fiscal year / periods | ✗ | ✅ | ➕ `fiscal_year`, `accounting_period` | 3 | Adopt |
| 17 | Opening balances | ✗ | ✅ | ➕ opening journal + reconciliation | 3 | Adopt |
| 18 | Manual journals | ✗ | ✅ | ➕ `journal_entry` types | 3 | Adopt |
| 19 | Expense accrual | ◐ `Expense` only | ✅ invoice/expense | ✅ expense document → GL | 3 | Adapt |
| 20 | Payments / settlement | ◐ contractor + payroll + wallet | ✅ Payment Entry | ➕ unified `payment` + allocation | 3 | Adopt concept |
| 21 | Partial payment | ✅ contractor only | ✅ | ✅ generalized | 3 | Preserve + extend |
| 22 | Advances | ✅ contractor, payroll, employee | ✅ | ✅ preserved + GL | 3–4 | Preserve |
| 23 | AR / AP subledger | ✗ (contractor ledger only) | ✅ | ➕ control accounts + subledgers | 3–5 | Adopt |
| 24 | Aging | ◐ contractor payable | ✅ AR/AP aging | ➕ GL-based aging | 3 | Adopt |
| 25 | Bank accounts / reconciliation | ✗ | ✅ | ➕ bank account + statement import | 5 | Adopt later |
| 26 | Cash accounts | ◐ wallets / employee cash | ✅ | ✅ cash account backed by GL | 3 | Adapt |
| 27 | Financial statements | ✗ | ✅ | ➕ TB, P&L, BS, cash flow | 3 | Adopt |
| 28 | Budgets | ✗ | ✅ cost center/project | ➕ budget + control point | 3–4 | Adopt |
| 29 | Cost center allocation | ✗ | ✅ | ➕ journal line dimension | 3 | Adopt |
| 30 | Project P&L | ◐ aggregation | ◐ project profitability | ➕ GL query by project | 3 | Adopt |
| 31 | Multi-currency | ✗ AFN only | ✅ | ◐ design hooks, defer FX | 6 | Defer |
| 32 | Tax | ◐ strings on expenses | ✅ templates | ◐ hooks only | 6 | Defer |

---

## 3. Construction operations

| # | Feature | YakhshiLedger today | ERPNext | YakhshiLedger 2.0 | Phase | Decision |
|---|---|---|---|---|---|---|
| 33 | Contractor claims | ✅ strong state machine | ✗ | ✅ preserved + GL adapter | 4 | Keep |
| 34 | Retention | ✅ held/released | ✗ | ✅ preserved + liability account | 4 | Keep |
| 35 | Advance recovery | ✅ FIFO, capped | ✗ | ✅ preserved | 4 | Keep |
| 36 | Contract variations | ✅ approved value changes | ◐ change orders | ✅ preserved + audit | 4 | Keep |
| 37 | Payment compliance gate | ✅ documents, authorization | ◐ supplier compliance | ✅ preserved + workflow | 4 | Keep |
| 38 | Contractor ledger | ✅ signed projection | ◐ party ledger | ✅ subledger + GL control | 4 | Keep |
| 39 | Timesheets | ✅ machinery/contractor | ✅ employee tasks | ✅ preserved | 4 | Keep |
| 40 | Machinery daily logs | ✅ strong | ✗ | ✅ preserved | 4 | Keep |
| 41 | Fuel stock and variance | ✅ strong | ✗ | ✅ preserved + GL | 4 | Keep |
| 42 | Machinery supplies | ✅ settlement model | ✗ | ✅ preserved + GL | 5 | Keep |
| 43 | Site inventory | ✅ stock ledger | ✅ warehouse stock | ✅ preserved + GL | 5 | Keep |
| 44 | BOQ / schedule items | ◐ contract schedule | ✗ | ✅ extend schedule items | 4 | Extend |
| 45 | Subcontractor labour | ◐ contractor claims | ✗ | ✅ preserved | 4 | Keep |

---

## 4. Procurement and assets

| # | Feature | YakhshiLedger today | ERPNext | YakhshiLedger 2.0 | Phase | Decision |
|---|---|---|---|---|---|---|
| 46 | Purchase requisition | ✗ | ✅ | ✗ not in v1 | 6 | Defer |
| 47 | Purchase order | ✗ | ✅ | ➕ simple PO | 5 | Adopt |
| 48 | Goods receipt | ◐ manual stock receipt | ✅ | ➕ GRN → stock | 5 | Adopt |
| 49 | Purchase invoice | ✗ | ✅ | ➕ invoice → AP | 5 | Adopt |
| 50 | Three-way match | ✗ | ✅ | ➕ tolerance-based | 5 | Adopt |
| 51 | Supplier payment | ◐ expense payee | ✅ | ➕ payment allocation | 5 | Adopt |
| 52 | Asset categories | ✗ | ✅ | ➕ with GL accounts | 5 | Adopt |
| 53 | Depreciation | ✗ | ✅ | ➕ monthly schedule | 5 | Adopt |
| 54 | Asset disposal | ✗ | ✅ | ➕ gain/loss posting | 5 | Adopt |
| 55 | Maintenance | ◐ asset-linked | ✅ | ✅ + parts consumption | 5 | Extend |

---

## 5. Workflow, security, reporting

| # | Feature | YakhshiLedger today | ERPNext | YakhshiLedger 2.0 | Phase | Decision |
|---|---|---|---|---|---|---|
| 56 | Document lifecycle | ◐ ad-hoc statuses | ✅ docstatus + workflow | ➕ explicit state machines | 2–3 | Adopt |
| 57 | Approval thresholds | ◐ per-entity config | ✅ | ➕ configurable limits | 2 | Adopt |
| 58 | RBAC | ✅ ~80 permissions | ✅ | ✅ preserved in Rust | 1 | Keep + extend |
| 59 | Project-scoped access | ✗ | ◐ user permissions | ➕ project membership | 2 | Adopt |
| 60 | Separation of duties | ◐ approve vs post | ✅ | ➕ distinct permissions | 2 | Adopt |
| 61 | Audit trail | ◐ 87 ad-hoc writes | ✅ version + activity | ➕ append-only audit event | 1 | Adopt |
| 62 | Immutable posting | ◐ `postedAt` guards | ✅ | ➕ DB + service invariants | 3 | Adopt |
| 63 | Reversal | ✅ several modules | ✅ cancel/amend | ✅ universal reversal | 3 | Preserve + unify |
| 64 | Idempotency | ✅ stock/payments | ◐ | ✅ all mutations | 1 | Preserve |
| 65 | Trial balance | ✗ | ✅ | ➕ | 3 | Adopt |
| 66 | GL drill-down | ✗ | ✅ | ➕ | 3 | Adopt |
| 67 | Operational PDF reports | ✅ 42 documents | ✅ | ✅ preserved | 4–6 | Keep |
| 68 | Server-side exports | ✗ client XLSX | ✅ | ➕ worker-generated | 6 | Adopt |
| 69 | Saved report runs | ✗ | ◐ | ➕ optional | 6 | Later |
| 70 | Dashboard | ◐ | ✅ | ✅ preserved + financial KPIs | 3–6 | Extend |

---

## 6. Platform and non-functional

| # | Feature | YakhshiLedger today | ERPNext | YakhshiLedger 2.0 | Phase | Decision |
|---|---|---|---|---|---|---|
| 71 | Database | SQLite dev / Postgres prod | MariaDB/Postgres | ✅ PostgreSQL only | 1 | Replace |
| 72 | Migrations | ✗ `db push` | ✅ patches | ✅ SQLx migrations | 1 | Adopt |
| 73 | Money type | ◐ Float + minor units | Decimal | ✅ minor units + Decimal | 1 | Replace |
| 74 | API contract | ◐ hand-written REST | ◐ generic REST | ✅ OpenAPI from Rust | 1 | Adopt |
| 75 | Auth | ◐ localStorage JWT | ✅ session | ✅ HttpOnly rotating cookies | 1 | Replace |
| 76 | Background jobs | ✗ | ✅ | ✅ worker + outbox | 1 | Adopt |
| 77 | Observability | ✗ | ◐ | ✅ tracing, metrics, request IDs | 1 | Adopt |
| 78 | Tests | ✅ 884 SQLite tests | ✅ | ✅ + Postgres + invariants | 1–6 | Extend |
| 79 | CI/CD | ✗ | ✅ | ✅ GitHub Actions | 0 | Adopt |
| 80 | Multi-tenant SaaS | ✗ | ◐ site-per-tenant | ◐ company scoping now, tenancy later | 6 | Prepare |

---

## 7. Summary scores

| Area | Current | Target | Gap severity |
|---|---|---|---|
| Financial accounting | 15% | 90% | Critical |
| Project control | 30% | 85% | Critical |
| Construction operations | 80% | 90% | Low |
| Procurement | 10% | 70% | High |
| Assets | 35% | 80% | High |
| Inventory | 70% | 90% | Medium |
| Security | 50% | 90% | High |
| Platform | 40% | 90% | High |
| Reporting | 55% | 90% | High |

The construction-operations score is deliberately high: this is the part that must not be lost.

---

## 8. Priority decisions

### Must build before any operational migration

1. Company, project, cost center, fiscal period.
2. Chart of Accounts and opening balances.
3. Journal entry and posting engine.
4. Unified payment and allocation.
5. Trial balance and statements.
6. Audit, idempotency, reversal, period guards.

### Build in the same release as their module

7. Contractor claim GL adapter.
8. Payroll accrual/payment GL.
9. Machinery cost allocation.
10. Fuel and inventory valuation postings.

### Build later

11. Procurement.
12. Asset depreciation.
13. Bank reconciliation.
14. Multi-currency.
15. Tax engines.
16. SaaS tenancy.

---

## 9. Explicit non-goals

- Replacing ERPNext feature-for-feature.
- Manufacturing, MRP, e-commerce, POS, CRM.
- A metadata-driven DocType runtime.
- A generic low-code workflow builder.
- Full statutory payroll for every jurisdiction.
- Multi-currency consolidation in v1.
- Serial/batch tracking without a confirmed operational requirement.

---

## 10. Reading the matrix

When a row says **Adopt concept**, the implementation must be independently designed. When it says **Keep**, the existing behavior is the specification and must be preserved. When it says **Adapt**, the UX or domain model survives but the storage or posting path changes. When it says **Defer**, no v1 work is planned, but the schema should not make the future impossible.
