# Final YakLedger + NextErp database and legacy migration blueprint

**Status:** Architecture baseline for review; not a production schema or migration script  
**Target:** Final YakLedger + NextErp ERP  
**Legacy source:** Earlier YakLedger SQLite database (`custom.db`)  
**Primary target datastore:** PostgreSQL  
**Boundary:** The legacy database is a migration source only. Its tables, naming, identifiers, and relationships are not the target schema.

## 1. Purpose and non-goals

This blueprint establishes the design boundaries for the final ERP database before new schema migrations are authored.

It is intended to:
- model the final construction ERP around business domains and explicit relationships;
- preserve company and project isolation across all tenant-owned records;
- keep financial postings auditable and reproducible;
- support Dari/English and RTL without storing presentation-specific duplicates;
- make legacy migration staged, reviewable, repeatable, and reversible where practical.

It does **not** declare the final table inventory complete, generate production DDL, or authorize importing `custom.db`. Detailed module requirements and current repository migrations must be reconciled before implementation.

## 2. Architecture principles

1. **New target model:** Design the target model from final ERP workflows, not by copying the legacy SQLite schema.
2. **Tenant ownership:** Every tenant-owned business record carries an explicit `company_id` or is reachable through a rigorously enforced tenant-owned parent. Cross-company references are rejected at the database and service boundaries.
3. **Project dimension:** Project linkage is explicit and typed. Do not use project names or free-text project strings as relational keys.
4. **Stable identity:** Use generated immutable primary keys. Keep legacy IDs in a migration mapping, never as target primary keys.
5. **Money correctness:** Store monetary amounts as fixed-precision decimal or integer minor units according to a single documented currency policy; never use floating point. AFN rounding and precision rules must be centralized.
6. **Document-to-ledger separation:** Operational documents describe business events; posted journal/stock/payroll effects are recorded as controlled ledger entries with traceable source references.
7. **Posted-record immutability:** Posted financial and stock ledger rows are not edited or deleted. Corrections use reversal/adjustment documents linked to the original posting.
8. **Temporal auditability:** Store business-effective dates separately from creation, approval, and posting timestamps.
9. **Authorization is not just UI logic:** Company and project scope must be enforced in API/service queries and writes; database constraints should prevent invalid tenant relationships.
10. **Localization is presentation metadata:** Store canonical values and locale-neutral codes. Translate labels at the UI/report layer; preserve original user-entered text where needed.
11. **Explicit lifecycle:** Draft, submitted, reviewed, approved, posted, reversed, cancelled, and archived are distinct states where the workflow requires them.
12. **Safe integrations:** Use idempotency keys and a transactional outbox for external side effects; never rely on a browser retry being harmless by accident.

## 3. Domain map for the final ERP

The following are bounded domains. Their exact tables and cardinalities are to be finalized from the requirements and existing implementation audit.

| Domain | Core concepts | Key relationship / invariant |
|---|---|---|
| Tenant and identity | Company, company settings, user, membership, role, permission grant, session | User access is company-scoped; permission and project scope are separate |
| Organization | Departments, positions, cost centers, locations | Cost centers and organizational units belong to one company |
| Projects | Project, project code, project membership, project phase, project budget | Project code is unique within a company; project references use IDs |
| Accounting | Account, fiscal period, journal, journal line, posting batch, reversal | Balanced journals; closed periods reject ordinary posting |
| Expenses and payments | Expense, expense line, claim, payment, allocation, advance, settlement | Source document and posting are separately traceable; no duplicate posting |
| Budgets | Budget, budget line, control policy, reservation, actual, variance | Concurrent approval and STOP/WARN/IGNORE behavior are transactional |
| Procurement | Supplier, requisition, purchase order, receipt, supplier invoice, return | Quantity and value reconciliation across order, receipt, and invoice |
| Inventory | Item, unit, warehouse, stock movement, valuation layer, transfer, issue, count | No negative stock unless an explicitly approved policy is later adopted; movement ledger is immutable |
| Assets and machinery | Asset, asset category, machinery, assignment, maintenance, asset movement | Consumables remain inventory; durable assets have lifecycle and custody records |
| HR and payroll | Employee, contract, position history, attendance, payroll run, payroll line, allocation | Payroll inputs and deductions are traceable; reruns cannot double-post |
| Contractors | Contractor, contract, claim, retention, measurement, settlement | Contract and claim project dimensions agree; approvals are state-controlled |
| Documents | File metadata, document link, document version, generated report | File access inherits tenant and record authorization |
| Localization and settings | Domain setting, locale, timezone, numbering sequence | Settings are versioned, validated, permission-gated, and audited |
| Audit and integration | Audit event, idempotency record, outbox event, import batch, migration mapping | Actor, source, tenant, and correlation are preserved |

## 4. Cross-domain relationship rules

### 4.1 Tenant and project keys

- Every tenant-owned parent has a company identity.
- For a project-linked child, persist both `company_id` and `project_id` where it materially improves query safety and indexing; enforce that the referenced project belongs to the same company.
- Use composite uniqueness/foreign-key patterns where supported (for example, unique `(company_id, id)` on parent rows and a matching composite foreign key from children).
- A nullable project dimension means genuinely company-wide/unassigned, not “unknown project.” Unknown legacy project references stay in migration staging until resolved.
- Project membership is an explicit relation with effective dates/status where historical access or assignment history matters.

### 4.2 Accounting and source documents

- Draft source documents may be edited under their workflow permissions.
- Posting is an atomic operation: validate the source, period, dimensions, totals, and idempotency key; then create ledger rows and mark the source posted in one transaction.
- A journal must balance per company and currency under the approved accounting policy.
- Each posting records source document type and ID, posting batch, actor, effective date, and posted timestamp.
- Reversal references the original posting and produces offsetting entries; it does not rewrite history.
- Retention, advances, contractor receivables/payables, payroll deductions, and settlements must have explicit subledger/allocation records rather than implicit balance mutations.

### 4.3 Inventory and assets

- Stock movements are the authoritative quantity history; current balances are derived or maintained as rebuildable projections.
- Valuation layers and consumption allocations must make FIFO recovery/reconciliation explainable.
- Warehouse, item, project, and cost-center references must pass same-company checks.
- Oils, filters, and similar consumables are inventory items issued against machinery/asset usage; durable machinery/assets are tracked in the asset domain.
- An issue may be charged to a contractor settlement or marked as a free issue through an explicit allocation/settlement record, not by silently changing item cost.

### 4.4 HR, payroll, and contractors

- Employee contracts, position history, and project assignments are effective-dated records.
- Attendance calculations are versioned by payroll policy and preserve the underlying attendance facts.
- Payroll runs snapshot their input and policy version; a posted run cannot be recalculated in place.
- Contractor contract, measurement/claim, retention, and settlement records remain linked to the same company/project dimensions.
- Any payroll or contractor deduction must have one authoritative posting path to prevent double deduction.

## 5. Data integrity and operational controls

The final schema and service layer must cover:

- same-company foreign-key integrity for every cross-domain relationship;
- unique company-scoped codes and document numbers;
- explicit currency and precision policy, including AFN;
- check constraints for nonnegative quantities/amounts where business rules require them;
- balanced journal posting and valid fiscal-period checks;
- no duplicate posting under concurrent requests;
- optimistic concurrency for editable settings and approval transitions;
- immutable posted ledgers with reversal workflows;
- audit records for create/update/approve/post/reverse/import and permission changes;
- idempotency for callbacks, API retries, import replay, and scheduled jobs;
- outbox delivery with retry/dead-letter visibility;
- indexes aligned to company, project, status, effective date, and document references;
- retention and privacy rules for employee and financial records;
- backup/restore and migration rollback rehearsals.

Database constraints are necessary but not sufficient: authorization and project-scope predicates must also be enforced in every API query and mutation.

## 6. Legacy migration architecture

The old `custom.db` is an optional source of historical data. It is not the final schema specification.

Use a staged pipeline:

1. **Source inventory:** identify exact source file/version, schema, row counts, relationships, null rates, duplicate keys, and data quality without modifying the source.
2. **Approved export:** create a sanitized, access-controlled copy; document exclusions and confirm that it represents the intended source.
3. **Mapping specification:** map each source entity/field to a target domain, transformation, default policy, and review requirement. Preserve unmapped fields in a controlled archive where lawful and useful.
4. **Staging load:** import source rows into isolated staging tables or immutable export artifacts with source table, source row ID, source checksum, and batch ID.
5. **Normalization:** normalize only for matching; preserve original values. Resolve legacy identifiers through explicit crosswalks, not fuzzy matching.
6. **Validation:** check tenant ownership, project mapping, foreign keys, duplicates, money precision, dates, document states, and ledger balances.
7. **Dry-run report:** report source/accepted/rejected/review counts and financial/quantity control totals. Do not write business tables.
8. **Reviewed apply:** require an authorized operator, explicit batch approval, target snapshot/backup, and transactionally applied writes.
9. **Reconciliation:** compare row counts and control totals by company, project, period, account, supplier/contractor, employee, item, and warehouse as applicable.
10. **Cutover and evidence:** record batch ID, source checksum, target commit/version, operator, decisions, exceptions, and rollback instructions.

### Migration safety rules

- Never run a migration rehearsal against production.
- Never overwrite existing target records based only on matching names.
- Never infer a target company or project from a blank or ambiguous legacy field.
- Keep unmatched and ambiguous rows in quarantine/review; block them from financial posting.
- Preserve source IDs as external references in a dedicated mapping table.
- Make each batch replay-safe and detect changed source content under a reused batch key.
- Do not delete or mutate the legacy source.
- A migration is not complete until control totals and exception reports are reviewed and signed off.

## 7. Required migration metadata

The implementation should provide equivalents of:

- `migration_batch`: source identity/checksum, schema version, target company, status, counts, timestamps, actor.
- `migration_row`: batch, source table/key, target entity/key, row status, error/review reason.
- `legacy_id_mapping`: source system/table/legacy ID to target entity/ID, unique per source identity.
- `migration_decision`: reviewer, decision, reason, timestamp, before/after evidence.
- `import_idempotency`: source batch key and content checksum.

These are conceptual names, not approved physical table names.

## 8. Implementation sequence and gates

| Gate | Work | Exit evidence |
|---|---|---|
| A. Requirements baseline | Reconcile final ERP feature requirements, preserved construction behaviors, and current implementation | Traceability matrix with owner and acceptance criteria |
| B. Existing-state audit | Inventory current Rust/Postgres migrations, Prisma legacy model, API routes, and constraints | Current-vs-target domain gap report |
| C. Logical model | Define entities, cardinalities, ownership, lifecycle, and invariants | Reviewed ERD and data dictionary |
| D. Physical model | Choose types, constraints, indexes, partitioning (if justified), and migration order | PostgreSQL DDL proposal and migration dependency graph |
| E. Security model | Map tenant/project scope to every table and route | Table/route authorization matrix and negative tests |
| F. Migration rehearsal | Use approved populated sanitized export and target fixtures | Dry-run report, reconciled totals, exception sign-off |
| G. Cutover readiness | Backup/restore, replay, rollback, performance, and browser acceptance | Repeatable runbook and green CI evidence |

No physical schema rewrite should begin before Gates A–C are reviewed. The current Prisma-backed legacy behavior must remain operational until equivalent Rust/PostgreSQL behavior is demonstrated and accepted.

## 9. Decisions still requiring explicit evidence

Do not guess these during implementation:
- final chart of accounts and accounting basis;
- fiscal calendar, period close/reopen policy, and multi-currency requirements;
- AFN decimal/rounding policy and any foreign-currency conversion source;
- stock valuation method by item/company and treatment of negative stock;
- whether a company can operate multiple legal entities, branches, warehouses, and base currencies;
- numbering scope and reset policy for documents;
- employee identity and payroll privacy/retention requirements;
- attachment storage and document-version retention;
- approval delegation and separation-of-duties rules;
- historical migration scope (opening balances only versus full transaction history);
- final target company/project crosswalk and source export version.

## 10. Immediate next tasks

1. Audit the current repository's migrations and Prisma schema against this domain map.
2. Extract the final ERP feature/behavior requirements into a traceability matrix.
3. Produce a logical ERD and data dictionary with company/project ownership on every entity.
4. Review the ERD against tenant isolation, project scope, financial posting, inventory valuation, payroll, and contractor settlement tests.
5. Only then propose incremental PostgreSQL migrations, preserving the current working system until parity gates pass.
