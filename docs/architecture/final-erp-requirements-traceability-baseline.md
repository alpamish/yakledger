# Final YakLedger + NextErp requirements traceability baseline

**Status:** Baseline captured from established project requirements; not yet signed off as exhaustive  
**Purpose:** Link final ERP business behaviors to data-model implications and testable acceptance evidence before logical ERD approval.

This is a target-product requirements artifact. It does not claim that every listed behavior is already implemented, nor does it authorize replacing the current working implementation.

## 1. Construction and finance requirements

| ID | Requirement / preserved behavior | Target data-model implication | Acceptance evidence required |
|---|---|---|---|
| FIN-01 | Expenses support construction categories, including fuel and salary | Expense header/lines, category catalogue, dimensions, source links, approval and posting state | Create/edit/approve/post tests; reports reconcile to ledger |
| FIN-02 | Contractor claims support submission, verification, finance review, approval, retention, deductions, advances, and settlement | Contract, claim, claim lines, workflow events, retention, recovery, payment allocations, contractor subledger | State-transition matrix; claim posts liability exactly once; reversal tests |
| FIN-03 | Claim `postedAt` is an exactly-once posting marker | Unique posting source key / posting batch and atomic claim-to-ledger transaction | Concurrent duplicate-post test; replay returns original result |
| FIN-04 | Contractor ledger sign convention is consistent | Documented debit/credit or signed-balance convention; immutable ledger rows | Property tests for every event type and reconciliation against source documents |
| FIN-05 | Contractor receivable rule: amounts below AFN 1,000, including negative balances, adjust to zero; amounts at or above AFN 1,000 remain unchanged | Explicit, versioned settlement/business rule; retain pre-adjustment and applied amount | Boundary tests for negative, 0, 999.99, 1,000, and above; currency policy must define precision |
| FIN-06 | Contractor advances and recoveries must not be deducted twice | Advance principal, disbursement, recovery allocation, and settlement links | Repeated claim/recovery and reversal tests |
| FIN-07 | Budget controls support STOP, WARN, and IGNORE | Budget, budget line, policy, reservation/commit, actual, variance, override audit | Concurrent approval test; each mode tested against period/account/cost-center/project dimensions |
| FIN-08 | Budget actuals and variance must agree with posted expenses and journals | One authoritative posting source; reconciled budget actual projection | Posted expense, journal dimensions, budget actuals, and variance agree in integration tests |
| FIN-09 | Financial corrections preserve history | Reversal/adjustment entries linked to original posting; no silent rewrite | Posted-record immutability and reversal audit tests |
| FIN-10 | AFN money calculations must be exact | Central currency precision/rounding policy and fixed-point storage | Boundary/rounding/property tests; no binary floating point in final money model |

## 2. Inventory, assets, fuel, and machinery

| ID | Requirement / preserved behavior | Target data-model implication | Acceptance evidence required |
|---|---|---|---|
| INV-01 | Inventory supports items, warehouses, receipts, issues, transfers, and adjustments | Item/unit, warehouse, stock movement, valuation, document source, project/cost-center dimensions | End-to-end movement tests; quantity reconciliation |
| INV-02 | Negative stock is prohibited | Transactional availability check/locking plus database/service invariant | Concurrent issue test; zero/negative boundary tests |
| INV-03 | Consumable and durable assets are distinct | Item/consumable stock model separate from durable fixed-asset register | Classification, acquisition, issue, depreciation/lifecycle tests |
| INV-04 | Oils, filters, and other consumables can be issued to a machinery/asset with date, usage, and cost | Stock issue linked to machinery/asset, meter/usage record, project, and cost allocation | Trace an item from receipt to issue, machinery usage, and cost report |
| INV-05 | Machinery supply can be charged against contractor payable/work amount or provided free | Explicit supply settlement and contractor deduction/allocation, with free-issue classification | Both settlement paths; no duplicate deduction; claim reconciliation |
| INV-06 | Fuel purchase, issue, and consumption remain traceable and replay-safe | Fuel transaction, stock/usage movements, machinery assignment, expense/payment linkage | Idempotent replay and source-to-ledger reconciliation |
| INV-07 | Machinery assignments and usage are historically traceable | Effective-dated assignments, daily logs, meter readings, downtime and maintenance | Assignment history and meter validation tests |

## 3. HR, payroll, and employees

| ID | Requirement / preserved behavior | Target data-model implication | Acceptance evidence required |
|---|---|---|---|
| HR-01 | Employee records support contracts, positions, salary history, documents, attendance, leave, and project assignments | Employee master plus effective-dated child records and document metadata | Lifecycle and historical-query tests |
| HR-02 | Payroll uses a 31-day monthly basis | Versioned payroll policy and payroll-run snapshot | Month-boundary and proration tests |
| HR-03 | Sick/half attendance is paid at 50%; holiday/off attendance at 100% | Attendance facts separated from policy-derived payable units | Rule tests for each status and combinations |
| HR-04 | Payroll advances and deductions cannot be double-counted | Explicit advance/loan allocations and immutable payroll-run inputs | Recompute, edit, partial payment, and reversal tests |
| HR-05 | Payroll posting and payment are distinct events | Payroll run, payroll lines, payment records, posting batches and ledger references | Approval creates one posting; partial payments reconcile; duplicate payment rejected |
| HR-06 | Payroll project allocation supports project cost attribution | Allocation rows reference actual project IDs and company ownership | Allocation totals equal payroll cost; project reports reconcile |
| HR-07 | Employee and payroll records are privacy-sensitive | Fine-grained permissions, audit trail, retention, scoped document access | Unauthorized read/write tests and audit evidence |

## 4. Projects, tenants, permissions, and UX

| ID | Requirement / preserved behavior | Target data-model implication | Acceptance evidence required |
|---|---|---|---|
| SEC-01 | Users and records are company/tenant isolated | Company-owned rows, membership, same-company composite references | Cross-tenant API and database constraint tests |
| SEC-02 | Project permissions are independent of module permissions | Project membership/scope relation plus module permission grants | Full role × permission × project-scope matrix |
| SEC-03 | Creators see their own records where policy says so; administrators have broader access | Explicit record visibility policy, creator attribution, admin policy | Creator/admin/other-user tests per route family |
| SEC-04 | Project-linked financial and operational data must be scoped | Typed project FK on every relevant source and ledger dimension | Query and mutation tests for every route and export |
| UX-01 | AI chat is a bottom-right floating chatbot dialog, not a separate page | No database implication beyond permission-aware query service, audit, and conversation policy | Browser interaction test; unauthorized DB queries denied |
| UX-02 | Only users with explicit permissions can query ERP data through AI chat | Tool/query authorization reuses authenticated tenant and project scope; read-only by default | Prompt-injection, cross-tenant, project-scope, and read-only tests |
| UX-03 | Settings Center supports Dari/English and RTL | Canonical settings values with locale metadata; avoid duplicated translated business records | Browser locale, direction, validation, persistence, and fallback tests |
| UX-04 | User-facing reports and documents support formal Dari/RTL output | Reusable document templates, font/locale metadata, stable data snapshots | Visual regression and content validation for required report set |

## 5. Reporting, documents, and operations

| ID | Requirement / preserved behavior | Target data-model implication | Acceptance evidence required |
|---|---|---|---|
| DOC-01 | The final product requires 42 Dari/RTL PDF outputs | Versioned templates, report definitions, source snapshots, generated-file metadata | Inventory of all 42 outputs, per-template fixtures, visual and data checks |
| DOC-02 | Documents and attachments must respect source-record permissions | Central document metadata and authorization-aware links | Direct URL access and cross-tenant access tests |
| OPS-01 | Audit history must preserve who did what, when, and why | Append-only audit events with actor, tenant, target, action, correlation ID | Mutation coverage and audit immutability tests |
| OPS-02 | External/API retries must not duplicate business effects | Idempotency records and transactional outbox | Replay, timeout, worker retry, and duplicate delivery tests |
| OPS-03 | Database backup and restore must be rehearsed | Operational metadata and repeatable backup/restore process | Restore drill with row/control-total validation |
| OPS-04 | Native PostgreSQL is used for development and CI; Docker is not a project requirement | Reproducible local/CI PostgreSQL provisioning without Docker dependency | Documented setup and CI parity |

## 6. Traceability status

- The matrix captures known requirements from the established YakLedger ERP project context.
- It is **not yet exhaustive**: reconcile it against the full master ERP specification and the complete 16 preserved construction behaviors before marking Gate A complete.
- Existing implementation evidence must be attached per requirement. A passing test in one subsystem does not imply full ERP parity.
- Any requirement change must record its source, decision, affected domains, migration impact, and acceptance-test impact.

## 7. Gate A exit criteria

Gate A (requirements baseline) is complete only when:
1. The full master specification and all preserved construction behaviors are enumerated.
2. Each requirement has a stable ID, owner/domain, priority, and acceptance criteria.
3. Implemented, partially implemented, planned, and deferred states are evidence-backed.
4. Conflicts and unresolved policy decisions are recorded rather than silently assumed.
5. The product owner approves the final baseline before the logical ERD is frozen.
