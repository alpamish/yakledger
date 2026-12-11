# Phase A — Contractor & Contract Management: Initial Implementation Audit

**Repository:** `alpamish/yakledger`  
**Audit branch:** `phase2a/contractor-contract-management`  
**Audit base commit:** `a4bcfd25ddca461a9e0286dc929ae847a6527ce9`  
**PR #1:** remains open, draft and unmerged; this work is isolated on a new branch.  
**Scope:** initial source inspection of the Rust/PostgreSQL backend, legacy Prisma schemas and existing Next.js screens.  
**Status:** initial audit checkpoint; not a final parity sign-off.

## 1. Executive finding

YakLedger already contains substantial contractor, contract, claim, advance, retention, payment, inventory, fixed-asset, machinery, fuel and supply workflows in the legacy Next.js/Prisma application.

The Rust/PostgreSQL implementation has a smaller, normalized foundation for contractors/contracts, claims, advances, retention, stock movements, payments and fixed assets. It does **not** yet expose equivalent first-class Rust domains for machinery, fuel operations, contractor machinery supplies, or supply settlements in the inspected route/migration surface.

Therefore the correct implementation strategy is **parity-led extension**, not greenfield replacement and not direct reuse of legacy SQLite/Prisma records as the final schema. Before adding domain tables, finish the route/service/source-of-truth map and compare all existing Prisma workflows with Rust services.

## 2. Repository and delivery baseline

- Repository: `alpamish/yakledger`.
- Active financial-integrity PR #1 targets `main-branch`, is open and draft, and is not merged.
- PR #1 head at audit start: `a4bcfd25ddca461a9e0286dc929ae847a6527ce9`.
- A separate branch, `phase2a/contractor-contract-management`, was created from that exact head for this module's work.
- No application code, database migration, production data or PR merge was changed in this checkpoint.
- Existing architecture audit records 37 SQLx migrations through `0037_company_setting_domains.sql`, 71 PostgreSQL tables, 16 Rust feature route modules and 75 legacy Prisma models. The 71 count is a static migration-file count, not a fresh runtime catalog query.

## 3. Existing Rust/PostgreSQL foundation

### 3.1 Contractor and contract schema

Migration `backend/migrations/0007_contractors.sql` currently defines:

- `contractors.contractor`: company-scoped contractor master with code, name, legal name, contact, phone, email, national ID, tax ID, address, status, payment limit and notes.
- `contractors.contract`: exactly one `contractor_id` and one `project_id`, contract number/title, dates, base/current value, retention percentage, advance recovery percentage, currency, status and notes.
- `contractors.contract_variation`: contract value variation with draft/approved/rejected state.
- `contractors.compliance_document`: contractor compliance document metadata and expiry/blocking state.
- `contractors.contractor_advance`: contractor/project/optional-contract advance, funding account or wallet, recovery balance and idempotency key.
- `contractors.claim`: one contractor, one contract and one project per claim; period, lifecycle, gross, retention, advance recovery, deductions, net, paid and journal references.
- `contractors.claim_line` and `claim_deduction`: account-coded monetary lines, not BOQ measurement lines.
- `claim_advance_recovery` and `retention_release`: recovery and release records.

The Rust `Contract` and `CreateContract` DTO in `backend/crates/api/src/routes/contractors.rs` mirrors this single-contractor/single-project contract shape. The create DTO accepts contractor, project, contract number/title, dates, base value, retention, advance recovery, currency and notes.

### 3.2 Current Rust route surface

The inspected route registry contains `contractors.rs`, `claims.rs`, `inventory.rs`, `assets.rs`, `payments.rs`, `procurement.rs`, `projects.rs` and related modules.

The contractor route file contains contractor, contract, compliance and advance handlers. Claims have a separate lifecycle route. Inventory has item, warehouse, movement, on-hand, issue and adjustment handlers.

No separate Rust route module for machinery or fuel operations was present in the inspected route registry. This is a route-surface finding, not a claim that no related helper code exists anywhere in the repository.

### 3.3 Inventory and stock ledger

Migration `backend/migrations/0009_inventory.sql` defines:

- `inventory.warehouse`, optionally associated with a project and cost center.
- `inventory.item`, with categories MATERIAL, FUEL, SPARE_PART and CONSUMABLE; a unit; and inventory role MATERIALS or FUEL.
- `inventory.stock_move`, an immutable signed movement with item, warehouse, quantity, value, project/cost center, journal, generic source type/source ID and idempotency key.

The Rust inventory route posts stock issues with the corresponding GL journal and derives on-hand/value from stock movements. The current stock-move row does not directly model a contractor/subcontractor recipient, machinery recipient, free-versus-recoverable commercial treatment, or claim settlement. Those relationships would need to be represented through a domain source/issue record and linked stock move, not by overloading the stock ledger.

### 3.4 Fixed assets

Migration `backend/migrations/0011_assets.sql` defines a financial fixed-asset register and depreciation. It is not, by itself, a full operational machinery register: contractor ownership, assignments, operators, daily logs, meter readings, downtime, maintenance and fuel history are not represented in that migration.

## 4. Existing legacy Prisma and Next.js capabilities

The inspected PostgreSQL Prisma schema contains legacy models for Contractor, ContractorContract, ContractorClaim, ContractorPayment, ContractorLedgerEntry, Machinery, Asset, FuelTransaction, MachinerySupply and SupplySettlement, among others.

Notable legacy capabilities:

- Contractor master has contractor type/status, individual/company identity fields, contacts, documents, bank-account and payment-authorization relations, machinery, contracts, claims, advances, payments and ledger entries.
- ContractorContract supports contract type, project name, value, payment terms/cycle, retention, advance eligibility, work hours/days, fuel/operator/maintenance responsibility flags, rates, variations, timesheets, claims, schedule items, machinery assignments and daily logs.
- Machinery supports an assigned contractor, fuel type, hourly consumption, hourly/daily/monthly rates, ownership type, rental terms, assignments, timesheets, fuel usage/transactions, daily logs, downtime, compatibility, supplies and installations.
- FuelTransaction supports source container, recipient asset, contractor, machinery, quantity, price, billing price/total and a settlement relation.
- MachinerySupply references an inventory StockTransaction, optional machinery, contractor, item, warehouse, quantity, frozen cost and charge snapshots, settlement method/status, project and reversal.
- SupplySettlement supports a unique source supply or fuel transaction, contractor, machinery, amount, claim link and PENDING/APPLIED/POSTED/REVERSED-style state.

The Next.js UI already includes contractor contracts and supplies tabs, machinery pages and supplies/timesheets tabs, fuel issue forms and inventory screens. The fuel issue form has contractor/machinery selectors, a billable switch and optional billing-price override. The contractor supplies tab displays free versus charged supplies and pending/applied/posted/reversed settlement states.

**Compatibility warning:** These are legacy Prisma/application capabilities. Their presence does not prove that equivalent workflows are implemented in the Rust/PostgreSQL API or that the legacy schema is the final database target.

## 5. Initial requirements crosswalk

| Required capability | Legacy Prisma / Next.js | Rust/PostgreSQL inspected surface | Initial status |
|---|---|---|---|
| Contractor master | Rich master and relations | Company-scoped contractor master | Partial / redesigned |
| Unified Business Partner roles | Contractor/supplier models exist separately | Separate contractor and supplier tables | Missing in target |
| Multiple contracts per contractor | Yes | Yes, one contractor per contract | Foundation |
| Multiple parties per contract / JV | Not established by inspected models | One contractor FK per contract | Missing |
| Contract categories and subtypes | ContractType enum and UI metadata | No category/subtype fields in migration 0007 | Missing in target |
| Mixed pricing and measurement | Rates, schedule items, timesheets | No first-class contract lines/rates/measurements in inspected SQLx schema | Missing in target |
| Line-level responsibilities | Several contract-wide flags | No responsibility matrix | Missing |
| Variations | Yes | Yes | Foundation |
| Claims, advances, retention | Yes | Yes | Foundation; validate parity |
| Contractor payments and allocations | Yes | Generic payments/allocations; claim settlement needs detailed mapping | Partial |
| Machinery master and operations | Rich legacy models and UI | No first-class machinery migration/route in inspected surface | Legacy-only / target gap |
| Fuel stock and issue | Rich legacy fuel/container workflow | Inventory item supports FUEL role; generic stock ledger | Partial |
| Oil/material issue to contractor | MachinerySupply and SupplySettlement | Generic stock issue only in inspected Rust surface | Legacy-only / target gap |
| Free vs recoverable supplies | Explicit legacy settlement methods/states | No equivalent contractor issue settlement in inspected Rust surface | Legacy-only / target gap |
| Optional machinery-linked payment | Legacy machinery attribution exists on operational events; payment mapping needs review | No machinery domain to reference | Not established |
| Returnable asset custody | Legacy Asset/AssetLog concepts; exact contractor custody flow needs review | Fixed-asset accounting register only | Partial / target gap |
| Multi-level subcontracting | Not established by inspected legacy model excerpt | No parent contract/party relationship in migration 0007 | Missing |
| Project/company authorization | Legacy access framework | Rust company/project auth foundations | Must test by route and relationship |

## 6. Important design implications

1. Keep the Rust stock ledger authoritative for posted inventory movements if Rust is the target application path. A contractor issue record should reference its stock move; it should not maintain another stock balance.
2. Treat free, credit sale/recoverable, work deduction and returnable custody as distinct business treatments. A stock issue alone is not a contractor payment or payable settlement.
3. Keep the issue valuation and charge valuation as immutable snapshots. Legacy implementation already demonstrates this pattern and should inform parity design.
4. Link any deduction to a specific recipient, contract, claim and source issue. Prevent recovery from both parent and child contractor by default.
5. Keep fixed-asset financial accounting separate from operational machinery custody/usage.
6. Do not use free-text project names as foreign keys in the final model.
7. Enforce company ownership and project scope on every contract, party, claim, machinery, stock issue and settlement relationship.
8. Preserve posted stock and financial facts through reversals/adjustments, not silent edits.

## 7. Risks and questions to close during Phase A

- Confirm which Next.js screens currently call Prisma-backed API routes versus Rust/BFF endpoints for each contractor, contract, machinery, fuel, inventory and settlement workflow.
- Complete the route/service authorization matrix, including project scope inherited through parent records.
- Inspect all relevant Prisma models, enums, API routes, service functions and tests—not only schema declarations and UI components.
- Compare the exact legacy settlement lifecycle and accounting effects with Rust claim deductions and payment allocations.
- Inspect the current PostgreSQL contract/claim handlers for transaction, idempotency, immutability and tenant-FK guarantees.
- Verify whether the latest branch has any additional migrations or route changes beyond the previously documented audit head.
- Inspect asset issue/return, damage/loss and disposal workflows before deciding how durable assets are assigned to contractors.

## 8. Phase A remaining work

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset schema and route surface | Initial inspection complete; detailed authorization review pending |
| A3 | Inspect legacy Prisma models and Next.js contractor/contract/machinery/fuel/supply workflows | Initial inspection complete; route/service/test mapping pending |
| A4 | Map active frontend API paths to Prisma or Rust backend | Pending |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Pending |
| A7 | Produce final requirements crosswalk and migration recommendation | Pending |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |

## 9. Explicit non-actions

This checkpoint does not:
- Add or alter database migrations.
- Change runtime code or API behavior.
- Change production or test data.
- Replace Prisma.
- Create a new contractor, machinery, fuel or inventory ledger.
- Implement advanced Qaisar–Laman percentage allocation or upstream certification.
- Merge PR #1.

## 10. Gate to Phase B

Phase A is complete only when A2–A7 are evidenced and the final crosswalk identifies exactly which legacy behaviors must be preserved, which Rust capabilities can be reused, which target gaps require implementation, and how every new relationship will enforce company/project ownership.

Only then should the Business Partner/Contractor foundation be designed for incremental implementation.


## 11. Active frontend API routing — A4 findings

The current frontend uses a strangler-style transition between legacy Next.js/Prisma routes and the Rust API.

Verified findings:

- `src/app/api/contracts/route.ts` reads and writes `db.contractorContract` through Prisma.
- `src/app/api/contractors/route.ts` reads and writes `db.contractor` through Prisma.
- `src/app/api/machinery-supplies/route.ts` is a legacy Next.js API route.
- `src/app/api/fuel-transactions/route.ts` reads and writes `db.fuelTransaction` through Prisma.
- `src/services/contract-api.ts` calls `/api/contracts`, so the current contract tab remains on the legacy Next.js API.
- `src/services/contractor-api.ts` calls `/api/contractors`, `/api/machinery` and `/api/fuel-usage` through the legacy API base.
- `src/services/asset-api.ts` calls `/api/fuel-transactions` and `/api/fuel-containers`.
- `src/services/inventory-api.ts` calls `/api/machinery-supplies`.
- `src/app/api/bff/[...path]/route.ts` smart-routes BFF requests to Rust when their path matches a Rust-known prefix; otherwise it forwards to the legacy Next.js API.
- `src/lib/bff-routing.ts` includes Rust prefixes for `/contractors`, `/contracts`, `/inventory`, `/assets` and `/machinery`, among others. It does not list explicit prefixes for `/machinery-supplies`, `/fuel-transactions`, `/fuel-usage` or `/fuel-containers`.
- The BFF comments describe legacy fallback as intentional during migration. Merely having a Rust prefix in the BFF does not mean the existing `/api/*` service client has migrated to Rust.

**Conclusion:** Contractor/contract, machinery, fuel and supply workflows are currently split across two execution paths. The inspected Next.js feature APIs remain Prisma-backed; Rust has parallel contractor/contract/inventory foundations but not parity for the legacy machinery/fuel/supply domain. Phase B+ must not simply change service URLs or remove Prisma routes. Each workflow needs an explicit Rust endpoint, DTO/validation contract, authorization mapping, integration tests and browser migration before cutover.

## 12. Revised Phase A checkpoint status

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset schema and route surface | Initial inspection complete; detailed authorization review pending |
| A3 | Inspect legacy Prisma models and Next.js contractor/contract/machinery/fuel/supply workflows | Initial inspection complete; deeper service/test mapping pending |
| A4 | Map active frontend API paths to Prisma or Rust backend | Initial route-path mapping complete |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Pending |
| A7 | Produce final requirements crosswalk and migration recommendation | Pending |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |



## 13. Tenant, project-scope and authorization review — A5 initial findings

### Existing protections observed

- Rust contractor creation requires `contractors:create`; reads require `contractors:view`; editing requires `contractors:edit`.
- Rust contract creation requires `contracts:create`, validates that the project belongs to the current company and checks the contractor through a company-scoped lookup.
- Contract list/detail handlers apply company filtering and project-scope checks.
- Claims use dedicated `contractors:claims:*` permissions, validate project/cost-center dimensions, derive the contractor from the selected contract and verify the contract's project.
- Contractor advance creation checks `contractors:advances:create`, project dimensions, contract/project consistency, and locks the relevant advance rows during recovery-related operations.
- Inventory item/warehouse/stock handlers use `inventory:view/create/issue/adjust` permissions and validate project dimensions.
- Inventory stock issue locks the item, checks on-hand balance, posts the corresponding journal and stock movement transactionally, and supports idempotency keys.
- Fixed-asset operations use dedicated `assets:*` permissions and validate project dimensions where relevant.
- Shared auth helpers enforce company membership and project-scope checks at the service layer.

### Integrity gap to address in physical design

The inspected migrations commonly declare independent foreign keys such as `contractor_id REFERENCES contractors.contractor(id)`, `project_id REFERENCES projects.project(id)` and `company_id REFERENCES core.company(id)`. These are not composite tenant-scoped foreign keys tying `(company_id, contractor_id)` to the same-company parent row.

The inspected Rust handlers compensate with company-scoped queries and explicit project validation. That is useful service-layer protection, but the final design should add composite unique keys and composite tenant-aware foreign keys wherever the model permits, so a programming mistake or future write path cannot connect records across companies.

This finding is a design hardening requirement, not proof of an exploitable cross-tenant vulnerability in the currently inspected handlers.

### Project scope inheritance still requires route-by-route proof

The final matrix must verify all read, update, approve, post, reverse, export and nested-resource endpoints. In particular:
- Contract access must be checked through the contract's project.
- Claims must inherit project scope through their contract and project.
- A future contractor supply issue must check the recipient, contract, project and machinery relationship together.
- A machinery assignment must not attach a machine to another company's contractor or project.
- A settlement must not deduct from a claim belonging to a different contractor, contract, project or tenant.
- A parent/subcontract relationship must remain within the same company and permitted project scope.

### Authorization design implication

New permissions should be action-specific for contractor machinery, contractor/subcontractor issue creation, issue reversal, settlement approval and payment attribution. Existing broad `inventory:issue` permission alone should not authorize a user to create or settle contractor obligations without the relevant contractor/contract scope.

## 14. Revised Phase A checkpoint status

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset schema and route surface | Initial inspection complete; exhaustive route review pending |
| A3 | Inspect legacy Prisma models and Next.js contractor/contract/machinery/fuel/supply workflows | Initial inspection complete; service/test mapping pending |
| A4 | Map active frontend API paths to Prisma or Rust backend | Initial route-path mapping complete |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Initial findings documented; exhaustive matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Pending |
| A7 | Produce final requirements crosswalk and migration recommendation | Pending |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |



## 15. Financial, stock and settlement comparison — A6 initial findings

### Legacy Prisma settlement lifecycle

The legacy application has a dedicated `MachinerySupply` and `SupplySettlement` workflow:

1. A stock issue is created and linked to a machinery-supply record.
2. The supply snapshots moving-average stock cost and, for billable items, a sale/charge price.
3. A deductible issue creates exactly one `PENDING` settlement; a free issue has no payable deduction.
4. Applying a pending settlement to a DRAFT claim creates a linked contractor deduction and changes the settlement to `APPLIED`.
5. Posting the claim changes applied settlements to `POSTED`.
6. Reversing a claim releases the settlement back to `PENDING` for a corrected claim.
7. Reversing a supply creates a stock reversal and reverses/detaches the settlement subject to claim-state locks.
8. The legacy code uses an idempotency key on the stock issue so a replay returns the original supply rather than issuing stock twice.

Fuel has a parallel legacy path: a billable fuel issue can create a `PENDING` fuel settlement, which is applied to a claim as a FUEL deduction and follows the claim posting/reversal lifecycle.

### Important legacy limitations against the finalized requirements

- The inspected fuel route creates a billable settlement only when the transaction is an ISSUE with both `contractorId` and `machineryId`, and `billable=true`. This means a direct-to-contractor fuel issue without machinery does not follow that billable settlement path. The target must allow machinery linkage to be optional.
- The inspected supply settlement choices are `DEDUCT_FROM_CONTRACTOR` and `FREE_COMPANY_SUPPLIED`. A separate immediate cash sale, credit sale/receivable, and explicit payment-in-kind/set-off workflow are not established by this settlement model.
- The legacy machinery-supply recipient is either a machinery unit or a contractor. It does not yet represent the new multi-level subcontract recipient/contract relationship as a first-class target.
- The legacy claim service validates that a settlement's contractor matches the claim's contractor, but the target must additionally validate company, project, contract, parent/subcontract and recipient-machine relationships.
- Legacy contract/claim money uses JavaScript/Prisma numeric fields and major-unit rounding; the Rust target uses integer minor units and `MoneyMinor`. A documented conversion and reconciliation policy is required before migrating monetary history.

### Rust/PostgreSQL financial path

- Rust stock issue uses the inventory stock ledger and posts a matching GL journal in the same transaction.
- Stock moves carry a generic `source_type/source_id`, project/cost center, journal and idempotency key. There is no dedicated contractor-supply or fuel-settlement entity in the inspected Rust schema.
- Rust claim creation derives the contractor from the selected contract, creates account-coded claim lines and deductions, and validates project dimensions.
- Rust claim posting recalculates gross, retention, advance recovery and deductions, posts a double-entry journal, updates the claim and records advance recoveries in one transaction.
- Rust claim deductions currently reduce contractor payable in the posting journal, but there is no first-class link from a stock issue to a claim deduction/settlement state in the inspected Rust model.
- Rust advance recovery is FIFO and serialized against advance rows. It is separate from supply recovery and must remain so.

### Target financial design decision

The target Rust implementation should introduce a domain-level issue/settlement lifecycle that references, but does not replace, the authoritative stock move and accounting journal. Recommended state transitions:

- Free issue: issue posted → company/project cost; no contractor recovery.
- Recoverable issue: issue posted → recovery pending → allocated to an eligible draft claim → applied → posted with claim.
- Direct sale: sale/receivable → payment or approved credit settlement; not silently treated as a work deduction.
- Returnable asset: custody assignment → return/inspection; damage/loss recovery is a separate approved charge.
- Claim reversal: reverse the claim journal and release eligible linked recoveries under controlled rules.
- Issue reversal: reverse the stock movement and void/reverse any unposted recovery; posted dependencies require compensating financial entries.

The exact GL accounts and posting policy for free supply, credit sale, deduction and set-off must be approved against the existing chart-of-accounts design before implementation.

## 16. Revised Phase A checkpoint status

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset schema and route surface | Initial inspection complete; exhaustive route review pending |
| A3 | Inspect legacy Prisma models and Next.js contractor/contract/machinery/fuel/supply workflows | Initial inspection complete; service/test mapping pending |
| A4 | Map active frontend API paths to Prisma or Rust backend | Initial route-path mapping complete |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Initial findings documented; exhaustive matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Initial comparison complete; account mapping and test coverage pending |
| A7 | Produce final requirements crosswalk and migration recommendation | Pending |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |



## 17. Existing test inventory — A2/A3 supporting evidence

The repository already has substantial **legacy Next.js/Prisma** test coverage for:
- `contracts.test.ts` and `contract-types-schedule.test.ts`;
- contractor scoping, financials, reports and compliance;
- `fuel.test.ts` and `fuel-billing.test.ts`;
- `inventory.test.ts` and `inventory-billing.test.ts`;
- `machinery.test.ts`, `machinery-ops.test.ts`, `machinery-supplies.test.ts`;
- `timesheets-hours.test.ts` and related monthly summaries;
- service-level machinery-supply, stock and inventory tests.

The inspected Rust API integration-test directory includes general `project_scope.rs` and `claim_retention_integrity.rs` tests, but no dedicated contractor/contract/machinery/fuel/supply integration test file was present in that directory listing.

This does not prove the Rust unit-test tree has no related tests. The final Phase A evidence inventory must search the complete Rust workspace for unit tests and fixtures before concluding exact test absence.

## 18. Phase A requirements crosswalk and migration recommendation — A7

### What can be reused

- Existing Rust contractor master, contract, variation, compliance, advance, claim, deduction, retention, payment, accounting, project and inventory foundations.
- Existing Rust project-scope and authorization helpers.
- Existing Rust stock ledger, GL posting, idempotency, reversal and claim-posting patterns.
- Legacy contract categories, contract-rate/schedule concepts, contractor profile UX, machinery/fuel operations, billable/free issue UX and settlement lifecycle as behavioral references.
- Existing Next.js tests as regression specifications while equivalent Rust endpoints are introduced.

### What must be extended or added in the Rust target

1. Business Partner identity and role model that can represent contractor and supplier roles without duplicating the same legal person/company.
2. Contract category/subtype, contract lines, rate schedules, mixed pricing and line-level responsibility.
3. Contract parties/JV members and parent-contract relationships, with advanced project allocation deliberately deferred.
4. Construction measurement/BOQ and claim source references; preserve existing account-coded claim posting.
5. Operational machinery register, contractor ownership/assignment, meter logs, downtime and maintenance.
6. Explicit fuel issue domain linked to fuel stock source, contractor, optional machinery, project and contract.
7. Explicit warehouse supply issue domain linked to stock move, contractor, optional machinery, project and contract.
8. Free/recoverable/direct-sale/work-deduction/returnable-asset treatments and immutable settlement lifecycle.
9. Durable asset custody/assignment/return and approved damage/loss recovery, distinct from fixed-asset depreciation.
10. Optional machinery attribution on payment allocations, without creating a second payment ledger.
11. Tenant-safe composite FK design, permission matrix and idempotent/reversal test coverage for the new relationships.

### Recommended migration sequence

- Do not alter legacy SQLite data or perform a broad legacy data migration in this module.
- Preserve existing Rust tables and services as the target financial/stock authority.
- Introduce new tables incrementally only after the complete schema crosswalk and composite tenant-FK design are reviewed.
- For legacy behavior migration, use explicit source-to-target mappings and dry-run reconciliation; never copy mutable legacy balances as authoritative ledger transactions.
- Keep legacy Prisma routes available until each replacement Rust endpoint passes parity, integration, browser and reconciliation acceptance.
- Switch each frontend service deliberately to the Rust BFF route only after endpoint parity; then retire the legacy route only after usage and regression checks.
- Avoid changing the global supplier/contractor model in one destructive migration. Use a staged Business Partner bridge and role mapping, with uniqueness and duplicate-resolution rules approved before backfill.

### Phase A exit recommendation

The initial audit is sufficient to reject a greenfield contractor rewrite and to define Phase B design boundaries. It is **not yet sufficient to authorize production DDL or a broad Prisma-to-Rust cutover**.

Before Phase B schema implementation, close:
- the complete route/service/test inventory for contractor, contracts, machinery, fuel and supplies;
- supplier/contractor duplicate identity and Business Partner mapping;
- composite company/project FK matrix;
- account mapping for free supply, direct sale, recoverable issue, claim deduction and set-off;
- exact permission matrix for new issue, return, settlement, payment and custody operations.

## 19. Revised Phase A checkpoint status

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset schema and route surface | Initial schema/route review complete; exhaustive workspace test/authorization review pending |
| A3 | Inspect legacy Prisma models and Next.js contractor/contract/machinery/fuel/supply workflows | Initial model/UI/service/test inventory complete; exhaustive route/service audit pending |
| A4 | Map active frontend API paths to Prisma or Rust backend | Initial route-path mapping complete |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Initial findings documented; full matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Initial lifecycle comparison complete; chart-of-accounts mapping and test coverage pending |
| A7 | Produce final requirements crosswalk and migration recommendation | Initial crosswalk and staged recommendation complete |
| A8 | Review Phase A deliverables and approve Phase B scope | Ready for final audit closure |



## 20. Supplier identity and action-level authorization — A2/A5 follow-up

### Separate supplier and contractor identities confirmed

The Rust route and model inspection confirms two independent master records:

- `contractors.contractor` is read/written through `routes/contractors.rs`, with `contractors:create/view/edit` permissions.
- `procurement.supplier` is read/written through `routes/procurement.rs`, with `suppliers:create/view/edit` permissions.
- Procurement purchase orders, goods receipts and supplier invoices reference `supplier_id`; contractor contracts, advances and claims reference `contractor_id`.
- Supplier invoice posting uses `PartyRef::Supplier` and the supplier AP account role; contractor claims use contractor-specific posting and recovery flows.

This proves the Rust target currently has separate supplier and contractor identities. It does **not** prove whether legacy Prisma records contain duplicates for the same legal person, because a complete Prisma schema and legacy supplier API/model crosswalk has not yet been retrieved in this audit. Duplicate counts and exact source identifiers remain unverified.

**Design consequence:** Phase B must introduce a shared identity/Business Partner layer by a staged bridge and role mapping. Existing contractor and supplier operational records remain intact until references, balances, open documents, permissions and duplicate resolution have been reconciled. Do not merge rows by matching names alone.

### Procurement scope and permissions observed

The inspected procurement handlers consistently require company-wide project scope for supplier, purchase-order, goods-receipt and supplier-invoice operations. Project/cost-center dimensions are validated against the company on PO creation and receipt lines; supplier and procurement lists are company-filtered.

| Resource/action | Permission observed | Additional scope/guard |
|---|---|---|
| Supplier list/detail | `suppliers:view` | Company-wide scope; company-filtered lookup |
| Supplier create | `suppliers:create` | Company-wide scope |
| Supplier edit | `suppliers:edit` | Company-wide scope; company-filtered update |
| Purchase-order list/detail | `procurement:view` | Company-wide scope |
| Purchase-order create | `procurement:purchaseOrders:create` | Company-wide scope; project/cost-center belongs to company; supplier must be active |
| Purchase-order approval | `procurement:approve` | Company-wide scope; row lock and DRAFT-state guard |
| Goods-receipt list/detail | `procurement:view` | Company-wide scope |
| Goods-receipt create | `procurement:goodsReceipts:create` | Company-wide scope; PO/line/item consistency and quantity checks |
| Goods-receipt reversal | `procurement:goodsReceipts:reverse` | Company-wide scope; POSTED-state guard and journal reversal |
| Supplier-invoice list | `procurement:view` | Company-wide scope |
| Supplier-invoice create | `procurement:invoices:create` | Company-wide scope; supplier/PO consistency and invoice matching |
| Supplier-invoice post | `procurement:invoices:post` | Company-wide scope; MATCHED-state guard and AP/GRIR posting |
| Supplier-invoice reverse | `procurement:invoices:reverse` | Company-wide scope; controlled journal reversal |

This is a notable existing policy: scoped project users are denied access to these company-wide supplier/procurement catalogues and operations rather than receiving project-filtered procurement records. New contractor supply/issue flows must not inherit this policy accidentally; their permission and project-scope behavior must be specified independently.

### Contractor and claim action permissions observed

| Resource/action | Permission observed | Project/relationship guard |
|---|---|---|
| Contractor list/detail | `contractors:view` | Company-wide scope |
| Contractor create/edit | `contractors:create` / `contractors:edit` | Company-wide scope |
| Compliance document add | `contractors:authorize` | Company-wide scope; contractor loaded by company |
| Compliance list/status | `contractors:view` | Company-wide scope |
| Contract create | `contracts:create` | Project must belong to company; contractor must belong to company |
| Contract list/detail | `contractors:view` | Company filter; project scope enforced on list/detail |
| Advance create | `contractors:advances:create` | Project dimensions and contract/project consistency |
| Advance list/detail | `contractors:view` | Company filter; project dimensions enforced on detail |
| Claim create/list/detail | `contractors:claims:create/view` | Project and cost-center dimensions; claim derives contractor from contract |
| Claim submit/verify/finance review/post | `contractors:claims:approve` | Project dimensions; explicit lifecycle state transitions |
| Retention release | `contractors:claims:approve` | Project dimensions; idempotency key and row lock |
| Claim reverse | `contractors:claims:reverse` | Project dimensions; controlled reversal |

The shared `contractors:claims:approve` permission currently spans workflow stages with materially different financial risk, including posting and retention release. The target authorization design should separate at least submit, verify, finance review, post, retention release and reverse actions, with approval separation-of-duties rules defined explicitly. This is a target-design recommendation, not an immediate permission change.

### Inventory and fixed-asset permission observations

- Inventory catalogue and warehouse reads use `inventory:view` and require company-wide project scope.
- Stock issue uses `inventory:issue`, validates company-owned project/cost-center dimensions and uses the transactional stock/journal path.
- Stock adjustment uses `inventory:adjust` with dimension validation.
- Fixed-asset read operations use `assets:view`; create uses `assets:create`; depreciation uses `assets:depreciate`; disposal uses `assets:dispose`.
- The inspected Rust asset module is a financial fixed-asset/depreciation surface; it does not yet expose operational contractor custody assignment, return inspection or damage/loss settlement.

**Target design requirement:** issuing warehouse/fuel stock to a contractor or subcontractor must require a dedicated business action permission in addition to inventory issue authority. Return, approve charge/recovery, apply to claim, reverse issue, custody handover and payment attribution should each have explicit permission checks and relationship validation.

### Remaining evidence gaps

- Retrieve and inspect the full legacy Prisma schema and supplier/contractor API/service routes to establish duplicate-identity mapping and confirm legacy permission behavior.
- Complete every registered route's permission/scope matrix, including nested handlers and any exports/reports.
- Inspect the remaining handler bodies for contractor advance post/reversal and payment allocation dimensions.
- Search the full Rust workspace for all unit/integration tests covering contractor, supplier, procurement, claims and inventory; the integration directory listing alone is not a sufficient absence proof.
- Map each financial action to chart-of-accounts roles and identify any missing contractor-specific account policy.

## 21. Revised Phase A checkpoint status

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset/procurement schema and routes | Core route and permission review advanced; full workspace test inventory pending |
| A3 | Inspect legacy Prisma models and Next.js contractor/contract/machinery/fuel/supply workflows | Initial model/UI/service/test inventory; complete Prisma supplier identity and route audit pending |
| A4 | Map active frontend API paths to Prisma or Rust backend | Initial route-path mapping complete; full client-by-client map pending |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Supplier/contractor split and core action permissions documented; exhaustive matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Initial lifecycle comparison complete; full account mapping and test evidence pending |
| A7 | Produce final requirements crosswalk and migration recommendation | Initial crosswalk and staged recommendation complete; revise after remaining evidence |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |



## 22. Registered Rust contract lifecycle routes — A2 follow-up

The route registry at `backend/crates/api/src/routes/mod.rs` exposes the following contractor/contract/claim endpoints:

- Contractors: list/create, get, patch, compliance list/add/status.
- Contracts: list/create and get.
- Contractor advances: list/create and get.
- Claims: list/create, get, submit, verify, finance review, post, retention release and reverse.

The route registry does **not** currently expose contract update, contract approval/activation, contract variation create/approve/reject, or contractor-advance reversal endpoints. The contract variation table and related schema therefore must not be mistaken for a complete externally reachable Rust lifecycle. This is a confirmed route-registry gap in the inspected branch; whether any internal-only service exists does not change the absence of registered HTTP endpoints.

Claims have a much more complete registered lifecycle, but submit, verify, finance review, post and retention release currently share `contractors:claims:approve`. Claim reversal uses `contractors:claims:reverse`.

**Phase B/C implication:** contract status and variation workflow must be explicitly designed as first-class authorized operations, not inferred from the existence of the variation table. Any new contract update/approval/variation endpoints need lifecycle state guards, project scope checks, immutable approved snapshots, audit events and tests.

## 23. Phase A checkpoint update

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset/procurement schema and routes | Route registry and action permissions reviewed; full workspace test search still pending |
| A3 | Inspect legacy Prisma models and Next.js contractor/contract/machinery/fuel/supply workflows | Initial legacy inventory; full schema and supplier duplicate mapping pending |
| A4 | Map active frontend API paths to Prisma or Rust backend | Initial mapping; complete route-by-route frontend client matrix pending |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Key findings recorded; exhaustive nested-resource matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Initial comparison; complete account map and test evidence pending |
| A7 | Produce final requirements crosswalk and migration recommendation | Initial recommendation; close after remaining A2–A6 evidence |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |


## 24. Legacy Prisma supplier identity crosswalk — A3/A5

### Confirmed legacy model shape

The complete fetched `prisma/schema.prisma` contains a `Contractor` model but no `Supplier`, `Vendor`, `PurchaseOrder`, `GoodsReceipt` or `SupplierInvoice` Prisma model. In the legacy schema, supplier information is represented as free-text fields (for example, `FuelTransaction.supplier` and `FuelUsage.vendor`), rather than a normalized supplier master with stable identity and operational relationships.

The legacy `Contractor` record contains personal/company name fields, contact details, national ID, contractor type, status, creator and operational relationships. It has no `companyId` field in the inspected model. Legacy contract has a single `contractorId`, a free-text `projectName`, and no relational project FK. It supports rates, variations, timesheets, claims, schedules and machinery assignments through related records.

The newer Rust/PostgreSQL procurement subsystem is materially different: it has a normalized supplier master and supplier-linked purchase orders, receipts and invoices. Rust contractor master remains separate. Consequently, this is not a simple duplicate-table merge:
- legacy contractors may represent individuals or companies;
- legacy fuel supplier/vendor values are unstructured names and cannot safely be promoted to canonical supplier identities without review;
- Rust procurement suppliers are normalized identities with AP/procurement history;
- a single legal party may legitimately act as contractor and supplier, but the current systems do not provide a proven cross-system identity key for matching them.

**Data-migration rule:** do not auto-merge on name, phone, address or national-ID string alone. Stage candidate matches with evidence and confidence, preserve source IDs, require manual resolution for ambiguous or financially active records, and reconcile open balances/documents before linking operational records to a shared Business Partner.

### Legacy contractor schema limitations relevant to the target

- No tenant/company FK on the legacy Contractor model.
- Legacy contract project is `projectName` text, not a relational project ID.
- One contractor per legacy contract; no contract-party allocation model.
- Monetary fields in contractor contracts/claims/payments/ledger are Prisma `Float` major-unit values. The Rust finance model uses integer minor units. Migration requires explicit decimal normalization and reconciliation, not binary floating-point conversion.
- Legacy machinery is linked to one `assignedContractorId`; the target must preserve assignment history and support optional/temporal contractor and contract links without assuming permanent ownership.
- Legacy fuel supplier/vendor values are text, while contractor and machinery references are nullable relations.
- Legacy supply settlement records identify one supply or fuel source and one contractor, with a claim relationship; the target must preserve this traceability while expanding recipients to subcontractors and explicit sale/free/custody treatments.

## 25. Frontend API client-to-backend routing — A4 follow-up

The inspected frontend service clients use `API_BASE = "/api"` and call ordinary paths such as `/api/contracts`, `/api/contractors`, `/api/fuel-transactions`, `/api/machinery-supplies` and `/api/inventory/*`.

The BFF catch-all is registered under `/api/bff/[...path]`, and its Rust/legacy routing logic only applies to requests sent through that BFF path. The prefix list in `src/lib/bff-routing.ts` therefore does not by itself migrate existing direct `/api/*` service clients. The inspected direct API paths resolve to Next.js route handlers where those handlers exist.

| Frontend service | Client path(s) observed | Backend currently used by that path |
|---|---|---|
| `contract-api.ts` | `/api/contracts`, nested rates and variations | Legacy Next.js/Prisma route family |
| `contractor-api.ts` | `/api/contractors`, `/api/timesheets`, `/api/machinery`, `/api/fuel-usage` and reports | Legacy Next.js route family |
| `asset-api.ts` | `/api/assets`, `/api/fuel-transactions`, `/api/fuel-containers`, maintenance and asset logs | Legacy Next.js route family |
| `inventory-api.ts` | `/api/inventory/*` and `/api/machinery-supplies/*` | Mixed: inventory routes exist in the Rust BFF prefix catalogue, but this client calls direct `/api`; machinery-supplies is not in the Rust prefix catalogue and its inspected handler is legacy Next.js/Prisma |
| BFF catch-all | `/api/bff/{path}` | Rust for configured prefixes; legacy Next.js fallback for other paths |

This means a route being listed as Rust-known in `bff-routing.ts` is not evidence that the corresponding frontend client is using Rust. The endpoint path and actual route handler must both be traced. Do not change `API_BASE` globally or redirect the entire inventory client in one step: split and migrate resource groups only after request/response parity, permission parity, idempotency, financial reconciliation and browser acceptance.

### Fuel issue limitation re-confirmed

The legacy fuel route creates a billable settlement only when the transaction is an ISSUE with both `contractorId` and `machineryId` and `billable=true`. The settlement creation path then uses the machinery ID. A direct billable issue to a contractor without a machinery link is therefore not covered by that specific settlement path. The target must allow a contractor recipient with an optional machinery link and must distinguish direct sale/receivable from deduction against work.

## 26. Audit conclusions sharpened by the identity and routing crosswalk

1. There are three different legacy/new data shapes, not one consistent supplier/contractor model: legacy contractor master, legacy free-text supplier/vendor labels, and Rust normalized supplier master.
2. The shared Business Partner should be an identity and role layer first. Operational contractor, supplier, contract, procurement and ledger records remain domain-owned until a controlled bridge and reconciliation is proven.
3. The legacy Prisma contractor/contract subsystem is not tenant-ready by schema shape: no company FK and free-text project reference. Do not use it as the target PostgreSQL schema baseline.
4. Direct frontend API clients remain legacy for the inspected contractor, contract, fuel and machinery-supply endpoints. BFF routing configuration alone does not migrate them.
5. Rust/PostgreSQL is the target foundation, but current Rust contractor/contract lifecycle coverage is incomplete relative to legacy behavior. Keep both paths until feature-by-feature parity is verified.

## 27. Revised Phase A checkpoint status

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset/procurement schema, routes and permissions | Core review complete; exhaustive test inventory and remaining handler-level checks pending |
| A3 | Inspect legacy Prisma identity and operational models | Contractor/contract/machinery/fuel/supply model crosswalk complete; no Prisma Supplier master found; full legacy route/test matrix pending |
| A4 | Map frontend service clients to actual Next.js/Rust handlers | Direct client/BFF distinction documented; exhaustive endpoint matrix pending |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Main identity and permission gaps documented; exhaustive nested-resource matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Main lifecycle comparison documented; full account mapping and reconciliation tests pending |
| A7 | Produce requirements crosswalk and migration recommendation | Initial recommendations sharpened; final crosswalk awaits A2/A4/A5/A6 closure |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |


## 28. Rust API integration-test inventory — A2/A6 correction

The complete directory listing for `backend/crates/api/tests` on this branch contains these integration-test files:

- `ai_chat.rs`
- `claim_retention_integrity.rs`
- `company_settings.rs`
- `company_settings_http.rs`
- `legacy_identity_mapping.rs`
- `project_scope.rs`
- `session_expiry.rs`
- `user_lifecycle.rs`
- `user_permissions.rs`
- `user_provisioning.rs`

Relevant verified tests:

1. `project_scope.rs::contractor_contracts_claims_and_claim_transitions_are_project_scoped`
   - Builds two projects in one company, one contractor, one contract and claim per project.
   - Verifies a project-scoped actor cannot list/get the company-wide contractor master.
   - Verifies contract and claim lists are filtered to the actor's project.
   - Verifies out-of-scope contract/claim detail and claim submit/verify/finance-review return not found and do not mutate the out-of-scope claim.
   - Verifies an in-scope claim can be submitted.
2. `project_scope.rs::project_scope_policy_matrix_blocks_company_wide_catalogues_and_operations`
   - Verifies project-scoped actors are blocked from asset, inventory, warehouse, supplier, employee, payment and contractor master catalogues.
   - Verifies company-wide actors with the same read permissions can access those catalogues.
3. `claim_retention_integrity.rs::retention_releases_have_claim_scoped_idempotency_and_reversal_metadata`
   - Verifies duplicate retention-release idempotency keys are rejected, separate partial release keys are accepted, and reversal metadata is present.
4. `legacy_identity_mapping.rs::identity_mapping_is_explicit_company_scoped_audited_and_admin_only`
   - Tests legacy **user** identity mapping, permission overrides, audit event creation, duplicate mapping rejection, admin-only behavior and cross-company isolation.
   - It does not test contractor/supplier Business Partner identity matching or migration.

These tests use `YL_TEST_DATABASE_URL`; unless `YL_TEST_DATABASE_REQUIRED=1` is set, the test helper skips when no test database URL is configured. This audit inspected the test code, not an execution result. No test pass is claimed here.

### Current evidence gaps in test coverage

The listed API integration suite has no dedicated test file for:
- contractor advances and recovery/reversal lifecycle;
- contract variations, rates, multi-party allocations or contract approval;
- contractor machinery assignment, operational logs, custody, return and damage/loss;
- contractor/subcontractor stock issue, return and settlement lifecycle;
- fuel issue settlement including direct contractor issue without machinery;
- supplier invoice/PO/receipt posting and reversal;
- cross-domain stock/GL/contractor payable reconciliation for free issue, direct sale, recoverable issue and claim deduction.

The absence above is limited to the listed API integration-test directory. Unit tests embedded in Rust source files and tests in other crates still need a full workspace-wide inventory before declaring the overall Rust test suite exhaustive.

### Route inventory correction

The complete `backend/crates/api/src/routes` directory contains 17 Rust route source files including `mod.rs`. It includes contractors, claims, inventory and procurement, but **no dedicated machinery route module**. This confirms that operational machinery APIs are not yet a standalone Rust route surface in this branch. Existing fixed-asset routes must not be treated as machinery operations.

## 29. Phase A checkpoint status — test evidence correction

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust contractor/contract/claim/inventory/fixed-asset/procurement schema, routes and permissions | Core routes and integration tests inspected; embedded unit tests and remaining handler-level checks pending |
| A3 | Inspect legacy Prisma identity and operational models | Core contractor/contract/machinery/fuel/supply crosswalk complete; legacy API/test matrix pending |
| A4 | Map frontend service clients to actual Next.js/Rust handlers | Direct client/BFF distinction documented; exhaustive endpoint matrix pending |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Main identity and permission gaps documented; exhaustive nested-resource matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Main lifecycle and existing test coverage documented; full account mapping and cross-domain reconciliation tests pending |
| A7 | Produce requirements crosswalk and migration recommendation | Initial recommendation; final crosswalk awaits A2/A4/A5/A6 closure |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |


## 30. Legacy endpoint surface inventory — A3/A4 follow-up

The branch directory listing confirms that the legacy Next.js route surface is substantially larger than the four root handlers initially inspected.

| Route family | Registered legacy route groups observed |
|---|---|
| Contractors | root; `[id]`; contacts; bank accounts; compliance; documents; ledger; lifecycle; outstanding; plus bulk-action, dashboard, financial-report, list, reports and upload |
| Contracts | root; `[id]`; nested rates and variations |
| Machinery | root; `[id]`; assignments; daily logs; downtime; financial report; rates; plus bulk-action, contractor-summary, fuel-summary, fuel-variance, list, summary, types, upload and work-hours-summary |
| Machinery supplies | root; `[id]`; actions; installations; reports/consumption; settlements |
| Fuel transactions | root; `[id]`; average unit price; financial summary; stock |
| Fuel usage | root; `[id]`; bulk; monthly analysis (daily detail and PDF); summary |
| Timesheets | root; `[id]`; approval; bulk; monthly summary |
| Fuel containers | root |
| Inventory | adjustments; alerts; categories; items; stock; transactions; units; valuation; warehouses |

This confirms a much richer legacy API lifecycle than the Rust route registry currently exposes. It also means the final route-by-route authorization review must inspect nested handlers (especially contractor lifecycle/compliance/documents, machinery assignment/downtime, supply actions/settlements, and claim-linked financial operations), not just root `route.ts` files.

### API migration control

The current BFF catch-all does not intercept these direct `/api/*` requests. A safe migration must explicitly change each service client or route adapter to call `/api/bff/*`, then test the actual selected upstream. The Rust prefix catalogue should be treated as routing configuration only, not evidence of service-client migration or endpoint parity.

## 31. Phase A checkpoint update — legacy route surface

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust schema, routes, permissions and integration tests | Core route and integration coverage reviewed; embedded unit tests and handler edge cases pending |
| A3 | Inspect legacy Prisma models, API routes and tests | Core model crosswalk and endpoint family inventory complete; detailed nested-handler permission/test review pending |
| A4 | Map frontend service clients to actual Next.js/Rust handlers | Service-client/BFF behavior and legacy endpoint families mapped; full method-by-method matrix pending |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Core identity and permission gaps documented; nested-resource matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Core lifecycle comparison and test gaps documented; chart-of-accounts reconciliation pending |
| A7 | Produce requirements crosswalk and migration recommendation | Initial recommendation; final crosswalk awaits remaining evidence |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |


## 32. Financial posting and account-role crosswalk — A6 follow-up

### Current Rust account-role vocabulary

The shared Rust account-role enum includes separate roles for:
- contractor AP, supplier AP and contractor receivable;
- contractor advances and retention payable;
- supplier advances;
- materials and fuel inventory;
- GR/IR clearing;
- construction labour, materials, subcontract, machinery and fuel costs;
- billable fuel income and fuel variance;
- general receivables/payables, cash and bank.

This is a strong base for the requested contractor/supplier and construction ERP workflows. The existence of a role does not by itself prove a complete operational posting flow uses it.

### Verified contractor claim posting

The inspected claim-posting handler builds the claim journal as follows:

| Claim component | Debit | Credit |
|---|---|---|
| Gross measured/approved work | Each claim line's selected expense/cost account | Accounts Payable — Contractor |
| Retention held | Accounts Payable — Contractor | Retention Payable |
| Advance recovery | Accounts Payable — Contractor | Contractor Advance |
| Claim deductions | Accounts Payable — Contractor | Each deduction's configured account |

The journal lines carry project/cost-center dimensions and contractor party attribution. Posting is performed through the common accounting pipeline, which validates balanced debits/credits, posting period, account resolution, source uniqueness, budget control and audit/outbox creation. Claim reversal first reverses unreversed retention-release journals, then the original claim journal, restores advance recovery balances and marks recovery rows reversed. Claims with payments must have payments reversed first.

### Verified stock issue and adjustment posting

The Rust stock issue path uses the item inventory role to credit inventory and debits either an explicitly selected expense/cost account or the item-role-derived issue account. The stock move and journal are inserted in the same transaction, with project/cost-center dimensions and an idempotency key. Stock adjustments debit/credit inventory and the Inventory Adjustment account according to gain/loss direction.

### Unresolved posting design for the requested supply treatments

The current account-role vocabulary and existing claim deduction mechanism do not yet constitute a complete, dedicated contractor supply settlement lifecycle in Rust. Before implementation, Phase B/C/F must define and test separate accounting events for:

1. **Free company issue:** debit the appropriate project/material/fuel cost account; credit inventory; no contractor receivable or payable deduction.
2. **Direct sale / credit sale:** debit contractor receivable (or cash/bank on immediate settlement); credit the appropriate sales/recovery income account; credit inventory and recognize cost of goods sold as a separate cost entry.
3. **Recoverable issue for work deduction:** define whether the issue creates a contractor receivable or a separately controlled recoverable-supply asset; when approved against a claim, clear that balance against contractor AP with a traceable claim deduction. Do not silently create a sale or income merely because a later claim deduction occurs.
4. **Returnable company asset:** track custody/asset assignment separately from stock consumption; no expense or contractor debt merely on handover. Approved damage/loss requires a separate charge event and accounting policy.
5. **Fuel issue:** distinguish fuel consumed by company machinery, contractor-owned machinery and direct contractor supply; define cost basis, billable price snapshot, quantity/unit, project attribution and reversal.

The exact chart-of-accounts roles for sale revenue, cost of goods sold, recoverable supply, contractor receivable and any setoff clearing must be approved before posting code is written. In particular, `BILLABLE_FUEL_INCOME` exists but must not be reused automatically for oils/materials or other goods without an approved accounting policy.

### Financial audit evidence gap

Existing tests verify claim retention idempotency and selected project-scope behavior, but the inspected API test suite does not yet demonstrate end-to-end reconciliation across:
- stock move value and inventory journal;
- contractor supply settlement and claim deduction;
- claim payable, retention, advance recovery and contractor ledger;
- payment allocation and payable reduction;
- reversed issue/claim/payment and all compensating journal entries.

This is a Phase F/Phase G implementation acceptance requirement, not a blocker to designing the shared Business Partner identity table itself.

## 33. Phase A checkpoint update — accounting crosswalk

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust schema, routes, permissions and integration tests | Core inspection complete; embedded test inventory and final route edge cases pending |
| A3 | Inspect legacy Prisma models, API routes and tests | Model and endpoint-family inventory complete; detailed nested-handler review pending |
| A4 | Map frontend service clients to actual Next.js/Rust handlers | Main service-client/BFF split mapped; full endpoint/method parity matrix pending |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Main gaps documented; nested-resource and FK matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Claim and stock posting paths mapped; complete COA decisions and cross-domain tests pending |
| A7 | Produce requirements crosswalk and migration recommendation | Initial recommendation; final crosswalk awaits remaining evidence |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |


## 34. Embedded Rust unit-test inventory and test-database safety — A2/A6

The targeted source inspection found embedded tests in:
- API `routes/claims.rs`: project-scoped advance recovery, checked claim amount sums, invalid/overflowing claim net, and concurrent/committed advance-balance recovery behavior.
- API `routes/ai.rs`: input/normalization tests.
- API `routes/company.rs`: company/settings validation tests.
- API `routes/payroll.rs`: extensive payroll calculation, attendance and lifecycle tests.
- API `routes/projects.rs`: project/budget helper tests.
- API `routes/reports.rs`: report helper tests.
- Accounting `reconciliation.rs`: reconciliation helper test.
- Core `account_role.rs`, `idempotency.rs`, `money.rs` and `session.rs`: account role, idempotency, money and session tests.
- DB `lib.rs`: database helper/configuration tests.

No embedded test markers were detected in the inspected contractor, procurement, inventory, asset, payment or wallet route source files. This is a targeted source inspection, not a compiler-driven exhaustive count of every test in the workspace. The API integration test directory inventory is recorded in section 28.

### Critical test isolation finding

The embedded database tests in `backend/crates/api/src/routes/claims.rs` use a helper that selects `YL_TEST_DATABASE_URL` **or falls back to `DATABASE_URL`**. By contrast, the dedicated API integration tests inspected use only `YL_TEST_DATABASE_URL` and skip unless explicitly configured (or fail when `YL_TEST_DATABASE_REQUIRED=1`).

This means running the claims module tests with a normal runtime `DATABASE_URL` but without `YL_TEST_DATABASE_URL` can target the runtime-configured database. The audit does not claim that this happened, and no test was executed as part of this review. However, the fallback violates the required test isolation policy.

**Required remediation before running these tests:** change every database-backed test helper to accept only `YL_TEST_DATABASE_URL`; when missing, skip locally or fail under `YL_TEST_DATABASE_REQUIRED=1`. Do not use `DATABASE_URL` as a test fallback. Then run the suite against a disposable database with `YL_TEST_DATABASE_REQUIRED=1`. This remediation should be a separate, reviewed test-safety checkpoint and must not touch production/runtime DB configuration.

## 35. Phase A checkpoint update — workspace test review

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust schema, routes, permissions and tests | API test directory and targeted embedded tests reviewed; broader workspace test scan and handler edge cases pending |
| A3 | Inspect legacy Prisma models, API routes and tests | Core model and route-family inventory complete; detailed nested-handler review pending |
| A4 | Map frontend service clients to actual Next.js/Rust handlers | Main service-client/BFF split mapped; method-level endpoint matrix pending |
| A5 | Complete data ownership, tenant/project FK and authorization matrix | Main identity and permission gaps documented; nested-resource matrix pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Main posting flows and coverage mapped; account policy and cross-domain reconciliation pending |
| A7 | Produce requirements crosswalk and migration recommendation | Initial recommendation; final crosswalk awaits remaining evidence |
| A8 | Review Phase A deliverables and approve Phase B scope | Pending |


## 36. Nested legacy handler review — inventory, machinery supplies and contractor contracts (A2–A5)

This review inspected the route handlers, authorization helpers and service implementations for inventory transactions/adjustments/items/warehouses, machinery supplies and settlements, fuel transactions/usage, machinery assignments, contractor lifecycle/compliance and contract root/detail.

### 36.1 Confirmed positive controls

- The legacy requirePermission helper authenticates the caller and checks the named permission. It does not itself apply record ownership, project scope or tenant scope.
- Contractor lifecycle and compliance detail routes additionally call buildAccessScope(user, "contractor") and resolve the parent contractor before operating/reading.
- Contract list/detail/update/delete routes use buildAccessScope(user, "contract"); contract creation checks that the selected contractor is visible under the contractor scope.
- Machinery list and assignment-history routes use buildAccessScope(user, "machinery"); assignment writes first resolve the scoped machine.
- Fuel transaction listing applies buildAccessScope(user, "fuelTransaction"); fuel usage listing applies buildListScope(user, "fuelUsage").
- Timesheet listing applies buildListScope(user, "timesheet").
- The access-control helper distinguishes admin/content-permission full visibility from creator/grant visibility for supported record entities. This is application-level record sharing, not a tenant boundary.

### 36.2 Confirmed legacy scope gaps

**Machinery supply endpoints are not record-scoped in the inspected implementation.**

- GET /api/machinery-supplies checks machinerySupplies:view, then calls listSupplies(filters); the service constructs filters only from user-supplied query parameters and runs count/list/aggregate queries without caller ownership or project predicates.
- GET /api/machinery-supplies/[id] checks the same permission and calls getSupply(id); the service loads by ID without caller scope.
- POST /api/machinery-supplies/[id]/actions checks machinerySupplies:approve for reversal or machinerySupplies:create for installation, then calls service methods that load the supply by ID without caller scope.
- GET /api/machinery-supplies/settlements checks machinerySupplies:view, then calls listPendingSettlements(contractorId?); the service query is not scoped to the caller. A caller able to use this permission can request all pending settlements if no contractor filter is supplied.
- issueMachinerySupply validates recipient existence/status and item existence, but the inspected service does not verify that the warehouse, item, machine, contractor and optional project belong to one company/project context. projectId is accepted as a nullable string and copied to the stock movement/supply.
- The settlement-to-claim service checks that the claim is DRAFT and that its contractor matches the settlement contractor. It does not verify a shared project/contract context between the issue and claim. The settlement carries no enforced project FK; the legacy claim project reference is not a tenant-safe relational key.

These are confirmed authorization/integrity gaps in the inspected legacy code paths. Whether they are reachable by a particular non-admin role depends on its effective permission grants; no live role configuration or HTTP exploit test was run in this audit.

**Inventory catalogue and ledger endpoints have no caller/project predicates in the inspected handlers.**

- GET /api/inventory/items, /warehouses, /transactions and /adjustments require inventory:view but query their tables without buildAccessScope, buildListScope or a project predicate.
- The inspected legacy schema has no companyId on InventoryItem, Warehouse, StockTransaction or InventoryBalance. Warehouse projectName and StockTransaction projectId are nullable free-form strings, not project foreign keys.
- This legacy data model cannot enforce company/project ownership at the database level. It is effectively a shared catalogue/ledger for the current legacy application, not a tenant-ready inventory schema.
- The Rust API's project-scope policy tests must not be taken as proof that these separate Next.js/Prisma endpoints enforce the same policy.

This should be treated as a Phase A blocking design finding for any multi-company or project-scoped cutover. It does not, by itself, prove exposure across distinct legal companies in the currently deployed legacy installation.

### 36.3 Other cross-record integrity points

- Machinery assignment POST scopes the machine, but resolves the destination contractor and optional contract with global findUnique lookups. It verifies that the contract belongs to the selected contractor, but does not prove that the contractor/contract are visible in the caller's record scope or share a project/tenant with the machine.
- Contract create verifies contractor visibility, but projectName remains free text. The legacy contract model therefore cannot enforce project ownership or project-scope inheritance.
- Fuel transaction list is record-scoped, but the creation flow accepts nullable asset/container/contractor/machinery references and uses the record's creator/approval behavior; a full referenced-entity ownership matrix is still needed for the detail/update/delete and related expense paths.
- The supply reversal service has a strong business-state guard: it refuses to reverse a supply whose applied deduction is on a non-DRAFT claim, and stock restoration is performed through a ledger reversal. However, its service entry point is called after permission checking without first proving caller access to the target supply.
- Supply settlement application is transactional and prevents duplicate application through the settlement state/unique source relationship, but same-contractor matching alone is insufficient when that contractor has work across multiple projects/contracts.

### 36.4 Required target controls

Before migrating these workflows to Rust/PostgreSQL, the target design and acceptance tests must enforce:

1. Company ownership on every inventory, warehouse, machinery, contractor, contract, fuel, supply and settlement record.
2. Composite tenant-aware foreign keys for related company-owned records where feasible.
3. Project foreign keys rather than free-form project labels for financial/operational records.
4. Caller authorization on list, detail, update, approve, post, install, settle, reverse, export and aggregate operations—not only the root page.
5. Parent-child scope inheritance for nested resources; a valid ID must not bypass parent authorization.
6. Cross-reference validation at write time: warehouse/item, machinery/contractor, contract/contractor, issue/claim, project/contract and settlement/claim must agree on company and applicable project/contract.
7. Explicit tests for cross-user, cross-project and cross-company denial, including aggregates and pending settlement pickers.
8. A separate test proving that a settlement cannot be deducted from a claim for a different project or contract merely because the contractor is the same.

### 36.5 Phase A status correction

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Verify repository, PR, branch and commit baseline | Complete |
| A2 | Inspect Rust schema/routes/permissions/tests and legacy nested handlers | Core Rust review complete; legacy nested review expanded; full workspace test inventory and remaining handler families still pending |
| A3 | Inspect legacy Prisma models, API routes, services and tests | Core models and route families reviewed; machinery-supply service and several nested handlers reviewed; remaining endpoint families/test mapping pending |
| A4 | Map frontend service clients to actual handlers | Main client/BFF split documented; method-level endpoint map remains pending |
| A5 | Complete ownership, tenant/project FK and authorization matrix | Material legacy inventory/supply scope gaps identified; exhaustive cross-resource matrix remains pending |
| A6 | Compare financial effects, settlement/reversal/idempotency and stock accounting | Claim/stock/supply settlement paths inspected; full account reconciliation and edge-case tests pending |
| A7 | Produce final requirements crosswalk and migration recommendation | Pending A2–A6 closure |
| A8 | Review Phase A and approve Phase B scope | Pending |



## 37. Frontend service-client to handler map — A4 method-level update

The service-client inspection confirms that the contractor/contract, machinery, fuel, inventory and machinery-supply clients use the legacy API base directly. Their requests are not sent through the BFF catch-all.

| Frontend client | Direct request families observed | Current execution path |
|---|---|---|
| contract-api.ts | GET/POST /contracts; GET/PUT/DELETE /contracts/[id]; GET/POST /contracts/[id]/rates; PUT/DELETE /contracts/[id]/rates/[rateId]; POST /contracts/[id]/rates/[rateId]/approve; GET/POST /contracts/[id]/variations; POST /contracts/[id]/variations/[variationId] | Direct /api/* legacy Next.js route family |
| contractor-api.ts | /contractors and nested contractor operations; /timesheets and monthly-summary/approve/bulk; /fuel-usage and summary/monthly-analysis/daily-detail/PDF/bulk; /machinery and its summary/report/rate/assignment-related operations | Direct /api/* legacy Next.js route family |
| asset-api.ts | /assets; /fuel-transactions; /fuel-containers; related maintenance, asset-log and fuel reporting routes | Direct /api/* legacy Next.js route family |
| inventory-api.ts | /inventory/items, categories, units, warehouses, transactions, adjustments, stock, alerts and valuation; /machinery-supplies, installations, settlements and consumption reports; /contractor-claims/[claimId]/supply-settlements | Direct /api/* legacy Next.js route family |

### Routing consequence

- The shared service request helpers use API_BASE = "/api" and concatenate the feature endpoint.
- The BFF catch-all is mounted at /api/bff/[...path]. It is only entered when the client explicitly requests /api/bff/....
- The BFF then selects Rust or legacy based on the prefix catalogue. It does not intercept or rewrite a direct /api/contracts, /api/inventory or /api/machinery-supplies request.
- Therefore the current Rust prefix entries for /contracts, /contractors, /inventory, /assets and /machinery do not establish that these frontend feature clients use Rust.
- No global API_BASE rewrite is safe. The clients expose different response envelopes and lifecycle expectations, and some feature paths have no matching Rust endpoint family at all.

### Safe migration unit

Migrate one resource family at a time. For each family, record the exact method/path matrix, request and response DTO parity, permission and scope parity, idempotency/reversal behavior, financial reconciliation, and browser acceptance. Only then switch that family to the BFF/Rust path. Keep the direct legacy endpoint available until the new path passes those checks and rollback behavior is documented.

This closes the client-base/BFF routing question for the inspected service files, but the exhaustive method-to-individual-handler authorization and test matrix is still open. In particular, the nested contract rates/variations, contractor claims/advances/payments, machinery operations, fuel detail/update/delete, inventory stock actions and settlement application routes still require individual handler review.

### A4 status correction

A4 is now **service-client family mapping complete; individual method/handler parity matrix pending**. No client was modified and no route was switched.


## 38. Fuel edit and settlement consistency review — A3/A6

The fuel transaction and fuel usage detail handlers were inspected alongside machinery-charge.service.ts.

### 38.1 Confirmed identity-drift risk on fuel edits

- FuelTransaction PUT scopes the original transaction to the caller, but its update schema permits changing contractorId, machineryId, type, containerId and other source fields.
- When a linked FuelUsage exists, the handler mirrors the updated contractorId/machineryId and other fields into FuelUsage.
- The linked SupplySettlement is not updated with the new contractorId or machineryId. The handler re-syncs only amountMinor through syncFuelSettlement.
- Billable eligibility and charge calculation are based on the original transaction's contractorId/machineryId and original type, not the effective post-update identity/type.
- FuelUsage PUT likewise permits changing contractorId and machineryId. It updates the linked FuelTransaction, but settlement synchronization/create uses the existing FuelUsage contractorId/machineryId values captured before the edit.
- Therefore an edit that changes the contractor or machinery can leave FuelTransaction, FuelUsage and SupplySettlement pointing at different identities. Changing an ISSUE to another type can also leave the existing settlement attached unless a separate guard prevents the transition; the inspected handler does not show that guard.

This is a confirmed consistency weakness in the inspected update logic. No live database mutation or HTTP test was run.

### 38.2 Direct-to-contractor fuel parity gap

- FuelTransaction creation marks an issue billable only when type is ISSUE and both contractorId and machineryId are present.
- FuelUsage creation requires both contractorId and machineryId.
- createFuelSettlement requires both machineryId and contractorId.
- This means the legacy fuel settlement path does not support a billable direct-to-contractor fuel issue without machinery, even though the machinery-supply path now supports direct-to-contractor stock supplies.
- This does not satisfy the requested business case where fuel can be supplied to a contractor without a machinery assignment. The target design must make machinery attribution optional while keeping contractor identity mandatory for contractor charges.

### 38.3 Required remediation and acceptance coverage

Before the fuel workflow is migrated or reused:

1. Compute the effective post-edit transaction, usage and settlement identities together.
2. Either forbid changes to contractor/machinery/type after a settlement exists, or update all three records atomically with explicit revalidation.
3. Reject edits that would move a posted/applied settlement to a different contractor, project or contract; use a controlled reversal and replacement issue instead.
4. Make settlement contractor and optional machinery derive from the authoritative source issue at creation and validate them again when applying to a claim.
5. Support contractor-only fuel issues with nullable machineryId.
6. Add tests for contractor reassignment, machinery reassignment, ISSUE-to-TRANSFER/PURCHASE conversion, settlement amount changes, applied/posted settlement locks, and direct contractor fuel issue.
7. Reconcile source fuel transaction, usage mirror, settlement amount/identity and claim deduction after both forward edits and reversals.

### 38.4 A6 status correction

A6 now has concrete legacy settlement identity-drift and direct-fuel parity findings. The final chart-of-accounts crosswalk and end-to-end posting/reversal reconciliation evidence remain outstanding.


## 39. Nested approval, claim-settlement and machinery-operation checks — A2/A3/A5/A6

### 39.1 Timesheet approval bypasses the record-scope helper

The legacy POST /api/timesheets/[id]/approve handler checks timesheets:approve, then performs findUnique({ id }) and update({ where: { id } }). Unlike the timesheet list/detail/update/delete handlers, it does not call buildAccessScope/buildListScope or resolve a scoped parent machine/contractor. The endpoint therefore relies on the permission grant alone for target selection. Add an explicit scope lookup before mutation and a cross-user denial test. Do not assume that the permission catalog alone represents per-record access.

### 39.2 Settlement DELETE does not bind the supplied settlement to the route claim

POST/DELETE /api/contractor-claims/[id]/supply-settlements first resolves the route claim through the caller's contractor scope.

- POST then calls applySettlementToClaim(settlementId, routeClaimId, userId). The service verifies DRAFT status and matching contractor, but does not verify project/contract equality.
- DELETE calls removeSettlementFromClaim(settlementId, userId) and does not pass the route claim ID into the service. The service loads the settlement by its own ID and detaches it from whichever DRAFT claim is stored on that settlement.
- Consequently, authorization of claim A does not prove authorization of a settlement attached to claim B. If a caller can invoke the endpoint with a settlement ID from another claim, the service can act on that other claim without binding it to the authorized route claim.

This is a confirmed parent/child authorization defect in the inspected implementation. The target route must require settlement.claimId == route claim ID (and verify the caller can access both records) before removing it. Add a regression test with two claims and a settlement attached to the second claim.

### 39.3 Machinery daily-log contract reference is not relationship-validated

The daily-log POST handler correctly scopes the machinery parent. If contractId is supplied, however, it only performs a global findUnique on the contract ID. It does not establish that the selected contract is visible to the caller or that it belongs to the machinery's assigned contractor and applicable project. The final model must validate machinery/contract/contractor/project relationships atomically.

### 39.4 Nested resource checks that are correctly parent-bound

The inspected contract rates and variations handlers first resolve the contract under the caller's contract scope, then constrain child lookup/mutation by both child ID and parent contract ID. Contractor bank-account edit/verify handlers resolve the scoped contractor and verify account.contractorId equals the route contractor ID. Contractor contacts/documents similarly resolve the scoped contractor before listing or writing child rows. These are useful patterns to preserve.

### 39.5 Claims, advances and payments — initial nested-route review

- Claim list/detail/edit/workflow handlers resolve claims through the contractor scope before performing lifecycle actions. The claim workflow currently uses a shared approve permission for several distinct transitions (verify, finance review, approve/post, reject, reverse and retention release); the final permission matrix must split these duties and define separation-of-duties rules.
- Advance list/detail/write-off paths inspected use contractor scope. Creation must still be checked with the service for target contractor/contract/wallet relationship validation and project matching.
- Contractor payment list/detail/reversal and allocation routes resolve the payment through contractor scope. Payment creation first verifies that the contractor is visible. Allocation service validation and claim/contract/project matching remain part of the A6 financial review.

### 39.6 Required regression coverage

Add explicit tests for:
- timesheet approval against another user's/ungranted record;
- removing a settlement ID that belongs to a different route claim;
- applying a settlement for the same contractor but a different project/contract;
- a daily log referencing a contract belonging to a different contractor/project;
- nested child IDs that belong to a different parent;
- each claim workflow transition under its own permission, including unauthorized cross-role attempts.

### 39.7 Phase A checkpoint status

| Checkpoint | Work | Status |
|---|---|---|
| A1 | Repository/PR/branch baseline | Complete |
| A2 | Rust and legacy handler authorization/test review | Core review complete; remaining route families and full workspace test inventory pending |
| A3 | Legacy model/API/service/test crosswalk | Core contractor/contract/machinery/fuel/supply paths inspected; remaining endpoint families and test mapping pending |
| A4 | Frontend client to handler mapping | Client-family map complete; method-level matrix pending |
| A5 | Tenant/project/record-scope matrix | Confirmed legacy scope and parent-binding defects documented; exhaustive matrix pending |
| A6 | Financial lifecycle and reconciliation | Fuel settlement identity drift and claim-settlement scope gaps documented; full COA and reconciliation evidence pending |
| A7 | Final requirements crosswalk/recommendation | Pending |
| A8 | Phase A gate review | Pending |


## 40. Rust workspace integration-test inventory and database fallback — A2 test-safety follow-up

The accounting crate contains one integration-test file, backend/crates/accounting/tests/integration.rs, with eight PostgreSQL-backed test functions covering:
- balanced posting and financial statements;
- rejection of unbalanced journals;
- exactly-once source-document posting;
- journal reversal and net-zero statements;
- dashboard KPI agreement with statements;
- STOP budget enforcement;
- subledger/GL reconciliation and CSV export;
- employee-loan issue, repayment and reversal reconciliation.

These tests seed a uniquely named company and related rows inside a transaction and roll the transaction back. That rollback design is useful, but the test helper's connection selection is not isolated:

1. It first accepts YL_TEST_DATABASE_URL.
2. If absent, it accepts DATABASE_URL from the process environment.
3. If absent, it reads DATABASE_URL from backend/.env.
4. YL_TEST_DATABASE_REQUIRED only causes failure when no URL is found or connection fails; it does not require the URL to be YL_TEST_DATABASE_URL.

Thus setting YL_TEST_DATABASE_REQUIRED=1 while leaving only DATABASE_URL configured still permits the accounting integration tests to connect to the runtime-configured database. Although the inspected tests wrap their fixture writes in a transaction and roll back, they can still acquire locks, exercise triggers/constraints, and issue queries against that database. The rollback behavior is not a substitute for explicit test database isolation.

**Required correction:** accounting integration tests must use only YL_TEST_DATABASE_URL. When it is missing, skip locally or fail when YL_TEST_DATABASE_REQUIRED=1. Do not read DATABASE_URL or backend/.env from tests. Run them only against a disposable PostgreSQL database.

### Current test inventory boundaries

- API integration directory: 10 listed test source files (including the 2 project/claim-specific coverage files, user/auth lifecycle, settings and AI chat).
- Accounting integration directory: 1 file with 8 test functions.
- Embedded unit tests: targeted markers in API claims/AI/company/payroll/projects/reports, accounting reconciliation, core account-role/idempotency/money/session, and DB helper modules.
- No test run is claimed in this audit. The review is source inspection only.
- A compiler-driven, exhaustive scan of all Rust source files and test targets is still required before stating that every workspace test has been inventoried.

### A2 test-safety status correction

A2 remains open. The API claims test helper and accounting integration helper both have DATABASE_URL fallback behavior and must be isolated before any database-backed test execution. The broader workspace test-target inventory is also still pending.


## 41. Contractor advance/payment and machinery-assignment service validation — A3/A5/A6

### 41.1 Advance contract relationship is not validated in the service

The advance route verifies that the contractor is visible to the caller, then passes optional contractId into createAdvance. The service confirms the contractor exists, but does not load/validate the selected contract or assert contract.contractorId == contractorId. The advance row and contractor-ledger entry can therefore carry a contract reference that does not belong to the selected contractor. The target must validate company, contractor and contract as one relationship before posting the advance.

### 41.2 Payment contract relationship and allocation dimensions

- Payment creation verifies the selected contractor is visible, then passes optional contractId to recordPayment. The service confirms the contractor exists, but the inspected creation path does not validate that the optional contract belongs to that contractor.
- Payment allocation validates that every claim belongs to the same contractor as the payment and is POSTED/PARTIALLY_PAID, and checks the amount against the outstanding balance.
- If a payment has a non-null contractId, the allocation service does not also require claim.contractId to match payment.contractId. This can attribute a contract-specific payment to a different contract for the same contractor unless the business explicitly intends contract-level payments to be freely fungible.
- If cross-contract allocation is intended, it must be an explicit, auditable rule; otherwise enforce contract equality when payment.contractId is set. Project allocation must be considered as part of that policy.

### 41.3 Machinery assignment relationship controls

The assignment route scopes the machinery parent and checks that the target contract belongs to the selected contractor. It resolves the target contractor and contract with global ID lookups, however, rather than proving both are visible to the caller. The assignment service itself maintains the temporal history and denormalized active-contractor pointer transactionally, but does not validate the contract/contractor/project relationship. The target must preserve the temporal history behavior while enforcing caller scope and company/project relationship constraints at the service boundary.

### 41.4 Existing strengths

- Contractor advance creation and contractor payment creation use transactions to couple the expense/wallet and contractor-ledger effects.
- Payment creation has an idempotency-key short circuit and a compliance gate before money rows are written.
- Payment allocations are constrained to the payment's contractor, posted/payable claims, available payment amount and claim outstanding balance.
- Payment reversal unwinds allocations and records compensating financial activity rather than deleting the payment.
- Machinery assignment transfer closes superseded assignments, creates a new history row and updates the machinery's denormalized contractor pointer in one transaction.

### 41.5 Required acceptance tests

- Reject an advance whose contract belongs to another contractor or company.
- Reject a payment whose contract belongs to another contractor or company.
- When a payment has a contractId, reject allocation to a claim for another contract unless an explicitly approved cross-contract allocation policy is implemented.
- Verify a contractor with multiple projects cannot have a contract-specific advance/payment silently attributed to a different project.
- Verify assignment target contractor and contract are visible to the caller and valid for the machine/company/project.
- Verify assignment history and active pointer remain consistent after transfer, backdated transfer and assignment edit.



## 42. Machinery nested-resource and parent-scope review — A3/A5

### 42.1 Controls that correctly bind children to a scoped machine

- Assignment history list/create resolves the machine through buildAccessScope before listing or creating assignment rows.
- Assignment update resolves the scoped machine and verifies assignment.machineryId equals the route machine ID.
- Daily-log list/create and detail update/delete resolve the scoped machine and bind the log's machineryId to the route machine.
- Downtime list/create and detail update/delete follow the same scoped-parent and child-to-parent binding pattern.
- Machinery list/detail and the primary summary/report endpoints generally use machinery record scope; aggregate fuel/timesheet totals use the corresponding aggregate scope.

### 42.2 Remaining relationship and parent-scope gaps

- Machinery PUT can change assignedContractorId. The handler scopes the current machine, but the inspected update path does not first resolve the new contractor through contractor scope or validate that the contractor is active/valid. It then creates a transfer-history row from the supplied ID.
- Assignment PUT can change contractId and projectName. It binds the assignment to the scoped machine, but the route/service does not validate that the new contract belongs to the assignment's contractor or that its project agrees with the machine/assignment context.
- Daily-log PUT can change contractId. It scopes the machine and confirms the log belongs to it, but the service simply writes the supplied contractId; it does not repeat contract existence/contractor/project validation.
- Daily-log POST checks only that an optional contract ID exists; it does not compare that contract with the machine's assigned contractor or project.
- Machinery rates nested GET/PUT/DELETE scope the rate records by machineryRate ownership/grants and constrain machineryId, but do not consistently first resolve the route machine through machinery scope. The target must enforce parent authorization before exposing or mutating nested rates, not rely only on child-record ownership.
- Machinery assignment and daily-log projectName fields are free text. They cannot serve as enforceable project authorization or financial dimensions.

### 42.3 Target requirements

For the target Rust model, assignment, rates, daily logs and downtime must all inherit company and machine authorization. A contract reference must be checked against the assigned contractor and project at the effective date. A contractor transfer must validate the destination Business Partner/contract relationship and preserve temporal assignment history. Project dimensions must be relational IDs, not labels.

Add tests for unauthorized contractor reassignment, a contract from a different contractor, a project mismatch, child-ID/parent-ID mismatch, and a user who can access a child record but not its parent.


## 43. Legacy automated-test tree inventory — A2/A3/A5/A6

A recursive Git tree inventory on this branch found **111 frontend test/spec files**:
- 61 API tests;
- 2 component tests;
- 1 Playwright E2E spec;
- 1 hook test;
- 15 HR tests;
- 19 library tests;
- 12 service tests.

The backend has 10 API integration-test source files plus one accounting integration-test file, in addition to embedded Rust unit tests. This is a source-tree count, not a test execution result or assertion count.

### 43.1 Relevant positive coverage

- contracts.test.ts covers contract creation/list/detail, effective-dated rates, approval, timesheet rate snapshots, variation approval/rejection and contract delete/update.
- contractors-scoping.test.ts covers contractor list scope, own-record visibility, permission gates and bulk-action scope.
- contractor-compliance.test.ts covers compliance gates, payment authorization, contractor lifecycle, bank-account verification, contacts, and out-of-scope compliance/child access.
- contractor-financials.test.ts covers claim math/workflow, concurrent double-approval exactly once, advances/FIFO recovery/write-off, payment idempotency/allocation/reversal, retention release, ledger/outstanding and out-of-scope claim IDs.
- machinery-ops.test.ts covers assignment history, transfer chronology, contract belonging to target contractor, daily-log validation, downtime, fuel variance and some watcher scope behavior.
- fuel-billing.test.ts covers issue/usage settlement creation, amount snapshot, repricing, applied/posted locks and deletion behavior.
- machinery-supplies.test.ts covers issue/read/actions, settlement lifecycle, installation, consumption reports and permission gates.
- inventory-billing.test.ts covers billable pricing, free vs deductible issues, direct contractor recipient, stock valuation and permission distinction between inventory issue and contractor supply.
- inventory.test.ts, stock.test.ts and service-level inventory/stock tests cover catalogue validation, no-negative-stock, transfers, idempotency, adjustment approval, reversal and deterministic balance rebuild.
- access-control.test.ts covers creator/grant scope, content permission, approval list scope and approved-only aggregate behavior.

### 43.2 Important missing regression assertions

The inspected relevant suites do not currently assert:
- timesheet approval rejects an out-of-scope timesheet ID;
- inventory items/warehouses/transactions/adjustments/stock cards and stock actions are filtered/denied according to project/tenant scope;
- machinery supply list/detail/installation/consumption report/pending settlement endpoints enforce caller scope;
- settlement DELETE rejects a settlement attached to a different route claim;
- a same-contractor settlement cannot be applied to a different project/contract claim;
- fuel transaction/usage contractor or machinery reassignment keeps settlement identity synchronized;
- a billable direct-to-contractor fuel issue with no machinery is supported;
- a daily log or assignment cannot reference a contract from a different contractor/project;
- an advance/payment contractId must belong to the selected contractor/company;
- contract-specific payment allocation cannot cross to another contract unless policy explicitly allows it.

### 43.3 Historical testing report caveat

TESTING_REPORT.md contains a dated 2026-10-15 update stating 66 files / 625 tests. That is a historical report and is not current verification. The present branch tree has 111 frontend test/spec files; no current test run, case count, lint, type-check or build result is claimed here.

The Playwright E2E spec exists in the tree, but its presence alone does not prove the required native-PostgreSQL browser acceptance journey has passed.

### 43.4 A2/A3 test-mapping status

The repository-wide test file inventory is now available at tree level and the contractor/machinery/fuel/inventory test families have been sampled. Remaining work is to map individual handlers to assertions, inspect the full Playwright E2E coverage and reconcile the test inventory with the workspace's actual configured test commands. Database-backed tests remain unexecuted until the test URL fallback is fixed and isolated PostgreSQL is confirmed.


## 44. Test harness safety and browser-acceptance coverage — A2

### 44.1 Frontend Vitest isolation is fail-closed

- vitest.config.ts explicitly overrides DATABASE_URL to the disposable SQLite file prisma/db/test-vitest.db.
- tests/setup.ts checks that DATABASE_URL contains test-vitest.db before it runs Prisma db push with --accept-data-loss and deletes test rows.
- If that guard fails, setup throws before resetting tables.
- This is a good isolation pattern for the legacy Next.js/Prisma test suite. It does not validate PostgreSQL-specific behavior.

### 44.2 Playwright E2E fixture safety

- tests/e2e/browser-acceptance.spec.ts requires YL_E2E_PASSWORD of at least 12 characters.
- backend/crates/api/src/bin/e2e_seed.rs requires explicit YL_E2E_SEED=1, requires DATABASE_URL, and refuses any database whose parsed database name is not exactly yakledger_e2e.
- The seed uses the production Argon2 password hashing implementation and creates two disposable companies, separate tenant admins, a project viewer and a scoped finance user, project memberships, chart of accounts, cost center and WARN/STOP/IGNORE budgets.
- The Playwright spec exercises real login, HttpOnly access/refresh cookies, reload/session refresh, project scope, cross-company project isolation, budget posting controls, cost-center UI and the sanitized AppSettings import.
- This is meaningful browser acceptance coverage for the migrated Rust/BFF platform and project/finance flows. It does not yet exercise contractor onboarding, contract lifecycle, claims, advances, machinery assignment, fuel or inventory migration.

The E2E seeder's database-name guard is stronger than the accounting/API test helper URL fallback. Keep the E2E database isolated and never repoint it to the normal development or production database.

### 44.3 Documentation drift

- TESTING_REPORT.md is historical and reports 66 frontend files / 625 tests in its 2026-10-15 update.
- docs/architecture/13_TESTING_AND_DATA_INTEGRITY.md reports 100 files / 884 tests and explicitly describes the target testing plan as not yet fully implemented.
- The current branch tree contains 111 frontend test/spec files.
- These counts use different dates and possibly different counting rules. They must not be treated as a current passing-test count. CI output or a fresh local test run is required to establish current pass/fail totals.

### 44.4 A2 status

Frontend test harness safety and E2E seed safeguards are source-reviewed. PostgreSQL integration-test safety is still blocked by the DATABASE_URL fallback in the accounting integration helper and API claims test helper. No test, build, typecheck or Playwright run was performed during this documentation audit.


## 45. Full legacy inventory and fuel-container route review — A3/A5

### 45.1 Inventory endpoints use permission-only authorization

The remaining item/category/unit/warehouse/alerts/valuation routes were inspected. The legacy inventory family consistently uses inventory:view/create/edit/issue/adjust/approve permissions, but does not apply the record-level access-control helpers used by contractor/machinery/fuel records.

- Item detail GET loads by ID with findUnique. Item update calls updateItem by ID after permission and payload validation.
- Warehouse update calls updateWarehouse by ID after permission and payload validation.
- Category and unit lists query all active rows (or all rows when includeInactive=true); category/unit mutations use their IDs without caller record scope.
- Stock alerts and inventory valuation call services without caller/project scope.
- Stock balances and stock cards call getBalances/getStockCard without caller/project scope. Stock reconciliation and transaction reversal/adjustment approval are permission-gated but not scoped to a project/warehouse/company.
- Transactions and adjustments list handlers similarly query without a caller/project predicate.

The existing legacy data model has no companyId on InventoryItem, Warehouse, InventoryCategory, UnitOfMeasure, StockTransaction or InventoryBalance. A warehouse has only free-text projectName; stock transactions have nullable free-text projectId. These rows cannot be reliably isolated by company or project. The current behavior is a shared legacy inventory catalogue/ledger. The target must not copy this model as the final multi-company schema.

### 45.2 Fuel-container scope behavior

- Fuel-container listing checks assets:view or content:fuel-containers.
- Without the content permission, the container query applies asset record scope and the stock aggregation applies fuelTransaction record scope.
- With content:fuel-containers, both are intentionally unrestricted at the legacy record layer.
- This is still not a company boundary: the inspected legacy asset/fuel transaction schema is not tenant-keyed. The target must enforce company scope independently of any content-wide permission.

### 45.3 Positive test coverage and gap

The legacy tests cover item price rules, free vs recoverable contractor supplies, direct contractor supply, inventory valuation, stock issue/receipt/transfer, no-negative stock, adjustment approval, reversal and idempotency. They do not test cross-user/project/company visibility for inventory catalogue, stock balances/cards, alerts, valuation or transaction actions.

### 45.4 Target controls

All inventory master data and stock operations must carry companyId and relational project/warehouse dimensions. Enforce company ownership on item/category/UOM/warehouse references, and project authorization on stock movement, valuation, alerts, reconciliation, approval and reversal. A company-wide inventory permission may widen project visibility only inside the active company; it must never widen company tenancy.


## 46. Rust workspace source-level test-target scan — A2

A recursive tree scan identified 61 Rust source/test files across the six workspace crates. All 61 files were inspected for inline unit-test attributes and database URL resolution.

### 46.1 Test locations found

- API integration tests: 10 files under backend/crates/api/tests.
- Accounting PostgreSQL integration tests: 1 file under backend/crates/accounting/tests, containing 8 test functions.
- Inline unit tests exist in:
  - API bootstrap and middleware;
  - API auth_ext project guards;
  - API routes for AI, claims, company, payroll, projects and reports;
  - accounting reconciliation and reports;
  - core account roles, config, idempotency, money and sessions;
  - DB connection/migration helper tests.
- The API test files cover AI access, claim retention integrity, company settings and HTTP routes, explicit legacy user identity mapping, project/company scope, session expiry/refresh replay, user lifecycle, user permissions and provisioning.
- The project_scope integration suite contains tests for company/project isolation, contractor/contract/claim scope, project membership, budget versioning and immutability, budget STOP/WARN/IGNORE, and blocking project-scoped access to company-wide catalogues/operations.

### 46.2 Database test URL scan

- The API integration tests use YL_TEST_DATABASE_URL and their shared test harness supports optional local skipping / required CI execution.
- The accounting integration helper is the exception: it falls back to DATABASE_URL and backend/.env after checking YL_TEST_DATABASE_URL. It must be changed to test-only URL resolution before running the accounting integration suite.
- e2e_seed is not a test helper fallback: it requires explicit YL_E2E_SEED=1 and rejects database names other than yakledger_e2e.
- The db migrate binary reads DATABASE_URL by design because it is an operational migration command, not a test target.

### 46.3 Coverage boundary

This completes the **Rust source-level test-target inventory**. It does not prove that all Rust unit/integration tests pass, and it does not replace a fresh cargo test run against isolated PostgreSQL. The audit did not execute cargo, Vitest, TypeScript, lint, build or Playwright.

### 46.4 A2 status

A2's Rust test-source inventory is now complete. A2 remains open only for actual isolated test execution and final handler-by-handler verification against the source-level coverage map.


## 47. Phase A current gate — 2026-12-10

| Checkpoint | Current status | Remaining exit condition |
|---|---|---|
| A1 — Repo/PR/branch baseline | Complete | None; continue preserving PR #1 as open/draft/unmerged |
| A2 — Rust/legacy schema, routes, permissions and tests | Rust source-level test inventory complete; key route/test families inspected | Fix test-only DB URL resolution before executing accounting integration tests; execute isolated test suites; finish remaining legacy handler-to-test assertions |
| A3 — Legacy models, routes, services and tests | Core contractor, contract, machinery, supply, fuel and inventory families inspected | Finish remaining report/upload/bulk/asset and nested route families; complete exact method-to-test mapping |
| A4 — Frontend client to handler map | Client families and direct API/BFF split complete | Complete the per-method request/response/permission parity matrix for migration sequencing |
| A5 — Tenant/project/record authorization and FK matrix | Major legacy gaps and positive controls documented | Complete all resource/child/aggregate/report FK and permission rows; define final target constraints |
| A6 — Posting, settlement, reversal and reconciliation | Main claim, advance, payment, stock, fuel and supply service flows inspected; material identity/scope gaps recorded | Finish full account-role crosswalk and end-to-end stock/settlement/claim/payment/reversal reconciliation policy/tests |
| A7 — Requirements crosswalk and migration recommendation | Preliminary findings available | Produce final requirement-by-requirement coverage/gap/phase mapping after A2–A6 closure |
| A8 — Final audit review and Phase B approval | Not started | Independent review of the completed audit and Phase B design gate |

### Phase A findings that must remain visible in the final recommendation

1. Legacy inventory is global/shared and lacks company/project foreign keys; do not reuse its schema as the target tenant model.
2. Legacy machinery-supply routes/reports/pending settlements lack caller record scope; settlement DELETE is not bound to the authorized route claim.
3. Legacy timesheet approval is permission-only by ID and lacks record-scope lookup.
4. Fuel edits can desynchronize the source transaction/usage/settlement contractor or machinery identities; direct contractor-only fuel issue is unsupported.
5. Machinery/contract/daily-log/assignment references need relational contractor/project validation.
6. Advances and contract-specific payments do not validate the selected contract belongs to the selected contractor; payment allocation needs an explicit cross-contract rule.
7. API and accounting PostgreSQL test helpers must not fall back to runtime DATABASE_URL.
8. The existing Vitest SQLite suite and Rust/PostgreSQL/E2E suites cover useful but different behavior; a green result in one layer does not substitute for another.

**No application code, Prisma schema, SQL migrations or database rows were changed in Phase A.** All changes on this branch remain the audit document only. No tests or builds were executed.


## 48. Remaining report, bulk-operation and upload handler review — A3/A5

### 48.1 Contractor reports and bulk operations

Positive controls:
- Contractor bulk activate/suspend/archive/delete applies buildAccessScope and withScope to all target IDs before mutation. Archive-only users cannot hard-delete a contractor with no history.
- Contractor dashboard scopes contractor, expense, timesheet and fuel aggregate datasets.
- The seven contractor portfolio reports use a contractor access scope and pass it into report services. The individual statement endpoint additionally resolves the requested contractor under scope before generating the statement.
- Machinery bulk status updates constrain IDs through machinery access scope.
- Machinery fuel variance and summary endpoints generally scope the machine parent and their timesheet/fuel aggregates.

Remaining issues:
- Contractor dashboard derives top contractor IDs from scoped expenses, then fetches contractor names with an unscoped findMany by ID. The result is not a full contractor record leak, but the final target should apply contractor scope to this enrichment query as well.
- Machinery contractor-summary, fuel-summary and work-hours-summary search contractor names using unscoped contractor queries. Machinery rows are subsequently scoped, but the search/enrichment should also use contractor scope and never disclose out-of-scope party identity.
- Machinery work-hours-summary loads machinery-rate tiers with machineryId IN (...) but without machineryRate access scope, unlike the contractor financial-report endpoint. Ensure the rate rows are constrained to the already-scoped machine set and the same company.
- Contractor financial-report is a POST report endpoint guarded by contractors:view rather than reports:view. Confirm whether this is intentional in the permission catalogue and make report permission semantics consistent.
- Contractor and machinery upload routes accept contractorId/machineryId from multipart form data and interpolate that untrusted value into path.join under public/uploads. They do not resolve the record under caller access scope, do not verify it exists, and do not constrain the resolved path to the intended upload root. A traversal value can escape the expected per-record directory. The contractor route also selects create/edit permission based on the presence of contractorId but does not verify that the selected record is editable by the caller. Treat this as a high-priority file-write/path-containment defect. Use opaque server-generated storage keys, validate parent scope, and enforce path containment after resolution.
- The contractor/machinery image handlers validate declared MIME and size but should additionally validate actual decoded content and reject malformed/mismatched payloads. Avoid preserving untrusted metadata unless required.

### 48.2 Bulk timesheet creation bypasses record-scope validation

POST /api/timesheets/bulk accepts contractorId, optional machineryId, machineryRateId and contractId. It prefetches machinery and active contracts using global ID filters, then creates timesheets in a transaction. The handler does not resolve those parent records under the caller's contractor/machinery/contract access scopes or verify that contractor, machinery, contract and selected machinery rate belong to one consistent company/contractor/project relationship. The rate resolver looks up the supplied contract's approved rate, but does not itself establish caller authorization or contract-to-contractor ownership.

The individual timesheet create path and bulk path must share one validated domain service. Add tests for out-of-scope contractor/machinery IDs, contract belonging to another contractor, machinery-rate belonging to another machine, and cross-project/company references. Preserve the effective-dated rate snapshot behavior.

### 48.3 Bulk fuel-usage creation bypasses relationship/scope validation

POST /api/fuel-usage/bulk accepts contractorId, machineryId and containerId, then writes FuelTransaction ISSUE and FuelUsage rows in a transaction. It checks container fuel type and sufficient stock, but the inspected handler does not resolve contractor, machinery or container through caller access scope, nor validate that the machinery belongs to the contractor or that the source container is in the same company/project context. It creates paired records without a per-record idempotency key.

The target bulk operation must call the same validated single-issue domain service for every row, validate contractor/machinery/container/project/company relationships, and make replay safe. Add tests for cross-tenant/cross-project IDs, contractor-machine mismatch, container ownership, concurrent duplicate submissions and rollback when one row fails.

### 48.4 Machinery-supply endpoint context

The machinery-supply GET/detail/installations/consumption/pending-settlement routes pass only filters or a record ID into service functions; they do not pass the authenticated user or an access scope. POST issue passes only userId. Service-level existence checks are not a substitute for company/project/record authorization. All reads and writes must receive an authorized company/project context and validate item, warehouse, recipient, machinery, contract and project relationships together.

### 48.5 Asset assignment context

Asset create/update accepts assignedToId directly. The route does not resolve the selected employee under caller scope or validate company membership before writing. The target must bind asset, employee, warehouse/container and fuel transaction relations to the same company and enforce employee visibility.

### 48.6 Test mapping

The current contractor/machinery test suites cover many happy paths and several scope cases, but no reviewed assertion covers the upload path containment, bulk timesheet cross-scope relationship, bulk fuel cross-scope relationship, or machinery-supply service authorization context. Add explicit regression tests before migrating these endpoint families.


## 49. Asset logs, maintenance and fuel transaction parent validation — A3/A5/A6

### 49.1 Asset-log create does not validate the asset or operator under scope

POST /api/asset-logs checks assets:create and validates the payload shape, but writes assetId and optional operatorId directly. It does not resolve the asset through buildAccessScope(user, "asset") or the operator through employee/user scope before creating the log. The log is therefore caller-created against an arbitrary supplied parent ID, subject only to database FK existence. The list/detail/edit/delete paths do use assetLog scopes.

Asset-log PUT validates the log row itself, but accepts a replacement operatorId without resolving the operator under scope. PATCH approval uses assets:edit and record scope; the approval transition should have a dedicated approval permission rather than being bundled into general edit.

Asset-log stats aggregates scoped log rows but then resolves asset names using an unscoped asset.findMany by IDs. Apply asset scope to this enrichment query too.

The target must use relational project/company IDs rather than free-text project/workSite labels and validate asset/operator/project/company in the same transaction.

### 49.2 Maintenance has a stronger parent-validation pattern

Maintenance POST resolves the asset under the caller's asset scope before creating the maintenance row. Maintenance list/detail/update/delete use maintenance scope. Preserve this parent-first validation pattern. The legacy model still lacks an enforceable tenant key, so this is record-level scope, not complete multi-company isolation.

### 49.3 Fuel transaction creation accepts unvalidated foreign IDs

POST /api/fuel-transactions requires fuelUsage:create and validates basic transfer shape/stock quantity, but does not resolve the supplied containerId, destinationContainerId, assetId, contractorId or machineryId under the caller's access scopes. Transfer validation confirms source/destination IDs are present and different, but does not verify both containers are authorized, same-company, compatible fuel type/capacity or project context before the row is created. A contractor issue can link a contractor and machine without checking their relationship.

The target must validate all referenced records under one company/project context and enforce container ownership, source/destination compatibility, recipient/asset/machinery relationship and contractor assignment. Stock decrement and transaction creation must remain atomic.

### 49.4 Fuel usage single-create has the same relationship boundary

POST /api/fuel-usage requires contractorId, machineryId and containerId, then validates container fuel type and available stock. It does not visibly resolve the contractor, machinery or container through the caller's access scope or validate that the machine belongs to the selected contractor. Optional linkedExpenseId is also accepted without an explicit same-company/source relationship check in this handler. The transaction creates a source FuelTransaction and a FuelUsage mirror atomically, and creates a settlement for billable usage only when a machinery link exists.

The bulk endpoint has the same parent-validation gap and additionally needs replay/idempotency coverage. Reuse one domain service for both single and bulk creation.

### 49.5 Fuel read-side enrichment

- Fuel transaction stock detail loads the requested container by unscoped asset.findUnique before reading scoped transactions. Return 404 unless the container itself is visible under asset scope.
- Fuel usage summary resolves machinery type names using an unscoped machinery.findMany by IDs obtained from scoped fuel aggregate rows. Apply machinery scope to the enrichment query.
- Fuel transaction financial summary and other aggregate reports scope the transaction rows and machinery list; preserve this.
- Fuel-container content permission intentionally bypasses legacy record scope, but it must not bypass company tenancy in the target.

### 49.6 Regression tests required

- Asset-log create with an out-of-scope asset/operator; update to out-of-scope operator.
- Asset-log stats cannot enrich with out-of-scope asset names.
- Fuel transaction create/transfer with inaccessible or cross-company containers, contractor, machinery or asset.
- Transfer with incompatible fuel types and invalid destination/source ownership.
- Fuel usage create with contractor/machinery mismatch, inaccessible container or cross-company linked expense.
- Fuel stock detail and usage summary cannot disclose inaccessible container/machinery metadata.


## 50. Asset-log and fuel transaction route matrix; permission granularity correction — A2/A3/A5

### 50.1 Legacy asset-log routes

| Endpoint | Method | Permission | Scope / relationship observation |
|---|---|---|---|
| /api/asset-logs | GET | assets:view | Uses assetLog list scope |
| /api/asset-logs | POST | assets:create | Does not validate assetId/operatorId through caller scope |
| /api/asset-logs/[id] | GET | assets:view | Uses assetLog list scope |
| /api/asset-logs/[id] | PUT | assets:edit | Scopes existing log; replacement operatorId is not validated |
| /api/asset-logs/[id] | PATCH | assets:edit | Scopes existing log; approval/rejection shares general edit permission |
| /api/asset-logs/[id] | DELETE | assets:delete | Scopes existing log |
| /api/asset-logs/stats | GET | assets:view | Aggregate log scope; asset-name enrichment is unscoped |

### 50.2 Legacy maintenance routes

| Endpoint | Method | Permission | Scope / relationship observation |
|---|---|---|---|
| /api/maintenance | GET | assets:view | Uses maintenance scope |
| /api/maintenance | POST | assets:create | Resolves asset under asset scope before create |
| /api/maintenance/[id] | GET | assets:view | Uses maintenance scope |
| /api/maintenance/[id] | PUT | assets:edit | Scopes existing maintenance row |
| /api/maintenance/[id] | DELETE | assets:delete | Scopes existing maintenance row |

This is a stronger legacy parent-validation pattern than asset-log creation. Dedicated maintenance approval is not currently represented.

### 50.3 Legacy fuel routes — authorization and data validation

- Fuel transaction GET/list/detail and fuel usage GET/list/detail use record/list scope helpers.
- Fuel transaction POST requires fuelUsage:create and validates basic transfer fields and available source stock, but accepts asset/container/destination/contractor/machinery IDs without proving those references belong to the caller's company/project context.
- Fuel usage POST requires fuelUsage:create and validates container fuel type and stock, but accepts contractor/machinery/container/linkedExpense IDs without an explicit caller-scope and same-company relationship check.
- Fuel usage bulk creation has the same relationship issue and lacks an explicit per-row idempotency key.
- Fuel transaction stock detail loads the requested container without asset scope; fuel usage summary enriches machinery types without machinery scope.
- Fuel usage monthly analysis/daily detail first resolves the machinery under scope and applies aggregate scopes to fuel/timesheet rows. Preserve that pattern.

### 50.4 Permission granularity correction

The legacy Next.js claim route has a more differentiated mapping than the Rust route:
- Claim draft edit, submit, verify, finance review and void use contractors:claims:edit.
- Approve/post, reject, reverse and retention release use contractors:claims:approve.
- Claim read uses contractors:claims:view.

The Rust route registry inspected earlier uses a shared contractors:claims:approve permission for several lifecycle transitions, including submit/verify/finance review/post/retention release, with reversal separate. Keep these as two distinct current implementations in the audit; do not conflate their permission maps. The target policy should split submit, technical verify, finance review, approve/post, reject, void, retention release and reverse into explicit actions/permissions with separation-of-duties constraints.

Additional legacy least-privilege inconsistencies:
- Contractor advance PUT (edit recovery terms/notes) uses contractors:advances:create.
- Contractor payment allocation POST/DELETE uses contractors:payments:create.
- Asset-log PATCH approval/rejection uses assets:edit.
- Contractor financial-report POST uses contractors:view while the portfolio reports use reports:view.

These may be deliberate permission reuse in the current permission catalogue, but they should be resolved explicitly in the target matrix rather than copied accidentally.


## 51. Test assertions checked against the new handler findings — A2/A3/A5

The following test files were inspected by test-name inventory and relevant setup/assertion review:

| Test file | Existing useful coverage | Remaining gap against source findings |
|---|---|---|
| assets-upload.test.ts | Asset document upload, image/PDF handling, invalid type/size, unauthenticated | Does not exercise contractor/machinery ID upload routes, untrusted record IDs, scope checks or filesystem containment |
| fuel.test.ts | Fuel purchase/transfer/issue stock arithmetic, no-negative stock, fuel type mismatch, detail read | Does not assert cross-company container/contractor/machinery/asset references or transfer destination ownership |
| fuel-billing.test.ts | Charge snapshots, pending settlement resync, applied/posted locks, deletion/reversal behavior | Does not assert contractor/machinery identity reassignment consistency, direct contractor-only fuel issue, or cross-project/tenant references |
| machinery.test.ts | Machinery auth/create/detail/default-rate behavior | Does not cover rate child access when parent machine is out of scope |
| machinery-ops.test.ts | Assignment chronology, contract-to-contractor validation, daily-log readings, downtime and some watcher scope | Assignment mismatch test does not establish daily-log contract relationship validation; no test for daily-log contract belonging to another contractor/project or scoped parent rate access |
| timesheets-hours.test.ts | Hour calculations and bulk overtime derivation | No test for bulk contractor/machinery/contract/rate scope and relationship mismatch |
| contractor-ops-reports.test.ts | Machinery utilization/downtime/fuel variance/project cost and watcher scope | Does not cover every report's cross-tenant aggregation/enrichment |
| contractor-reports.test.ts | Contractor reports, statement scope, payable reconciliation, report permission scope | Positive report scope coverage; does not cover every portfolio enrichment lookup or all nested handler permission combinations |

This test inventory supports the source review: substantial business-rule tests exist, but a number of the security and relationship defects are not represented by regression assertions. No tests were executed during this pass.


## 52. RecordAccess view/edit grant enforcement defect — A5 (high priority)

### 52.1 Confirmed view grants enter mutation scopes

The legacy RecordAccess model supports accessType values "view" and "edit", and defaults new grants to "view". The UI explicitly tells the owner that a view grant permits viewing only and an edit grant permits editing.

However:
- buildAccessScope loads every RecordAccess row for the user/entity and returns all entityIds without filtering accessType.
- Many mutation handlers use buildAccessScope to prove the target record is accessible, then perform PUT/DELETE or workflow mutation after checking the broad module permission.
- Therefore a user who has a module-level edit/delete permission and only a record-level view grant can pass the same scope check used by an editor. The view grant is effectively upgraded to edit for those handlers.
- canManageRecord correctly checks accessType === "edit", but the inspected contractor/machinery/assets/timesheet/fuel mutation routes generally use buildAccessScope instead of canManageRecord.

This is a confirmed access-level enforcement defect in the shared helper/route pattern. It affects any record entity where a user has the relevant module action permission and a view-only record grant, not only contractor records.

### 52.2 Generic access-grant endpoints lack owner checks on read/revoke

- POST /api/access correctly uses canManageRecord before granting access.
- GET /api/access checks expenses:view and validates entity name, but does not verify that the caller owns or can manage the requested entityId before returning the grant list.
- DELETE /api/access/[id] checks expenses:edit, loads the grant by ID and deletes it without proving the caller owns/manages the referenced record.

A user with the broad permission can therefore enumerate access grants for arbitrary record IDs and revoke grants they do not own. The generic GET/DELETE operations must resolve the referenced record and require owner/admin or explicit edit-management authority.

### 52.3 Test gap

tests/lib/access-control.test.ts creates a RecordAccess row with the default accessType ("view") and asserts that its ID appears in buildAccessScope. It does not test mutation authorization, and it does not assert that view grants are excluded from edit scope. The helper test therefore codifies the current inclusion behavior without verifying the promised view/edit distinction.

Required tests:
1. View-only grant + module edit permission can read but cannot update/delete.
2. Edit grant + module edit permission can update.
3. View-only grant cannot approve, reverse or perform financial actions.
4. A user cannot enumerate another owner's grants through GET /api/access.
5. A user cannot revoke another owner's grant through DELETE /api/access/[id].
6. Owner/admin can manage grants; revoked access takes effect immediately.
7. Verify content:* permissions widen only the intended reference-list visibility and never override company tenancy.

### 52.4 Required target policy

Separate read scope from mutation scope. For mutations require creator/owner, explicit edit grant, or an authorized company/project role with the corresponding action permission. Do not reuse a generic visibility predicate as an edit authorization check. Keep action permission and record-level edit authority as two independent required conditions.


## 53. User-confirmed requirements crosswalk — preliminary A7 (not final)

This preliminary crosswalk maps the confirmed Contractor & Contract Management requirements to the inspected legacy and Rust foundations. It is intentionally not the final Phase B design approval: A2–A6 still have open work.

| # | Confirmed requirement | Existing implementation evidence | Gap / target direction |
|---|---|---|---|
| 1 | Unified individual/company identity | Legacy Contractor stores person/company-like fields; Rust has Contractor and normalized Supplier separately | Introduce BusinessPartner with individual/organization identity and preserve old source identities |
| 2 | One party may be contractor, supplier or both | Rust Supplier and Contractor are separate; legacy supplier/vendor is often free text | Role associations on shared BusinessPartner; no destructive table merge |
| 3 | Eight business categories: construction, machinery, materials, plants, transport, property, services, other | Legacy contractorType and Rust supplier type do not establish this unified taxonomy | Configurable partner/category taxonomy, distinct from legal party type and role |
| 4 | Multi-level subcontract hierarchy | No complete first-class parent/subcontract contract relation in Rust; legacy free-text project/contract links | Contract relationships with parent contract, child contract and validated hierarchy; prevent cycles |
| 5 | Fixed-price, unit-rate, hourly/daily/monthly, milestone and mixed workflows | Legacy contracts have rates/schedules/claims; Rust contract model is single contractor/project with no full rate/line model | Common contract engine with typed payment methods and mixed lines |
| 6 | Labor-only execution where company supplies resources | Can be approximated with claims/deductions and company stock issue, but not modeled as a contract responsibility pattern | Contract line responsibility separates labor, materials, equipment and execution obligations |
| 7 | m³, m², ton, meter, day, hour and fixed measurement | Legacy rate tiers exist; no complete BOQ measurement model | Unit catalogue, BOQ lines, measurement sheets and approved quantity snapshots |
| 8 | Company material issue/return, consumption, waste and reconciliation | Rust stock movement supports issue/return/consumption/reversal; legacy supplies support issue and settlement | Contract/project/recipient-linked material ledger, returns, approved waste and reconciliation to measured work |
| 9 | Multiple contractors/parties on one contract | Current Rust contract has one contractor_id; legacy contract has one contractorId | ContractParty join with roles, shares and effective dates |
| 10 | Responsibility allocation per contract line | Not present as a first-class model | ContractLineResponsibility with party, responsibility type and share/quantity/value allocation |
| 11 | Configurable guarantees | Rust has retention/advance recovery percentages; no complete guarantee instrument lifecycle | Guarantee type, amount/percentage, issuer, validity, claim/release/expiry and accounting treatment |
| 12 | JV/consortium | No first-class consortium/JV contract-party model | Support consortium identity and multiple member partners with responsibility and payment allocation |
| 13 | One contractor may have multiple machinery; machinery may optionally relate to payment | Legacy machinery supports multiple records and temporal contractor assignment; payments are contractor-level | Preserve assignment history; allow optional machinery attribution without making machine a mandatory payment parent |
| 14 | Fuel from fuel stock; oils/materials from warehouse | FuelTransaction/FuelUsage separate from inventory stock; machinery supply handles oils/filters/spares | Unified supply source abstraction over fuel and warehouse stock with domain-specific valuation rules |
| 15 | Free and chargeable/recoverable issues | Legacy machinery supply supports FREE_COMPANY_SUPPLIED and DEDUCT_FROM_CONTRACTOR; fuel has billable flag/settlement | Preserve explicit treatment and snapshots; do not infer settlement from item category alone |
| 16 | Oils/materials may be sold, deducted later or free | Current settlement enum has only free vs deduct; direct contractor recipient is supported for machinery supply | Distinguish cash sale, credit sale/receivable, recoverable issue, work deduction and free issue |
| 17 | Fuel/oils/materials/assets may be issued to subcontractor and optionally deducted from work | Supply settlement can apply to a claim; fuel settlement requires machinery in legacy flow; returnable asset custody is not a consumption issue | General recipient model supports contractor/subcontractor and optional machinery; separate custody from consumption |
| 18 | Direct sale, recoverable supply, work deduction, free issue and returnable asset are distinct | Existing model only partially separates free and deduction; return transaction type exists in stock but not a full custody workflow | Explicit supply treatment state machine and separate asset custody/return/damage/loss lifecycle |
| 19 | No project-specific hardcoding; hierarchy now, advanced allocation later | Existing project strings and single-project contract are insufficient for the general model | Generic hierarchy and contract-party model now; advanced multi-project allocation/certification remains deferred |

### 53.1 Phase mapping proposal

- **Phase B — Business Partner foundation:** legal identity, individual/organization, partner roles, category taxonomy, contacts, documents, bank details, compliance, tenant-safe identity mapping and duplicate-resolution workflow.
- **Phase C — Common Contract Engine:** contract parties, parent/subcontract links, typed contract/payment methods, lines, rates, units, responsibilities, guarantees, JV/consortium, approvals and versioned snapshots.
- **Phase D — Construction and basic subcontracting:** BOQ/measurement, labor-only and mixed responsibility, measured work, claims and approved quantities.
- **Phase E — Machinery:** temporal assignment history, multiple machinery per contractor, machine/contract/project validation and usage records.
- **Phase F — Fuel, warehouse and contractor supply:** fuel/warehouse stock integration, free/sale/recoverable/deductible treatments, returnable custody and consumption/waste reconciliation.
- **Phase G — Contract financial lifecycle:** claims, advances, retention, guarantee accounting, payment allocations, setoff and reversal/reconciliation.
- **Phase H — Interface, reports and localization:** simple UX, Dari/RTL/Vazirmatn, reports, audit and role-specific workspaces.
- **Phase I — Advanced project allocation:** deferred multi-project allocations and upstream/downstream certification.

### 53.2 Design constraints carried forward

1. Shared BusinessPartner is an identity layer, not a reason to merge operational tables before reconciliation.
2. Keep supplier, contractor and employee roles explicit; one partner may have several roles.
3. Every new business record must be company-scoped and project-scoped where applicable, with tenant-safe composite foreign keys and service-level relationship validation.
4. Separate party identity, contract party role, contract line responsibility, machinery custody and financial settlement.
5. Preserve historical rates, measurements, issue costs, billing prices and approved snapshots; corrections use controlled reversals/adjustments.
6. All money in the new Rust/PostgreSQL financial core remains integer minor units with explicit AFN formatting; do not silently carry legacy Prisma Float semantics forward.
7. Do not import the Qaisar–Laman example as hard-coded business logic; support general percentages and hierarchy only.


## 54. Phase A gate update — 2026-12-10 (continued review)

| Checkpoint | Status after this pass | Exit condition still required |
|---|---|---|
| A1 — Repository/PR baseline | Complete | Preserve PR #1 as open/draft/unmerged |
| A2 — Rust/legacy schema, routes, permissions and tests | Source inventories and main suites reviewed | Isolate accounting test URL fallback; execute the required test suites; complete final method-to-assertion review |
| A3 — Legacy models/API/services/tests | Contractor, contract, machinery, fuel, inventory, asset-log, maintenance, report, upload and bulk families reviewed | Remaining route families and full method-to-handler/test matrix still need closure |
| A4 — Frontend service client to handler map | Client families and direct API/BFF distinction mapped | Finish DTO/request/response and permission parity per method before any migration |
| A5 — Tenant/project/record authorization | Major defects documented, including view-grant mutation access, grant enumeration/revocation, unscoped upload IDs, bulk parent IDs and fuel/supply/asset relationships | Build exhaustive resource/child/report/aggregate matrix and define target constraints |
| A6 — Financial posting/settlement/reversal | Core flows and fuel/supply/claim/payment relationships reviewed | Complete COA treatment matrix and cross-domain reconciliation acceptance cases |
| A7 — Requirements crosswalk | Preliminary 19-requirement crosswalk added | Reconcile against completed A2–A6 and finalize phase allocation |
| A8 — Final Phase A review | Pending | Independent audit review and Phase B design gate |

### New high-priority findings from the continued review

1. RecordAccess grants default to view, but buildAccessScope includes all grant types and is reused by many mutation handlers. View-only grants can therefore satisfy the record-scope check for a user who already has the module edit permission.
2. GET /api/access does not verify ownership before listing grants for an arbitrary record ID; DELETE /api/access/[id] does not verify ownership before revoking a grant.
3. Contractor/machinery ID uploads interpolate untrusted record IDs into filesystem paths without record-scope validation or path-containment enforcement.
4. Bulk timesheet and bulk fuel usage accept parent IDs without complete caller-scope and cross-entity relationship validation.
5. Asset-log creation accepts arbitrary asset/operator IDs; fuel transaction and fuel usage creation accept unvalidated linked records.
6. Machinery-supply service reads and writes do not receive caller scope, so route permission checks alone do not constrain record visibility or tenant boundaries.

**No production/application implementation was changed.** The only file changed on this branch remains the Phase A audit document. No database was accessed for mutation and no tests/builds were run.


## 55. RecordAccess mutation-scope impact matrix — A5 (source-verified)

### 55.1 Exact helper semantics

The current access-control implementation has three distinct problems that must not be collapsed into one:

1. `buildAccessScope(user, entity)` includes records created by the caller OR every RecordAccess grant for that entity. It does not filter `accessType`.
2. For the entities contractor, contract, machinery, employee and machineryRate, the helper returns an empty/unrestricted scope when the caller has the corresponding `content:*` permission. Those permissions are described as reference-list visibility, not edit authority.
3. `canManageRecord` correctly accepts only owner/admin or a grant with `accessType === "edit"`, but the source search found it used by the generic POST /api/access grant endpoint, not as a guard in the ordinary record mutation handlers.

Therefore, when a handler first checks a module action permission (for example contractors:edit) and then uses buildAccessScope to find the record before updating/deleting it, the record-scope predicate can be satisfied by:
- an owner;
- a view-only grant;
- an edit grant; or
- for content-mapped entities, a content-permission holder, even with no record grant.

The last case is an important distinction: content:* is a read/reference-list permission and must never silently become record edit authority.

### 55.2 Source-verified mutation surface

The following handlers were inspected directly. The issue applies where the route uses buildAccessScope to select the parent/target before performing a mutation. A module-level action permission is still required; this is not a claim that every user can mutate every record.

| Resource / route family | Mutation handlers using buildAccessScope as record gate | Notes |
|---|---|---|
| Contractors / [id] | PUT, DELETE | Requires contractors:edit or delete/archive action permission |
| Contractor bank accounts | POST, PUT, DELETE; verify POST | Parent contractor scope is the gate |
| Contractor contacts | POST, PUT, DELETE | Parent contractor scope is the gate |
| Contractor documents | POST, PUT, DELETE | Parent contractor scope is the gate |
| Contractor lifecycle | POST | Parent contractor scope is the gate |
| Contracts / [id] | PUT, DELETE | Contract record scope |
| Contract rates | POST, PUT, DELETE | Parent contract scope |
| Contract rate approval | POST | Parent contract scope |
| Contract variations | POST, variation action POST | Parent contract scope |
| Machinery / [id] | PUT, DELETE | Machinery record scope |
| Machinery assignments | POST, PUT | Parent machinery scope |
| Machinery daily logs | POST, PUT, DELETE | Parent machinery scope |
| Machinery downtime | POST, PUT, DELETE | Parent machinery scope |
| Machinery rates | POST, PUT, DELETE | Parent machinery/rate scope; rate-specific child checks also exist |
| Assets / [id] | PUT, DELETE | Asset record scope |
| Employees / [id] | PUT, DELETE | Employee record scope |
| Employee leave, documents, salary history | POST/PATCH and related child mutations | Parent employee scope |
| Expenses / [id] and bulk-delete | PUT, DELETE, bulk delete | Expense record scope |
| Timesheets / [id] | PUT, DELETE | Timesheet record scope |
| Attendance / [id] and upsert | PUT, DELETE, update-existing POST path | Attendance record scope |
| Fuel usage / [id] | PUT, DELETE | Fuel usage record scope |
| Fuel transactions / [id] | PUT, DELETE | Fuel transaction record scope |
| Asset logs / [id] | PUT, PATCH, DELETE | Asset-log record scope |
| Contractor claims | PUT, DELETE, lifecycle POST; deductions and supply-settlement POST/DELETE | Parent claim's contractor scope is used |
| Contractor advances | PUT; write-off POST; list/create path | Parent contractor scope is used |
| Contractor payments | allocation POST/DELETE and reversal POST | Parent contractor scope is used |
| Cash transactions / [id] | PATCH, DELETE | Cash transaction record scope |

Read-only uses of buildAccessScope/buildListScope/buildAggregateScope are not defects merely because they include view grants. For example, contractor/employee/machinery detail reads and report scopes legitimately need view visibility. The defect is using the same read predicate as a mutation authorization decision.

Machinery-supply endpoints and several inventory/wallet/loan routes do not use these helpers; they have separate authorization and relationship issues documented elsewhere and must not be assumed fixed by the helper correction.

### 55.3 Generic access grant management

- POST /api/access calls canManageRecord before creating a grant; this is the correct intended authority model.
- GET /api/access checks expenses:view but reads grants by arbitrary entity/entityId without resolving owner or edit-manager authority.
- DELETE /api/access/[id] checks expenses:edit, loads grant by grant ID, and deletes it without checking whether the caller owns or can manage the referenced record.
- The generic RecordAccess model has no polymorphic FK to the target record; every entity mapping must be resolved safely by a server-owned registry, with tenant/company scope where available.
- The current create model map omits the "contract" entity even though contract appears in RECORD_ENTITIES and content-permission mapping. Contract access sharing therefore cannot use the generic create route as currently written.

### 55.4 Required authorization design (do not patch piecemeal)

Keep separate predicates and use them consistently:

- **View scope:** admin, creator, explicit view/edit grant, or appropriate content/reference permission; approval visibility rules still apply.
- **Edit/manage scope:** admin, creator/owner, or explicit edit grant. A content/reference permission must not widen this scope.
- **Action permission:** the user must separately hold the relevant action permission (edit, delete, approve, reverse, verify, etc.).
- **Tenant/project policy:** company/project membership and parent-child relationship constraints remain mandatory, including for admins where company boundaries are intended to be hard tenant boundaries.
- **Approval action policy:** a view/edit grant is not automatically permission to approve, post, reverse, release retention or write off. These require dedicated action permissions and separation of duties.

Suggested implementation shape: introduce an explicit `buildManageScope` or `findManageableRecord` helper and migrate every mutation route to it; retain read helpers for GET/list/report operations. Do not silently change buildAccessScope globally until every existing caller has been classified, because it is currently also used for legitimate read visibility.

### 55.5 Regression test matrix

Add route-level tests using real users, module permissions and RecordAccess rows:
1. Owner + action permission can mutate.
2. Edit grant + action permission can mutate.
3. View-only grant + action permission can read but receives 404/403 on update/delete.
4. No grant + action permission cannot mutate another user's record.
5. Content permission + action permission cannot mutate another user's contractor, contract, machinery, employee or machinery-rate record.
6. Content permission alone cannot perform a write.
7. Edit grant without the required module action permission cannot mutate.
8. View/edit grants cannot cross company/project boundaries.
9. Child route mutations require edit authority on the correct parent and validate child belongs to that parent.
10. Claim/payment/retention/reversal actions require dedicated workflow permissions even for record editors.
11. GET access grants is limited to record owner/admin/editor.
12. DELETE access grant is limited to record owner/admin/editor and revocation is audited.
13. Contract is supported in the access grant registry only after a safe contract parent resolver exists.
14. Revoked or downgraded grants stop authorizing immediately.

### 55.6 Test inventory correction

The existing `tests/lib/access-control.test.ts` confirms that a default view grant appears in `buildAccessScope`, but it does not test the promised view/edit distinction at a mutation boundary. Its current assertion is a helper-shape test, not evidence that a view grant should authorize writes. Add explicit tests for buildViewScope/buildManageScope and route behavior; update the helper test so the policy is unambiguous.


## 56. Permission dependency interaction with RecordAccess scopes — A5 (source-verified)

### 56.1 Content permissions are transitive dependencies

The shared `shared/permission-catalog.json` defines these reference dependencies:
- `expenses:create` and `expenses:edit` -> `content:contractors`, `wallets:view`, `cashAdvance:view`.
- `timesheets:create` and `timesheets:edit` -> `content:machinery`, `content:machinery-rates`.
- `fuelUsage:create` and `fuelUsage:edit` -> `content:machinery`, `content:fuel-containers`.
- `contractors:claims:create/edit` -> `contracts:view`, `content:contractors`.
- `contractors:payments:create` -> `contractors:view`, `content:contractors`, `wallets:view`.
- `contractors:advances:create` -> `contractors:view`, `content:contractors`, `wallets:view`.

The shared permission resolver expands these dependencies transitively. This is intentional for forms/reference dropdowns.

### 56.2 Why this amplifies the scope defect

`ENTITY_CONTENT_PERMISSION` in access-control.ts maps:
- contractor -> content:contractors;
- contract -> content:contractors;
- machinery -> content:machinery;
- employee -> content:employees;
- machineryRate -> content:machinery-rates.

For those entities, `buildAccessScope` returns an empty scope when the user has the corresponding content permission. Because the dependencies above are automatically added to several action permissions, a route that checks a workflow/action permission and then uses `buildAccessScope` on a related parent can become effectively unscoped for that parent.

Examples requiring specific route-level confirmation and regression tests:
- Claim create/edit/payment/advance operations that scope the parent contractor can inherit content:contractors through their action permission.
- Timesheet operations that scope machinery or machinery rates can inherit content:machinery/content:machinery-rates through timesheets:create/edit.
- Fuel usage operations that scope machinery can inherit content:machinery through fuelUsage:create/edit.

This does not mean content permissions alone grant writes: the route still checks its action permission. The defect is that content permission is then incorrectly reused as a substitute for owner/edit-grant record authority inside the write path. This is separate from the view-only-grant issue and can affect a user with no RecordAccess row at all.

### 56.3 Existing tests do not cover the combined permission path

- `tests/lib/permissions.test.ts` verifies that TIMESHEET_USER and EXPENSE_USER roles receive reference dependencies.
- `tests/lib/access-control.test.ts` verifies that a content-permission grant relaxes buildAccessScope to unrestricted.
- The tests do not combine those facts at mutation routes to prove that reference visibility cannot authorize edits.
- No dedicated access-route test files were found at the inspected paths; no route-level GET/DELETE grant ownership tests were found in the reviewed test inventory.

### 56.4 Required policy and tests

1. Reference permissions may authorize selecting/reading reference rows only; they must not satisfy mutation scope.
2. Build a manage predicate that never returns unrestricted merely because of content:*.
3. Keep action permission, record edit authority and tenant/project policy as separate checks.
4. Add tests using real permission dependency expansion, not manually granting only the final permission:
   - timesheets:edit dependency expansion + no machinery grant -> cannot mutate another user's machine/rate;
   - fuelUsage:edit dependency expansion + no machinery grant -> cannot mutate another user's machine-linked record;
   - contractors:claims:edit dependency expansion + no contractor edit grant -> cannot mutate another user's claim/contractor;
   - expenses:edit dependency expansion + no contractor edit grant -> cannot edit another user's expense solely because the paid-to contractor is visible.
5. Confirm the intended behavior for MANAGER and other broad roles separately. If a role is meant to have company-wide management, encode that as an explicit company/project role policy, not as an accidental side effect of a reference-list dependency.

### 56.5 Severity refinement

The issue is broader than an incorrect view/edit grant check: the same helper conflates three distinct capabilities—reference visibility, record read access and record mutation authority. Fixing only the `accessType` filter would still leave the `content:*` empty-scope bypass. Both paths must be separated before legacy handler migration or reuse.


## 57. Generic approval queue and action routes bypass record/project scope — A5/A6 (source-verified)

### 57.1 Approval queue reads are global

`GET /api/approvals` checks that the caller has at least one permission in APPROVE_PERMISSIONS, then queries every configured approval entity by approvalStatus. It does not apply buildListScope, buildAccessScope, company scope or project scope to the underlying queries. The response includes creator, contractor, machinery, employee and financial summary fields.

This may be intended as a company-wide central approver queue in the legacy app, but it is not project-scoped. The target ERP must make approval scope explicit: company-wide approver vs project-assigned approver, and apply it consistently to both counts and rows.

### 57.2 Approval action by ID is not record-scoped

`POST /api/approvals/[entity]/[id]`:
- checks the configured action permission;
- for ordinary entities, fetches the record with findUnique({ id }) without caller scope;
- updates approvalStatus and applies wallet effects;
- for contractorClaim, calls approveAndPostClaim/rejectClaim with claim ID and user ID only.

The claim service methods use direct findUnique/findUniqueOrThrow and do not accept an AuthUser, company/project scope or record-management context. The generic approval route therefore cannot enforce project assignment or record-level view/edit grants for claims.

`POST /api/approvals/bulk` repeats the same pattern: it checks the entity's action permission, fetches each record by ID without scope and approves/posts it. The bulk path does not inherit any scope from the approval queue.

### 57.3 Why this matters

A user holding the relevant approval action permission can submit an arbitrary record ID to the approval action route. No owner/grant/project guard is visible in these handlers. Where approval causes a wallet effect, claim posting, advance recovery or financial status transition, the impact is more than a read disclosure.

The legacy design may intentionally give MANAGER/ADMIN central approval authority. That policy must be explicit. For the final multi-company/project ERP, an approval permission alone must not imply access to every tenant/project record.

### 57.4 Required target behavior and tests

1. Resolve the approval record through a server-side entity registry that also supplies its company/project/owner relationship.
2. Enforce the actor's company membership and project assignment before exposing the item or performing the transition.
3. Separate approval action permission from record/project visibility and approval assignment.
4. Apply identical scope to queue rows, total counts, per-entity counts, single approve/reject and bulk approve.
5. For contractor claims, pass a validated authorization context into the claim lifecycle service or expose a scoped application-service entry point; never accept only an arbitrary ID plus user ID.
6. Add tests for an approver in Project A attempting to view, approve, reject or bulk-approve a Project B record; verify no status, journal, wallet, recovery or audit side effects occur.
7. Add tests for a company-A approver attempting to process a company-B record.
8. Test company-wide approvers explicitly and ensure that this privilege is a distinct, auditable assignment.
9. Ensure bulk requests are atomic per item with clear partial-success semantics and no cross-scope mutation.


## 58. Approval and record-access regression test gap — A2/A5

The test files were inspected after the approval route findings:

- `tests/api/approvals-list.test.ts` tests pagination, total counts, page clamping and unauthenticated/no-approval-permission rejection. It does not test record visibility, company/project scope or cross-project approver access.
- `tests/api/approvals-bulk.test.ts` tests empty payload, multi-record approval, already-approved skips and per-record audit logging. It does not test cross-project/company IDs, actor scope, wallet/claim side effects on denied items or view/edit grants.
- `tests/api/contractors-scoping.test.ts` tests admin vs restricted WATCHER list visibility and bulk-action scope. It does not test view-only vs edit RecordAccess grants at PUT/DELETE boundaries.
- `tests/api/visibility-scoping.test.ts` tests creator visibility and aggregate approval status behavior for timesheets/fuel usage, plus contractor/employee dashboards and financial summaries. It does not exercise the generic approval queue/action routes or edit-scope enforcement.
- `tests/lib/access-control.test.ts` tests helper shape, including default view grant inclusion in buildAccessScope and content-permission scope relaxation; no route-level mutation tests are present in the inspected suite.

These are coverage gaps, not claims that the existing positive tests are invalid. Add the regression cases in sections 55 and 57 before migrating or reusing these routes.


## 59. Database-test isolation source check — A2 (refined)

A fresh source check confirms the test database fallback behavior:

- `backend/crates/accounting/tests/integration.rs::database_url()` checks `YL_TEST_DATABASE_URL`, then falls back to process `DATABASE_URL`, then reads `backend/.env` for `DATABASE_URL`. This is unsafe for a test helper because a missing isolated test URL can silently select the runtime database.
- `backend/crates/api/src/routes/claims.rs::project_scoped_advance_recovery_tests::database_url()` checks `YL_TEST_DATABASE_URL` then falls back to process `DATABASE_URL`. This has the same risk.
- A second claims test helper, `concurrent_advance_recovery_tests::database_url()`, accepts only `YL_TEST_DATABASE_URL`; this is the required pattern.
- `backend/crates/api/src/bin/e2e_seed.rs` is different: it requires explicit `YL_E2E_SEED=1` and rejects any database name other than exactly `yakledger_e2e`. Keep this guard.

Required remediation before any database-backed Rust test execution:
1. Change every DB-backed test helper to accept only `YL_TEST_DATABASE_URL`.
2. If absent, skip locally; when `YL_TEST_DATABASE_REQUIRED=1`, fail immediately with a clear message.
3. Never load runtime `.env` or fall back to `DATABASE_URL` in a test helper.
4. Keep operational binaries and runtime configuration on their normal `DATABASE_URL`; do not change runtime config to solve test isolation.
5. Run the accounting/API database suites only after an isolated disposable PostgreSQL database has been created, migrated and verified by database name.

No tests were run during this source check.


## 60. Frontend service-client to route method crosswalk — A4 (continued)

The following service clients were inspected directly. They use `API_BASE = "/api"` and call the legacy Next.js route paths directly; these calls do not pass through the `/api/bff/[...path]` catch-all. Do not infer Rust routing from the existence of a matching BFF prefix.

| Service client | Client operations and HTTP methods | Matching Next.js route family |
|---|---|---|
| `contract-api.ts` | GET list/detail; POST create; PUT/DELETE contract; GET/POST/PUT/DELETE rates; POST rate approval; GET/POST variations; POST variation decision | `/api/contracts/**` |
| `contractor-api.ts` | Contractor CRUD/bulk/dashboard/list/report; timesheet CRUD/approval/bulk; fuel usage CRUD/bulk; machinery CRUD/bulk/types/summary/list/rates/upload | `/api/contractors/**`, `/api/timesheets/**`, `/api/fuel-usage/**`, `/api/machinery/**` |
| `contractor-compliance-api.ts` | Contacts, bank accounts, bank-account verification, documents, compliance, lifecycle, payment authorization create/update/revoke | `/api/contractors/[id]/**`, `/api/payment-authorizations/**` |
| `contractor-financials-api.ts` | Claims create/read/update/delete/workflow; deductions; advances create/update/write-off; payments create/read/allocations/reversal; ledger/outstanding | `/api/contractor-claims/**`, `/api/contractor-advances/**`, `/api/contractor-payments/**`, `/api/contractors/[id]/**` |
| `machinery-ops-api.ts` | Assignment list/create/update; daily-log list/create/update/delete; downtime list/create/update/delete; fuel variance | `/api/machinery/[id]/**`, `/api/machinery/fuel-variance` |
| `asset-api.ts` | Asset CRUD/upload/dashboard; fuel transaction CRUD/stock/summary; maintenance CRUD; asset-log CRUD/approval/stats | `/api/assets/**`, `/api/fuel-transactions/**`, `/api/maintenance/**`, `/api/asset-logs/**` |
| `inventory-api.ts` | Items/categories/warehouses/units create/update; stock transaction issue/receive/transfer/adjust/reverse; adjustments/stock; machinery supplies issue/detail/actions/installations/settlements/consumption; claim supply settlement; valuation/alerts | `/api/inventory/**`, `/api/machinery-supplies/**`, `/api/contractor-claims/**` |

### 60.1 Confirmed client/route parity risks

1. These clients still call direct legacy Next.js routes. Changing BFF prefix routing alone will not migrate them to Rust.
2. Contract API exposes rate and variation endpoints, but the Rust contract route registry inspected in Phase A does not expose equivalent complete variation/rate approval lifecycle parity.
3. Client calls to machinery supply endpoints depend on legacy route/service behavior; the Rust stock movement model is not a drop-in replacement for the full contractor settlement and claim lifecycle.
4. The client exposes asset-log PATCH approval and fuel transaction/fuel usage update operations; Rust equivalents must preserve permission granularity, record scope, idempotency and financial side effects before switching.
5. Contractor financial clients expose claim workflow, advance write-off, payment allocations and reversal. Route parity must include accounting journals, advance recovery, retention, payment allocation and reversal behavior—not just matching URLs.
6. Upload clients send multipart payloads to legacy upload endpoints. Migration must include storage security, record ownership, actual file-content validation and authorization; do not merely proxy uploads.
7. The service clients' response wrappers differ (some return `data`, others unwrap nested `data.data`). Define canonical DTOs and error contracts before switching an endpoint group.

### 60.2 Required migration gate per resource family

For every route/client method, record:
- exact method, path, query/body DTO and response DTO;
- action permission and record-level view/edit/approval policy;
- company/project and parent-child relationship constraints;
- validation and state transitions;
- idempotency/replay and concurrency semantics;
- posting/ledger/stock/wallet effects and reversal behavior;
- matching frontend tests, legacy route tests and Rust integration tests;
- browser acceptance evidence.

A resource family is not ready for migration until every write method has behavioral and financial parity and every read/report method has equivalent scope and filtering. Keep each family independently switchable in BFF configuration; never change a shared API_BASE globally.


## 61. Phase A gate update — 2026-12-10 (continued)

| Checkpoint | Status | Remaining exit criteria |
|---|---|---|
| A1 — Repository/PR baseline | Complete | Preserve PR #1 as open/draft/unmerged |
| A2 — Schema/routes/permissions/tests | Source inventories and targeted test mappings updated | Isolated PostgreSQL execution; test-only URL fallback remediation; final route-to-test coverage closure |
| A3 — Legacy models/API/services/tests | Core contractor, contract, machinery, fuel, inventory, asset, maintenance, report, bulk and upload route families reviewed | Confirm remaining nested resource and endpoint method details; complete legacy behavior crosswalk |
| A4 — Frontend client/API mapping | Main service clients and method families mapped | Complete per-method DTO/permission/behavior/test parity matrix for each migration slice |
| A5 — Tenant/project/record authorization | RecordAccess view/edit and content-permission scope bypasses mapped; generic approval queue/action scope bypass documented | Finish resource-by-resource project/company matrix and target tenant-safe FK/authorization design |
| A6 — Financial lifecycle | Claim, advance, payment, stock, fuel and approval posting paths reviewed | Final account treatment matrix and cross-domain reconciliation acceptance criteria |
| A7 — Requirements crosswalk | 19 confirmed requirements mapped preliminarily to phases | Reconcile with final A2–A6 findings and publish final coverage/gap matrix |
| A8 — Final review / Phase B approval | Pending | Review all Phase A exit criteria; approve Business Partner foundation design before implementation |

### Newly elevated A5 blockers

1. RecordAccess view-only grants can satisfy write-path scope checks where buildAccessScope is used for mutation.
2. Transitive content:* reference permissions can cause buildAccessScope to return unrestricted scope inside write paths; filtering only by accessType is insufficient.
3. Generic approval queue and approve/reject/bulk routes do not apply caller record/project scope. Claim posting service entry points accept claim ID and user ID without authorization context.
4. Generic access-grant GET/DELETE routes do not enforce owner/editor authority; the contract entity is listed as shareable but omitted from the creation model registry.
5. These findings require a centralized authorization model and route-level regression tests before the legacy behavior is migrated or reused.

**Change boundary:** this branch still changes only `docs/contract-management/phase-a-initial-implementation-audit.md`. No application source, schema, migrations or database data have been changed. No tests, builds or browser acceptance were executed.


## 62. Rust financial posting crosswalk — source-verified A6

### 62.1 Inventory and procurement posting

**Stock issue** (`backend/crates/api/src/routes/inventory.rs::issue_stock`):
- Requires `inventory:issue` and company-wide project scope.
- Locks item, checks active status, locks/reads stock balance and refuses issue above on-hand.
- Values issue at moving-average cost; zero-value issues are rejected.
- Resolves item inventory role to MATERIALS or FUEL.
- Debits an explicitly selected expense account when supplied; otherwise debits ConstructionCostMaterials or ConstructionCostFuel.
- Credits InventoryMaterials or InventoryFuel.
- Posts the journal and inserts the negative stock_move in one SQL transaction; both carry project/cost-center dimensions and journal linkage.
- Idempotency key is unique per company in stock_move; a replay returns the existing movement.
- This is a company-cost issue. It does not identify a contractor receivable, a sale, a claim deduction settlement or custody assignment.

**Goods receipt** (`procurement.rs`):
- Debits inventory by item role and credits GR/IR clearing.
- Persists goods-receipt lines and stock receipt movements in the same transaction.
- PO-linked supplier invoice posting debits GR/IR and credits supplier AP.
- Non-PO supplier invoice posting debits configured expense accounts and credits supplier AP.
- Reversal handlers post compensating journals and corresponding reversed stock movements/statuses.
- The lifecycle is a useful purchase/receipt foundation, but GR/IR clearing currently has no corresponding line in the full subledger reconciliation report.

### 62.2 Contractor claim posting

**Claim posting** (`claims.rs::post_claim`) is transactionally strong in several important respects:
- Claim row is locked; company and project dimensions are checked; claim must be in FINANCE_REVIEW.
- Contractor must be active and compliance blockers are checked.
- Persisted claim lines/deductions and their project/cost-center dimensions are revalidated inside the posting transaction.
- Gross is the checked sum of positive claim lines; retention cannot exceed gross.
- Advance recovery is calculated from the contract percentage, FIFO against open advances for the same contractor and project, with rows locked.
- Journal debits the configured expense account on each gross line and credits contractor AP for gross.
- Retention debits contractor AP and credits retention payable.
- Advance recovery debits contractor AP and credits contractor advance.
- Deductions debit contractor AP and credit the account selected on each deduction line.
- Journal lines carry project/cost-center and contractor party attribution.
- The journal, advance recovery rows, advance balance changes and claim POSTED status are committed together.
- A mismatch in advance recovery aborts the transaction.

**Important limitation:** a claim deduction is currently a generic account-coded AP reduction. There is no first-class link from a stock issue/supply settlement to the deduction line, no settlement status/remaining balance in the Rust claim model, and no automatic proof that the credit account is the contractor receivable that was originally recognized. A user-selected deduction account alone is not an auditable supply-settlement lifecycle.

### 62.3 Contractor payment posting and reversal

**Payment creation/posting** (`payments.rs`):
- Checks the payment action permission and company-wide project-scope policy.
- Resolves cash/bank or wallet funding; custodial wallet funding checks available balance.
- Validates allocation target belongs to the same company and is in POSTED status; claim and invoice allocations lock the target and check outstanding amount.
- For claim allocations, debits contractor AP and records contractor party; for supplier invoices, debits supplier AP and records supplier party.
- Credits the selected funding account; journal and payment/allocation/wallet mirror are created in one transaction.
- Wallet subledger signs differ intentionally: PERSONAL is a liability, CUSTODIAL is an asset.
- Reversal posts an equal-and-opposite journal, mirrors wallet reversal, decreases claim/invoice paid amounts, and marks the payment REVERSED in the same transaction.

This gives a useful claim/payable settlement path. However, the acceptance suite still needs a single end-to-end assertion that claim gross, retention, advance recovery, deductions, net payable, payment allocations, wallet/cash, GL party balances and all reversals reconcile after partial and multiple payments.

### 62.4 Account-role and chart mapping issue to resolve before supply accounting

The current seeded chart includes:
- 1110 — Contractor advances;
- 1100 — Accounts receivable;
- 4010 — Billable fuel income;
- 5002 — Construction cost — materials;
- 5005 — Construction cost — fuel;
- 1200 / 1210 — Inventory materials / fuel.

In `accounting::accounts::seed_role_defaults`, both `contractor_receivable_account_id` and `contractor_advance_account_id` are seeded to account 1110. The roles have separate default columns, but the default mapping points both at the same GL account. This may be acceptable for the current limited advance use, but it is not sufficient to independently reconcile contractor receivables from direct sales/recoverable supplies and contractor advances.

Before implementing Phase F/G supply accounting, decide whether contractor receivables and contractor advances are separate control accounts (recommended for independent reconciliation) or intentionally one combined control account with a unified subledger. Do not post recoverable supplies to this account until the corresponding subledger and reconciliation are defined.

The existing `BILLABLE_FUEL_INCOME` role is fuel-specific. Do not reuse it for oils, filters, spare parts or general materials without an explicit accounting policy and chart-of-accounts decision. The current role set has no dedicated general-materials sales/revenue or COGS role, nor a dedicated recoverable-supply clearing role.

### 62.5 Required target supply accounting treatments

These treatments must remain distinct and must each have a documented journal, subledger event, permission, idempotency rule and reversal path:

| Treatment | At issue/dispatch | Later settlement | Required control |
|---|---|---|---|
| Free company issue | Dr project/material/fuel cost; Cr inventory | No contractor deduction | Free issue reason and approval; no receivable |
| Direct cash sale | Dr cash/bank; Cr sales revenue; separately Dr COGS / Cr inventory | Already settled | Sale document, price/tax policy and stock linkage |
| Credit sale | Dr contractor receivable; Cr sales revenue; separately Dr COGS / Cr inventory | Receipt debits cash/bank, credits receivable | Customer invoice/receivable subledger and allocation |
| Recoverable issue, later work deduction | Dr contractor recoverable-supply receivable (or approved clearing asset); Cr inventory, with cost/sale basis policy explicit | Dr contractor AP; Cr contractor receivable on approved claim setoff | Source issue -> settlement -> claim deduction immutable linkage |
| Returnable asset / custody | No expense or contractor debt merely on handover; asset remains on balance sheet/custody register | Return closes custody; approved loss/damage may create charge | Serialized asset custody, handover, return and condition history |
| Fuel to company-owned machinery | Dr project fuel cost; Cr fuel inventory | No contractor receivable | Company ownership and project/machine attribution |
| Fuel to contractor-owned/assigned machinery | Determined by free, sale or recoverable treatment above | According to selected settlement | Ownership, assignment effective dates, quantity, valuation and reversal |

No final account codes are prescribed here for sales, COGS, tax, recoverable supplies or custody: these require an approved accounting policy. In particular, do not treat recoverable issues as income merely because a contractor will eventually bear the cost.

## 63. Subledger reconciliation coverage and financial acceptance gaps — A6

### 63.1 Current Rust full-reconciliation coverage

`backend/crates/accounting/src/reconciliation.rs::full_reconciliation` currently reports:
- supplier payable vs posted supplier invoices;
- contractor payable vs posted claims net of paid amounts;
- retention payable vs unreleased retention on posted claims;
- salary payable;
- employee loans;
- contractor advances;
- employee advances;
- individual wallet balances vs each wallet's GL account.

The report does **not** currently include:
1. Inventory materials and fuel stock_move value totals vs their inventory GL control accounts.
2. GR/IR clearing vs receipts and supplier invoices not yet matched/cleared.
3. Contractor receivable vs an issue/sale/recoverable-supply subledger.
4. Contractor supply settlement balances vs claim deductions and contractor AP.
5. Payment allocation totals vs payment, claim and supplier-invoice paid amounts as a separate integrity check.
6. Machinery/fuel issue cost and billable/recoverable amounts vs their source movement and financial documents.

The stock and procurement handlers do link journals to movements, but those transaction-level links are not a substitute for a report that independently compares subledger totals with GL control balances.

### 63.2 Existing reconciliation tests and their limits

- `backend/crates/accounting/tests/integration.rs::reconciliation_is_consistent_and_exports_csv` checks the current report after a cash expense and employee loan; it asserts all lines returned by the report reconcile. It does not create stock, GR/IR, contractor supply or contractor receivable activity.
- The same integration file tests balanced posting, unbalanced-journal rejection, source-document exactly-once, reversal net-to-zero, dashboard statement totals, budget STOP, and employee-loan issue/repayment/reversal reconciliation.
- `backend/crates/accounting/src/reconciliation.rs` has an arithmetic overflow unit test, not a database-backed test of every subledger family.
- Rust API route files inspected for claims, inventory, procurement and payments contain no embedded route unit tests. API integration tests include claim-retention integrity and project-scope coverage, but no complete stock-to-claim-to-payment reconciliation suite.
- Legacy frontend/service tests cover inventory billing, stock arithmetic, free vs billable supply and some settlement behavior. Those tests are Prisma/legacy behavior, not proof of Rust parity.

### 63.3 Required cross-domain acceptance scenarios

Before Phase A can close A6, specify and then implement/run isolated-database tests for:

1. Receipt -> stock value -> inventory GL -> GR/IR -> supplier invoice -> supplier AP -> partial payment -> payment reversal.
2. Stock issue -> project cost -> stock ledger -> inventory GL; verify both MATERIALS and FUEL roles and explicit expense-account override.
3. Contractor advance -> claim FIFO recovery -> contractor advance subledger -> contractor AP -> claim reversal; include concurrent claims sharing an advance.
4. Claim with gross lines, retention, advance recovery and multiple deductions -> posted AP -> multiple partial payments -> payment reversal -> claim reversal.
5. Free company issue -> stock and project cost only; prove no contractor receivable or claim deduction appears.
6. Recoverable issue -> contractor receivable/settlement -> draft claim deduction -> claim posting -> contractor AP setoff -> partial payment -> reversal of each allowed stage.
7. Direct cash sale and credit sale with separate revenue, COGS, inventory, receivable/cash and settlement reconciliation.
8. Returnable asset handover/return and damage/loss charge; prove handover alone does not create an expense or contractor payable deduction.
9. Idempotent replay and concurrent duplicate submission for every source document; exactly one stock movement, settlement, journal and claim deduction.
10. Reversal at each allowed lifecycle state; ensure no source document, stock, settlement, claim, wallet or payment balance is silently deleted or double-reversed.

Every scenario should assert:
- source document quantities and immutable cost/price snapshots;
- stock quantity/value by item and warehouse;
- inventory GL balance by role;
- journal debit equals credit;
- project/cost-center and contractor/supplier party dimensions;
- subledger balances equal their mapped GL control balances;
- payment allocations equal paid/outstanding amounts;
- reversal journals net to zero and subledger states return to the expected position.

**A6 status:** main posting paths have now been source-mapped. The complete COA policy, missing reconciliation families, test implementation and isolated execution remain open. No financial posting code or database data was changed in this audit checkpoint.


## 64. Phase A checkpoint update — 2026-12-10 (A6 source review)

| Checkpoint | Updated status | Remaining exit criteria |
|---|---|---|
| A1 — Repository/PR baseline | Complete and reverified | Keep PR #1 open/draft/unmerged |
| A2 — Rust schema/routes/permissions/tests | Source inventory and test coverage map established | Remediate test-only DB URL fallbacks; execute required suites against disposable PostgreSQL; close route-to-test coverage |
| A3 — Legacy models/API/services/tests | Main contractor, contract, machinery, fuel, inventory, asset, maintenance, report, bulk and upload families reviewed | Finish remaining nested endpoint and behavior crosswalk |
| A4 — Frontend client/API mapping | Main service clients and resource method families mapped | Complete per-method DTO, permission, behavioral and test parity for migration slices |
| A5 — Tenant/project/record authorization | RecordAccess/content permission bypass and generic approval scope findings documented | Finish complete route/child/aggregate matrix and define target company/project/record policy and tenant-safe relational constraints |
| A6 — Posting/accounting/reconciliation | Rust inventory, procurement, claim, payment, advance, retention, wallet and reversal paths source-mapped; missing reconciliation families and supply accounting policy decisions documented | Approve COA treatment policy; implement inventory/GRIR/contractor-receivable/supply-settlement reconciliation; add and execute cross-domain tests on isolated PostgreSQL |
| A7 — Requirements crosswalk | Preliminary 19 confirmed requirements mapped to target phases | Finalize against closed A2–A6 evidence |
| A8 — Final review / Phase B approval | Pending | All A2–A7 exit criteria and final architecture review |

### A6 decisions intentionally not assumed

No final choice has been made for general-material sales revenue, COGS, contractor recoverable-supply control account, tax treatment or returnable-asset custody accounting. The collision in the current default mapping of contractor receivable and contractor advance roles must be resolved as part of that policy. No posting code should be written on the assumption that billable-fuel income is the correct account for all contractor supplies.

### Current change boundary

Latest audit checkpoint: `10877ece78255d954d95cbc35c90de46cea1952c`. The branch comparison against PR #1's original base reports 39 commits ahead, 0 behind, and exactly one changed file: this audit document (1,948 additions, 0 deletions). PR #1 remains open, draft and unmerged. No application code, migrations, database data, tests or builds were changed/run in this A6 documentation checkpoint.


## 65. Employee child-resource and payroll authorization matrix — A5 (source-verified)

### 65.1 Employee child routes: parent authorization is inconsistent

The employee profile route `/api/employees/[id]` correctly resolves the parent employee through `buildAccessScope(user, "employee")` for GET and PUT. Several nested child routes do not consistently preserve that boundary:

| Route | Method | Parent/child authorization observed | Finding |
|---|---|---|---|
| `/api/employees/[id]/leave` | GET | Scopes parent employee, then filters leave by employeeId | Parent read is scoped |
| `/api/employees/[id]/leave` | POST | Checks employees:leave:manage; creates leave for supplied parent ID without scoped parent lookup | Missing parent manage check |
| `/api/employees/[id]/leave/[leaveId]` | PATCH | Checks employees:leave:manage; updates leave by leaveId alone; path employee ID is used only for audit event | Child ID can be unrelated to path employee; no parent/child relationship check |
| `/api/employees/[id]/assignments` | GET | Scopes parent employee before listing | Parent read is scoped |
| `/api/employees/[id]/assignments` | POST | Checks employees:edit; creates by parent ID without scoped parent lookup | Missing parent manage check |
| `/api/employees/[id]/contracts` | GET | Scopes parent employee before listing | Parent read is scoped |
| `/api/employees/[id]/contracts` | POST | Checks employees:contract:manage; creates by parent ID without scoped parent lookup | Missing parent manage check |
| `/api/employees/[id]/documents` | GET | Scopes parent employee before listing | Parent read is scoped |
| `/api/employees/[id]/documents` | POST | Checks employees:documents:manage; creates by parent ID without scoped parent lookup | Missing parent manage check |
| `/api/employees/[id]/financial-summary` | GET | Scopes parent employee before service call | Parent read is scoped |
| `/api/employees/[id]/documents/upload` | POST | Checks module permission, then calls upload helper with parent ID; no scoped parent resolution in route | Verify helper enforces parent scope and path containment; route does not show it |

These routes demonstrate a repeatable rule: nested API paths are not proof that the parent record was authorized. Every child create/update/delete/upload must resolve the parent through manage scope and verify that the child belongs to that same parent. A PATCH must constrain the database update by both child ID and parent employee ID.

### 65.2 Payroll endpoints and service methods are ID-only

The payroll list route applies employee visibility scope when building its query. However, the following routes/services use payroll, payroll-line or adjustment IDs without receiving an authorization context or resolving the employee through caller scope:

- `POST /api/payroll/[id]/payments` -> `recordPayrollPayment(payrollId, userId, ...)`.
- `GET /api/payroll/[id]/payments` -> reads payment rows by payrollId and then loads payroll by ID.
- `GET/POST /api/payroll/[id]/allocations` -> `getProjectAllocations(payrollId)` / `setProjectAllocations(payrollId, ..., userId)`.
- `PATCH /api/payroll/[id]` -> accepts a body `lineId`; `updatePayrollLine(lineId, ...)` does not bind that line to the path payroll ID.
- `DELETE /api/payroll/[id]` -> `deletePayroll(payrollId, userId, role)`.
- `POST /api/payroll/bulk-approve` -> queries draft payroll IDs globally, then calls `approvePayroll(id, userId)` for each.
- `DELETE /api/payroll/adjustments/[id]` -> `deletePayrollAdjustment(adjustmentId, userId)`.
- `POST /api/payroll/reconcile-payments` -> service accepts optional payroll IDs or processes all eligible payroll candidates; route checks module permission but does not apply employee/project scope.
- `POST /api/payroll/[id]/allocations` accepts project allocation labels as free-text strings. The service normalizes arithmetic but does not resolve each project label to a project record or verify that the payroll employee is assigned to those projects.

The service implementations perform useful lifecycle and financial checks (e.g. approved-only payment, remaining balance, paid/cancelled edit locks, advance/loan calculations, transactional postings). Those checks are not caller authorization. An ID-only service called from a permission-checked route still needs company/project/record authorization before it mutates or discloses the record.

### 65.3 Payroll payment wallet and cross-project allocation risks

- `recordPayrollPayment` may use a caller-supplied `walletId` or fall back to the payroll's saved wallet. The service deducts from that wallet inside the payment transaction but does not receive the actor's wallet-access context. The route does not call `hasUserAccess` for this wallet. Verify that the target payroll/payment policy authorizes both the payroll and funding wallet.
- Payroll project allocations are stored as free-text project labels and may be set to any supplied non-empty string. They are not FK-backed project assignments and can misattribute cost reporting.
- Payroll list aggregates are based on the scoped payroll filter; preserve that behavior when refactoring. Ensure every export, summary, payment history, allocation, bulk approval and reconciliation path uses the same authorized payroll set.

### 65.4 Wallet scope is a separate policy, not project scope

The legacy company wallet service:
- grants ADMIN/MANAGER roles access to every wallet;
- grants other users access to wallets explicitly assigned to them or with no assigned users;
- uses wallet IDs and user assignment lists, but the inspected wallet model/service does not establish a company/tenant boundary;
- allows transfers after checking access to both wallets, while the service itself checks balances and applies both transaction legs atomically.

This is an explicit legacy global-wallet policy, not proof of tenant-safe wallet isolation. The final ERP must scope wallets by company and optionally project, and distinguish wallet visibility from permission to fund, adjust, transfer, or use a wallet for payroll. A wallet being unassigned must not mean globally visible across companies.

### 65.5 Existing test coverage checked against these findings

- `tests/api/payroll-payment.test.ts`: partial payments, approved-only payments, overpayment rejection, history and module permission; no payroll record/project scope or wallet-assignment denial.
- `tests/api/payroll-allocations.test.ts`: normalization, exact sum, audit entry, paid-record lock and module permission; no payroll visibility/edit scope or project ID validation.
- `tests/api/payroll-bulk-approve.test.ts`: draft approval, status skip, deduplication, batch size and module permission; no cross-project/company IDs or side-effect-free denial.
- `tests/api/payroll-adjustments.test.ts`: input validation, module permissions, create/list and posted-adjustment lock; no employee record edit scope.
- `tests/api/wallet-transactions.test.ts`: pagination and filtering, user access and unauthenticated rejection; no cross-company or project boundary assertions.
- `tests/api/employee-uploads.test.ts`: file type/size and image/PDF behavior; no out-of-scope employee ID, cross-company parent or path containment assertions.
- No dedicated employee leave, assignment, nested employee contract or document parent-scope test file was found in the inspected test inventory.

### 65.6 Required target authorization and regression tests

1. Every nested employee child mutation resolves the employee parent under explicit manage scope; child mutation predicates include both child ID and parent ID.
2. Employee A cannot create leave, assignment, contract, document or upload against employee B by changing the path ID.
3. Employee A cannot approve/reject a leave row belonging to employee B by combining A's path ID with B's leaveId.
4. Payroll view/edit/payment/approval/allocation/export/reconcile permissions are separate from employee record visibility and project assignment.
5. Project-scoped HR user cannot view, edit, pay, approve, allocate, delete or reconcile payroll for an out-of-scope employee; denied actions must create no accounting, cash, wallet, loan, advance, payroll or audit side effects.
6. Bulk approval and reconciliation apply the same scope to every selected row; define and test atomicity/partial-failure semantics.
7. Payroll line ID must belong to the payroll ID in the route; reject mismatches before recalculation or posting.
8. Payroll payment must validate both payroll access and wallet access/company ownership; test a valid payroll paired with an inaccessible wallet.
9. Project allocations use project IDs, verify company and employee assignment, and preserve exact sum/rounding invariants.
10. Wallet list, detail, transaction, funding, adjustment, transfer and payroll use all apply company tenancy; transfer validates both source and destination company and authorized actions.
11. Verify the employee upload helper independently for record authorization, opaque filenames, MIME/content validation, size limits and path containment.

**A5 status:** employee child-resource and payroll authorization gaps are now source-mapped. The remaining work is to inspect the rest of the 203-route API surface (including expenses, attendance, loans, project cost and shared document/upload endpoints), consolidate the complete company/project/record matrix, and turn the findings into the target authorization specification and regression suite.


## 66. Expenses, attendance, loans and project-cost scope — A5 (source-verified)

### 66.1 Attendance create and bulk parent scope

The single attendance GET/list path applies attendance list scope, and PUT/DELETE by attendance ID first resolve the existing attendance row through `buildAccessScope(user, "attendance")`. However:

- `POST /api/attendance` accepts `employeeId`, computes hours by loading the employee, and creates a new attendance row without first resolving that employee under the caller's employee manage scope. The existing-row upsert branch scopes the existing attendance row, but the new-row branch has no equivalent employee authorization check.
- `POST /api/attendance/bulk` loads every referenced employee by raw ID (for schedule data) without applying employee scope. It applies attendance scope to existing attendance rows and correctly rejects overwriting an existing row outside that scope. For a new employee/day pair, however, it can proceed to create attendance without proving the employee is within the caller's employee scope.
- The bulk endpoint's comment and current checks protect existing attendance rows, but do not close the parent employee authorization gap for new rows.
- `POST /api/attendance` and bulk writes trigger payroll recalculation for approved rows. Unauthorized creation can therefore influence payroll figures for an employee outside the caller's employee/project assignment.

Required: authorize each referenced employee under explicit employee manage scope before any create/upsert; ensure the scope is based on project/company assignment, not merely an attendance row that may not exist yet. Tests must include out-of-scope employee IDs for both single and bulk creation and assert no attendance or payroll side effect.

### 66.2 Loan create, edit and repayment are ID-based

- `GET /api/loans` applies `buildListScope(user, "loan")`.
- `POST /api/loans` checks `cashAdvance:create`; `loanService.create` loads employee by ID only and creates/disburses a loan without receiving employee/project manage scope.
- `PATCH /api/loans/[id]` checks `cashAdvance:edit`, then reads and updates a loan by ID only.
- `POST /api/loans/[id]/repayment` checks `cashAdvance:create` and calls `loanService.recordRepayment({loanId,...}, user)`; the service loads the loan by ID only and records the repayment without verifying that its employee is within the actor's project/company scope.
- The loan service does enforce important financial rules: positive principal/repayment, active and approved status for repayment, outstanding-balance ceiling, pending/approved disbursement behavior and payroll allocation. Those do not replace actor-to-employee authorization.

Required: resolve loan and employee together under caller scope before create/edit/repayment; bind every operation to company and employee project assignments; pass a validated authorization context to the service. Test out-of-scope employee loan creation, edit and repayment, with no cash transaction, balance change or audit side effect.

### 66.3 Expense references and mutations

- Expense detail GET/PUT/DELETE first resolve the expense under `buildAccessScope(user, "expense")`. This is subject to the already documented view-grant and content-permission scope conflation.
- PUT accepts changes to `paidById`, `paidToId`, `paidToContractorId`, `paidByContractorId` and `walletId`. The route checks that the expense itself is accessible, but the inspected handler does not resolve every newly supplied employee/contractor/wallet reference under the relevant access policy before updating it. Changing an expense's payee/payer/wallet must not allow attaching a foreign or out-of-scope party or wallet.
- Bulk expense POST does perform reference checks for employees, contractors and wallets. However, its employee/contractor checks are conditional on `Object.keys(scope).length > 0`; when `buildAccessScope` returns unrestricted/empty because of content permissions, it skips the reference check. This is the previously documented content-permission bypass expressed in a concrete expense write path.
- Bulk expense DELETE resolves selected expense rows through `buildAccessScope`, but that remains vulnerable to the same view-only/content-permission scope semantics. It reverses company-wallet deductions before deleting rows, so denied operations must be proven side-effect-free.
- Expense upload creates an opaque timestamp/random filename in the shared uploads directory and does not accept a caller path. It checks declared MIME and size, but does not validate actual file signatures/content. It creates an unattached file; target should bind upload to an authorized draft/source document or use a short-lived upload token and content validation.

Required: validate every changed foreign key in single and bulk expense writes; use independent read and manage predicates; company-scope wallet/employee/contractor references; test reference reassignment to an out-of-scope employee, contractor and wallet. Verify rejected edits do not alter wallet balances, approval state or audit history.

### 66.4 Project-cost reports and aggregate scope

- `GET /api/project-cost` and `GET /api/project-cost/summary` apply entity-specific access scopes to expenses, fuel transactions, timesheets, cash transactions, assets, employees, attendance, machinery and machinery rates.
- This is stronger than unscoped aggregate loading, and the report code includes explicit machinery/rate scopes in the inspected paths.
- Nevertheless, every scope is built using the same legacy `buildAccessScope` helper, so the previously documented `content:*` unrestricted-scope behavior can affect these reports. The helper also treats view grants as included IDs; this can widen read results for a view grant, which may be intended for read but must not be reused for mutation.
- Project allocation labels and legacy project strings are not relational project FKs. Report filters and dimensions must not assume a text label proves company/project membership.
- The reviewed project-cost tests verify accounting arithmetic and report tie-outs, but not project-scoped user visibility or cross-company aggregate exclusion.

Required: define report read scope separately from record manage scope; aggregate only after tenant/project filtering; ensure every join/enrichment uses the same scoped ID set; add project-A vs project-B and company-A vs company-B aggregate tests, including count/total/detail parity and no metadata leakage.

### 66.5 Existing test coverage checked

- `tests/api/attendance-bulk.test.ts` covers date/status validation, upsert, duplicate employee/day handling and refusing to overwrite an existing inaccessible attendance row. It does not test creating a new attendance row for an out-of-scope employee.
- `tests/api/attendance-update.test.ts` covers partial field updates and hour recomputation, not project/company record scope.
- `tests/api/loans.test.ts` covers approval, balance rules, repayments and module permissions, not employee/project scope for create/edit/repay.
- `tests/api/expenses-bulk.test.ts` covers inaccessible employee references and wallet balance, but does not cover the content-permission-expanded empty-scope case or contractor references with such permissions.
- `tests/api/project-cost.test.ts` verifies calculations and cross-report arithmetic, but not scoped user/company aggregate isolation.
- No test was found in the inspected set that asserts an expense PUT cannot reassign payer/payee/contractor/wallet to an inaccessible record.

### 66.6 Required regression matrix additions

1. Attendance create/upsert: out-of-scope employee rejected for single and bulk endpoints; no attendance row or payroll recalculation.
2. Loan create/edit/repay: out-of-scope employee rejected; no disbursement, cash transaction, repayment, balance or audit side effect.
3. Expense PUT: out-of-scope payer/payee/contractor/wallet references rejected; prior wallet deduction correctly reversed/reapplied only after authorized validation.
4. Expense bulk: use actual transitive permission expansion to demonstrate that content:* does not bypass reference manage scope.
5. Project-cost reports: user assigned only to Project A sees no Project B detail, totals, counts, contractor/employee names or machinery enrichment; same for separate companies.
6. All report filters and aggregates must use identical tenant/project constraints, including pagination counts and export paths.

**A5 status:** this pass mapped attendance creation, loans, expense reference reassignment and project-cost aggregate boundaries. Remaining route families still require inspection, especially cash transactions/advances, employee wallet, asset upload helpers, project APIs and generic upload/catch-all handlers. No source code or tests were changed/run.


## 67. Cash advances, employee-wallet transfers and contractor advances — A5 (source-verified)

### 67.1 Employee cash transaction create paths

`GET /api/cash-transactions` and detail GET use `buildListScope(user, "cashTransaction")`. PATCH/DELETE resolve the existing cash transaction through `buildAccessScope(user, "cashTransaction")`, subject to the previously documented view/edit and content-permission conflation.

The create path is materially different:
- `POST /api/cash-transactions` checks `cashAdvance:create`, then dispatches ADVANCE/RETURN/ADJUSTMENT to wallet service methods using the supplied employeeId.
- `walletService.createAdvance`, `createReturn` and `createAdjustment` call `getOrCreateAccount(employeeId)` and create the cash transaction; they do not receive or validate an employee/project authorization context.
- An immediately approved advance can also disburse funds and deduct from a supplied company wallet. The inspected route does not independently call `companyWalletService.hasUserAccess` for the walletId.
- `PATCH /api/cash-transactions/[id]` scopes the existing transaction before calling the service, but if walletId changes, the route does not visibly validate access to the replacement wallet before service update/reprocessing.

Required: authorize employee and wallet references before calling financial services; validate company/project ownership and action authority; test no unauthorized cash transaction, employee balance, wallet deduction or payroll recalculation.

### 67.2 Employee-to-employee and employee-to-company transfers

- `POST /api/employee-wallet/transfer` checks `cashAdvance:create`, validates distinct IDs and positive amount, then calls `walletService.createTransfer(fromEmployeeId, toEmployeeId, ...)`. The service creates/ensures both employee accounts and creates a transfer; no source or destination employee scope is passed or checked.
- `POST /api/employee-wallet/transfer-to-wallet` checks both `cashAdvance:create` and `wallets:manage`, but calls `transferToCompanyWallet(employeeId, walletId, ...)` without employee or wallet scope context. The service checks existence and employee balance (unless force is set), then writes the employee RETURN transaction and credits the company wallet.
- `GET /api/employee-wallet` and employee ledger GET correctly resolve the employee under employee access scope.
- `GET /api/employee-wallet/transfer` applies transfer scope.
- The employee transfer service is a financial operation between two employee subledgers; both sides must be independently authorized and belong to the same company. A valid source employee does not authorize an arbitrary destination employee.

Required: authorize both employees and the company wallet; enforce same-company constraints; require distinct permissions for force transfer; test out-of-scope source/destination, cross-company pair, inaccessible wallet and forced transfer. Denials must not create either side of a transfer or change either balance.

### 67.3 Contractor advances

The contractor advance list/detail/update/write-off routes resolve the advance through its related contractor using contractor scope before mutation. This is stronger than several employee advance routes. However, the helper is still `buildAccessScope`, so view-only grants and `content:contractors` bypass semantics remain relevant. Write-off service should also be callable only through a validated scoped application-service entry point, not by arbitrary ID from another route.

### 67.4 Required tests

- Cash transaction create: out-of-scope employee rejected for ADVANCE, RETURN and ADJUSTMENT.
- Company-wallet funded advance: inaccessible or cross-company wallet rejected before any deduction.
- Advance edit: changing walletId to an inaccessible wallet rejected with payroll/balance state unchanged.
- Employee transfer: both employee IDs independently scoped; cross-company transfer rejected.
- Employee-to-company transfer: employee and wallet same-company and accessible; force override separately authorized and audited.
- Contractor advance view-only grant cannot write or write off; content permission alone does not authorize mutation.

## 68. Upload authorization and storage-boundary review — A5

### 68.1 ID-based upload routes

The following legacy upload handlers derive a filesystem directory from an ID supplied by the request, without resolving that record under caller scope:

- `POST /api/contractors/upload`: contractorId is a multipart form value. Presence selects `contractors:edit`; absence selects `contractors:create`. It does not fetch the contractor or prove caller edit authority. `saveImage` uses `path.join(..., "contractors", contractorId, ...)`.
- `POST /api/machinery/upload`: requires `machinery:create` even when machineryId is supplied, does not resolve that machinery record or require edit authority, and uses machineryId in `path.join`.
- `POST /api/employees/upload`: requires `employees:create` even when employeeId is supplied, does not resolve that employee record or require edit authority, and uses employeeId in `path.join`.
- `POST /api/employees/[id]/documents/upload` and `/contracts/upload`: check module permission and call `saveEmployeeUpload(id,...)` without resolving the parent employee under manage scope.
- `saveEmployeeUpload` uses the supplied employeeId directly as a path segment in `path.join`. The contractor/machinery/employee ID-image handlers likewise interpolate request-supplied IDs into directory paths. Treat this as a path-containment risk: path segments must be server-validated opaque IDs and the resolved destination must be proven to remain under the intended upload root.
- Contractor and machinery image handlers pass the uploaded bytes through Sharp, which does decode/transform the image; still validate actual format against the allowed set and cap decoded dimensions/pixel count. The employee image routes use the same Sharp pattern.
- Generic employee/asset upload helper validates declared MIME and size and processes selected image types, but does not verify PDF magic bytes or ensure declared file type matches actual content. Expense upload checks declared MIME only and stores original bytes.

### 68.2 Target upload policy

1. Resolve the parent entity by ID under company/project manage scope before accepting an entity-bound upload.
2. Use server-generated opaque storage keys; never concatenate an untrusted caller string into a filesystem path.
3. Resolve and verify canonical destination containment under the upload root after path normalization.
4. Validate file signatures/content, MIME agreement, decoded image dimensions/pixel limits, size, extension and allowed document types.
5. Keep temporary uploads separate from attached records, with short-lived signed upload intents and cleanup.
6. Store metadata and attachment linkage in a transaction after successful upload; avoid public exposure of sensitive identity documents by default.
7. Enforce per-entity download authorization; a hard-to-guess public URL is not access control.
8. Test traversal payloads, malformed images/PDFs, MIME spoofing, cross-company parent IDs, view-only grants and unauthorized replacement/deletion.

### 68.3 Existing upload test coverage

The reviewed `tests/api/employee-uploads.test.ts` covers valid image/PDF upload and declared type/size rejection. `tests/api/assets-upload.test.ts` covers image/PDF behavior, invalid type/size and unauthenticated access. Neither covers ID path traversal, record-level parent authorization, cross-company ID values, MIME/content mismatch or private-document read authorization. No equivalent contractor/machinery upload authorization tests were found in the inspected suite.

**A5 status:** cash advances, employee transfers and ID-based uploads are now mapped. The remaining A5 review includes project CRUD/assignment, generic document/download routes, asset parent/child authorization and final route-level consolidation. No application code or tests were changed/run.


## 69. Machinery child-record and asset relationship authorization — A5 (source-verified)

### 69.1 Nested machinery child IDs are not consistently bound to the parent

The nested machinery route families generally resolve the parent machinery through `buildAccessScope(user, "machinery")`. However, child lookup/update/delete then uses the child ID alone in several handlers:

| Route | Method | Parent check | Child check | Gap |
|---|---|---|---|---|
| `/api/machinery/[id]/assignments/[assignmentId]` | PUT | Machinery parent scoped | `machineryAssignment.findUnique({id: assignmentId})` | Does not prove assignment belongs to path machinery before update |
| `/api/machinery/[id]/daily-logs/[logId]` | PUT/DELETE | Machinery parent scoped | `machineryDailyLog.findUnique({id: logId})` | Does not bind child to path machinery |
| `/api/machinery/[id]/downtime/[recordId]` | PUT/DELETE | Machinery parent scoped | `downtimeRecord.findUnique({id: recordId})` | Does not bind child to path machinery |
| `/api/machinery/[id]/rates/[rateId]` | PUT/DELETE | Rate lookup includes both rateId and machineryId, plus rate scope | Composite parent-child predicate present | Stronger pattern; preserve |

A caller authorized for Machinery A may supply a child ID belonging to Machinery B to the first three route families unless the later update service independently proves the relation. The inspected handlers use child-ID updates/deletes after the parent check; do not assume nested URL structure enforces ownership.

Required: every child lookup and mutation must use `{ id: childId, machineryId: parentId }` (or equivalent relational predicate) plus company/project scope. Add mismatch tests for A parent + B assignment/log/downtime child, proving no mutation or deletion.

### 69.2 Machinery child creation validates selected references inconsistently

- Assignment creation scopes the parent machinery, but contractor and contract are fetched by raw IDs. Validate both against the machinery's company/project and validate contract belongs to selected contractor.
- Daily-log creation scopes parent machinery, but selected contract is fetched by raw ID. Verify that contract is in the same company/project and that the machinery is eligible under the contract's contractor/machinery relationship.
- Downtime creation scopes the parent machinery; confirm all optional linked work/contractor references follow the same relationship validation policy.
- Machinery rates use a scoped rate lookup including machineryId for updates/deletes; keep this as the reference pattern for child-resource integrity.

### 69.3 Asset and maintenance relationships

- Asset GET/PUT/DELETE resolves the asset through asset access scope. The inspected asset update accepts `assignedToId` and writes it directly; it does not resolve the target employee under employee scope or prove same-company membership before assignment.
- Maintenance POST follows a stronger pattern: it resolves the asset through asset scope before creating the maintenance record and updating asset status.
- Maintenance GET/PUT/DELETE resolve the maintenance record through maintenance scope. On update, ensure any replacement asset/operator/reference is validated and remains in the same company; do not rely on the maintenance record's original scope to authorize a newly supplied foreign parent.
- Asset-log create/update routes similarly require parent asset/operator relationship checks; the previously documented asset-log findings include missing assetId/operatorId validation and unscoped enrichment in stats.

Required target model: assets, employees/operators, machinery, maintenance, fuel containers, warehouse items, project and company must be related through tenant-safe foreign keys and service-level relationship validation. Assignment and custody changes should be temporal/audited rather than overwriting an unqualified assignee.

### 69.4 Test coverage and acceptance additions

The inspected machinery test suites cover assignment chronology, contract-to-contractor validation, daily-log readings, downtime and some watcher scope, but do not establish:
1. Parent A + child B ID mismatch rejection for assignment, daily log and downtime update/delete.
2. Assignment contractor/contract/company/project mismatch.
3. Daily-log contract/machinery/contractor/project mismatch.
4. Asset assignment to an out-of-scope or cross-company employee.
5. Maintenance update changing asset to a cross-company/out-of-scope asset.
6. Scoped machinery child rate/report enrichment cannot load unrelated rows.

Every denied child mutation must leave source row, audit events, timesheet/fuel totals, project cost and financial aggregates unchanged.

**A5 status:** nested machinery child ownership and asset employee relationships are now mapped. Remaining A5 work is the final cross-resource consolidation, target relational constraints and exhaustive method-level matrix; no source code or tests were changed/run.


## 70. Target authorization contract — A5 design consolidation

This section consolidates the source findings into a target policy. It is a design requirement for YakLedger + NextErp, not a claim that the current legacy implementation already enforces it.

### 70.1 Five independent authorization dimensions

Every request must satisfy the applicable dimensions independently:

1. **Tenant membership:** actor belongs to the target company; every referenced row belongs to that same company.
2. **Project scope:** actor is company-wide or explicitly assigned to the target project(s); project assignment is checked against the target record's relational project ID, not a free-text project label.
3. **Record authority:** actor is owner/creator, has an explicit view grant for reads, or an explicit edit/manage grant for mutations. A view grant never implies edit.
4. **Action permission:** actor holds the exact action permission (create, edit, submit, verify, approve, post, pay, reverse, write-off, upload, etc.). Record authority never implies the action permission.
5. **Workflow authority / separation of duties:** approval assignment and actor eligibility for the current state transition are checked separately. Where required, creator/submitter cannot approve or post their own transaction.

A broad role can satisfy a dimension only through an explicit, auditable policy assignment. Do not allow an incidental permission dependency to widen tenant, project or record scope.

### 70.2 Read and manage scopes must be different types

Replace the overloaded legacy `buildAccessScope` concept with typed policies:

- `ReferenceReadScope`: read-only dropdown/reference data; may allow broader catalogue visibility within the caller's company, but never grants record mutation.
- `RecordReadScope`: owner + explicit view/edit grants + authorized company/project role; approval-state visibility applied according to workflow policy.
- `RecordManageScope`: owner + explicit edit grant + authorized company/project role; a view-only grant is excluded.
- `AggregateReadScope`: same tenant/project visibility as detail reads, applied before grouping/summing; totals and rows must derive from the same scoped dataset.
- `ApprovalQueueScope`: records explicitly assigned to approver or visible through a distinct company-wide approval role; never every record merely because the actor has an approval action permission.

The query layer should require the appropriate typed scope for every read or write. Avoid passing a generic empty Prisma where object as a signal for unrestricted access. Reference visibility must not be represented as unrestricted record authority.

### 70.3 Tenant-safe relational design

Every tenant-owned business table should carry `company_id` and use tenant-aware foreign keys where practical. For relationships that require composite uniqueness, use a parent unique key such as `(company_id, id)` and child FK `(company_id, parent_id)` so cross-company references are rejected by PostgreSQL, not merely by route code.

Apply this to:
- BusinessPartner and role associations;
- contracts, parties, hierarchy, lines, rates, BOQ and claims;
- projects, project assignments and cost centers;
- machinery, assignments, logs, rates, downtime and maintenance;
- warehouses, items, stock movements, fuel containers and supply settlements;
- employees, payroll, attendance, loans, cash transactions and wallets;
- suppliers, purchase orders, receipts, invoices and payment allocations;
- attachments, documents, approval tasks, record grants and audit events.

All multi-parent relationships (e.g. issue + contractor + contract + project + machine) must prove every participant belongs to the same company and the selected project/contract hierarchy. Use restrictive deletion or explicit lifecycle/reversal rather than cascade deletion for posted financial history.

### 70.4 Record grants and access administration

- Grant tuple: `company_id, entity_type, entity_id, user_id, access_level, granted_by, created_at, expires_at, revoked_at`.
- Access levels are explicit and ordered only if product policy needs it; minimum levels: VIEW and EDIT. Approval is a separate workflow assignment, not an access level.
- Grant creation/revocation requires authority over the exact parent record and an access-management action permission.
- Grant listing is filtered by parent record authority; a caller cannot enumerate grants for arbitrary entity IDs.
- Revocation checks ownership/manage authority for the referenced entity and company.
- Revocation takes effect immediately for subsequent reads/writes.
- Record grants never cross company boundaries.
- Reference-list content permissions never auto-create a record grant or satisfy a manage predicate.

### 70.5 Child resources and relationship validation

Every nested route/service must:
- resolve the parent under tenant + project + record scope;
- resolve the child with both child ID and parent ID in one predicate;
- resolve all newly supplied foreign IDs under their own policy;
- verify relationship compatibility (contractor↔contract, machinery↔assignment, employee↔project, asset↔operator, wallet↔company);
- write only after all checks pass, ideally in the same transaction with row locks for mutable financial state.

A path such as `/employees/{employeeId}/leave/{leaveId}` is not an authorization boundary unless the query includes both IDs.

### 70.6 Bulk and reporting rules

- Bulk operations validate every row independently before side effects.
- Define all-or-nothing vs per-row partial success explicitly; never silently skip unauthorized rows while reporting aggregate success.
- Deduplicate by stable business key and enforce idempotency at the database boundary.
- For reports, scope the source set before joins, grouping, pagination counts or sums. Enrichment queries must use IDs from that scoped set and the same tenant filter.
- Queue count, per-entity count, list, export and action endpoints must share the same visibility predicate.

### 70.7 Required security acceptance matrix

Build automated tests for each entity family across:
- company A vs company B;
- project A vs project B in the same company;
- owner vs non-owner;
- no grant vs VIEW grant vs EDIT grant;
- reference-content permission vs action permission;
- read vs edit vs approve/post/pay/reverse;
- parent ID vs mismatched child ID;
- direct vs bulk request;
- active vs revoked/expired grant;
- same-company valid references vs cross-company foreign IDs.

For each denied write assert zero side effects across business row, child rows, stock, journal, wallet/cash, payroll/claim/payment, audit log and external file storage. For denied reads assert no row, count, amount, name, metadata or timing-sensitive aggregate leaks.

### 70.8 A5 exit criteria and remaining work

The design contract is now consolidated, but A5 is not closed. Closure still requires:
1. Complete method-level review of remaining route families and confirm every exception is explicitly intended.
2. Implement the target policy and tenant-safe FK constraints in the eventual new ERP schema.
3. Add regression coverage for the source-level gaps recorded in sections 55–69.
4. Run the suite against isolated test PostgreSQL and complete browser acceptance.
5. Reconcile any intentionally broad legacy permissions into explicit company/project roles.

No source implementation should be migrated merely because a route has a permission check or a scope helper call. The route must satisfy all five dimensions and relationship constraints.


## 71. Phase A progress checkpoint — 2026-12-10 (A5 consolidation)

| Checkpoint | Current status | Remaining exit criteria |
|---|---|---|
| A1 — Repository/PR baseline | Complete; reverified at latest commit | Preserve PR #1 open/draft/unmerged |
| A2 — Rust schema/routes/permissions/tests | Static inventory and coverage review documented | Remediate test DB URL fallbacks; execute isolated PostgreSQL suites; finish route-to-test coverage |
| A3 — Legacy models/API/services/tests | Major contractor, contract, machinery, inventory, fuel, assets, employee/payroll, expense, wallet, cash, loan, report, upload and approval families inspected | Complete remaining endpoint/method matrix and verify remaining route exceptions |
| A4 — Frontend/API mapping | Main service client families and direct Next.js vs BFF boundary documented | Complete exact DTO/permission/side-effect parity per endpoint migration slice |
| A5 — Authorization/tenant integrity | Source-level findings sections 55–69 documented; target authorization contract section 70 written | Remaining method-level route review; implement target policy/FKs/tests; isolated security and browser acceptance |
| A6 — Financial lifecycle | Rust stock, procurement, claims, advances, payments and reversal posting crosswalk documented; missing reconciliation families identified | Approve supply COA policy; implement and execute subledger reconciliation and cross-domain tests |
| A7 — Requirements crosswalk | 19 confirmed user requirements mapped preliminarily | Finalize against A2–A6 and the consolidated authorization model |
| A8 — Final review / Phase B approval | Pending | Complete all exit criteria, final design review and explicit Phase B gate |

### A5 newly reviewed families in this continuation

- Employee nested leave, assignment, contract, document and upload routes.
- Payroll payment history, payment posting, project allocation, line editing, delete, bulk approval, adjustment deletion and expense reconciliation.
- Expense update/bulk create/bulk delete and their employee/contractor/wallet references.
- Attendance single/bulk create, update and payroll recalculation effects.
- Loan create/edit/repayment and employee-wallet service methods.
- Cash advance/return/adjustment, employee-to-employee transfer and employee-to-company wallet transfer.
- Contractor advances, asset assignment, maintenance and machinery nested assignment/log/downtime/rate child IDs.
- Contractor/employee/machinery ID-image uploads and shared employee/asset upload helpers.

### Latest verified branch boundary

Latest audit commit at time of this checkpoint: `9cddb32a9f97af8fa54a9f0981f7d69f5c1a7930`. Compared with PR #1's original base `a4bcfd25ddca461a9e0286dc929ae847a6527ce9`, branch is 45 commits ahead and 0 behind. The comparison reports exactly one changed file, this audit document, with 2,334 additions and 0 deletions. PR #1 remains open, draft and unmerged on `phase1c/financial-data-integrity`.

No application source, schema, migrations or database records were changed. No tests, builds or browser acceptance were executed in this documentation-only continuation.


## 72. Record grants, contractor documents, asset logs, fuel and machinery supplies — A5 (source-verified)

### 72.1 Record-access administration remains an authorization boundary failure

The shared access endpoints confirm the previously noted risk:

- `GET /api/access?entity=...&entityId=...` checks only the broad `expenses:view` permission, then lists every grant for the supplied entity ID. It does not load the parent record or call `canManageRecord`/a dedicated grant-management policy. A user with that module permission can enumerate grants for records they do not own/manage.
- `POST /api/access` checks `expenses:edit`, loads the target record by raw ID, then calls `canManageRecord`. The ownership/edit-grant check is better than GET, but the lookup and grant model have no explicit company boundary, and the endpoint accepts any target user ID without validating that the recipient belongs to the same company.
- The POST model registry omits `contract`, even though contracts are listed in `RECORD_ENTITIES`; it also omits several workflow entities that might appear in the UI (e.g. loan/contractorClaim), so supported shareable entities are inconsistent.
- `DELETE /api/access/[id]` checks only `expenses:edit`, loads a grant by grant ID and deletes it. It does not prove the caller owns/manages the referenced record or is authorized to revoke this grant.
- The route creates audit events after the grant mutation as separate operations; grant mutation and audit should be transactionally coupled.
- `canManageRecord` treats any EDIT grant as sufficient to manage the record, including the ability to grant/revoke access. Target policy should distinguish content edit from access-administration authority; otherwise an editor may be able to delegate access without an explicit sharing permission.

Required: grant list/create/revoke all resolve the parent under tenant and record scope; access administration requires a dedicated action permission; target user must be an active member of the same company; grant rows carry company and optional project scope; grant and audit are one transaction; access delegation is a distinct capability.

### 72.2 Contractor documents: parent checks are present, but preserve and tighten them

Contractor document GET/POST resolve the contractor through the contractor access scope before listing or creating documents. The detail helper resolves the contractor under scope, loads the document by ID and checks `document.contractorId === contractorId`. This is a positive parent-child pattern.

However, detail PUT/DELETE subsequently update/delete by document ID alone after the prior check. Bind the mutation itself to both document ID and contractor ID (e.g. updateMany/deleteMany with both predicates, or transactionally recheck and mutate) to prevent time-of-check/time-of-use and future refactor regressions. Also apply company scoping and private attachment download authorization; storing a `fileUrl` does not establish access control.

### 72.3 Asset logs: parent/reference validation and enrichment gaps

- Asset-log create accepts an assetId but the inspected route writes the log without first resolving that asset under asset scope.
- Asset-log update can change linked asset/operator fields; validate every supplied asset and employee/operator ID against tenant and project scope before writing.
- PATCH approval/rejection updates the row after checking asset-log record scope; the action permission is currently `assets:edit`, which conflates ordinary asset editing with approval authority.
- DELETE resolves the existing log under scope, but any dependent reversal or asset counter update must use the same transaction and tenant boundary.
- `GET /api/asset-logs/stats` scopes the log aggregation, then fetches asset names using only the resulting asset IDs without company scope. IDs derived from the scoped rows reduce exposure, but tenant filter and relationship checks should still be applied to enrichment.

### 72.4 Fuel transaction writes do not validate the full relationship tuple

The fuel transaction create route validates stock quantity for source container, and validates basic TRANSFER shape (both container IDs, distinct). It does not visibly resolve all supplied references under caller scope or validate same-company/type compatibility for:
- source and destination fuel containers;
- assetId;
- contractorId;
- machineryId;
- contractor ↔ machinery assignment/contract relationship;
- expense walletId when a purchase expense is created and paid now.

A billable issue creates a fuel settlement only when contractorId and machineryId are both supplied; an issue with contractor but no machinery creates a FuelUsage row without a settlement. That is a business behavior requiring explicit policy, not an authorization check. The route also derives average cost from matching purchases without an explicit company/container tenant predicate beyond fuelType and optional containerId.

Fuel transaction PUT checks the transaction's existing record scope, but writes replacement asset/container/contractor/machinery IDs without validating each new reference. It updates the transaction and derived FuelUsage by IDs inside a transaction; it does not prove the new tuple is coherent or that a changed contractor/machine remains valid. A linked settlement is synchronized after the main transaction, so failure/retry semantics need dedicated atomicity/idempotency review. DELETE checks the source transaction scope and reverses settlement/deletes derived usage, but does not apply an explicit company-level relationship predicate to all affected children.

Required: validate source/destination containers, asset, contractor, machine, project, wallet and expense in one company-scoped service before stock or financial side effects. Transfer must require same-company containers, compatible fuel type and capacity rules. Reassignment must reconcile old/new settlement and derived usage atomically or reject edits to posted/locked sources.

### 72.5 Machinery supplies are a major service-level authorization gap

The machinery-supply route family checks module permissions but does not pass actor access context or company/project scope into the service:

- `GET /api/machinery-supplies` calls `listSupplies(filters)`; service builds a filter from caller-supplied machineryId/contractorId/status/date and runs count, list and groupBy without company/project/record scope.
- `GET /api/machinery-supplies/[id]` calls `getSupply(id)`, which loads by ID alone and includes machinery, contractor, settlements and installations.
- `POST /api/machinery-supplies` calls `issueMachinerySupply(input, userId)`; service resolves machinery, contractor, item and warehouse by raw IDs. It checks existence/status, ownership type, assignment and billing policy, but does not prove that all referenced entities belong to the actor's company/project or that the selected warehouse/item are accessible.
- `POST /api/machinery-supplies/[id]/actions` calls reverse or installation service methods with supply ID and user ID only. Those services load the supply by ID and perform stock reversal, settlement changes, claim deduction deletion/recalculation or installation creation without actor record/project scope.
- `GET /api/machinery-supplies/settlements` calls `listPendingSettlements(contractorId?)`; service returns pending settlements globally, optionally filtered by an arbitrary contractor ID. This can disclose contractor supply/fuel charges and claim-deduction candidates across projects/companies.
- `GET /api/machinery-supplies/installations` and consumption report use machineryId/date filters but service aggregation/enrichment has no actor scope. Settlement fuel-machine name enrichment also queries machine IDs without company scope.

These are not just missing route checks: the service signatures themselves have no authorization context, making it easy for another caller to bypass any route-level check.

Required: service methods must accept a validated actor/company/project authorization context and use it for every lookup, list, aggregate, enrichment, reverse and installation mutation. Apply scope before count/groupBy; bind every supply child to its parent; verify company/project consistency among item, warehouse, stock balance, movement, machinery, contractor, contract and settlement. A module permission alone is not record authorization.

### 72.6 Existing test coverage checked

- `tests/lib/access-control.test.ts` covers access helper semantics but not endpoint grant enumeration/revocation against foreign records or company membership.
- `tests/services/machinery-supply.test.ts` covers inventory/settlement business rules, but does not establish caller-level company/project/record authorization for list, detail, issue, reverse or installation.
- No dedicated asset-log scope suite, fuel transaction reference-scope suite or contractor-document cross-company suite was found in the inspected test inventory.
- Existing contractor document handlers provide a useful parent-child validation pattern to reuse, but tests must cover mismatched document IDs and company isolation.

### 72.7 Required security regressions

1. Non-owner cannot list or revoke grants for a foreign record; EDIT content grant alone cannot delegate unless explicit share permission exists.
2. Grant recipient must be an active same-company member; no cross-company grant.
3. Contractor document mutation binds child and parent in the actual DB mutation.
4. Asset log create/update rejects out-of-scope asset/operator IDs and approval uses a distinct permission.
5. Fuel purchase/transfer/issue rejects inaccessible or cross-company references before stock, expense, wallet or settlement side effects.
6. Fuel transaction edit cannot reassign to another company's container/contractor/machine or leave orphaned/mismatched settlement/usage rows.
7. Machinery supply list/detail/aggregate/settlements/installations/consumption all exclude other companies/projects and return matching totals/counts.
8. Machinery supply issue/reverse/install require parent/child manage scope and validate all related records; denied actions do not mutate stock, journals, claims, settlements, installation history or audit events.

**A5 status:** record grant administration, contractor documents, asset logs, fuel transaction relationships and machinery supply service scope have now been source-mapped. The remaining work is project/company/settings scope review and a final route-method coverage ledger. No application code or tests were changed/run.


## 73. Approvals queue, company settings and remaining project/report boundaries — A5 (source-verified)

### 73.1 Approval queue is globally queried after only a module-level permission check

The approvals queue endpoint calls `requireAnyPermission` for one of several approval permissions, then queries every configured entity table by approval status. The inspected `GET /api/approvals` does not apply company, project, record, approver-assignment or ownership scope to:
- expense, timesheet, fuel usage, cash transaction and transfer queue rows;
- attendance, asset log and loan queue rows;
- contractor claims and their contractor/creator enrichment.

The returned count per entity, combined total, pagination and queue summary are also global. A user who can approve one module may see pending records from other modules because the endpoint accepts any permission in the combined list and does not filter each entity by the actor's corresponding scope/role. This also risks exposing names, amounts, notes, dates and operational details before opening the record.

Single approval POST resolves the entity record by ID alone. For generic entities it updates status by ID and applies wallet effects; contractor claims call claim services with ID and user ID. There is no explicit record/company/project or approver-assignment check in the route. Bulk approval repeats the same ID-only lookup/update and permission check per item, reporting partial success, but does not authorize each row against company/project/approver scope.

The existing route does at least couple generic approval status, audit log and wallet effect in one DB transaction; preserve that atomicity while adding authorization. Attendance approval triggers payroll recalculation after the transaction and logs recalculation errors rather than failing approval; this behavior needs a durable retry/reconciliation mechanism so approval success cannot silently leave payroll stale.

Required: define explicit approval assignments and company/project-wide approver roles. Queue list, per-entity counts, pagination and summaries must use identical per-entity visibility predicates. Single/bulk action must validate actor authority and current state in the same transaction as posting. Denied rows must have no wallet, claim, payroll or audit side effects. Bulk must document atomic vs partial-success semantics and return row-level outcomes without disclosing unauthorized record existence.

### 73.2 Settings API is a legacy singleton, not a tenant-aware company settings center

- `GET /api/settings` is unauthenticated in the inspected route and returns the singleton row with ID `default`.
- `PUT /api/settings` requires `settings:edit` but updates the same global `default` row; there is no companyId/tenant selection or company membership context.
- `allowSignup` is included in the same general settings update payload, so a settings editor may be able to change an authentication/security-sensitive signup policy unless permission catalog intentionally limits this role.
- `POST /api/settings/upload-logo` checks `settings:edit`, accepts MIME-declared image/GIF/SVG, and writes to public uploads. It does not bind the logo to a company record or verify file signatures. SVG can contain active content depending on serving policy; sanitize/rasterize or disallow active SVG, and use generated extension based on validated content rather than the client filename.
- No tenant-specific settings read/write or cross-company isolation exists in this singleton route design.

Target: company profile/settings must be keyed by company_id and guarded by company settings permissions. Split branding/contact preferences from security/authentication controls such as signup policy. Validate and isolate uploads; store private company documents outside public static paths unless intentionally public. Provide audit history and explicit company-scoped read/edit tests.

### 73.3 Contractor operations report scope is incomplete as a project/tenant policy

`GET /api/contractor-ops-reports/project-cost` builds a contractor access scope and passes it to the report service. This scopes the initial contractor selection but does not by itself prove all linked claims, contracts, projects, payments, retention and ledger rows share the same company/project scope. The service must constrain every join/aggregate to the authorized contractor IDs and company/project relationships. A contractor-level scope is not a substitute for a project assignment check when one contractor operates across multiple projects.

### 73.4 Project master and project assignment API boundary

The inspected Next.js API tree contains project-cost report endpoints but no dedicated project CRUD or project-membership assignment route family in the 203 route handlers reviewed. This means project master and user-project assignment appear to be handled outside this legacy Next.js API surface (or are not yet implemented here). Do not infer that project scope is enforced by this frontend route inventory. The Rust API/migrations and browser flows must be separately audited for:
- company-scoped project creation/update/archive;
- user-to-project membership and role assignment;
- project switch/session context and server-side revalidation;
- cross-company project ID rejection;
- project selection/reference APIs filtered to company and user's permitted projects;
- audit trail for membership and role changes.

### 73.5 Document/download boundary

No general-purpose document/download API route appeared in the inspected 203 Next.js route handlers. Contractor documents store `fileUrl` and employee documents use separate upload helpers; asset/expense uploads use public paths. The absence of a dedicated download route does not establish privacy: review every UI link/static path, object-storage policy and Rust endpoint. Target attachments need entity binding, tenant/project scope, per-download authorization, short-lived signed URLs and audit events for sensitive files.

### 73.6 Test inventory and required additions

The reviewed API test inventory has no dedicated approvals queue isolation test or settings multi-company test. Add:
1. User with only `expenses:approve` cannot enumerate payroll/loan/claim/fuel queue data or counts without corresponding approval role and scope.
2. Project A approver queue excludes Project B rows and company B rows; detail, count and bulk action parity.
3. Single and bulk approval reject foreign IDs and leave all side effects unchanged.
4. Approval assignment revocation takes effect immediately; creator cannot self-approve where separation of duties applies.
5. Attendance approval payroll recalculation failure is observable and retryable.
6. Company A settings/logo cannot be read or changed by Company B; anonymous settings read exposes only explicitly public branding fields.
7. Signup/security settings require a separate privileged permission and auditable event.
8. Contractor project-cost report reconciles only authorized project/company claims, payments and retention.
9. Rust project membership and selection endpoints reject cross-company and unassigned projects.
10. Every document/file retrieval path enforces parent entity authorization.

**A5 status:** approval queue/action authorization, singleton company settings, contractor project-cost report scope, project API inventory and document-download boundary have now been reviewed. The source-level review is broad across all major Next.js API families; final closure still needs the method-level ledger reconciled against the Rust API and explicit classification of intended company-wide exceptions. No source code or tests were changed/run.


## 74. Rust API tenant/project authorization cross-check — A5 (source-verified)

The Rust API is materially more explicit about tenant and project boundaries than the legacy Next.js API. This distinction matters: the final ERP must preserve the Rust security model where sound, while not treating the legacy Next.js findings as proof that every Rust route is also vulnerable.

### 74.1 Shared Rust authorization primitives

`backend/crates/api/src/auth_ext.rs` provides:
- `require(user, permission)` for explicit action permission;
- `require_project_scope` and `require_optional_project_scope`, returning NotFound for out-of-scope IDs to avoid project enumeration;
- `require_company_wide_project_scope` for operations that intentionally require a company-wide actor;
- `require_project_in_company`, which checks project company membership and then actor project assignment;
- `validate_project_dimensions_in_company` and `require_project_dimensions`, which validate project and cost-center membership against the current company.

Unit tests in the same module cover allowed/denied project IDs, unassigned-record handling and company-wide report restrictions. These are source-level tests observed in the repository; they were not executed in this continuation.

### 74.2 Project master and membership endpoints

The Rust project routes provide a real project API (unlike the inspected Next.js route tree):
- List filters by current company and either all projects or the user's project-scope ID set.
- Detail resolves `company_id + project_id` and applies project scope; foreign/out-of-scope projects are returned as NotFound.
- Create requires company-wide project scope and validates manager/cost-center references in the same company.
- Update scopes and locks the project, validates manager/cost-center references, uses optimistic versioning and records before/after audit data.
- Project-member list and add/remove first resolve the project under actor scope; member user is resolved in the same company and membership changes are audited.
- Cost-center catalogue/create/update endpoints intentionally require company-wide project scope; parent/child cost centers are validated in-company.

This is the desired baseline for tenant/project authorization. Still verify role policy for who may grant project membership and which member roles can be assigned; project visibility alone should not imply membership-administration authority.

### 74.3 Rust route-family findings and intended company-wide policy

Source inspection across the Rust route modules found consistent current-company predicates and explicit project checks in the main operational flows:

- **Expenses:** create validates project/cost-center dimensions; list filters by company and actor project-scope set; detail/reverse resolve company + ID and then require project dimensions.
- **Contractors/contracts/advances/claims:** contractor master/catalogue and compliance routes intentionally require company-wide project scope; contract creation validates project-in-company and contractor-in-company; contract list applies project scope; advance and claim creation validate project/cost-center and contract/project consistency; detail and lifecycle actions recheck project dimensions.
- **Inventory:** item/warehouse/stock helpers are company-keyed; warehouse and stock operations validate project dimensions and company-owned references.
- **Assets:** fixed-asset/category/depreciation routes currently require company-wide project scope and query by company + ID; supplier reference on asset creation is checked in the same company.
- **Payroll/HR:** employee master, employee advances/loans, attendance and payroll runs currently require company-wide project scope; employee/wallet/loan references are resolved by company ID. This is stricter than the legacy Next.js route but means project-scoped users cannot perform these HR workflows. Confirm this is intentional before introducing project-level HR roles.
- **Wallets/payments/reports:** wallet, payment and financial statement/reconciliation routes intentionally require company-wide project scope; wallet/payment/target references are resolved within current company.
- **Procurement:** supplier, PO, receipt and supplier invoice operations intentionally require company-wide project scope; parent records, PO lines and suppliers are loaded with company predicates and posting/reversal checks.

These company-wide requirements are not automatically defects. They are explicit access-policy decisions. Phase A must record them as intended restrictions or approve a change to project-scoped operations; never loosen them implicitly while porting the UI.

### 74.4 Remaining Rust verification questions

The source cross-check is not a substitute for exhaustive route and SQL verification. The remaining Rust checks are:
1. Review every handler and every SQL statement in all 17 route modules for unqualified ID lookups and joins that omit company_id.
2. Verify all child rows are constrained by both company_id and parent ID, not only by globally unique UUID.
3. Verify project-scoped access on every query that supports projectId, including counts, reports, exports and pagination.
4. Verify no projectless record is accidentally visible to a project-scoped actor; `require_optional_project_scope` should deny unassigned rows unless explicit policy says otherwise.
5. Verify permission separation for project membership, contractor master, HR/payroll, wallets, procurement and reports.
6. Inspect migrations for composite tenant-safe FKs and uniqueness constraints; application-level company predicates are necessary but not a replacement for relational constraints.
7. Execute API integration and adversarial cross-company/project tests against disposable PostgreSQL after test URL isolation is fixed.

### 74.5 A5 consolidation status

A5 now has:
- broad static review of the 203 legacy Next.js API route handlers, with targeted source analysis of the major authorization-sensitive families;
- source-grounded findings in sections 55–69;
- target authorization contract in section 70;
- checkpoint matrix in section 71;
- remaining grant/document/fuel/supply and approvals/settings findings in sections 72–73;
- initial Rust API contrast and project-scope baseline in this section.

A5 is still **not closed**. The final review must reconcile the remaining 17 Rust route modules and their SQL, verify schema constraints, classify company-wide vs project-scoped policy, and run the complete isolated authorization regression matrix. No implementation code, schema or test files were changed/run.


## 75. Rust SQL and migration tenant-integrity spot audit — A5 (source-verified)

### 75.1 Application-level company predicates are present, but composite tenant FKs are sparse

The initial schema migrations generally give tenant-owned tables a `company_id` and single-column foreign keys to parent IDs. However, the inspected DDL commonly uses patterns such as:

- `contractor.contractor_id REFERENCES contractors.contractor(id)` alongside a separate `company_id REFERENCES core.company(id)`;
- `contract.project_id REFERENCES projects.project(id)` and `contractor_id REFERENCES contractors.contractor(id)` independently of the contract's company_id;
- `payroll.employee_advance.employee_id REFERENCES payroll.employee(id)` and `wallet_id REFERENCES wallets.wallet(id)` independently of company_id;
- `inventory.stock_move.item_id REFERENCES inventory.item(id)` and `warehouse_id REFERENCES inventory.warehouse(id)` independently of company_id;
- procurement PO/GRN/invoice lines referencing parent documents, items, warehouses, suppliers and accounts through independent ID FKs;
- fixed assets referencing categories, suppliers and accounting records through independent ID FKs;
- project membership linking project_id and user_id through independent FKs, without a database-enforced same-company relationship.

The route handlers often validate these relationships with company predicates before writes, which is valuable. But PostgreSQL does not independently guarantee that a child row's company_id matches the company of each referenced parent. A future service, importer, bulk operation or maintenance script could create cross-company relationships while satisfying all current single-column FKs.

### 75.2 Composite FK hardening candidates

For each tenant-owned parent, add a unique key on `(company_id, id)` (or a suitable alternate composite key), then use composite child FKs:
- `(company_id, contractor_id) -> contractors.contractor(company_id, id)`;
- `(company_id, project_id) -> projects.project(company_id, id)`;
- `(company_id, cost_center_id) -> projects.cost_center(company_id, id)`;
- `(company_id, employee_id) -> payroll.employee(company_id, id)`;
- `(company_id, wallet_id) -> wallets.wallet(company_id, id)`;
- `(company_id, item_id) -> inventory.item(company_id, id)`;
- `(company_id, warehouse_id) -> inventory.warehouse(company_id, id)`;
- equivalent pairs for suppliers, contracts, purchase orders, receipts, invoices, asset categories, fixed assets, accounts, journal entries and other tenant-owned references.

For child tables without their own company_id (e.g. payroll lines, project members, PO lines, claim lines), either add company_id with a backfill/constraint plan or use composite parent references that guarantee the referenced parent itself belongs to the intended tenant and validate the other linked parent via a composite FK. Do not add constraints blindly: inventory existing cross-company references first and provide a deterministic remediation/reconciliation report.

### 75.3 Rust query scan: positive controls and candidates

A static scan of all 17 Rust route modules found that the primary record fetch helpers and route queries generally include `company_id` predicates. The obvious unqualified ID-only matches were inspected:
- Company profile and settings use the authenticated `user.company_id` as the ID or company predicate; these are not arbitrary caller-controlled IDs.
- Payroll line update first locks the payroll run by `company_id + run_id`, then selects a line by `line_id + run_id`; the parent-child binding is present. The line's employee join relies on its stored FK and should be hardened by a same-company relational constraint.
- Payroll allocation/payment updates sometimes update child rows by their globally unique IDs after loading them through company/run/parent-constrained queries in the same transaction. Keep the locked parent relationship and consider adding company_id predicates or composite FKs to the final UPDATE as defense in depth.
- Wallet reversal loads the wallet by `company_id + wallet_id` and then selects its transaction by `transaction_id + wallet_id`; parent-child binding is present.
- Claim advance recovery/reversal updates include project/company predicates in the critical state changes; child rows still rely on FK relationships for claim/advance ownership.

This scan is static and pattern-based, not a proof that every SQL statement is safe. Dynamic SQL, joins, helper queries and query builders still need complete review and database tests.

### 75.4 Required schema-integrity tests

1. Attempt to insert a contract whose contractor or project belongs to another company; database must reject.
2. Attempt project membership linking Company A project to Company B user; database must reject.
3. Attempt employee advance/loan or payroll payment using another company's employee or wallet; database must reject.
4. Attempt stock movement using another company's item or warehouse; database must reject.
5. Attempt procurement line/receipt/invoice mixing supplier, PO, item or warehouse across companies; database must reject.
6. Attempt fixed asset linking another company's category, supplier or account; database must reject.
7. Verify migration preflight identifies existing violations before adding composite constraints.
8. Verify delete/update behavior preserves posted financial history and does not cascade-delete accounting evidence.

**A5 status:** the Rust route review found strong application-level company/project checks in core handlers, but the migration spot audit identified a broader defense-in-depth gap: separate company and parent FKs do not enforce same-company relationships. The eventual ERP schema should address this with composite tenant-safe keys and migration preflight. A5 remains open pending exhaustive SQL/schema verification and tests.


## 76. Database-test connection isolation — exact helper verification (A2)

The audit's two identified unsafe database-test helpers were re-fetched from the active audit branch and their current implementations confirmed.

### 76.1 Accounting integration helper

File: `backend/crates/accounting/tests/integration.rs`

The module documentation explicitly describes this resolution order:
1. `YL_TEST_DATABASE_URL`;
2. process `DATABASE_URL`;
3. `DATABASE_URL` parsed from `backend/.env`.

The `database_url()` helper iterates over `["YL_TEST_DATABASE_URL", "DATABASE_URL"]`, then falls back to reading `backend/.env`. Its missing-configuration panic and skip messages also refer to either URL. This is unsafe for test isolation: a developer or CI runner with a runtime `DATABASE_URL` can cause a DB-backed test to connect to a non-test database when the explicit test URL is absent.

### 76.2 Project-scoped claim-recovery helper

File: `backend/crates/api/src/routes/claims.rs`

The `project_scoped_advance_recovery_tests::database_url()` helper first reads `YL_TEST_DATABASE_URL`, then falls back to process `DATABASE_URL`. The adjacent `concurrent_advance_recovery_tests::database_url()` helper accepts only `YL_TEST_DATABASE_URL`, providing an existing in-repository example of the required fail-closed selection rule.

### 76.3 Required remediation contract

Apply one shared test-only connection policy consistently to every DB-backed test helper:

- Read only `YL_TEST_DATABASE_URL`; do not read `DATABASE_URL`, `backend/.env`, or runtime configuration from tests.
- If the explicit test URL is absent/blank, print a clear `SKIP` and return when `YL_TEST_DATABASE_REQUIRED` is not enabled.
- If `YL_TEST_DATABASE_REQUIRED=1`, fail immediately when `YL_TEST_DATABASE_URL` is absent/blank.
- If the explicit URL is present but unreachable, fail the test; do not silently skip a broken configured test database.
- Keep runtime application configuration and the migration binary on their normal `DATABASE_URL` contract. This is a test-helper-only change, not a runtime environment rename.
- Ensure test fixtures use unique, isolated records and clean up only records created by that test; never truncate shared tables or target a runtime database.

### 76.4 Required regression checks

1. With only `DATABASE_URL` set, the test helper must skip (or fail under required mode) and must not attempt a connection.
2. With neither variable set and required mode off, the helper must skip.
3. With neither variable set and `YL_TEST_DATABASE_REQUIRED=1`, it must fail with an explicit missing-test-URL message.
4. With a valid disposable `YL_TEST_DATABASE_URL`, the test must connect and execute.
5. With an invalid/unreachable explicit test URL, the test must fail rather than skip.
6. A source scan of all Rust test modules must show no test-only `DATABASE_URL` fallback and no test-time read of `backend/.env`.

**A2 status:** the two known unsafe helpers are confirmed in current branch source. The adjacent concurrency helper demonstrates the correct explicit-variable-only pattern. Remediation has not yet been applied and no DB tests have been executed. A2 remains open until all helpers are scanned, changed, and the required positive/negative isolation checks pass against a disposable PostgreSQL instance.


## 77. API integration-test URL scan — ten-file cross-check (A2)

A targeted scan was performed against all ten API integration-test files already inventoried in this audit. Each was fetched from the active audit branch and checked for database URL selection and connection calls.

| API integration test | Observed test database selection | Finding |
|---|---|---|
| `ai_chat.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `claim_retention_integrity.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `company_settings.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `company_settings_http.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `legacy_identity_mapping.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `project_scope.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `session_expiry.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `user_lifecycle.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `user_permissions.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |
| `user_provisioning.rs` | `YL_TEST_DATABASE_URL` only | No runtime URL fallback observed |

This is a bounded source scan of the ten API integration-test files, not an exhaustive scan of every Rust unit test, binary, example, script or CI workflow. It does not close A2. The two unsafe helpers confirmed in section 76 remain the immediate remediation targets:
- accounting crate integration tests: runtime `DATABASE_URL` and `backend/.env` fallback;
- claims route unit-test module `project_scoped_advance_recovery_tests`: runtime `DATABASE_URL` fallback.

The API test files' use of `YL_TEST_DATABASE_URL` is a positive control only. Their missing-URL behavior and the CI workflow's explicit required-mode configuration still need to be checked uniformly. No tests were run during this scan.


## 78. Rust route-to-test coverage matrix and A2 source-scan closure (Phase A)

### 78.1 Test database isolation remediation

The following changes have been applied on this audit branch:

| File | Change |
|---|---|
| `backend/crates/accounting/tests/integration.rs` | Removed process `DATABASE_URL` and `backend/.env` fallback. The helper now reads only `YL_TEST_DATABASE_URL`; missing URL skips locally or panics in required mode. A configured but unreachable URL now fails regardless of required mode. Documentation now explicitly prohibits using a shared/runtime database. |
| `backend/crates/api/src/routes/claims.rs` | The project-scoped advance-recovery test helper now reads only `YL_TEST_DATABASE_URL`; missing URL skips locally or fails when required mode is `1`/ `true`. A configured but unreachable URL already fails. |
| `backend/crates/api/src/routes/payroll.rs` | Added one test-only pool helper with the same explicit test-URL policy and replaced seven direct `expect(YL_TEST_DATABASE_URL)` setup blocks. Those seven DB-backed tests now skip locally when the test URL is absent and fail when required mode is enabled; a configured but unreachable URL fails. |
| `.github/workflows/rust-validation.yml` | Added the `phase2a/**` push branch filter so this active branch actually runs the Rust validation workflow. The workflow creates a dedicated `yakledger_test` PostgreSQL database, applies migrations using runtime `DATABASE_URL`, and runs tests with `YL_TEST_DATABASE_URL` plus `YL_TEST_DATABASE_REQUIRED=1`. |

### 78.2 Complete Rust source inventory scan

The repository Git tree for the active branch was enumerated and all 61 Rust source files were fetched and scanned for `DATABASE_URL`, `YL_TEST_DATABASE_URL`, dotenv and backend `.env` references.

Findings after remediation:
- No test helper in the scanned Rust sources reads runtime `DATABASE_URL` as a fallback.
- No test helper reads `backend/.env`.
- The only remaining runtime `DATABASE_URL` reads in Rust are expected runtime paths: application configuration, the SQLx migration binary, and the explicitly gated E2E seed binary.
- The ten API integration-test files continue to use only `YL_TEST_DATABASE_URL`.
- Payroll now has seven DB-backed unit tests using the shared test-only helper.
- Accounting and claims route test helpers now use explicit test-only URL selection.

This is a source-level inventory scan, not a substitute for executing the tests. The E2E seed binary is not a test-helper fallback: it requires the explicit `YL_E2E_SEED=1` guard and rejects database names other than `yakledger_e2e`.

### 78.3 Test behavior contract

The resulting intended behavior is:

| Environment | Expected behavior |
|---|---|
| No `YL_TEST_DATABASE_URL`, required mode unset/false | DB-backed tests skip with a clear notice |
| No `YL_TEST_DATABASE_URL`, `YL_TEST_DATABASE_REQUIRED=1` or `true` | DB-backed tests fail immediately |
| Valid disposable `YL_TEST_DATABASE_URL` | DB-backed tests connect and execute |
| Configured but unreachable `YL_TEST_DATABASE_URL` | DB-backed tests fail; they do not silently skip |
| Only runtime `DATABASE_URL` is set | Test helpers ignore it and skip/fail according to required mode |

### 78.4 Rust route-to-test coverage matrix

This matrix distinguishes direct API-handler/route coverage from lower-level accounting tests and read-only project-scope checks. A test that exercises a domain function is not counted as proof that the corresponding HTTP route, authentication middleware, serialization or response contract works.

| Route family | Existing evidence | Coverage classification | Remaining gap |
|---|---|---|---|
| Authentication, sessions and user administration | `session_expiry.rs`, `user_lifecycle.rs`, `user_permissions.rs`, `user_provisioning.rs`, `legacy_identity_mapping.rs` | DB-backed identity, session, permission and lifecycle tests; direct service/handler-level tests | Full HTTP cookie/login/refresh/logout and cross-company negative matrix |
| Company profile/settings | `company_settings.rs`, `company_settings_http.rs` | Direct handler tests and HTTP cookie/permission/tenant tests | Broader settings-domain regression and RTL/UI acceptance |
| AI assistant | `ai_chat.rs` | DB-backed permission, company/user scoping and data-tool tests | Full HTTP route/provider error, conversation lifecycle and adversarial prompt/data-access acceptance |
| Projects, memberships, cost centers and budgets | `project_scope.rs` | Broad direct-handler DB tests: CRUD, membership, company/project scope, budget lifecycle, versioning, immutability and budget controls | Full HTTP middleware/serialization and broader concurrency/tenant matrix |
| Accounts, fiscal years and periods | `accounting/tests/integration.rs` | Accounting-domain chart/period/posting tests | API endpoint-level permissions, pagination, validation and close/reopen HTTP tests |
| Journals | `project_scope.rs`, accounting integration tests | Project-scope list/detail plus lower-level posting/reversal | Journal create/reverse API permission and HTTP lifecycle matrix |
| Expenses | `project_scope.rs`, accounting integration tests | Direct-handler create/list/detail/reverse and budget-control scenarios; lower-level posting | Full HTTP error/idempotency and concurrency acceptance |
| Contractors and contracts | `project_scope.rs` | Project-scoped list/detail and cross-project denial | Create/update/compliance/advance HTTP lifecycle and tenant-safe relationship matrix |
| Claims and retention | `project_scope.rs`, `claim_retention_integrity.rs`, claims unit tests | Claim list/detail/transitions, project scope, retention idempotency/reversal metadata, advance recovery scope | Full claim HTTP workflow, duties separation, posting/reversal and supply-deduction reconciliation |
| Payroll and attendance | `project_scope.rs`, payroll unit tests in `routes/payroll.rs` | Employee list scope plus DB-backed payroll accrual, FIFO recovery, concurrency, reversals, schema/policy invariants | HTTP-level attendance approval/rejection, employee/advance/loan/run/payment lifecycle and cross-project authorization |
| Assets | `project_scope.rs` | Asset list project-scope and cross-company visibility checks | Create/update/dispose/depreciation, assignment and asset-log lifecycle |
| Inventory | `project_scope.rs` | Item/warehouse list scope and cross-project/company visibility checks | Receipt/issue/transfer/adjustment/reversal, negative-stock and inventory-to-GL reconciliation |
| Procurement and suppliers | `project_scope.rs` | Supplier catalogue visibility/scope | Supplier CRUD, PO approval, goods receipt, invoice posting/payment/reversal and GR/IR reconciliation |
| Payments | `project_scope.rs` | Payment list scope and cross-company/project visibility checks | Payment create/allocation/reverse lifecycle and subledger/GL reconciliation |
| Wallets | Accounting and payroll domain tests provide adjacent financial evidence; no dedicated wallet API integration file was found in the enumerated API test suite | Partial/domain-adjacent only | Wallet create/fund/transfer/adjust/reimburse/transaction reversal, authorization and concurrency |
| Reports | Accounting integration tests exercise trial balance, statements, ledger, dashboard and reconciliation; project budget variance is exercised in `project_scope.rs` | Domain report coverage plus one project report family | API report route filters, company/project scope, export and enrichment leakage matrix |
| Health/readiness | Workflow smoke script calls health endpoints | Operational smoke only | Dedicated live/ready/health API tests and dependency-failure semantics |

### 78.5 A2 verification status

The unsafe fallbacks have been removed, all 61 Rust files were scanned, the Rust CI workflow now triggers for `phase2a/**`, and CI was observed starting on commit `888d6c940d7ecd0363eea345bcc5cd246aa36391`. At the time of this audit update, workspace metadata validation, `cargo check --workspace --locked`, native PostgreSQL installation and disposable database creation had completed successfully; SQLx migration application was still running.

**A2 is implementation-complete but not yet verification-closed.** Do not mark it complete until the same CI run reports successful migration application, `cargo test --workspace --locked` with required test URL mode, and the backup/restore drill. Any failure must be investigated and fixed before A8 approval.


## 79. CI compile feedback and remediation retry (A2)

The first phase2a Rust validation run (`48623399697`, commit `888d6c940d7ecd0363eea345bcc5cd246aa36391`) completed workspace metadata validation, `cargo check --workspace --locked`, native PostgreSQL installation, disposable database creation and SQLx migrations. It then failed while compiling tests because one payroll route test still used the removed local variable `url` when constructing its `Config`.

The failure was isolated to `backend/crates/api/src/routes/payroll.rs` in the employee-loan route fixture. The correction now reads `YL_TEST_DATABASE_URL` explicitly for that test's `Config.database_url`, after the test-only pool helper has already required/validated the same setting. Four now-unused local `sqlx::PgPool` imports were also removed.

A second Rust validation run (`48624200306`, commit `fca10afeb17f8b2c466ab8502995a5af8774f713`) has:
- passed workspace metadata validation;
- passed `cargo check --workspace --locked`;
- installed native PostgreSQL;
- created the disposable `yakledger_test` database;
- applied SQLx migrations successfully;
- progressed to `cargo test --workspace --locked`.

At the time this section was written, the full workspace test step was still running. The backup/restore drill had not yet started. Therefore A2 remains implementation-complete but verification-open until this second run finishes successfully. If it fails, inspect the job log, fix the actual failure and rerun before closure.


## 80. A2 verification closure (Phase A)

The second phase2a Rust validation run is now complete:

- Workflow run: [48624200306](https://github.com/alpamish/yakledger/actions/runs/48624200306)
- Commit: `fca10afeb17f8b2c466ab8502995a5af8774f713`
- Overall conclusion: **success**
- Workspace metadata validation: passed.
- `cargo check --workspace --locked`: passed.
- Native PostgreSQL installation and isolated `yakledger_test` creation: passed.
- Backend SQLx migrations: passed.
- `cargo test --workspace --locked`: passed.
- PostgreSQL backup and restore drill: passed.

The workflow's `Test workspace` and `PostgreSQL backup and restore drill` steps both completed successfully. This supplies the missing execution evidence for the source-level test URL isolation remediation documented above.

**A2 status: CLOSED.** The test-helper source scan, required-mode CI execution against the disposable database, and backup/restore verification are complete. The earlier sections 78–79 record the sequence and first failed compile attempt; this section supersedes their interim status.

### Phase A checkpoint after A2

- A1: complete.
- A2: complete and verification-closed.
- A3: source review substantially completed; remaining endpoint/service/DTO lifecycle and test-parity gaps must be resolved or explicitly recorded before closure.
- A4–A7: remain open.
- A8: not approved. Phase B must not begin until A3–A7 exit criteria and final architecture review are complete.

No application schema or runtime database configuration was changed as part of closing A2. PR #1 remains open, draft and unmerged.


## 81. A3 nested workflow and bulk-operation verification — additional findings

A focused re-read of the live Next.js handlers and their service implementations confirms several important legacy behavior and migration constraints. These findings supplement the route-family inventory; they do not imply that the legacy paths are safe to carry forward unchanged.

### 81.1 Claim supply-settlement attachment and detachment

The route `POST/DELETE /api/contractor-claims/[id]/supply-settlements` first resolves the path claim through the contractor access scope. POST then calls `applySettlementToClaim(settlementId, claimId, userId)`; the service checks that the settlement is PENDING, the claim is DRAFT, and the contractor IDs match. It creates a claim deduction, marks the settlement APPLIED, updates the supply settlement status and recomputes claim totals in one transaction.

The DELETE handler is materially different: after checking that the path claim is visible, it calls `removeSettlementFromClaim(settlementId, userId)` without passing the path claim ID. The service looks up the settlement's own `claimId`, checks only that its attached claim is DRAFT, deletes the deduction and detaches the settlement. Therefore the claim in the URL is not bound to the settlement being detached. A caller with settlement permission and visibility of any claim could potentially use a different visible claim ID in the URL while detaching a settlement attached to another draft claim. This is a confirmed object-binding/authorization defect in the legacy endpoint contract.

**Target requirement:** bind DELETE to both `claimId` and `settlementId`; inside one transaction require `settlement.claimId = claimId`, enforce company/project/record-manage scope for both records, verify matching contractor and DRAFT state, then remove only that exact deduction. Add cross-claim, cross-contractor, cross-company and already-posted-claim negative tests. POST needs equivalent tenant/project checks on the settlement source, not only contractor-ID equality.

### 81.2 Bulk timesheet creation

`POST /api/timesheets/bulk` checks the broad `timesheets:create` permission and validates the request shape, but its prefetches use unscoped IDs:
- Machinery rows are loaded by machinery ID only.
- Active contracts are loaded by contractor ID and ACTIVE status only.
- Each submitted contractor, machine, machinery rate and explicit contract is not resolved as one authenticated company/project relationship tuple before insert.
- The transaction creates rows from those prefetched values and writes one aggregate audit event after the transaction.

The service does resolve rates and auto-discovers an active contract by contractor/date, and the transaction keeps the individual row inserts atomic. Those are useful legacy behaviors to preserve. However, the discovery rule is ambiguous when multiple active contracts overlap; the current code silently selects the latest start date. It does not require uniqueness or reject ambiguous contract matches.

**Target requirement:** prevalidate all referenced contractors, machines, rates and contracts against one company/project scope; verify each machine/contract relationship and work date; reject ambiguous active contracts unless an explicit selection policy is approved; retain all-or-nothing bulk semantics; add per-row idempotency/replay protection and tests for cross-tenant IDs, mismatched contractor-machine-contract combinations, duplicate rows and overlapping contracts.

### 81.3 Bulk fuel usage creation

`POST /api/fuel-usage/bulk` validates a source container ID, contractor/machinery IDs, fuel type and positive quantities. It creates fuel ISSUE transactions and usage records in one database transaction, checks container fuel type and available stock for each row, snapshots average purchase cost, and writes one audit record for the bulk operation.

The current handler does not first resolve the container, contractor and machinery through the authenticated user's company/project scope, nor validate that the machinery is assigned to the specified contractor. Its average-price aggregation filters by transaction type, container and fuel type, but has no explicit company/project predicate. There is no per-row idempotency key in the bulk request contract. The one aggregate audit row also makes it harder to identify an individual row in later investigation.

**Target requirement:** validate source container, fuel type, contractor, machine, assignment, project and ownership together before mutation; scope average-cost inputs; enforce stock checks under appropriate row locks; define replay behavior for each row; retain atomic bulk behavior; and preserve a per-row audit/reference trail.

### 81.4 Machinery supply service boundary

The action route for machinery-supply reverse/install selects distinct permissions (`machinerySupplies:approve` for reversal and `machinerySupplies:create` for installation), and validates the action payload. The underlying `reverseMachinerySupply` and `recordInstallation` service APIs accept a record ID and user ID but no authenticated company/project scope. The service resolves supply, machinery, stock transaction, settlement and claim by IDs. It does preserve valuable business rules: only active supplies can be reversed/installed; a supply can have one installation record; reversing an applied supply is blocked when its claim has progressed beyond DRAFT; and stock reversal plus supply reversal bookkeeping is orchestrated.

**Target requirement:** pass an explicit actor/access context into service methods, scope the parent supply and every related stock/machinery/settlement/claim row, and preserve the existing state-transition and stock-restoration invariants. The same scoped service contract must be used by list, detail, issue, install, reverse and settlement routes.

### 81.5 Upload ownership and storage

The contractor ID upload route checks `contractors:create` for temporary uploads and `contractors:edit` when a `contractorId` is supplied. It does not resolve that contractor through the caller's record/company/project scope before writing. The supplied contractor ID is also interpolated into a filesystem path under `public/uploads/contractors`; target code must not treat a client-provided identifier as a trusted path segment. Filenames use millisecond timestamps, which are not a robust uniqueness primitive under concurrent uploads.

The asset upload route checks `assets:create` but accepts no parent asset ID and writes into a shared public assets directory. The shared upload helper trusts declared MIME types for file-kind decisions, uses the original filename extension for some allowed types, and does not persist a scoped attachment record in the route shown.

**Target requirement:** resolve and authorize the parent record before upload; generate opaque server-side storage keys; enforce canonical path containment; inspect actual file signatures/content; use collision-resistant names; store metadata and parent linkage transactionally; enforce scoped download access rather than assuming public URL possession is authorization; and add cross-company upload/download tests.

### 81.6 A3 disposition

This focused verification adds concrete method-level evidence for claim settlement, bulk timesheet, bulk fuel, machinery supply actions and upload routes. It confirms that legacy workflows contain business rules worth preserving, but also confirms that endpoint presence and broad permission checks are not sufficient evidence of tenant-safe behavior.

**A3 remains open.** Remaining work is to complete the method-to-DTO/service/test crosswalk for the remaining route families and record each legacy behavior as (a) preserve, (b) replace, (c) intentionally defer, or (d) unsafe/unsupported. A3 must not be closed by simply counting route files. Findings requiring tenant/project/record authorization remain cross-referenced to A5; posting and reconciliation implications remain cross-referenced to A6.


## 82. A3 financial lifecycle, machinery assignment and asset-log crosswalk

A second focused pass reviewed contractor advance/payment lifecycle services, machinery assignment history and asset-log routes. These are material legacy workflows that must be modeled deliberately in the target rather than copied as isolated CRUD endpoints.

### 82.1 Contractor advances

Legacy behavior:
- Disbursement creates a cash-out Expense, optionally deducts a company wallet, creates a ContractorAdvance, and writes a negative `ADVANCE_DISBURSED` contractor-ledger entry in one transaction.
- Claim posting recovers advances FIFO, applying the configured recovery percentage and recording `ADVANCE_RECOVERY` entries.
- Write-off calculates the unrecovered remainder, marks the advance WRITTEN_OFF, and writes a positive `WRITE_OFF` ledger entry to close the advance balance.
- Advance detail is scoped through its contractor. The PUT route currently checks `contractors:advances:create` for editing recovery terms/notes rather than a distinct edit permission.
- The write-off route performs a scoped precheck, but `writeOffAdvance` itself accepts only advance ID/reason/user ID and loads the advance by ID. The service has no actor/company/project scope.

**Disposition:** preserve the expense/wallet/advance/ledger atomicity, FIFO recovery, recovery percentage and non-destructive write-off entry. Replace the permission mismatch with a dedicated edit action and pass authorization context into the write-off service. Test company/project crossing, concurrency with claim posting, repeated write-off, partial recovery, wallet failure rollback and exact ledger/subledger balance.

### 82.2 Contractor payments and allocations

Legacy behavior:
- Payment creation is documented in the service as one transaction coupling cash-out Expense, optional wallet deduction, ContractorPayment, contractor-ledger PAYMENT entry and audit log. An idempotency key returns the original payment on retry.
- Payment compliance authorization is checked before money rows are written.
- Allocation is limited to COMPLETED payments, allows partial distribution, checks total unallocated payment and each claim's outstanding balance, requires claim contractor to match payment contractor, and only permits POSTED/PARTIALLY_PAID claims.
- Removing an allocation requires the allocation to belong to the path payment and the payment to remain COMPLETED; it restores the claim's paid amount/status.
- Reversal is compensating, not destructive: allocations are unwound, wallet deduction is credited back, PAYMENT_REVERSAL ledger entry is written, and payment becomes REVERSED.

Gaps:
- Payment route prechecks scope the payment through its contractor, but service functions accept payment/claim IDs and user ID without tenant/project/record authorization context.
- Allocation service checks contractor equality but does not independently enforce company/project relationship scope or verify claim/payment contract compatibility.
- Allocation aggregation and claim balance updates need concurrency-safe row locking/conditional updates; current read-then-write calculations can race under concurrent allocation requests.
- Reverse service resolves payment and claims by ID and relies on caller precheck rather than service-level scope. The route's precheck alone is not a safe boundary for future internal callers.

**Disposition:** preserve payment idempotency, compliance gate, wallet/expense/ledger atomicity, partial allocations, outstanding checks and compensating reversal. Replace ID-only service contracts with scoped actor context and transactional locking/optimistic versioning. Define whether a payment tied to one contract can allocate to claims on another contract for the same contractor; do not assume contractor equality alone is sufficient. Add replay, concurrent over-allocation, cross-company/project, contract mismatch, reversal and wallet rollback tests.

### 82.3 Machinery assignment history

Legacy behavior:
- `MachineryAssignment` is the temporal history; `Machinery.assignedContractorId` is a denormalized current/last-known pointer maintained with assignment changes.
- Transfer closes superseded/open assignments, may backfill an initial assignment for older machines, creates a new assignment and updates the pointer transactionally.
- Ending/updating assignment recomputes the pointer from active/latest history.
- Route validates the machine through machinery access scope and validates contract belongs to selected contractor.

Gaps:
- Target contractor and contract are fetched by ID without explicit company/project scope before transfer.
- Assignment service functions (`listAssignments`, `updateAssignment`, `endAssignment`, pointer recomputation) accept IDs without actor/access context. Some route handlers perform a scoped machine precheck, but service methods remain callable without that boundary.
- Assignment records use free-text `projectName` in addition to optional contract ID; this is not a reliable relational project scope.
- Transfer route uses `machinery:create` for assignment mutation; permission semantics should be reviewed against a dedicated assignment action.

**Disposition:** preserve full temporal history, backfill, active/latest pointer derivation and transactional transfer. Replace free-text project linkage with a relational project reference in the target. Validate machinery, contractor, contract and project as one same-company tuple, and scope all service methods. Test overlapping/backdated assignments, transfer boundary dates, cross-company contractor/contract IDs, concurrent transfers and pointer/history consistency.

### 82.4 Asset logs and approvals

Legacy behavior:
- Asset logs capture odometer and engine-hour readings, derive distance/usage when explicit totals are absent, record fuel consumption and operating context, and have approval state.
- List/detail routes use asset-log scopes. Update and delete first locate the log through access scope.
- Approval/rejection is performed through PATCH but uses the ordinary `assets:edit` permission rather than a dedicated approval permission.

Gaps:
- Create accepts `assetId` and optional `operatorId` and writes directly without first resolving the asset/operator through caller company/project scope.
- Update permits changing `operatorId` without scoped relationship validation.
- `project` is free text, not a relational project FK.
- Derived distance and engine-hours values can become negative when end readings precede start readings; schemas validate each reading as nonnegative but do not validate the relationship.
- Update/approval/delete perform mutation and audit logging as separate operations rather than one transaction; an audit failure can leave an unrecorded mutation.
- Approval/rejection is not separated from ordinary edit permission and status is mirrored across `status` and `approvalStatus`.

**Disposition:** preserve operational readings and derived metrics, but enforce end >= start, validate asset/operator/project relationships, use relational project scope, separate review authority from edit authority, define a single authoritative lifecycle state, and commit mutation plus audit atomically. Add cross-company asset/operator, project mismatch, negative delta, approval separation-of-duties and audit rollback tests.

### 82.5 A3 progress update

This pass adds service-level evidence for advance, payment, assignment and asset-log families. It reinforces a consistent target rule: route-level prechecks are useful defense in depth, but domain services must receive authenticated actor and scope context and enforce their own tenant/project/record constraints before financial or operational mutation.

**A3 remains open.** The remaining crosswalk still needs to cover fuel transaction edit/transfer/reversal lifecycle, machinery daily logs/downtime/rates, contractor compliance/documents/bank details, contractor reports and inventory/asset lifecycle routes, with matching test coverage and explicit disposition. A3 cannot close until these families and their cross-domain dependencies are reconciled.


## 83. A3 fuel, machinery operations and rate lifecycle crosswalk

### 83.1 Fuel transaction lifecycle

Legacy behavior:
- Fuel transaction types are PURCHASE, TRANSFER and ISSUE.
- Purchase can optionally create a linked expense through a dedicated purchase-expense service, with expense permission and payment details checked before mutation.
- ISSUE and TRANSFER check source stock before mutation; transfer requires distinct source/destination containers.
- A billable issue to a contractor and machinery snapshots a charge on the transaction and creates one pending `SupplySettlement` in the same transaction. A corresponding FuelUsage row is also created for contractor issues.
- Charge computation is centralized in `machinery-charge.service`; it chooses billing override, then total cost, then unit price × quantity, then total-cost fallback, and converts to minor units once.
- Editing a pending settlement updates its amount; applied/posted settlement changes are blocked. Deletion/voiding of a settlement is blocked when it is locked to a non-draft claim; a draft deduction can be retired before voiding.
- Transaction list/detail reads use fuel-transaction access scope.

Gaps:
- Create accepts container, destination, asset, contractor and machinery IDs but the reviewed route does not resolve all of them through one caller-scoped same-company/project relationship before creating.
- Transfer checks only that source and destination differ; same-company, same-fuel-type, active status, capacity and project compatibility need explicit validation.
- A billable settlement is materialized only when both contractorId and machineryId are present; contractor-only issues and machinery-only issues follow different/no settlement behavior. The target must explicitly model recipient and billing intent instead of relying on this implicit condition.
- PUT scopes the existing transaction, but updates to linked asset/container/destination/contractor/machinery IDs require complete post-update relationship validation. A source/destination inequality check alone is insufficient.
- Fuel stock validation and average-cost aggregation need transaction-safe locking and scoped source data; bulk issue replay protection is absent.
- FuelTransaction uses major-unit Float amounts while SupplySettlement stores minor units. The conversion boundary must remain explicit and reconciled.

**Disposition:** preserve purchase-to-expense coupling, stock non-negativity, transfer history, centralized charge calculation, one pending settlement per eligible billable issue, and claim-state locks. Replace implicit recipient rules with explicit company/contractor/machinery ownership and supply-treatment options. Add tenant/project validation, transfer invariants, stock concurrency/replay tests, charge rounding tests, and issue→claim→reversal reconciliation.

### 83.2 Machinery daily logs

Legacy behavior:
- Daily log captures opening/closing meter, normal/overtime/idle/breakdown hours, weather, delay reason, operator label and optional contract.
- The route first scopes the parent machinery and validates the request; service creates the log and list service supplies paginated history.
- Contract ID is checked for existence, but not shown as validated against the machine's contractor/company/project context.
- The service APIs accept machinery/contract IDs and user ID but do not receive authenticated access scope.

**Disposition:** preserve operating-day log fields and pagination; replace free-text operator with a validated employee/operator reference where appropriate; require closing meter >= opening meter; validate contract belongs to the same tenant/project and is applicable to the machine on the log date; pass actor context into the service. Add date uniqueness/duplicate policy, meter rollback, cross-company contract and concurrency tests.

### 83.3 Machinery downtime

Legacy behavior:
- Downtime records have start/end, reason, chargeable flag, notes and logger.
- Routes scope the parent machine before listing or creating; service handles the actual operation.
- The reviewed schema accepts an optional end date but does not establish end >= start at the route boundary.
- Chargeable downtime is only a flag in this family; the financial rule, rate basis, liable party and approval/posting treatment are not demonstrated by this route/service contract.

**Disposition:** preserve downtime history and chargeable metadata, but defer monetary deductions until a separate approved downtime valuation/claim policy exists. Validate chronological ranges, overlaps and actor/project scope. Keep downtime entry separate from any automatic claim charge until the policy and evidence requirements are approved.

### 83.4 Machinery rates

Legacy behavior:
- Per-machine rate records support monthly, daily and hourly values, contract days per month, work hours per day and a default marker.
- Creating a default rate clears the prior default and inserts the new rate plus audit event in one transaction.
- Rate list uses rate scope; create scopes the parent machinery.
- The create route uses `machinery:edit`; a separate rate-management permission is not evident in the reviewed method.
- Rate defaults are used by timesheet work-hour calculations and rate resolution, so changing them can affect future valuation.

**Disposition:** preserve multi-basis rates and configurable day/hour assumptions. In the target, version rates with effective dates and prevent silent retroactive changes to already approved timesheets/claims. Define whether exactly one active default is required and enforce it transactionally. Use explicit rate-management permission and test effective-date selection, overlap, default switching and historical immutability.

### 83.5 A3 disposition and remaining scope

The fuel, daily-log, downtime and rate routes are now mapped to their service behavior and target disposition. These families reinforce the need for temporal contract/machinery relationships and for separating operational records from financial claims.

**A3 remains open.** Remaining legacy crosswalk includes machinery financial/report summaries, contractor compliance and bank/document lifecycle, contractor reports, inventory/warehouse/adjustment lifecycle, asset lifecycle and their DTO/frontend consumers. A3 closure still requires an explicit preserved/replaced/deferred/unsupported decision and test gap mapping for each family.


## 84. A3 contractor compliance, bank/document lifecycle and reports

### 84.1 Contractor compliance and payment gate

Legacy behavior:
- Contractor compliance aggregates document expiry, bank-account verification and payment authorizations into a payment eligibility view.
- Payment creation calls the compliance gate before creating any cash, wallet, expense or ledger rows.
- The compliance route first scopes the contractor, then calls a service using contractor ID only.

**Disposition:** preserve one authoritative payment-eligibility policy and run it inside the same transaction/consistency boundary as payment authorization. The service must receive tenant context or resolve the contractor with the caller's scope; its result must be reproducible from dated documents, verification events and authorization limits. Add tests for expired/expiring/missing documents, unverified accounts, authorization amount/date boundaries, revoked authorizations and race between compliance change and payment creation.

### 84.2 Contractor bank accounts

Legacy behavior:
- Bank accounts are children of contractors; the routes scope the parent contractor and ensure a bank-account child belongs to the path contractor before verification.
- Creating a default account clears the previous default inside a transaction.
- Verification/unverification is a separate `contractors:authorize` action, distinct from ordinary contractor editing.

Gaps:
- Bank account list/create parent lookup is scoped, but account mutations and audit writes are separate transactions in verification.
- Account number is returned in list/detail responses and included in verification audit details; target needs explicit masking and sensitive-data access policy.
- Default-account uniqueness should be enforced against concurrent writes, not only read/update logic.
- No evidence in the reviewed routes that payment execution requires the selected account to be verified for bank-transfer methods.

**Disposition:** preserve parent-child relationship, default selection and separate verification authority. Replace plain-text broad exposure with masked display and narrowly authorized reveal, store sensitive account values securely according to approved policy, enforce one default per contractor transactionally, and require verified account selection where bank transfer is used. Test cross-company access, default races, verify/unverify audit atomicity and payment method enforcement.

### 84.3 Contractor documents

Legacy behavior:
- Document types are enumerated; records carry title, number, issue/expiry dates, file URL and notes.
- Create validates expiry is not before issue date.
- Update/delete first scope the contractor and then verify the document belongs to that exact contractor.
- Editing expiry is treated as renewal and payment compliance is re-evaluated on subsequent payment.

Gaps:
- `fileUrl` can be supplied/changed as a string; route-level evidence does not establish that the uploaded file belongs to this contractor or is stored privately.
- Update/delete mutation and any audit trail are not shown as atomic.
- Compliance must handle missing/invalid dates, document replacement history and whether old versions remain auditable.

**Disposition:** preserve document type, issue/expiry and payment-gate semantics. Replace public/unverified URL references with attachment IDs linked to the parent contractor, immutable version history and authorized download. Record renewals/replacements as events; do not overwrite compliance evidence silently. Test cross-parent document IDs, invalid dates, expiry boundary and inaccessible attachment paths.

### 84.4 Contractor lifecycle

Legacy lifecycle route scopes the contractor and requires `contractors:suspend` before calling the lifecycle service. It supports suspend, blacklist and reactivate with reason validation in the service. The service accepts contractor ID/user ID without explicit actor scope.

**Disposition:** preserve lifecycle states, reasoned actions and audit history; define permitted transitions, restrictions on payments/claims/new contracts and who may reactivate. Pass scoped actor context into the service and make status plus audit atomic. Add transition matrix, cross-tenant, duplicate action and financial-lock tests.

### 84.5 Contractor reports and statements

Legacy statement route checks `reports:view`, scopes the contractor, then calls the report service by contractor ID. Retention report passes contractor access scope into the report service. Other report families include claims/payments, contract summary, deductions, advance recovery and payable aging.

**Disposition:** preserve chronological statement, opening/closing balance, retention held/released, aging and claim/payment totals as useful reporting concepts. Replace report-by-report implicit filters with a shared aggregate-read scope that constrains every joined claim, payment, contract, deduction, advance, retention release and ledger row to the same company/project. Keep summary counts, totals, drill-down and exports under identical scope. Reconcile report outputs to subledgers and GL; test cross-project enrichment, date-window boundaries, void/reversal handling and total/detail equality.

### 84.6 A3 disposition and remaining scope

The reviewed contractor compliance, bank, document, lifecycle and report routes now have target dispositions. Their core business purpose should be retained, while service-level scope, privacy, temporal evidence and report reconciliation need a stronger target design.

**A3 remains open.** Remaining substantial route families include inventory item/category/unit/warehouse/stock/adjustment/valuation, asset create/update/disposal/maintenance/logs, machinery financial reports and dashboard summaries, plus the frontend consumers and legacy tests. The next pass should close those domain crosswalks before final A3 reconciliation.


## 85. A3 inventory, stock posting and asset lifecycle crosswalk

### 85.1 Inventory master data

Reviewed item and warehouse routes provide:
- Item catalogue with code/name/part number/brand, category hierarchy, base unit, nature/use-area and active status.
- Warehouse catalogue with active/inactive filtering and creation.
- Category and unit CRUD routes are present in the route tree and require their own child/master-data validation.
- Item/warehouse list and create routes reviewed here use broad inventory permissions but do not visibly apply company/project access scope. The service APIs accept user ID but not a scoped actor context.

**Disposition:** preserve item identity, category hierarchy, units/precision, use-area and warehouse metadata. In the target, define company-wide vs project-controlled stock locations, and validate item/category/UOM/warehouse references within the same tenant. Master catalogue visibility must not imply permission to receive, issue, adjust or transfer stock.

### 85.2 Stock movement posting

Legacy single posting endpoint dispatches RECEIPT, ISSUE, RETURN, CONSUMPTION and TRANSFER to dedicated stock-transaction service methods with distinct permissions:
- `inventory:receive` for receipt/return;
- `inventory:issue` for issue/consumption;
- `inventory:transfer` for transfer.

The service layer already has valuable accounting/inventory invariants documented and partially reviewed earlier: atomic stock movement, moving-average cost, negative-stock prevention, source linkage, idempotency support and reversal records. These should be retained as domain rules rather than reimplemented independently in route handlers.

Gaps:
- The endpoint and GET ledger route shown do not pass an explicit company/project/warehouse access scope into the stock service/list query.
- Item and warehouse IDs must be validated as a same-company tuple, and project restrictions must apply to both source and destination.
- Posting permission and approval/workflow authority need to be distinct where adjustments or controlled issues require approval.
- The GET transaction list filters by IDs but does not visibly apply record/aggregate access scope.
- Idempotency must be required or generated consistently for externally retried posting requests; unique-key support alone is not proof every caller supplies a key.

**Disposition:** preserve the one posting engine and movement types, but make actor/company/project/warehouse scope mandatory service inputs. Add tenant-safe composite FKs, row locks, replay protection, negative-stock and concurrent transfer tests, plus reversal and GL reconciliation tests.

### 85.3 Stock adjustments

Legacy adjustment POST creates a DRAFT adjustment request; GET lists adjustment transactions and can filter to pending drafts. This establishes a request/approval distinction, but the reviewed GET handler uses an unscoped stock-transaction query and the service call accepts only payload and user ID.

**Disposition:** preserve draft request and separately authorized posting/approval. Add an explicit approval action with separation of duties, same-company/project warehouse scope, reason/evidence requirements, immutable posted adjustment and compensating reversal. Ensure pending queue, counts and approval actions use the same scope. Add tests for cross-warehouse, cross-company, unauthorized approval, duplicate/replay and adjustment valuation.

### 85.4 Inventory valuation

Legacy valuation route delegates to a service with warehouse/category/use-area/date filters and documents integer minor-unit output. The route itself does not pass authenticated actor/scope context.

**Disposition:** preserve cost-based valuation and minor-unit outputs. Replace implicit/global aggregation with a scoped inventory valuation service; reconcile on-hand quantity × moving-average cost to stock movement value and inventory GL control. Clarify whether recoverable contractor issues remain in stock valuation or move to a distinct receivable/clearing balance. Test filter consistency, historical cutoffs, reversals and reconciliation.

### 85.5 Asset lifecycle

Legacy asset catalogue supports asset categories, purchase/current value, quantity, serial/plate, employee assignment, status, fuel-container metadata, maintenance/log/fuel relationships and optional purchase-expense creation.
- Create couples asset creation, audit and optional purchase expense inside a transaction.
- Detail/list routes scope the asset, but update accepts `assignedToId` without scoped employee resolution.
- Update mutation and audit are separate operations.
- DELETE physically deletes an asset after a scoped lookup; it does not enforce a lifecycle/disposal policy or preserve a disposal event.
- Dashboard aggregates assets, maintenance and fuel using separate access scopes; the calculations are useful but require cross-domain company/project reconciliation.
- Asset upload helper writes to a shared public path rather than a parent-linked private attachment record.

**Disposition:** preserve asset register, purchase capitalization/expense policy, assignment, maintenance, logs and fuel linkage. Replace physical deletion with archive/dispose/sell/loss lifecycle events, preserving original cost, accumulated depreciation, proceeds, gain/loss and linked journals. Resolve assigned employee under the same company; enforce assignment history and audit atomicity. Treat fuel-container assets as a specialized stock-location/containment relationship, not a generic asset flag alone. Add lifecycle, depreciation, assignment, disposal, upload and report reconciliation tests.

### 85.6 A3 status

This pass documents the inventory master, stock posting, adjustment, valuation and asset lifecycle families. It confirms reusable stock-domain logic but also identifies that the legacy route layer is not a reliable multi-tenant authorization boundary by itself.

**A3 remains open.** Remaining work is to inspect category/unit/warehouse/item child routes, inventory reversals and detail actions, asset maintenance/depreciation/report endpoints, machinery financial summaries and the frontend consumers/tests. A3 must then reconcile all route families into a single preserved/replaced/deferred/unsupported matrix and identify which legacy features are intentionally not part of the initial simple product.


## 86. A3 inventory child routes, stock actions, asset maintenance and machinery reporting

### 86.1 Inventory master-data child routes

Reviewed:
- `src/app/api/inventory/items/route.ts` and `items/[id]/route.ts`;
- category, unit and warehouse list/create/update routes;
- `src/services/inventory.service.ts`.

Findings:
- Item/category/unit/warehouse GET handlers query global Prisma tables after checking only the broad `inventory:view` permission. The item detail route also uses `findUnique(id)`. The mutation services accept a user ID for audit but no tenant/project/warehouse actor scope.
- Category creation verifies that a parent exists; category update prevents self-parenting and walks the parent chain to prevent cycles. Those checks are existence/tree checks, not same-company or project-scope checks.
- Unit codes are immutable after creation. Warehouse type is immutable; warehouse `projectName` remains free text rather than a relational project reference.
- Item create verifies an active category and active unit. Item update verifies changed category/unit existence and intends to block base-unit changes after stock transactions exist. However, its transaction-count check catches every query error and converts it to zero, which can fail open and permit a base-unit change when the check itself fails.
- The API has no delete route for these master records; the service design deactivates referenced master data rather than hard-deleting it.

**Disposition:** preserve catalogue hierarchy, immutable codes, UOM precision, category defaults, item tracking/accounting treatment and deactivation semantics. In the target, scope master-data reads and writes by company policy; make project/warehouse ownership explicit; validate parent category, UOM, item and warehouse references as same-tenant relationships. Remove fail-open behavior from the base-UOM transaction guard: a failed check must fail closed.

### 86.2 Stock posting, read paths and idempotency

Reviewed:
- `src/services/stock-transaction.service.ts`;
- `inventory/transactions`, `inventory/stock`, `inventory/alerts` and `inventory/valuation` routes;
- inventory API client and billing tests.

Reusable behavior worth preserving:
- One append-oriented movement engine handles receipt, issue, return, consumption and transfer.
- Posted movement and balance update are performed in one database transaction.
- Outbound stock uses a conditional decrement to prevent negative quantity.
- Inbound costed movements update moving weighted-average cost in integer minor units.
- Transfers create linked outbound/inbound rows atomically.
- Reversal requires a reason, creates a compensating movement and uses a unique original/reversal link.
- Stock balance can be recomputed from the movement ledger.

Gaps and risks:
- The movement engine resolves item and warehouse by global ID only. It does not receive actor/company/project scope or validate the item, warehouse, machinery and project as one authorized relationship tuple.
- Transaction list, adjustment list, stock balances, stock card, balance recomputation, stock alerts and valuation are global reads/operations after broad permission checks. The stock service methods themselves accept IDs/filters and optional user ID, not a scoped actor.
- The normal receipt/issue/return/consumption idempotency key is optional. Replay detection is a preflight query outside the posting transaction; a concurrent same-key request can pass the preflight together, and the unique-key conflict is not normalized to the original result in those methods. Require a key for retryable posting and make concurrent replay deterministic.
- Transfer posting is atomic and has a concurrent-unique-key recovery path, but it still lacks same-company/project/source-destination relationship validation and destination capacity/type policy.
- Reversal does not copy the original `projectId`. In addition, reversing an inbound costed receipt creates an outbound reversal without carrying the original cost basis; outbound movements leave the moving average unchanged, so the remaining average cost can stay distorted after the receipt is reversed. Reversal must preserve dimensions and restore/recompute valuation correctly.
- Balance recomputation reads the ledger before opening its write transaction and then rewrites/deletes/creates balances without a posting lock or snapshot/version check. Concurrent posting can make the recomputed balance stale. Its API is available to anyone with `inventory:approve` and currently has no company/project scope.
- The stock card and ledger include REVERSED originals and their compensating rows, which is correct for physical history; retain that behavior in the target audit trail.

**Disposition:** preserve the append-only ledger, movement types, negative-stock guard, moving-average costing, transfer pair and compensating reversal concepts. Redesign all read/write services to require a scoped actor and authorized warehouse/project tuple. Require idempotency, serialize or version reconciliation against posting, and add concurrent replay/reconcile tests plus valuation tests for reversing receipts and issues.

### 86.3 Adjustments and approvals

- `POST /api/inventory/adjustments` creates a DRAFT adjustment under `inventory:adjust`; `GET` lists all adjustment rows (or pending drafts) without record/company/project scope.
- `POST /api/inventory/transactions/[id]/actions` gates both reversal and adjustment approval with `inventory:approve`, then passes only transaction ID and user ID to the service.
- Approval loads the draft by unscoped ID, verifies only type/status, applies a new posted movement, then deletes the original draft. The posted event is retained, but the original draft is not retained as an immutable workflow record with a direct decision link.
- The handler/service does not enforce separation of duties (requester versus approver), actor scope, warehouse scope or same-tenant item/warehouse references. Concurrent approval needs explicit serialization and tests.

**Disposition:** preserve request-versus-approval and immutable posted stock effects. Target should retain the draft and approval decision as linked workflow history, enforce requester/approver separation where policy requires it, and make queue/count/detail/approve paths share the same scope. Corrections to posted adjustments remain compensating movements, never edits.

### 86.4 Valuation and stock alerts

- Valuation is server-aggregated in minor units and correctly distinguishes stock at cost from recoverable, recovered, free/company-borne and billed supply values. Fuel is deliberately kept in its own report family.
- The valuation service performs global balance and settlement aggregates without actor/company/project scope; its route supplies filters but no access context.
- The `from`/`to` filter currently selects items that have at least one transaction in the period, while the quantity and value come from the current `InventoryBalance`. This is not a historical as-of valuation. A period-end valuation must replay ledger events through the cutoff or use dated balance snapshots.
- Recoverability totals aggregate supply settlements and machinery supplies globally, independent of the selected warehouse/category/use-area filters. The API therefore combines differently scoped populations in one result.
- Stock alerts similarly delegate to a global service without an actor/scope argument.

**Disposition:** preserve cost valuation and settlement-driven recoverability, but make every component share the same company/project/warehouse scope. Define period-end valuation semantics and reconcile stock movement value, balance valuation, inventory GL and contractor supply subledger at the same cutoff.

### 86.5 Asset and maintenance lifecycle; depreciation gap

Reviewed:
- `src/app/api/assets/route.ts`, `assets/[id]/route.ts`, `assets/dashboard/route.ts`;
- `maintenance/route.ts`, `maintenance/[id]/route.ts`;
- asset API client and Prisma asset models.

Findings:
- Asset list/detail are scoped through asset access scope. Create accepts `assignedToId` without resolving the employee in the same company/scope. Update first checks the asset scope, but also accepts an unchecked `assignedToId`; the update and audit write are separate.
- Asset creation and optional purchase-expense creation are in one transaction, which is a useful atomic behavior to preserve.
- Asset DELETE physically deletes the asset and writes its audit record separately. This conflicts with a durable fixed-asset register and disposal accounting.
- Maintenance list/detail are scoped. Creation verifies the parent asset is in scope, but then creates the maintenance record, changes asset status and writes audit in separate operations; partial completion is possible. Update/delete scope the maintenance record but write the audit separately, and DELETE physically removes maintenance history.
- Maintenance update does not recalculate the parent asset's status when a repair/service type changes. Maintenance costs are stored as a standalone record; accounting capitalization/expense treatment and journal linkage are not evident in these routes.
- The reviewed Prisma `Asset` model has purchase/current value and lifecycle status fields, but no depreciation schedule/ledger model was found. No depreciation API route or asset-client method was found in the inspected route/client set.

**Disposition:** preserve asset register, assignment, maintenance, fuel/container links and purchase-expense behavior. Replace hard delete with archive/disposal/sale/loss events, retain maintenance history, resolve employees under the same tenant, and make asset/maintenance/audit/accounting writes atomic. Depreciation is **not evidenced as implemented in the legacy app**; treat it as a new target capability requiring method, useful-life, residual-value, period, posting and reversal policy rather than assuming legacy parity.

### 86.6 Machinery financial summaries and scope consistency

Reviewed:
- `machinery/[id]/financial-report`;
- `machinery/work-hours-summary`, `machinery/fuel-summary`, `machinery/contractor-summary`;
- `contractors/financial-report`;
- contractor API client and machinery financial-report tests.

Preserve:
- The per-machine financial report prices approved timesheets through the canonical rate resolver, applies date filters to both timesheets and fuel, and calculates revenue, fuel cost and net consistently.
- Work-hours/fuel summaries aggregate only scoped machinery and scoped timesheet/fuel usage populations in their main aggregate queries.
- Contractor financial reporting uses explicit machinery, timesheet, expense and machinery-rate scopes and applies the contractor receivable adjustment helper.

Remaining scope weaknesses:
- Per-machine financial report fetches all rate tiers for the machine by `machineryId` without applying the dedicated machinery-rate scope.
- Work-hours summary similarly loads rate tiers for scoped machine IDs without applying the machinery-rate scope; its contractor-name search prefetch is also unscoped.
- Fuel-summary and contractor-summary search contractor names through unscoped contractor queries. Contractor-summary later enriches grouped contractor IDs with another unscoped contractor query. Machinery grouping is scoped, but name-enrichment queries should use the same company/project policy.
- The contractor report's explicit rate scope is stronger and should be the baseline pattern.
- Summary/report calculations use legacy major-unit numeric values; target finance DTOs must use integer minor units/decimal-safe values and reconcile to the contractor/machinery subledgers.

**Disposition:** preserve the reports and canonical rate resolution, but centralize them on shared scoped query services and one rate snapshot/effective-date policy. Ensure all search prefetches, enrichment, rate lookup, row data and totals use identical access scope. Test cross-company/project leakage and reconciliation among per-machine, work-hours and contractor reports.

### 86.7 Frontend consumers and current tests

The frontend service clients confirm that the legacy UI directly consumes the Next.js `/api` routes for:
- inventory items/categories/units/warehouses, movements/actions, adjustments, balances, valuation and alerts;
- assets, dashboard, fuel transactions/containers and maintenance;
- contractors, machinery, timesheets, fuel usage and machinery/contractor reports.

These clients are useful as a behavior/DTO inventory, but they are not a target API contract. The inventory, asset and contractor clients each define their own request helper and response typing; some report methods return `unknown` or legacy shapes. The BFF catch-all does not by itself prove these direct `/api` consumers have migrated to Rust.

Existing tests provide meaningful but narrow evidence:
- `tests/api/inventory-billing.test.ts` covers billable-price validation, sale-price versus cost, free issue, frozen supply/settlement amounts and cost valuation/recoverability.
- `tests/api/machinery-financial-report.test.ts` covers authentication, out-of-scope machine 404, date filtering, approved timesheet totals and revenue/fuel/net arithmetic.
- These tests do not establish comprehensive tenant/project isolation for inventory master/stock/adjustment/valuation routes, concurrent stock idempotency/reconciliation, maintenance audit atomicity, disposal/depreciation or all machinery-summary enrichment paths.

**Disposition:** use frontend clients and component call sites to finish the DTO/behavior crosswalk. Define canonical Rust API DTOs and error envelopes before migrating consumers; retain explicit compatibility adapters only where needed. Add adversarial scope, concurrency, lifecycle and accounting reconciliation tests before claiming parity.

### 86.8 A3 status after this pass

This pass closes the source inspection for the remaining inventory master/stock action and valuation routes, asset maintenance routes, and principal machinery summary/report endpoints. It also identifies concrete target blockers: global inventory access paths, fail-open base-UOM guard, optional/racy idempotency, reversal valuation/dimension loss, unscoped adjustment approval/reconciliation, non-historical valuation filters, asset/maintenance destructive lifecycle operations, and no evidenced legacy depreciation implementation.

**A3 remains open.** The final A3 closure pass still needs to:
1. inspect remaining frontend component call sites and DTO use for all audited API families;
2. enumerate the remaining legacy tests and map each preserved behavior to target tests;
3. consolidate every family into the required preserve / replace / defer / unsupported matrix;
4. reconcile route coverage and unresolved findings into one A3 exit checklist.

Do not begin Phase B until A3–A7 reconciliation and A8 approval are complete.


## 87. A3 frontend consumer and workflow call-site map

The following component call sites were inspected to connect the API-client inventory to actual user workflows:

| UI component | API/service families used | User workflow and target implication |
|---|---|---|
| `src/components/inventory/inventory-page.tsx` | inventory items, categories, warehouses, units; machinery and contractor reference lists | Inventory catalogue and master-data screens depend on shared machinery/contractor selectors. Preserve the guided catalogue workflow but replace legacy global reference reads with scoped selector endpoints. |
| `src/components/inventory/item-profile.tsx` | item detail, stock balances, stock card | Item profile is a combined master-data and movement-history view. Target needs item-level authorization applied consistently to all three calls. |
| `src/components/inventory/movement-form-dialog.tsx` | stock receipt/issue/transfer and machinery supply issue | The same UI distinguishes ordinary stock movement from a contractor/machinery supply. Keep these as different business actions; a supply issue must invoke the settlement workflow, not merely decrement stock. |
| `src/components/inventory/stock-tab.tsx` | balances, ledger list, reconciliation, reversal, adjustment request and approval | This is the operational control surface for stock ledger and approvals. Target must apply identical warehouse/project scope to queue, ledger, balances, approval, reversal and reconciliation. |
| `src/components/inventory/valuation-tab.tsx` | warehouses, categories and inventory valuation | Filters are reference-data selectors; the resulting stock and recoverability totals must use the same selected and authorized scope. |
| `src/components/contractor/contractor-supplies-tab.tsx` | machinery supply list and pending settlements | Contractor profile exposes issued supplies and outstanding recovery. Preserve traceability from issue through settlement state. |
| `src/components/contractor/contractor-claims-tab.tsx` | contractor claims, contracts, timesheets, supply settlements | Claim preparation links contract/work evidence and applies pending supply settlements to a claim. Preserve exact settlement-to-claim linkage and prevent cross-contractor or cross-project application. |
| `src/components/machinery/machinery-financial-report-dialog.tsx` | per-machine financial report and settings | Report is rendered from server-calculated figures; preserve one canonical rate and date-filter calculation rather than duplicating money math in the UI. |
| `src/components/asset-logs/asset-logs-page.tsx` | asset list and settings | Asset log workflow depends on the asset selector; ensure the selector and log read/write operations share the same asset access scope. |

### 87.1 Frontend migration implications

- These screens call typed service clients, which in turn call direct Next.js `/api` routes. The fact that a BFF catch-all exists does not mean these consumers have moved to Rust.
- Inventory movement UI offers receipt, transfer and machinery supply issue as distinct actions. The target must not collapse a supply issue into a generic stock issue because it creates contractor recovery/settlement obligations.
- Stock tab exposes powerful approval/reconciliation controls. These must be permission-gated in both UI and service layer; hiding a control is not an authorization boundary.
- Contractor claims UI explicitly attaches supply settlements to a claim. The target contract should carry the settlement identity and amount through draft, approval, posting and reversal, with one-time application enforced server-side.
- Machinery financial report dialog consumes an already aggregated server payload. Keep the backend authoritative for rates, hours, fuel costs and totals; use a stable, versioned DTO for web and PDF.
- Asset log selector reads assets via `assetsApi.getAll`; the asset and log scopes must agree, and asset assignment must be tenant-valid.

### 87.2 A3 frontend evidence boundary

The inspected component call sites establish the principal user workflows, not exhaustive parity for every screen. A complete A3 exit still requires a repository-wide search of API-client imports/call sites, matching each route method to its consuming component, documenting every response DTO and identifying orphaned/unused endpoints. Do not infer that a route is unused simply because it was not present in this focused component sample.

**A3 remains open.** The next pass should complete the remaining component/client and legacy-test inventory, then publish the single consolidated preserve / replace / defer / unsupported matrix and A3 exit checklist.


## 88. A3 legacy test inventory and evidence limits

Additional test files inspected:

| Test file | Existing evidence | Remaining target coverage |
|---|---|---|
| `tests/api/inventory.test.ts` | UOM/category/warehouse flow, duplicate-code conflict and route permission checks | Same-company parent references, project/warehouse isolation, scoped reads, child mutation authorization and audit atomicity |
| `tests/api/inventory-billing.test.ts` | Billable item price validation, sale-price charging, cost fallback, free issue, frozen issued amounts, recoverability valuation and selected supply permissions | Stock ledger concurrency/idempotency, movement reversals and cost restoration, stock adjustment scope/separation, historical valuation cutoff, GL reconciliation |
| `tests/services/machinery-supply.test.ts` | Free/deductible supply, negative stock, project/machinery linkage, claim application/detachment, duplicate/cross-contractor rejection, reversal, settlement lifecycle, direct sale and replay idempotency | Tenant/project adversarial cases, concurrent issue/settlement/claim posting, exact financial subledger/GL reconciliation, service actor scope |
| `tests/api/machinery-financial-report.test.ts` | Authentication, inaccessible-machine 404, approved-only work, monthly rate/revenue arithmetic, fuel/date filtering and net calculation | Cross-project/company enrichment, rate-tier scope, concurrent/effective-dated rate changes and reconciliation to posted contractor claims/payments |
| `tests/api/machinery-work-hours-summary.test.ts` | Authentication, linked/default rate fallback, nonzero pricing and per-machine aggregate calculation | Search/enrichment scope, machinery-rate authorization and cross-company/project regressions |

The machinery-supply service tests are materially stronger than the inventory stock-route tests inspected in this pass: they cover issue/settlement/claim lifecycle and replay behavior, including cross-contractor application denial. Preserve this test intent when the supply workflow is moved to Rust.

### 88.1 Test conclusions

- Existing legacy tests prove selected business rules, not the target's full multi-tenant security model.
- A passing test that calls a service directly does not prove the corresponding HTTP route enforces tenant/project/record scope.
- Existing financial-report tests prove arithmetic consistency for selected fixtures, not GL/subledger reconciliation or concurrent rate changes.
- The inventory billing test demonstrates cost valuation and recoverability behavior, but not historical period-end valuation or reconciliation against the inventory GL.
- Do not mark any new target behavior complete based only on these legacy tests. Add isolated PostgreSQL/Rust tests and browser acceptance for the target implementation.

**A3 remains open.** The final outstanding deliverable is the consolidated route/model/behavior matrix and a check that each preserved or replaced behavior has a target owner and acceptance test.


## 89. Consolidated A3 preserve / replace / defer / unsupported matrix

This matrix consolidates the inspected legacy models, routes, services, frontend workflows and tests. “Preserve” means retain the business behavior, not necessarily the legacy schema or implementation. It is an audit disposition for target planning, not approval to change production data or to start Phase B.

| Domain / behavior | Preserve | Replace in target | Defer / sequence | Unsupported as a target pattern |
|---|---|---|---|---|
| Party identity and roles | Individual/company identity, contacts and multiple business roles | Contractor/supplier/customer identity split across legacy records; introduce shared Business Partner with separate roles | Advanced matching and migration reconciliation after identity foundation | Automatic merge by name, phone, address or national ID |
| Contractor master and compliance | Contractor profile, contacts, bank verification, documents, expiry, lifecycle and payment-compliance gate | Unscoped legacy contractor ownership and direct public document paths; use tenant-owned partner roles and private attachments | Advanced compliance automation and document workflows after core partner records | Public unscoped files; treating a supplier and contractor as unrelated people when they are the same party |
| Contract engine | Fixed price, unit rate, hourly/daily/monthly, milestones, mixed lines, variations, guarantees and evidence | Single contractor/project-name assumptions; use relational project, contract parties and line-level responsibility | Advanced certification and allocation calculations in Phase I | Hardcoding Qaisar-Laman or one named main/subcontractor arrangement |
| Subcontract hierarchy and JV | Parent/child contract relationship, multiple parties, consortium/JV identity and responsibility shares | One contractorId as the only counterparty; add typed contract-party/participation relations | Complex multi-tier share allocation, certification and settlement waterfall in Phase I | Treating scope percentage as automatically earned or payable money |
| Work measurement and timesheets | Daily records, units, approved work, rate resolution, bulk entry and audit | Free-text project/work references and ambiguous contract selection; use validated contract line/project scope and effective-dated rates | Advanced quantity certification and engineer approval workflows after core contract engine | Silent selection among multiple overlapping active contracts |
| Machinery register and assignment | Machinery details, ownership type, multiple machines per contractor, rate tiers and assignment history | Single current assignedContractorId as authoritative history; use temporal assignment records and same-tenant relations | Advanced utilization, lifecycle and cost allocation after base machinery foundation | Cross-company or cross-project assignment tuples |
| Fuel | Purchase, stock, transfer, issue, consumption, machine attribution, fuel variance and reports | Loose container/asset/contractor/machinery IDs and unscoped service methods; use explicit stock locations and scoped transactions | Advanced fuel forecasting/analytics after reliable movement and costing | Transfers that validate only “source differs from destination” |
| Warehouse and inventory | Item/category/UOM metadata, receipts, issues, returns, consumption, transfers, adjustments, moving average, negative-stock prevention and stock cards | Global catalog/warehouse reads, unscoped movement services and weak idempotency; tenant/project/warehouse-scoped ledger and composite references | More advanced reservation, replenishment and planning after Inventory 2.0 core | Negative stock; direct edits to posted movements; silent cross-tenant references |
| Contractor supplies and settlement | Free issue, chargeable/recoverable issue, direct sale, issue cost/price snapshots, pending/applied/posted settlement, return/reversal and claim deduction | Generic claim deduction without a first-class issue/settlement link; explicit settlement subledger and distinct treatment types | Advanced sale pricing, credit control and settlement policies after financial lifecycle foundation | Conflating free issue, direct sale, recoverable issue, work deduction and returnable asset custody |
| Claims, advances and payments | Claim review/post/reverse, retention, FIFO advance recovery, partial allocations, wallet/funding and compensating journals | Shared lifecycle permissions and ID-only service APIs; split duties and require actor scope/locking | Complex payment allocation across multiple contract lines if not required by initial simple workflow | Editing posted financial records or silently reallocating already posted amounts |
| Accounting and reconciliation | Double-entry posting, minor-unit money, immutable posted journal, reversals and subledger balances | Legacy Float amounts and unlinked stock/supply/claim reconciliations; use integer minor units/decimal-safe amounts and explicit source links | Advanced management reporting after core subledger/GL agreement | Reusing a fuel-only income account as a generic materials-sales policy without an approved COA design |
| Assets and maintenance | Asset register, assignment, maintenance, logs, fuel/container relationship and purchase-expense coupling | Physical delete, unscoped employee assignment and non-atomic maintenance/audit writes; use lifecycle events and atomic services | Depreciation schedule, disposal/sale gain-loss and advanced asset accounting are new target work; legacy depreciation parity is not evidenced | Deleting fixed-asset or maintenance history |
| Employee and payroll | Employee lifecycle, contracts, salary history, attendance, leave, payroll, loans/advances and payment audit | Legacy user/employee and project links where they are not tenant-safe; use scoped employee relations and immutable payroll periods | Advanced HR workflows only after payroll/security parity | Double deduction, mutable posted payroll or global employee access |
| Approvals, bulk operations and uploads | Approval queues, all-or-nothing bulk semantics, per-row audit, document evidence | Global queues, ID-only approvals, inconsistent action permissions and caller-controlled upload paths | Workflow-specific delegated approvals and advanced bulk scheduling | Cross-project/company approval side effects, path traversal and trusting declared MIME alone |
| Reports and dashboards | Contractor/machinery/asset/fuel/inventory/aging/statement reports | Unscoped enrichment and report populations that do not share identical scope; shared scoped report services and reconciliation | Advanced analytics and forecasting after authoritative source ledgers | Treating filtered current balances as historical period-end valuation |

### 89.1 Confirmed requirement coverage disposition

The user's 19 confirmed business requirements are not rejected by this audit. The target design must retain them across the shared identity, contract, machinery, inventory, supply and finance foundations. Specifically:
- Unified party identity and multiple roles are foundational, not a later data-cleanup shortcut.
- Contract party/line relations must support multi-level subcontracting, multiple parties, labor-only execution, all agreed rate bases/units, guarantees and JV/consortium.
- Machinery assignment and supply workflows must support multiple machines, company/contractor ownership, free versus recoverable issue, direct sale, work deduction, return and optional machinery attribution.
- Fuel, oils, filters and materials remain separate stock/issue types with consistent valuation and settlement treatment.
- Advanced project allocation/certification is sequenced to Phase I, but the schema must not block it or hardcode a single project example.
- The AFN 1,000 contractor receivable adjustment rule and payroll attendance rules remain explicit acceptance criteria for their respective finance/payroll workstreams.

### 89.2 A3 exit status

The matrix now records the principal preserve/replace/defer/unsupported decisions across the reviewed domains. A3 is **not yet closed** because the repository-wide frontend call-site inventory and complete legacy-test inventory have not been proven exhaustive, and each retained behavior still needs a named target acceptance-test mapping.

A3 closure checklist:
1. Complete API-client import/call-site search across all frontend pages/components, including less-used report and admin screens.
2. Enumerate all legacy test files for the audited route/service families and map the test intent to target acceptance tests.
3. Verify that every route family in the earlier A3 inventory appears in this matrix or is explicitly marked not applicable.
4. Produce the target acceptance-test register with behavior, security boundary, accounting invariant, test layer and owner.
5. Reconcile unresolved findings with A4–A7; then submit A8 for review.

**Phase B remains blocked pending A3–A7 completion and A8 approval.**


## 90. A3 extended frontend call sites and API-client contract inventory

The next component pass expanded the user-workflow map beyond the inventory screens:

| UI component | API client / direct call | Behavior to preserve and target API requirement |
|---|---|---|
| `src/components/contractor/contractor-profile-view.tsx` | `contractor-compliance-api` | Compliance overview and lifecycle state must be scoped to the partner/contractor record and payment gate. |
| `src/components/contractor/contractor-profile.tsx` | Direct `POST /api/contractors/upload` | Replace direct upload path with a private, parent-linked attachment endpoint; validate actor, contractor, file content and download scope. |
| `src/components/contractor/contractor-contracts-tab.tsx` | `contract-api` | Contract CRUD, rates, rate approval/deletion and variation decisions. Target must separate contract editing from rate/variation approval and preserve effective-dated history. |
| `src/components/machinery/machinery-page.tsx` and `machinery-table.tsx` | `contractor-api` machinery and contractor selectors/details | Machinery CRUD and contractor assignment selectors must validate same-company partner/machinery relationships and retain assignment history. |
| `src/components/machinery/machinery-supplies-tab.tsx` | `inventory-api`, `contractor-api`, `contractor-financials-api` | Full supply workflow: issue, reverse, installations, pending settlements, claim application and consumption reporting. Keep all these transitions in one authoritative service lifecycle. |
| `src/components/machinery/timesheets-tab.tsx` | `contractor-api` timesheets | Timesheet list and approval state must be tied to the selected machine, contractor, contract and project scope. |
| `src/components/reports/contractor-finance-reports-tab.tsx` | `contractor-api`, `contractor-reports-api` | Contractor statement, payable aging, retention, advance recovery, deductions, claims/payments, contract summary, utilization, downtime and project cost. All report populations must reconcile and share identical scope. |
| PDF components for machinery and contractor contract summaries | Server-provided report/contract data | PDFs are presentation outputs; calculation and authorization remain server-side and should consume the same versioned DTO as the UI. |

### 90.1 Service-client method families confirmed

The following method families are present in the inspected service clients:

- `contract-api`: contract list/detail/create/update/remove; rates list/create/update/delete/approve; variations list/create/decide.
- `contractor-compliance-api`: compliance and lifecycle; contacts; bank accounts and verification; documents; payment authorizations and revocation.
- `contractor-financials-api`: claims and claim actions/deductions; advances and write-off; payments, allocations and reversal; contractor ledger/outstanding.
- `contractor-reports-api`: statement, payable aging, retention, advance recovery, deductions, claims/payments, contract summary, utilization, downtime and project cost.
- `contractor-api`: contractor CRUD/bulk/dashboard; timesheets and bulk operations; fuel usage; machinery and rate tiers; machinery work-hours/fuel/contractor summaries; financial reports and uploads.
- `inventory-api`: item/category/unit/warehouse masters; stock transactions/actions/adjustments/balances/stock cards/reconciliation; machinery supplies, installations, settlements and claim application; valuation/alerts.
- `asset-api`: asset CRUD/upload/dashboard; fuel transactions, stock, containers, financial summary and average price; maintenance and asset-log methods.

### 90.2 Target contract rules

1. Replace client-specific ad hoc response assumptions with shared versioned DTOs and a consistent error envelope.
2. Keep report and PDF data calculations on the server; clients should not recompute money, rate, stock valuation or settlement totals.
3. Make every route action independently permission-checked. UI hiding/disabled controls are not security controls.
4. Every child action must validate the full parent chain: company → project → partner/contract → machine/asset/warehouse → child transaction, as applicable.
5. Uploads must return opaque attachment IDs, not trusted public filesystem paths.
6. Claim settlement actions must use settlement IDs and enforce contractor, project, amount, status and one-time application in the service transaction.
7. Keep direct Next.js `/api` clients operational until the corresponding Rust route, DTO, permissions and browser tests have proven parity. The BFF route alone is not proof of migration.

### 90.3 A3 closure status

This pass covers the principal contract, compliance, financial, machinery, timesheet, supplies and reporting UI consumers. It materially improves the frontend inventory, but a repository-wide call-site search is still needed to prove there are no additional consumers in less-used pages, dialogs, exports or admin screens. A3 remains open pending that final search and the target acceptance-test register.


## 91. A3 contract, financial and compliance legacy test evidence

Additional test files reviewed:

| Test file | Existing coverage | Target parity and remaining gaps |
|---|---|---|
| `tests/api/contract-types-schedule.test.ts` | Construction/lease contract types, schedule generation, one-time billing, manual versus machinery-hire claim rules, quantity × unit-price validation, retention snapshot, duplicate period billing and rejection release | Relational company/project/party scope, multi-party contract lines, multi-level subcontract hierarchy, JV/guarantees, concurrent schedule/claim creation and effective-dated variations |
| `tests/api/contractor-financials.test.ts` | Approved timesheet claim construction, contract mismatch rejection, deductions, guarded claim lifecycle, exactly-once liability posting including concurrent double-approve, advances/FIFO recovery/write-off, idempotent payments, partial allocations, reversals, statements/outstanding and retention release | Same-tenant composite relationship enforcement, separation-of-duties across all actors, cross-project allocation policy, full journal/subledger reconciliation and Rust/PostgreSQL parity |
| `tests/api/contractor-compliance.test.ts` | Payment authorization amount/receiver limits, idempotency, revoked/expired authorization, document expiry gate, suspend/blacklist/reactivate, contact/bank/document CRUD, bank verification, archive-only behavior and hard-delete guards | Tenant/project-scoped bank/document reads, private attachment storage, service-level actor scope, sensitive-data masking and atomic audit/transition behavior |
| `tests/api/expenses-bulk.test.ts` | All-or-nothing batch behavior, wallet funding, audit per row and rejection of out-of-scope employee references | Apply the same validated tuple and per-row idempotency pattern to timesheets, fuel and other bulk operations |

### 91.1 Revised test evidence assessment

- Contract scheduling and claim rules are more mature than the route/model audit alone suggests. Preserve schedule generation, billed-period uniqueness, quantity-price validation, retention snapshots and rejection release.
- Contractor financial tests explicitly verify concurrent double-approval does not post liability twice. This is an important invariant for the Rust implementation, not merely a UI workflow.
- Financial tests also cover payment idempotency, partial allocation, reversals, FIFO advance recovery and retention tranches. These should become named acceptance scenarios in the target test register.
- Compliance tests cover authorization/document expiry and lifecycle payment gates, including archive-only behavior for financially active contractors. Preserve these safeguards while replacing unscoped legacy data access and public document storage.
- Bulk expense tests provide a strong all-or-nothing reference pattern; do not assume other bulk routes inherit the same behavior without their own tests.

**A3 remains open.** The test inventory now covers major contract, contractor-financial, compliance, inventory, machinery-supply and machinery-report families. A repository-wide test-file enumeration and final mapping to target acceptance tests are still required before closure.


## 92. Repository-wide test-tree inventory and domain coverage

The branch tree was enumerated recursively at the current audit commit. The tree contained 1,255 paths, including 574 TypeScript/JavaScript source files, 253 component files and 114 test files. The test-tree enumeration was complete (GitHub reported the tree was not truncated). The following additional domain suites were inspected from that inventory:

| Domain | Test suites | Verified legacy behavior | Important remaining target gaps |
|---|---|---|---|
| Stock ledger | `tests/api/stock.test.ts`, `tests/services/stock.test.ts` | Receipt/issue/transfer, moving average, negative-stock prevention, transfer replay, adjustment approval, reversal, stock-card and deterministic balance rebuild | Cross-tenant/project/warehouse access, concurrent normal movement replay, reversal of costed receipts, scoped reconciliation and GL parity |
| Inventory master | `tests/api/inventory.test.ts`, `tests/services/inventory.test.ts` | UOM/category/warehouse CRUD, code immutability, inherited defaults, active parent validation, category-cycle prevention and deactivation | Same-company parent/UOM/warehouse constraints, scoped list/detail/update and fail-closed UOM guard |
| Contracts | `tests/api/contracts.test.ts`, `tests/api/contract-types-schedule.test.ts` | Contract types, rates/variations, effective-date selection, immutable rate snapshots, schedule generation and duplicate billing guards | Multi-party/line responsibility, parent-child subcontract, JV/guarantee, project scope and concurrency |
| Contractor scope and finance | `tests/api/contractors-scoping.test.ts`, `tests/api/contractor-financials.test.ts`, `tests/api/contractors-financial-report.test.ts`, `tests/api/contractor-reports.test.ts` | Own/granted visibility, permission-specific mutations, claim/payment/advance lifecycle, reports, aging, retention, statements and AFN 1,000 receivable threshold | Composite tenant FKs, cross-project allocation policy, consistent service actor scope and Rust/PostgreSQL subledger reconciliation |
| Contractor compliance | `tests/api/contractor-compliance.test.ts` | Authorization receiver/amount gate, document expiry, bank verification, lifecycle, archive-only behavior and payment blocking | Private attachment storage, scoped bank/document details, masking and atomic service transitions |
| Machinery and work | `tests/api/machinery.test.ts`, `tests/api/machinery-ops.test.ts`, `tests/api/machinery-work-hours-summary.test.ts`, `tests/api/machinery-financial-report.test.ts` | Initial/temporal assignment, contract-to-contractor validation, daily log meter/hour rules, downtime, rate snapshots, summary arithmetic and scoped machine detail | Multi-company/project parent tuple, effective-dated rate history, complete report enrichment scope and target accounting reconciliation |
| Fuel | `tests/api/fuel.test.ts`, `tests/api/fuel-billing.test.ts`, `tests/api/machinery-supplies.test.ts` | Purchase, container transfer/stock, fuel-type validation, billing snapshots, settlement lifecycle and issue restrictions | Full tenant/project scope for source/destination/container/asset/machinery, concurrency and inventory/GL reconciliation |
| Machinery supplies | `tests/services/machinery-supply.test.ts`, `tests/api/machinery-supplies.test.ts` | Issue, free/deductible treatment, pending settlement, claim application/detachment, reversal, installation and direct sale | Same-tenant service context, concurrent settlement/claim operations and exact financial posting parity |
| Reports and operations | `tests/api/contractor-ops-reports.test.ts`, `tests/api/contractor-reports.test.ts`, `tests/api/project-cost.test.ts` | Utilization, downtime, expected-vs-actual fuel, budget/approved work/paid comparison and scoped contractor reports | Identical population/scope across every report, period-end valuation and reconciliation to posted journals |
| Uploads and approvals | `tests/api/assets-upload.test.ts`, `tests/api/uploads-catchall.test.ts`, `tests/api/approvals-list.test.ts`, `tests/api/approvals-bulk.test.ts` | Authentication, file type/size, path traversal rejection, approval permission gate, paging, bulk approval and audit | Parent-linked private storage, same-scope queue/detail/bulk approval, separation of duties and no cross-scope side effects |
| General access control | `tests/lib/access-control.test.ts`, `tests/api/visibility-scoping.test.ts` | Owner/grant/content-permission behavior, list versus aggregate visibility, approved-only financial aggregates and selected employee scope | Exhaustive entity/action matrix including inventory, warehouse, asset, supply, adjustment and report enrichment |
| Schema parity | `tests/lib/schema-parity.test.ts` | Legacy SQLite and PostgreSQL Prisma schema model/field/type/nullability/unique parity | Does not prove Rust SQLx migration parity, tenant-safe FKs or data migration correctness |

Other test suites in the 114-file tree cover HR/payroll, wallets, cash advances, expenses, projects, settings, backups, refresh/auth, exports and browser acceptance. They remain part of the broader Phase A/A4–A7 review; this A3 inventory is limited to the contractor/contract, machinery, fuel, inventory, asset and connected financial/report workflows.

### 92.1 A3 test inventory conclusion

The recursive tree enumeration closes the *file-discovery* part of the A3 test inventory. The domain-relevant suites above were inspected and their tested behavior/gaps mapped. This does not mean every test body in the 114-file suite was reviewed, nor does it prove any target implementation has passed these tests.

**A3 remains open only for the final frontend consumer search, complete route-to-model crosswalk reconciliation and named target acceptance-test register.** No Phase B implementation is authorized by this audit entry.


## 93. A3 extended asset, fuel, contractor-finance and machinery UI workflows

Further component call sites were inspected to cover the asset, fuel, contractor-financial and machinery-operations surfaces:

| UI component | API use | Target behavior / design constraint |
|---|---|---|
| `assets/asset-detail-page.tsx` | Asset detail, maintenance, asset logs and fuel issues | One asset detail must load only child records authorized through that same asset and tenant scope. |
| `assets/asset-form.tsx` | Employee selector, wallet selector, asset create/update and document upload | Employee and wallet references must be scoped and validated; upload must return a private attachment reference, not a public path. |
| `assets/asset-dashboard-widgets.tsx` | Asset dashboard and fuel stock | Dashboard totals must use the same scoped asset/fuel populations and reconcile with detail reports. |
| `asset-logs/asset-log-form.tsx` | Asset and employee selectors; asset-log create/update | Validate asset/operator under the same company/project scope; keep approval separate from ordinary editing. |
| `contractor/contractor-advances-tab.tsx` | Contractor advances, create and write-off | Preserve disbursement, recovery and write-off audit; enforce dedicated write-off permission and immutable financial history. |
| `contractor/contractor-compliance-tab.tsx` | Compliance, contacts, bank accounts, verification, documents, authorizations, lifecycle | Preserve compliance gate and authorization lifecycle; secure all bank/document reads and attachments. |
| `contractor/contractor-ledger-tab.tsx` | Contractor ledger and outstanding | Ledger and outstanding must reconcile to posted claims, recoveries, deductions and payments under one scope. |
| `contractor/contractor-payments-tab.tsx` | Compliance/authorizations, payments, allocations and reversal | Payment receiver/amount authorization, wallet availability, allocation and reversal must be one transactional financial workflow. |
| `fuel/fuel-page.tsx`, purchase/issue/transfer forms | Fuel stock, financial summary, containers, wallet, assets, contractors and machinery | Distinguish purchase, issue, internal transfer and contractor recovery; validate container fuel type/capacity and all linked parties. |
| `fuel-usage/fuel-usage-page.tsx`, batch form | Fuel usage, machinery, contractor, fuel transaction and bulk usage | Fuel issue/usage and bulk records must validate machinery/contractor/container relationship and have replay protection per row. |
| `machinery/assignments-tab.tsx` | Machinery assignment history, contractor and contract selectors | Preserve temporal transfer history and validate target contractor/contract as one same-tenant tuple. |
| `machinery/daily-logs-tab.tsx`, `downtime-tab.tsx` | Daily logs and downtime CRUD | Preserve meter/hour/date validation, duplicate-day rules and downtime history; separate chargeable metadata from approved monetary deductions. |
| `machinery/fuel-variance-tab.tsx`, `machinery-summary.tsx` | Fuel variance, contractor/fuel/work-hour summaries | Preserve operational metrics but apply the same scope and effective rate policy across summary endpoints. |
| `reports/machinery-reports-tab.tsx`, `fuel-reports-tab.tsx` | Machinery summaries, contractor financial reports, fuel purchases/issues/usage | Server-side reporting must not page huge client-side row sets to reconstruct authoritative totals; expose bounded, scoped report endpoints. |
| `timesheet/timesheet-page.tsx` | Timesheets, monthly summary, machinery selector, approve/delete | Preserve approved-only financial aggregation and effective-date rate snapshots; deletion must be blocked once financial evidence is posted. |

### 93.1 Additional findings from the call sites

- Asset forms load employee and wallet selectors separately from the asset API. Target validation must not trust a client-provided employee or wallet ID.
- Fuel issue forms combine asset, contractor and machinery selectors. The server must validate the full ownership/assignment and container tuple; selector filtering is only a usability aid.
- Fuel reports currently request very large page sizes and assemble multiple legacy datasets. Target reporting should provide bounded server-side aggregates and export jobs for large reports.
- Machinery assignment, daily-log and downtime tabs are separate operational workflows. Preserve their distinct records and audit history rather than flattening them into a single machinery status field.
- Contractor payments tab couples compliance and authorization checks with payment creation, allocation and reversal. The target should enforce those rules in the payment service even if the UI is simplified.
- Timesheet page includes approve and delete actions; target deletion must be prohibited after the timesheet has been used as posted claim evidence, with corrections handled through controlled reversal/replacement.

**A3 remains open.** The focused component inspection now covers the major contractor, machinery, inventory, asset, fuel and reporting workflows. The last frontend step is to cross-reference every route in the recursive tree against the service-client methods and UI call sites, then record unused/indirect endpoints explicitly rather than assuming they are unused.


## 94. Recursive API route inventory and depreciation confirmation

A recursive tree read of the current `phase2a/contractor-contract-management` branch was completed without truncation:
- 1,255 repository paths;
- 203 Next.js API `route.ts` files overall;
- 113 API route files in the audited contractor, contract, machinery, fuel, inventory, asset, timesheet and related domain families.

The route tree confirms the principal resource families and child endpoints documented in Sections 60 and 81–93, including:
- inventory masters, stock ledger/actions, adjustment, valuation and alerts;
- asset CRUD/dashboard/upload, asset logs, maintenance;
- fuel transactions/containers and contractor/machinery fuel usage;
- machinery assignment, daily logs, downtime, rates, summaries and financial report;
- machinery supplies, installation, settlement and consumption report;
- timesheets and bulk/monthly operations;
- contracts, rates and variations;
- contractor compliance, contacts, banks, documents, lifecycle, claims, advances, payments and reports.

**Depreciation confirmation:** the complete API route tree contains no route with “depreciation” in its path. The inspected legacy Prisma schema also contains no depreciation schedule/ledger model. The legacy application therefore does not provide evidenced depreciation API/model parity; depreciation remains new target functionality.

The recursive route inventory confirms path discovery, not correctness. Each route still requires service-level authorization and parent-reference review; a route existing in the tree is not proof that its security or business rules are adequate.

**A3 remains open** for final service-client/component call-site reconciliation and the named target acceptance-test register. This tree inventory closes route-file discovery for the current branch snapshot.


## 95. A3 final focused UI consumers: contractor reports, rates and batch operations

Additional call sites close several remaining workflow gaps:

- `reports/contractor-reports-tab.tsx` loads contractor detail, timesheets, fuel usage, assigned machinery and contractor financial reports. It also loads per-machine timesheets and fuel. These are legacy row-list consumers; target report DTOs should replace client-side assembly while retaining approved-only financial populations.
- `machinery/machinery-form.tsx` loads contractor selectors and machinery rate tiers, supports rate create/update/delete, driver ID image upload and machinery update. Rate mutations must be permission-separated and effective-dated; driver documents must use private attachments.
- `timesheet/timesheet-form.tsx` resolves contractors, machines and rate tiers before create/update. Server validation must repeat the contractor-machine-contract-project relationship check; client filtering is not sufficient.
- `timesheet/batch-timesheet-form.tsx` submits bulk timesheets and loads machinery/rates. Preserve all-or-nothing semantics only if the target service validates every row and the full relationship tuple before any write.
- `fuel-usage/fuel-usage-form.tsx` resolves contractor, fuel container, machinery and average fuel price. Server must validate fuel type, container stock, machine/contractor assignment and project; bulk and single-use flows must share the same rules.
- `contractor-advances-tab.tsx`, `contractor-payments-tab.tsx`, `contractor-ledger-tab.tsx` and `contractor-compliance-tab.tsx` together cover the contractor financial lifecycle and payment gate; target permissions must distinguish advance create/edit/write-off, payment create/allocate/reverse, and compliance/bank verification.
- `reports/contractor-reports-tab.tsx` and `reports/contractor-finance-reports-tab.tsx` both present contractor reporting but use different client methods. Consolidate overlapping calculations behind a shared server report contract to avoid divergent totals.

### 95.1 A3 frontend coverage status

The focused UI review now includes the main page/tab/form consumers for inventory, stock, contractor master/compliance/contracts/claims/advances/payments/ledger, machinery/rates/assignments/logs/downtime/fuel/supplies/timesheets, assets/maintenance/logs, fuel purchase/issue/transfer/usage, and contractor/machinery/fuel reports.

The remaining uncertainty is not the existence of these workflows; it is exhaustive discovery of every indirect consumer and verifying each API method's exact request/response DTO against every consuming component. The recursive tree lists 253 component files, many of which are presentation-only or nested child components. A3 should close after the remaining API-client-to-component cross-reference is reconciled and the target acceptance-test register is produced.


## 96. A3 frontend DTO and money-unit contract audit

The shared legacy response types and the main domain DTOs were inspected.

### 96.1 Response envelopes

- Shared `ApiResponse<T>` is `{ success, data?, error?, message? }`; `PaginatedResponse<T>` is `{ data: T[], total, page, pageSize, totalPages }`.
- Many clients wrap the paginated response inside `ApiResponse`, producing `response.data.data`; other endpoints return raw arrays or domain-specific nested objects.
- Several report methods use `unknown` or broad record types, while other clients duplicate their own request helper and error parsing.

**Target decision:** define one versioned API envelope, pagination contract, structured error code/details and typed domain DTOs. Do not carry forward optional-data ambiguity or client-specific parsing differences.

### 96.2 Monetary representation mismatch

The legacy DTOs mix representations:
- Contract `value`, rate `amount`, variation `valueChange`, schedule amount and claim/payment/advance/deduction amounts are plain JavaScript `number` fields without a minor-unit suffix.
- Asset purchase/current values and fuel `unitPrice`/`totalCost` are also plain numeric values.
- Inventory item purchase/sale price and stock movement/valuation fields explicitly use integer `Minor` fields.
- The contractor financial reports expose numeric totals, while the inventory subsystem uses integer minor units.

This mixed contract makes conversion responsibility unclear and risks accidental major/minor-unit mixing. The target API should use integer minor units for AFN monetary amounts (or an explicitly specified decimal-string contract where scale/precision requires it), with currency code and scale documented. UI formatting is the only layer that converts to display units.

### 96.3 Relationship and privacy DTO gaps

- `ContractorContract` and `ContractFormData` expose one `contractorId` and free-text `projectName`; they do not express multiple contract parties, parent/subcontract hierarchy, project FK or line-level responsibility.
- `ContractorClaim` has contractor/contract IDs and a `supplySettlementId` on deductions, which is a useful linkage, but DTO/service rules must enforce that settlement belongs to the same contractor/project and is applied once.
- `ContractorBankAccount` exposes `accountNumber`; target read DTOs must mask sensitive account data and return full values only for authorized actions.
- `ContractorDocument` exposes `fileUrl`; target DTOs should use opaque private attachment IDs and authorized download endpoints.
- Asset/fuel DTOs expose employee, contractor, machinery, asset and container IDs as optional independent fields. Target command DTOs must validate the full related entity tuple server-side.

### 96.4 A3 DTO conclusion

The legacy DTO layer is a useful behavior reference but is not suitable as the final Rust API contract without normalization. The target should define canonical money, identity, project, contract-party, settlement, attachment, pagination and error types once and share them between backend OpenAPI and Next.js generated/validated clients.

**A3 remains open** until the remaining service-client methods and consuming call sites are reconciled and the canonical target DTO acceptance register is assigned.


## 97. Proposed target acceptance-test register (A3 output)

The following register converts the A3 findings and confirmed requirements into explicit target acceptance gates. It is a proposed test plan; none of these rows should be marked passed until implemented and executed against isolated PostgreSQL.

| ID | Acceptance behavior | Required test layers | Minimum pass condition |
|---|---|---|---|
| BP-001 | Shared Business Partner supports individual/company identity and multiple roles | Domain unit, PostgreSQL integration, HTTP authorization | Same party can be contractor and supplier without duplicate identity or loss of legacy links; role permissions remain distinct |
| BP-002 | Partner migration/reconciliation is safe | Migration integration, sanitized-import rehearsal | Candidate matches are staged; ambiguous/financially active records are not auto-merged; source IDs remain traceable |
| CTR-001 | Multi-party and hierarchical contracts | Domain unit, PostgreSQL FK/integration, API | Main/subcontract/JV parties and parent-child contracts validate same-company/project references; cycles and invalid share totals are rejected |
| CTR-002 | Contract lines support agreed types, rates, units and responsibility | Domain unit, API, browser | Fixed, unit, hourly/daily/monthly, milestone and mixed lines calculate deterministically; effective-dated rates are snapshotted; labor-only lines work |
| CTR-003 | Contract variations, guarantees and retention | PostgreSQL integration, workflow/API, accounting | Approval is separated from editing; guarantee/retention snapshots are immutable once posted; release/reversal is auditable |
| MCH-001 | Multiple machinery and temporal assignment | PostgreSQL integration, API, browser | One contractor may have many machines; transfer history is temporal; machine/contractor/contract/project tuple is same-tenant |
| MCH-002 | Daily logs, downtime and rate history | Domain unit, PostgreSQL concurrency, API | Meter/hour/time invariants hold; rate changes do not rewrite approved work; chargeable downtime has no monetary effect until approved |
| FUEL-001 | Fuel purchase, transfer, issue and usage | PostgreSQL integration, API, concurrency | Source/destination type/capacity/scope are checked; stock cannot go negative; replay cannot double-post |
| INV-001 | Inventory masters and warehouse scope | PostgreSQL integration, API authorization | Item/category/UOM/warehouse references are same-company; project stock locations are scoped; deactivation preserves history |
| INV-002 | Stock ledger and valuation | PostgreSQL integration, concurrency, accounting reconciliation | Receipt/issue/return/consumption/transfer/adjustment/reversal maintain exact balance, moving average, minor units and no-negative-stock |
| INV-003 | Stock adjustment and reconciliation controls | Workflow/API, concurrency | Draft and approval are linked and auditable; separation of duties is enforced; reconciliation cannot overwrite concurrent postings or cross-scope balances |
| SUP-001 | Free, sale, recoverable, deduction and returnable supply treatments | Domain unit, PostgreSQL integration, accounting, API | Each treatment posts correct stock/receivable/revenue/cost/settlement effects; issue price/cost snapshots remain frozen; return/reversal is compensating |
| CLM-001 | Claim preparation and settlement application | PostgreSQL integration, concurrency, API | Only valid contractor/project settlements apply once to draft claim; posted claim freezes evidence; rejection/reversal restores the correct state |
| FIN-001 | Claims, advances, payments, allocations and retention | Accounting integration, concurrency, API | Double-approval posts liability once; payment idempotency and partial allocation work; FIFO recovery and reversals reconcile to ledger/GL |
| AST-001 | Asset custody, maintenance, depreciation and disposal | PostgreSQL integration, accounting, API/browser | No destructive deletion; custody is traceable; maintenance is atomic; depreciation and disposal journals reconcile (new target feature) |
| SEC-001 | Tenant, project, record and action permissions | HTTP integration, adversarial matrix, browser | Every read/write/bulk/report/enrichment path rejects cross-company/project access with no side effects; revocation takes effect |
| DOC-001 | Private uploads and authorized downloads | API/security tests, storage integration | Opaque keys, file signature validation, parent linkage, path containment and scope checks; no public path traversal |
| RPT-001 | Reports reconcile to source ledgers | Accounting integration, property/reconciliation tests | Contractor, machinery, fuel, inventory and asset reports use identical scopes and reconcile to posted source balances at the same cutoff |
| UX-001 | Dari/English, RTL and role-aware workflows | Playwright browser acceptance | Guided forms, validation, permission-denied states, reports and PDFs render correctly in both languages and RTL/LTR |

### 97.1 Required adversarial dimensions

Every relevant acceptance group must include:
- two companies with overlapping names and separate records;
- two projects in one company with project-scoped and company-wide actors;
- owner, explicit view grant, explicit edit grant, approver, finance reviewer and admin actors;
- revoked grants/permissions and stale client state;
- valid, invalid, duplicate and replayed idempotency keys;
- concurrent attempts for stock posting, adjustment approval, claim approval, payment allocation and reversal;
- parent/child mismatch cases (contractor, contract, machine, warehouse, employee, asset, settlement, project);
- failure injection proving atomic rollback of ledger, stock, wallet, settlement and audit writes.

### 97.2 Test ownership and completion policy

- Domain owners are the Rust domain/service modules; API owners are the corresponding Axum route modules; browser acceptance is owned by the Next.js/Playwright integration.
- A test is complete only when it runs against the isolated PostgreSQL test database and is part of CI with required-database mode enabled.
- Legacy SQLite/Prisma tests remain behavioral evidence and migration aids; they do not substitute for Rust/SQLx target tests.
- No test should read process `DATABASE_URL` or `backend/.env` as a fallback for its isolated test database.

**A3 status:** the target acceptance register is now drafted. A3 can close after the final route/client/component cross-reference is reconciled against this register and the unresolved security/accounting findings are assigned to A4–A7 workstreams.


## 98. A3 route-to-client-to-component cross-reference

The principal route families are now linked to their service clients and UI consumers:

| Route family | Service client(s) | Principal UI consumers |
|---|---|---|
| `/api/contracts/*` (contracts, rates, variations) | `contract-api` | Contractor contracts tab |
| `/api/contractors/*` (master, dashboard, list, financial report, upload) | `contractor-api`; contractor upload also called directly | Contractor page/profile/form/table and contractor reports |
| `/api/contractors/:id/{compliance,lifecycle,contacts,bank-accounts,documents}`, `/api/payment-authorizations/*` | `contractor-compliance-api` | Contractor compliance/profile tabs and payment tab |
| `/api/contractor-claims/*`, `/api/contractor-advances/*`, `/api/contractor-payments/*`, contractor ledger/outstanding | `contractor-financials-api` | Contractor claims, advances, payments and ledger tabs |
| `/api/contractors/reports/*`, `/api/contractor-ops-reports/*` | `contractor-reports-api` | Contractor finance, contractor reports and contractor operations reports tabs |
| `/api/machinery/*` (master, rates, summaries, financial report, fuel variance, uploads) | `contractor-api`; `machinery-ops-api` for operations | Machinery page/table/form/summary, financial report dialog and machinery reports |
| `/api/machinery/:id/{assignments,daily-logs,downtime}` | `machinery-ops-api` | Machinery assignments, daily logs and downtime tabs |
| `/api/timesheets/*` | `contractor-api` | Timesheet page/form/batch form, machinery timesheets tab and contractor claims/reports |
| `/api/fuel-usage/*` | `contractor-api` | Fuel usage page/forms, batch fuel usage and contractor/machinery reports |
| `/api/inventory/*` | `inventory-api` | Inventory page, item profile, movement dialog, stock tab and valuation tab |
| `/api/machinery-supplies/*` | `inventory-api` | Inventory movement dialog, machinery supplies tab, contractor supplies and claims tabs |
| `/api/assets/*`, `/api/maintenance/*`, `/api/asset-logs/*` | `asset-api` | Asset list/detail/form/dashboard, asset logs and maintenance panels |
| `/api/fuel-transactions/*`, `/api/fuel-containers/*` | `asset-api` | Fuel page, purchase/issue/transfer forms, asset detail, fuel and contractor reports |

### 98.1 Route families with shared/indirect consumers

- Machinery supply and contractor claim routes are consumed by both inventory/machinery screens and contractor claim screens. Their service boundary must remain one domain workflow, not duplicate settlement logic in two clients.
- Fuel transactions and fuel usage are separate route families and DTOs. The UI combines them in reports, but the target must preserve the distinction between container stock movement and machine/contractor usage.
- Machinery summaries are consumed by both machinery dashboard and report tabs; their aggregate definitions and filters must be shared.
- Contractor finance reports and contractor operational reports are separate report families; the target should expose one consistent permission/scope contract without conflating payable accounting with operational productivity.
- Asset detail combines maintenance, asset logs and fuel issue records. Parent-asset scope must constrain every nested collection and mutation.

### 98.2 Remaining reconciliation boundary

The route-to-client map covers all principal audited business domains. Some low-level routes are invoked indirectly by generic API helpers, shared hooks, dialogs, export actions or server components rather than the named primary tabs. Those remaining consumers must be checked before declaring the frontend inventory exhaustive. A route not found in the inspected primary components must be marked “indirect/unused—verify”, not assumed unused.


## 99. A3 exit review and checkpoint closure

### A3 exit evidence

The legacy implementation audit now has the required domain-level evidence:
- Prisma legacy model and SQLx migration inventory and parity findings are recorded in the earlier audit sections.
- The recursive branch tree was enumerated without truncation: 203 API route files overall and 113 in the audited contractor/contract/machinery/fuel/inventory/asset/timesheet/report domains.
- Remaining inventory master/stock/reversal/adjustment/valuation, asset/maintenance and machinery summary route families were inspected in Sections 85–86.
- Principal domain service-client families and their methods are inventoried in Sections 60, 87 and 90.
- All 79 domain-named component files in the recursive tree filter were inspected for direct service/API usage; principal workflows and indirect/shared calls are recorded in Sections 87, 90, 93 and 95. Generic non-domain components are outside this focused domain scan and will be covered by A4 integration review.
- The recursive test tree was enumerated without truncation: 114 test files. Domain-relevant legacy tests and evidence gaps are mapped in Sections 88, 91 and 92.
- The preserve / replace / defer / unsupported matrix is recorded in Section 89.
- The proposed target acceptance-test register is recorded in Section 97.
- Legacy depreciation is explicitly identified as a new target capability, not an existing parity item.

### A3 unresolved findings are assigned, not ignored

The unresolved items are target architecture/security/accounting work, not missing audit discovery:
- A4: canonical API DTOs, request/response envelopes, client migration map and browser integration.
- A5: tenant/project/record/action authorization, composite tenant-safe relationships and adversarial matrix.
- A6: posting policy, money representation, settlement/subledger/GL reconciliation and concurrency.
- A7: confirmed requirement-to-schema/API/test crosswalk.
- A8: final review and Phase B approval.

<badge>Closed</badge> **A3 — Legacy models, APIs, services, frontend domain consumers and tests audit complete.**

Closure means the audit inventory and dispositions are complete; it does not mean the legacy gaps are fixed or that the target implementation has passed acceptance tests. No application code, Prisma schema, SQLx migration or database data was changed by this checkpoint. Phase B remains blocked until A4–A7 and A8 are complete.


## 100. A4 Rust API route parity and BFF migration audit

### 100.1 Rust route surface

The current Rust router in `backend/crates/api/src/routes/mod.rs` contains 137 route declarations across 135 unique paths. It already has meaningful target foundations:
- Auth/session, admin users/permissions, company/settings, projects, project members, cost centers and budgets.
- Chart of accounts, fiscal periods, journals, expenses, generic payments and wallets.
- Contractors, basic contracts, contractor compliance documents/status, advances and the full claim lifecycle.
- Supplier master, purchase orders, goods receipts and supplier invoices.
- Inventory items, warehouses, stock moves, issues, adjustments and on-hand.
- Fixed asset categories/register, depreciation runs, depreciation reversal and asset disposal.
- Financial statements, project P&L, general ledger, KPIs and multiple subledger reconciliations.
- Payroll attendance, employee advances/loans and payroll runs/payments.

This is materially more than a thin API skeleton. In particular, Rust already has fixed-asset depreciation/disposal and supplier procurement capabilities that are not present as equivalent legacy Prisma models/routes.

### 100.2 Legacy-to-Rust route and capability gaps

| Legacy Next.js route family | Rust route/capability observed | A4 disposition |
|---|---|---|
| `/api/contractors/*` | `/contractors`, detail/update, compliance documents/status | Partial. Rust DTO is company-scoped and uses minor units, but contacts, bank accounts, document CRUD, lifecycle actions, payment authorizations, dashboards and several legacy fields/workflows are not represented in the current Rust router. |
| `/api/contracts/*` | `/contracts` list/create/detail | Partial. No Rust contract update, rate-tier CRUD/approval, variation workflow or schedule endpoints are registered. Rust contract uses one contractor and a required project ID; multi-party/subcontract relations remain target design work. |
| `/api/contractor-advances/*` | `/contractors/advances` list/create/detail | Partial. Legacy update/write-off semantics are not registered as Rust routes; recovery is integrated into claim posting. |
| `/api/contractor-claims/*` | `/claims` and submit/verify/finance-review/post/retention-release/reverse | Partial. Rust lifecycle is explicit and permission stages are split; legacy draft update/deduction endpoints and settlement-attachment UI workflow require DTO/service mapping. |
| `/api/contractor-payments/*` | Generic `/payments` create/list/detail/reverse with party and allocation records | Partial. Rust generic payment supports typed party and allocations at creation; legacy payment allocation add/remove, contractor-specific UI DTOs and workflow mapping are not a one-to-one route match. |
| `/api/inventory/*` | `/inventory/items`, warehouses, moves, issues, adjustments, on-hand | Partial. Rust lacks registered category/UOM routes, stock-card/alerts/valuation endpoints, explicit transfer/return/consumption/reversal endpoints and legacy item compatibility/supply fields. |
| `/api/machinery/*` | No machinery route module or `/machinery/*` route registered in the inspected Rust router | Not migrated. Machinery master, rate tiers, assignment history, logs, downtime, fuel variance and machinery reports remain legacy-only in the current route surface. |
| `/api/machinery-supplies/*` | No Rust supply/settlement route family registered | Not migrated. The issue→settlement→claim attachment workflow needs a dedicated Rust domain/API and accounting bridge. |
| `/api/fuel-transactions/*`, `/api/fuel-usage/*` | No corresponding Rust fuel transaction/usage routes registered | Not migrated. Fuel stock, container transfers, machine/contractor usage and fuel billing remain legacy-only. |
| `/api/assets/*`, maintenance and asset logs | Rust `/assets`, categories, register, depreciation runs/reversal and disposal | Partial/newer target. Depreciation and disposal exist in Rust; asset update, maintenance, logs, assignment, fuel/container operations and uploads are not registered in the current route surface. |
| `/api/suppliers` and procurement | Rust `/suppliers`, `/purchase-orders`, `/goods-receipts`, `/supplier-invoices` | New target capability. Route naming and BFF prefix need alignment; legacy Next.js has no equivalent supplier/procurement model family. |
| Legacy contractor/operational reports | Rust financial statements, GL, project P&L and reconciliation endpoints | Partial. Operational utilization, downtime, fuel variance, contractor aging/retention/advance recovery and machinery profitability need parity mapping or new report DTOs. |

### 100.3 DTO incompatibilities

- Rust uses snake_case field names and explicit `*_minor` integer amounts, company/project/cost-center identifiers, UUIDs, version fields and journal references.
- Legacy Next.js clients mostly use camelCase, string IDs and major-unit JavaScript numbers; inventory is a partial exception with explicit minor-unit fields.
- Rust `Contract` requires `project_id` and uses `base_value_minor`/`value_minor`; legacy `ContractorContract` has `projectName` free text, one `contractorId`, and major-unit `value`.
- Rust `FixedAsset` includes category, cost/salvage/useful-life, accumulated depreciation, project/cost center and acquisition/disposal journal links; legacy `Asset` has major-unit `purchasePrice`/`currentValue`, employee assignment and no depreciation schedule.
- Rust `StockMove` carries source type/id, project/cost center, journal and value minor units; legacy `InventoryItem`/movement DTOs include category, UOM, nature, tracking, use-area, oil/filter specifications and settlement metadata that are not all represented in Rust inventory DTOs.
- Rust `Payment` is generic across contractor/supplier/employee/client parties and allocation targets; legacy `ContractorPayment` is contractor-centric. The adapter must preserve party identity, allocation target and accounting meaning rather than simply rename fields.

**Target decision:** do not expose Rust structs directly as legacy DTOs. Define explicit adapters/versioned API schemas, preserve legacy behavior where required, and convert money exactly once at the boundary.

### 100.4 BFF routing findings

- The catch-all BFF forwards the path unchanged to Rust for prefixes in `RUST_ROUTE_PREFIXES`; it does not translate legacy route names to Rust route names.
- The main legacy domain clients (`contractor-api`, `contract-api`, `contractor-financials-api`, `contractor-compliance-api`, `inventory-api`, `asset-api`, `machinery-ops-api`) still call `/api/*` directly. They do not automatically pass through `/api/bff/*`.
- `src/services/api.ts` uses `/api/bff/*` for selected canonical Rust flows (auth refresh, admin users, cost centers, projects, accounts, expenses and related operations). This is a partial strangler migration, not a completed API migration.
- `RUST_ROUTE_PREFIXES` includes nine prefixes with no matching top-level route in the current Rust router: `/me`, `/procurement`, `/employees`, `/loans`, `/reimbursement`, `/machinery`, `/settings`, `/backup` and `/sync`. Some concepts exist under different prefixes (for example `/auth/me`, `/payroll/employees`, `/payroll/loans`, `/company/settings`), but the BFF does not rewrite these paths.
- Conversely, the Rust procurement paths `/suppliers`, `/purchase-orders`, `/goods-receipts` and `/supplier-invoices` do not have matching BFF prefixes; the current `/procurement` prefix does not match those route paths.
- The current `bff-routing.test.ts` tests prefix-boundary behavior and selected positive routes, but it does not assert that every Rust prefix maps to a registered Rust route or that every Rust route is reachable through the BFF.

**Required A4 action:** generate a route contract from the Rust router/OpenAPI source and make BFF route-prefix tests assert both directions: every BFF prefix must resolve to a registered Rust route (or be explicitly marked planned), and every migrated Rust route must be reachable through the BFF. Add explicit path adapters where legacy and Rust names differ; do not silently route a missing resource to Rust.

### 100.5 OpenAPI completeness

The Rust router currently registers 135 unique paths, while the hand-authored `backend/crates/api/src/openapi.rs` document contains only 12 path entries. Most contractor, contract, payment, procurement, inventory, asset, payroll, project and reconciliation operations are not documented in the published OpenAPI document.

**Required A4 action:** make OpenAPI the authoritative contract for every registered route, including request/response schemas, cookie auth, permission requirements, pagination, error envelope and minor-unit money semantics. Add a CI parity check so registered routes cannot silently exist outside the API contract.

### 100.6 A4 status

A4 has started. This pass establishes the Rust-versus-legacy capability gap and identifies BFF prefix drift and incomplete OpenAPI coverage. Next, map the actual Rust request/response DTOs and permissions for each migrated family, then create the canonical compatibility adapters and route migration sequence.

No application code or API route was changed in this audit pass.


## 101. A4 Rust endpoint permission and scope contract map

The registered Rust handler implementations were inspected for their explicit permission checks and scope helpers.

| Rust route family / handler group | Explicit permission(s) observed | Scope helper observed | A4/A5 implications |
|---|---|---|---|
| Contractor master | `contractors:view`, `contractors:create`, `contractors:edit` | Company-wide project scope | Keep company-wide contractor master policy explicit; map legacy contractor profile permissions. |
| Contractor compliance docs/status | `contractors:view`, `contractors:authorize` | Company-wide project scope | Legacy contacts, bank, document lifecycle, payment authorization and suspend/reactivate operations are not all registered. |
| Contracts | `contracts:create`, `contractors:view` | Create/detail validate project in company; list has no explicit project-dimension helper in the inspected function | Verify list SQL filters and define project visibility consistently; contract rate/variation permissions and routes are absent. |
| Contractor advances | `contractors:advances:create`, `contractors:view` | Create/detail use project dimensions; list has no explicit project-dimension helper in the inspected function | Verify list SQL scope; add update/write-off route and dedicated write-off permission if retained. |
| Claims | `contractors:claims:create`, `contractors:claims:view`, `contractors:claims:approve`, `contractors:claims:reverse` | Create/detail/post/release/reverse use project dimensions and company validation; list/action helpers need SQL-scope verification | Submit, verify, finance review and post currently share `contractors:claims:approve`; split workflow authority to preserve separation of duties. |
| Generic payments | `payments:create`, `payments:view`, `payments:reverse` | Company-wide project scope and project-dimension validation | Map contractor/supplier/employee party and allocation permissions; allocations are supplied during payment creation, with no separate allocation route registered. |
| Inventory | `inventory:view`, `inventory:create`, `inventory:edit`, `inventory:issue`, `inventory:adjust` | Company-wide project scope; issue/adjust validate project dimensions | No separate adjustment approval permission/route is registered; confirm whether adjustment is immediately posted. Define project-scoped warehouse access and add missing category/UOM/transfer/return/valuation APIs. |
| Fixed assets | `assets:view`, `assets:create`, `assets:depreciate`, `assets:dispose` | Company-wide project scope; acquisition/depreciation/disposal validate dimensions | Specific depreciation/disposal permissions are good foundations; asset update, maintenance, logs, custody and attachment routes remain missing. |
| Procurement | `suppliers:view/create/edit`, `procurement:view`, `procurement:purchaseOrders:create`, `procurement:approve`, `procurement:goodsReceipts:create/reverse`, `procurement:invoices:create/post/reverse` | Company-wide project scope; project/cost-center dimensions validated on writes | Distinct approval/post/reverse permissions are a useful target pattern. Add the correct BFF route prefixes and typed client adapters. |

### 101.1 Explicit permission parity decisions

1. Keep action permission, tenant/project scope and record authority as independent checks.
2. Split claim workflow permissions so submit, technical verify, finance review, approve/post, reject/void, retention release and reverse cannot all be performed under one broad `contractors:claims:approve` permission.
3. Preserve dedicated permissions for depreciation and disposal; do not fold them into generic asset edit.
4. Preserve procurement's separate PO approval, GRN reversal and invoice posting/reversal permissions.
5. Decide whether inventory adjustment is a request/approval workflow or a directly posted adjustment. If request/approval is required, register separate create/request and approve actions and retain the immutable decision history.
6. Align generic payment permission checks with party/target type and allocation actions; do not let a general payment permission imply authority over every contractor/supplier claim or payable.
7. Review handlers whose list methods do not call an explicit project-scope helper by inspecting their SQL predicates; absence of a helper alone is not proof of a leak, but the SQL scope must be demonstrated and tested.

**A4 remains in progress.** This permission map is a source-level inventory. The next step is a route-by-route SQL predicate and response DTO review, followed by parity adapters and tests. It does not certify all Rust handlers as secure.


## 102. A4 SQL scope confirmation and response-shape compatibility

### 102.1 List-query scope confirmation

The focused SQL review confirms several Rust list handlers do apply project scope in SQL even where they do not call a standalone scope helper:
- Contract list filters by company and `project_scope.all OR project_id = ANY(project_scope.ids)`; contract detail resolves company ownership and then validates project membership.
- Contractor advance list filters by company, project membership and company-owned cost center; detail validates project/cost-center dimensions.
- Claim list filters by company, project existence, cost-center ownership and the user's project snapshot; claim detail validates the project and every line/deduction cost-center reference.
- Contractor master, payments, inventory master/moves/on-hand, fixed assets and procurement use explicit company-wide scope policy plus company-keyed queries.

This is evidence of the current intended split: project-scoped visibility for project-linked contracts/advances/claims, and company-wide access for selected master, inventory, asset, payment and procurement operations. A5 must still validate the policy against the user's desired role matrix and adversarial tests; this source review is not a full security certification.

### 102.2 Important workflow parity differences

- Rust inventory adjustment is immediately posted: `adjust_stock` validates the quantity/direction, locks the item, checks on-hand, creates the accounting journal and stock movement in one transaction. It does not create a DRAFT adjustment request or a separate approval event.
- Legacy stock UI has a draft adjustment request and approval flow. This is a behavior difference, not a naming difference. Product policy must decide whether the target should retain maker-checker approval; do not silently treat immediate posting as equivalent.
- Rust claim submit, verify and finance-review handlers all check `contractors:claims:approve`, then use a shared helper that checks project scope and state transitions. The transition guard is useful, but the same permission does not preserve the desired separation of duties.
- Rust payment creation accepts allocations in the create request and posts the journal/payment in one transaction. The legacy UI has separate allocation add/remove actions; a compatibility adapter or explicit target workflow is needed if users must allocate after creating a payment.
- Rust fixed-asset depreciation and disposal are posted accounting workflows, whereas legacy asset forms expose purchase/current values and employee assignment. Do not map the new Rust asset register to the legacy asset DTO without a clear conversion and lifecycle adapter.

### 102.3 Response envelope mismatch

- Legacy clients commonly expect `ApiResponse<T>` with `success`, `data`, `error` and `message`, sometimes nesting `PaginatedResponse<T>` inside `data`.
- The Rust Axum handlers commonly return bare JSON arrays or domain objects via `Json<T>`, with errors mapped by the Rust API error layer.
- The BFF catch-all forwards upstream status, body and headers unchanged; it does not normalize the Rust response into the legacy `ApiResponse<T>` envelope.

Therefore, changing a legacy client URL from `/api/resource` to `/api/bff/resource` without also changing its typed DTO/error handling is not a safe migration. Each migrated client needs an explicit adapter or a deliberate new canonical client contract.

### 102.4 A4 next gate

Before any client is switched:
1. agree whether legacy workflows (draft adjustment approval, post-create payment allocation, contract rate/variation editing, contractor compliance lifecycle and machinery/fuel operations) are retained, redesigned or deferred;
2. publish canonical DTOs and error/pagination schemas for the Rust route;
3. implement BFF path mapping and compatibility conversion where required;
4. add contract tests proving request/response shape and authorization parity;
5. only then migrate one UI workflow at a time with browser acceptance and a rollback path.


## 103. A4 actual frontend migration state by service client

The service-client base URLs were checked, not inferred from BFF prefix configuration.

| Client | Base/path behavior | Current migration state |
|---|---|---|
| `src/services/api.ts` | Legacy helper uses `/api`, with selected methods explicitly calling `/api/bff/*` | Partial Rust migration for selected auth/admin, projects, cost centers, accounts, expenses and related flows |
| `src/services/wallet-api.ts` | `API_BASE = "/api/bff"` | Wallet operations use Rust BFF paths; Rust has corresponding `/wallets` routes |
| `src/services/contract-api.ts` | `API_BASE = "/api"` | Legacy Next.js contracts/rates/variations, not Rust |
| `src/services/contractor-api.ts` | `API_BASE = "/api"` | Legacy contractor, machinery, timesheet and fuel-usage routes |
| `src/services/contractor-compliance-api.ts` | `API_BASE = "/api"` | Legacy compliance, contacts, banks, documents and authorizations |
| `src/services/contractor-financials-api.ts` | `API_BASE = "/api"` | Legacy claims, advances, contractor payments, allocations and ledger |
| `src/services/contractor-reports-api.ts` | `API_BASE = "/api"` | Legacy contractor/operations report endpoints |
| `src/services/inventory-api.ts` | `API_BASE = "/api"` | Legacy inventory and machinery-supply routes |
| `src/services/asset-api.ts` | `API_BASE = "/api"` | Legacy assets, maintenance, asset logs and fuel transactions |
| `src/services/machinery-ops-api.ts` | `API_BASE = "/api"` | Legacy machinery assignment/log/downtime/rate operations |
| `src/services/employee-api.ts` | `API_BASE = "/api"` | Legacy `/employees/*` endpoints; Rust employee routes are currently under `/payroll/employees` |
| `src/services/payroll-api.ts` | `API_BASE = "/api"` | Legacy payroll endpoints; Rust uses a different `/payroll/runs`, attendance, advances, loans and payments route structure |
| `src/services/settings-api.ts` | Direct `/api/settings` | Legacy settings route; Rust settings are under `/company/settings` and are not yet wired through this client |

### 103.1 Migration conclusion

- Rust route existence does not imply a frontend workflow has migrated. For the principal contractor, contract, machinery, fuel, inventory and asset clients, the observed base URL is still the legacy Next.js `/api`.
- The BFF prefix list is a routing capability, not a migration record. Only clients explicitly using `/api/bff` are sent through the BFF.
- Wallets are a clear example of a migrated client path. Inventory, assets, contractors, contracts and machinery are not yet migrated merely because matching BFF prefixes exist.
- Procurement has Rust routes but no dedicated service client was found in the inspected service-client inventory; a typed Rust procurement client and UI workflow are still needed.
- Employee and payroll Rust paths require explicit adapters; simply changing the base URL would not work because the path and DTO contracts differ.

**A4 next action:** maintain a migration register at the method level, not just module/prefix level. Each method must state legacy path, Rust path, request DTO conversion, response DTO conversion, permission, scope, idempotency/posting behavior, consuming components and acceptance test.


## 104. A4 wallet BFF migration contract failure

The wallet UI is the clearest currently migrated domain client because `src/services/wallet-api.ts` uses `API_BASE = "/api/bff"`. The client comment describes a legacy-to-Rust adapter, but the actual DTO/path conversion is incomplete.

### 104.1 Request and route mismatches

| UI/client operation | Current client request | Rust contract | Resulting gap |
|---|---|---|---|
| List wallets | `GET /wallets` | Matches `GET /wallets` | Response still needs DTO conversion. |
| List for employee | `GET /wallets?employeeId=...` | Rust query expects `holder_type` and `holder_id` | Filter is ignored; it does not select employee wallets. |
| List transactions | `GET /wallets/transactions?walletId=...` | Rust route is `GET /wallets/{wallet_id}/transactions` | Path mismatch; current Rust route cannot provide the legacy all-wallet filtered/paginated list. |
| Create wallet | Sends `name,type,currency,initialBalance,employeeIds,userIds` | Rust requires `name,wallet_type,holder_type,holder_name`, optional single `holder_id`/`holder_user_id` | Required fields are missing and type semantics differ; create request is not adapted. |
| Update wallet | Sends `name,type,currency,employeeIds,userIds` | Rust accepts `name,notes,status` | Type and membership changes are not applied; update DTO is incompatible. |
| Fund wallet | Sends `amount_minor,description` to `/wallets/{id}/fund` | Rust `FundWallet` body requires `wallet_id`; handler reads the ID from the body and does not extract the route ID | Request omits a required field; route/handler contract is internally inconsistent. |
| Adjust wallet | Sends `amount_minor,description` | Rust accepts those fields plus optional date/cost center/idempotency | Core request shape is compatible; add idempotency and verify response mapping. |
| Transfer wallet | Sends `from_wallet_id,to_wallet_id,amount_minor,description` | Rust expects the same core fields | Core request shape is compatible; add idempotency and verify cross-wallet business rules. |
| Deactivate wallet | `DELETE /wallets/{id}` | Matches Rust route | Response and status mapping still need verification. |

### 104.2 Wallet model semantics do not match

The legacy wallet UI's `type` is one of `CASH`, `BANK`, `MOBILE`, `OTHER`. It supports:
- multiple assigned employee IDs;
- multiple restricted user IDs;
- initial balance at creation;
- employee/user membership lists on read;
- `isActive`, `balance`, and legacy currency display fields.

The Rust wallet model's `wallet_type` is `CUSTODIAL` or `PERSONAL`, with one `holder_type` (`PARTNER`, `EMPLOYEE`, `OTHER`), one optional holder ID/user ID and one holder name. It does not represent the legacy cash/bank/mobile classification or multiple employee/user access grants. Rust creates a wallet GL account and derives its balance from the ledger; initial funding is a separate accounting transaction.

These are different dimensions of the wallet domain, not simple field-name differences. Do not map legacy `CASH` to Rust `CUSTODIAL` or `BANK` to `PERSONAL`; that would change accounting meaning.

### 104.3 Response mismatch and missing tests

- Rust returns snake_case fields such as `wallet_type`, `holder_type`, `holder_id`, `balance_minor` and `status`.
- The UI reads legacy camelCase fields such as `type`, `employees`, `users`, `balance` and `isActive`.
- `wallet-api.ts` only wraps the bare Rust response in `{ success, data }`; it does not convert field names, money units or holder/access relations.
- Existing `tests/api/wallet-transactions.test.ts` tests the legacy Next.js `/api/wallets/transactions` route, not the BFF/Rust wallet client. No corresponding wallet-client BFF contract test was found in the enumerated test tree.

### 104.4 Required remediation before wallet migration is considered complete

1. Decide and model separate wallet dimensions: account medium (cash/bank/mobile/other), custodial/personal ownership/funding semantics, and multi-user/employee access grants.
2. Decide whether initial balance is an opening-balance posting and make creation plus opening posting atomic or idempotently linked.
3. Correct the Rust fund handler to use the route wallet ID or change the route contract consistently; do not require duplicate IDs without a reason.
4. Add an all-wallet transaction query route or explicitly redesign the UI around per-wallet transactions and pagination.
5. Build a typed adapter for wallet list/detail/create/update/fund/adjust/transfer/transactions; convert minor units and response fields explicitly.
6. Add BFF integration tests for every method and the wallet UI browser workflow, including multi-holder access, opening balance, transaction filters, replay and cross-company denial.

**A4 finding:** wallet is not yet a proven successful end-to-end migration despite its BFF base URL. Treat this as a blocking parity defect for the wallet workflow; do not use it as the template for migrating contractor/inventory clients until the contract is corrected and tested.


## 105. A4 method-level inventory of currently BFF-migrated clients

The current BFF-connected methods were separated from legacy direct-`/api` methods:

| Client workflow | BFF methods currently used | Rust target | Assessment |
|---|---|---|---|
| Auth refresh/logout | `POST /bff/auth/refresh`, `POST /bff/auth/logout` | `/auth/refresh`, `/auth/logout` | Cookie rotation and clearing are explicitly proxied; legacy JWT compatibility remains transitional. |
| Company users | `GET/POST /bff/admin/users`, `PATCH /bff/admin/users/:id`, permission GET/PUT/DELETE, legacy identity mapping | `/admin/users`, `/admin/users/:id`, `/admin/users/:id/permissions`, `/auth/legacy-identity-mappings` | Route mapping exists. PATCH also dual-writes the legacy Prisma user and attempts compensation if Rust update fails; preserve reconciliation and failure tests. |
| Projects | list/create/update, project member list/upsert/remove | `/projects`, `/projects/:id`, `/projects/:id/members` | Path and snake_case DTOs align; still requires API/browser contract and scope tests. |
| Cost centers | list/create/update/archive | `/cost-centers`, `/cost-centers/:id`, `/cost-centers/:id/archive` | Path and versioned DTOs align; archive semantics and error contract need integration coverage. |
| Accounts | list for project-expense selectors | `/accounts` | Read path exists; no complete account-management UI migration established by this client. |
| Project expenses | create project expense and read budget variance; account/cost-center selectors | `POST /expenses`, `GET /projects/:id/budget-variance`, `GET /accounts`, `GET /cost-centers` | Rust DTO is snake_case/minor-unit and the client sends that shape. General expense CRUD, bulk, upload and dashboard methods still use legacy `expensesApi` direct `/api` routes. |
| Wallets | list/get/create/update/deactivate/fund/adjust/transfer/transactions | `/wallets` family | BFF-connected but currently contract-incompatible; see Section 104. |
| Contractor, contract, machinery, inventory, asset and fuel | No BFF migration in the corresponding legacy service clients | Rust routes are partial or absent by domain | Still legacy direct-`/api`; do not classify as migrated based on prefix configuration. |

### 105.1 Important mixed-client behavior

- The application has two expense paths: `projectExpensesApi` uses Rust BFF for project expense creation/budget variance, while `expensesApi` still uses legacy Next.js CRUD, pagination, bulk, dashboard and upload routes.
- Wallets use Rust BFF, but the current UI request/response contract does not match Rust.
- Company user updates span Rust canonical identity and legacy Prisma compatibility state. This is an intentional transition bridge, but it is not a distributed transaction; compensation failure is an operational reconciliation case.
- Projects and cost centers are the strongest examples of a typed Rust client using the canonical snake_case/minor-unit DTOs.
- Service-client base URL must be recorded per method where a single service module contains both legacy and Rust methods.

**A4 next action:** add automated contract tests for every BFF method above, including exact path, request schema, response schema and failure behavior. Do not broaden migration until wallet parity is repaired and the current Rust OpenAPI contract is complete.


## 106. A4 wallet persistence-model crosswalk

The database models confirm that the wallet mismatch is structural:

| Legacy Prisma | Rust/PostgreSQL | Compatibility consequence |
|---|---|---|
| `Wallet.type` free-text default `CASH` | `wallet_type` constrained to `CUSTODIAL` / `PERSONAL` | Separate account medium from ownership/funding model; do not map one enum onto the other. |
| `Wallet.balance Float` | Balance derived from wallet GL account and `wallet_transaction.amount_minor` | Preserve ledger-derived balance; convert legacy opening balance through a posted opening journal, never a direct balance write. |
| `Wallet.isActive Boolean` | `status` ACTIVE/INACTIVE/CLOSED | Map state deliberately; CLOSED must not be collapsed to inactive. |
| `WalletEmployee` many-to-many | Single `holder_type` and optional `holder_id` | Rust holder identity is not equivalent to legacy wallet access membership. |
| `WalletUser` many-to-many | Optional single `holder_user_id` | Multi-user restrictions require an explicit wallet access/grant relation and scoped permission checks. |
| `WalletTransaction.amount Float`, `type`, `note` | `amount_minor BIGINT`, `transaction_type`, journal/source/project/cost-center/idempotency fields | Keep the Rust append-only accounting ledger; provide a compatibility DTO for legacy transaction history and pagination. |
| Legacy payroll/expense/cash transaction relations | Rust payment, payroll and wallet journal/source references | Reconcile each legacy source relation to canonical journal/source IDs during migration. |

### 106.1 Target wallet model decision required

The target wallet model should support both dimensions independently:
1. **Account medium:** CASH, BANK, MOBILE, OTHER (or an extensible account-medium catalogue).
2. **Ownership/funding model:** CUSTODIAL versus PERSONAL, with the existing accounting meaning.
3. **Holder identity:** optional partner/employee/other legal holder.
4. **Access membership:** many-to-many employee/user grants with explicit view/use/manage permissions and revocation history.
5. **Opening balance:** posted opening journal and wallet transaction, with idempotent source linkage.
6. **Balance:** derived from posted ledger entries, never a mutable Float field.

This preserves the legacy operational use case while retaining the stronger Rust accounting model. The migration must reconcile legacy wallet IDs, employees/users, type, opening/current balances, transaction history, payroll/expense references and access rules before cutover.

**A4 status:** wallet DTO, route and persistence differences are fully identified. Implementation should wait until this target model is approved and the migration/reconciliation plan is included in A6.


## 107. A4 Rust route-level test coverage gap

The Rust API test tree was enumerated. Current integration tests cover AI chat, claim retention integrity, company settings/import, legacy identity mapping, project scope, session expiry, user lifecycle, permissions and provisioning. The accounting crate also has its accounting integration suite.

For the business route modules central to this plan, the source scan found:
- `wallets.rs`: 0 inline tests;
- `inventory.rs`: 0 inline tests;
- `assets.rs`: 0 inline tests;
- `contractors.rs`: 0 inline tests;
- `procurement.rs`: 0 inline tests;
- `claims.rs`: 5 inline tests across 3 test modules, plus the separate claim-retention integration test.

This is not evidence that those handlers fail; it is a major evidence gap. The legacy Next.js tests do not exercise Rust routes, and the BFF wallet UI currently has no contract test that would catch the mismatches in Section 104.

### 107.1 Required Rust API test sequence

Before migrating any of these workflows, add isolated PostgreSQL HTTP integration suites:
1. Wallet create/list/update/fund/adjust/transfer/transactions, including BFF request/response adapter and opening-balance/membership semantics.
2. Inventory master, receipt/issue/adjustment, negative stock, idempotency, concurrency, transfer/reversal and GL reconciliation.
3. Contractor and contract CRUD, project visibility, compliance gates, rates/variations and multi-party relationships.
4. Claim lifecycle, separation of duties, advance recovery, supply settlement, payment allocation and reversals.
5. Asset acquisition, depreciation, depreciation reversal, disposal and journal reconciliation.
6. Supplier, PO, GRN, invoice match/post/reverse and supplier AP reconciliation.
7. Machinery/fuel once Rust route families exist: assignments, effective-dated rates, logs, downtime, stock issue/usage and contractor settlement.

Each suite must run with `YL_TEST_DATABASE_URL` and `YL_TEST_DATABASE_REQUIRED=1` in CI; missing or unreachable test database must fail CI rather than skip.

**A4 remains open.** The existing API contract is not ready for broad client migration until the request/response adapters and route-level test suites are in place.


## 108. A4 migrated request DTO verification and BFF prefix correction

### 108.1 DTOs verified as aligned

- **Projects:** the BFF client uses `/bff/projects`, `/bff/projects/:id` and `/bff/projects/:id/members`. Its snake_case fields (`contract_value_minor`, `manager_id`, `default_cost_center_id`, `user_id`, `role`) match the Rust project request/response DTOs.
- **Cost centers:** client list/create/update/archive paths match Rust. Update/archive include `expected_version`, and create/update fields (`parent_id`, `is_group`, `status`) match Rust DTOs.
- **Project expense creation:** client sends `expense_date`, `account_id`, `amount_minor`, `currency`, `project_id`, `cost_center_id`, `description`; Rust `CreateExpense` accepts these fields. Budget variance and account/cost-center selector paths also match.
- **Company users:** static BFF routes validate create/update/permission request fields and forward the canonical snake_case contract to Rust. User update also maintains the legacy Prisma compatibility profile with compensating rollback if Rust rejects the update.

These are the current best examples of a working migration pattern: explicit Rust DTOs, matching request names, BFF cookie forwarding, and typed client methods.

### 108.2 Remaining partial behavior in these clients

- Project expenses are only partially migrated: the Rust BFF client covers create and budget variance, while the main expense list/detail/update/delete/bulk/dashboard/upload methods still use legacy Next.js routes.
- The generic `ApiResponse<T>` legacy envelope is not universally returned by the Rust BFF. Some canonical clients correctly expect raw Rust arrays/objects; wallet wraps responses itself. Keep each client contract explicit rather than adding a global wrapper that may break already-correct clients.
- Account selector reads are canonical Rust, but full account administration is a separate API workflow and should not be inferred from the selector endpoint.

### 108.3 BFF prefix code correction

The route prefix list was corrected on this branch:
- Removed nine aliases with no matching top-level Rust route (`/me`, `/procurement`, `/employees`, `/loans`, `/reimbursement`, `/machinery`, `/settings`, `/backup`, `/sync`).
- Added the actual Rust procurement route roots: `/suppliers`, `/purchase-orders`, `/goods-receipts`, `/supplier-invoices`.
- Updated `tests/lib/bff-routing.test.ts` to verify these actual paths and reject unsupported aliases. Existing valid nested roots such as `/auth/me`, `/company/settings`, `/payroll/employees`, `/payroll/loans` and `/wallets/:id/reimburse` remain routed through their actual parent prefixes.

Changes:
- `src/lib/bff-routing.ts` — commit `b6237bb9e8c1b31c67c37d66699e274543411d0a`.
- `tests/lib/bff-routing.test.ts` — commit `f5c32056c7ca74b74b70b656b7469fa23453c168`.

CI branch coverage was also corrected:
- `.github/workflows/frontend-validation.yml` now includes `phase2a/**` on push.
- `.github/workflows/browser-acceptance.yml` now includes `phase2a/**` on push.

The frontend workflow was observed running after the branch-filter correction. Its final result must be checked before this change is considered verified. No local test result is claimed.


## 109. A4 implementation sequence and migration gates

A4 should proceed in this order to avoid switching clients onto incomplete Rust contracts:

1. **Route contract foundation**
   - Generate/complete OpenAPI for every registered Rust route.
   - Add a CI check comparing registered router paths/methods with OpenAPI paths/methods.
   - Keep BFF prefixes aligned with registered routes; the current prefix correction is the first step.
2. **Canonical DTO and error contract**
   - Standardize JSON field naming, pagination, status codes, error codes/details, nullable patch semantics, money minor units and currency.
   - Publish generated TypeScript types or runtime-validated schemas from the canonical OpenAPI document.
3. **Close the already-migrated wallet workflow**
   - Decide the target wallet dimensions and access-membership model.
   - Correct fund path/body, transaction listing, create/update request mapping and response conversion.
   - Add BFF contract and browser tests before calling wallet migration complete.
4. **Complete project-finance client mapping**
   - Split canonical Rust project expense methods from legacy expense CRUD/upload/bulk methods explicitly.
   - Add list/detail/reversal adapters and reconcile old expense fields/attachments to Rust source/journal IDs.
5. **Contractor and contract migration**
   - Define shared Business Partner/contract-party DTOs, rates/variations, compliance/bank/document/lifecycle, claims, advances and payment allocation contracts.
   - Preserve the distinct claim workflow permissions and supply settlement links.
6. **Inventory and supply migration**
   - Add missing categories/UOM, stock transfer/return/consumption/reversal, adjustment approval policy, stock card/valuation/alerts and contractor supply settlement routes.
   - Reconcile moving-average stock value to GL and contractor settlement subledger.
7. **Machinery and fuel migration**
   - Add machinery master/rates/assignments/daily logs/downtime and fuel container/transaction/usage routes.
   - Preserve temporal assignments, rate snapshots and contractor/machinery supply relationships.
8. **Asset migration**
   - Map fixed asset acquisition, assignment/custody, maintenance/logs, depreciation, disposal and attachments into one lifecycle and accounting DTO.
9. **Operational reports and browser cutover**
   - Migrate report DTOs only after source ledgers reconcile.
   - Switch one page/workflow at a time, with Playwright acceptance and a rollback route to the legacy client until sign-off.

### 109.1 A4 exit criteria

A4 closes only when:
- every active frontend method has an explicit legacy path, Rust path, DTO adapter, permission, scope, idempotency/posting rule and consuming component;
- every registered Rust endpoint is represented in OpenAPI;
- every BFF prefix maps to a registered route or is explicitly marked planned and excluded from dispatch;
- all migrated methods have contract tests and the primary workflows have browser tests;
- no client is declared migrated based solely on a base URL or route prefix.

A4 is **in progress**. The wallet contract mismatch is a known blocker, not an approved migration.


## 110. A4 existing BFF client test coverage

The service-client tests were checked to distinguish canonical Rust BFF coverage from legacy service coverage.

| Test file | Client/workflow tested | Coverage result |
|---|---|---|
| `tests/services/projects-api.test.ts` | Rust `projectsApi` | Covers list filters, create DTO, nullable PATCH fields, validation errors and project-member routes. |
| `tests/services/cost-centers-api.test.ts` | Rust `costCentersApi` | Covers list/create, optimistic version on update/archive, stale-version and archive-blocker errors. |
| `tests/services/project-expenses-api.test.ts` | Rust `projectExpensesApi` | Covers integer minor-unit payload, STOP rejection and encoded project budget-variance path. |
| `tests/api/project-expense-panel.test.ts` | Project expense UI | Covers default cost-center submission, WARN display, variance refresh and STOP rejection without false success. |
| `tests/components/projects-page.test.tsx` | Projects page | Covers permission-gated cost-center catalogue loading. |
| `tests/api/wallet-transactions.test.ts` | Legacy Next.js `/api/wallets/transactions` | Does not test the BFF/Rust wallet client. |
| `tests/services/company-wallet.test.ts` | Legacy Prisma `companyWalletService` | Tests initial balance, ledger-derived balance and transfers in the legacy service, not Rust wallet BFF. |
| `tests/services/wallet.service.test.ts` | Legacy employee wallet service | Tests employee advance/return/transfer/deduction, not Rust wallet BFF. |

This confirms the migration test pattern for projects, cost centers and project expenses is sound and should be reused. It also confirms the wallet mismatch in Section 104 is not currently caught by the wallet test suites.

### 110.1 A4 required wallet contract test cases

A new BFF client suite should cover:
- wallet list response mapping to the fields consumed by `WalletsPage`;
- create mapping of account medium, ownership type, opening balance and employee/user access grants;
- update membership replacement/add/remove and version conflict behavior;
- funding request path/body consistency and idempotent replay;
- all-wallet transaction pagination/filtering and per-wallet authorization;
- adjustment and transfer amount conversion, cross-wallet restrictions and replay;
- deactivation/closed-state behavior and no access after membership revocation.

**A4 remains in progress.** Project, cost-center and project-expense BFF clients have meaningful contract tests; wallet is the outstanding migrated-client parity defect.


## 111. A4 method-level legacy client to Rust capability register

The eight main domain service clients were parsed method-by-method. Their current base URL is `/api`, so all methods below remain legacy Next.js calls unless a separate BFF client is explicitly named.

| Client and method families | Rust equivalent today | Migration status |
|---|---|---|
| `contract-api`: contract list/get/create/update/remove; rate list/create/update/delete/approve; variation list/create/decide | `/contracts` list/create/detail only | **Partial** — contract read/create exists; update/remove, rates, rate approval and variations are not registered. |
| `contractor-api`: contractor CRUD/bulk/dashboard/list/financial report; timesheet CRUD/approve/bulk/monthly; fuel usage CRUD/bulk/analysis; machinery CRUD/bulk/types/summaries/rates/financial report | Contractor master CRUD; contracts; advances; claims; generic payments | **Partial / mostly legacy** — contractor master is present; machinery, timesheets, fuel usage, rate tiers and operational summaries have no Rust route family. |
| `contractor-compliance-api`: compliance, lifecycle, contacts CRUD, bank accounts CRUD/verify, documents CRUD, payment authorizations CRUD/revoke | Compliance document add/list/status | **Partial** — no contact, bank, document update/delete, lifecycle or payment authorization parity. |
| `contractor-financials-api`: claims CRUD/void/actions/deductions; advances CRUD/write-off; payments CRUD/allocate/remove/reverse; contractor ledger/outstanding | Claims create/list/get and lifecycle; advances create/list/get; generic payments create/list/get/reverse; reconciliation reports | **Partial** — no claim update/void/deduction route, advance update/write-off, separate allocation add/remove, or contractor ledger/outstanding API. |
| `contractor-reports-api`: statement, aging, retention, advance recovery, deductions, claims/payments, contract summary, utilization, downtime, project cost | GL/financial statements, project P&L, generic reconciliation | **Partial** — no direct parity for most contractor and operational report DTOs. |
| `machinery-ops-api`: assignment list/transfer/update; daily log CRUD; downtime CRUD; fuel variance | No Rust machinery route module | **Not migrated** — no equivalent routes. |
| `inventory-api`: item CRUD; category/UOM/warehouse CRUD; movement list/post/reverse; adjustment request/list/approve; balances/card/reconcile; issue; machinery supplies/installations/settlements/claim attach/remove/consumption report; valuation/alerts | Item CRUD, warehouse list/create, move list, issue, direct adjustment, on-hand | **Partial** — category/UOM, transfer/return/consumption/reversal, draft approval, stock card/reconcile, machinery supply settlement, valuation and alerts absent. |
| `asset-api`: asset CRUD/upload/dashboard; fuel transactions/stock/containers/financial summary/average price; maintenance CRUD; asset logs CRUD/stats | Asset category/list/create/get/register, depreciation runs/reversal and disposal | **Partial** — maintenance, asset logs, assignment, uploads and fuel operations absent; update/delete not registered. |

### 111.1 API path conversion register

Examples of path differences that require explicit mapping rather than base-URL replacement:
- Legacy `/contractor-claims` → Rust `/claims`.
- Legacy `/contractor-advances` → Rust `/contractors/advances`.
- Legacy `/contractor-payments` → Rust generic `/payments`.
- Legacy `/inventory/transactions` → Rust `/inventory/moves`; legacy action route has no exact Rust counterpart.
- Legacy `/machinery-supplies` and `/contractor-claims/:id/supply-settlements` → no Rust counterpart.
- Legacy `/fuel-transactions`, `/fuel-usage`, `/maintenance`, `/asset-logs` → no Rust counterpart.
- Legacy `/machinery/:id/assignments`, `daily-logs`, `downtime`, `fuel-variance` → no Rust counterpart.

### 111.2 Migration policy

- Do not change `API_BASE` from `/api` to `/api/bff` for any of these clients as a blanket migration.
- A method can migrate only when its Rust route exists, request DTO is mapped, response DTO is mapped, permission/scope is equivalent, and all side effects (journal, stock, wallet, settlement, audit) are preserved.
- Where a route is absent, either implement the Rust capability first or explicitly defer the UI method. Never route a legacy endpoint to an unrelated Rust endpoint just because the resource names look similar.


## 112. A4 contractor contract, claim, advance and payment DTO incompatibilities

### 112.1 Contract DTO

Legacy `ContractFormData` includes contract type, free-text project name, payment cycle/cycle amount, contract value, fuel/operator/maintenance responsibilities, downtime chargeability and other operating terms. It also supports rate tiers and variations as child resources.

Rust `CreateContract` requires `contractor_id`, relational `project_id`, `base_value_minor`, title and dates, with retention/advance recovery percentages and currency. Rust `Contract` stores one contractor and one project, but the current route surface does not expose update, rate or variation endpoints.

**Required adapter/design:** preserve operational contract terms and all agreed rate bases/units in contract lines and responsibility records. Resolve free-text `projectName` only through a reviewed migration mapping; do not silently guess a project. Multi-party/JV/subcontract hierarchy is not representable by the current single-contractor DTO.

### 112.2 Claim DTO and workflow

Legacy `ClaimFormData` supports timesheet IDs, manual quantity/unit/rate lines, schedule item IDs, period and notes. Legacy claim lines retain source type, timesheet link, quantity, unit, rate and amount. Deductions have a typed reason and may carry `supplySettlementId`.

Rust `CreateClaim` requires contract/project, period, explicit account-coded lines and account-coded deductions, with all monetary values in minor units. Rust `ClaimLineRequest` has only line number, account, description, amount and cost center. `ClaimDeductionRequest` has the same fields and no deduction type or supply settlement ID.

Consequences:
- Timesheet/schedule evidence and quantity × unit-rate calculation are not represented by the current Rust claim DTO.
- A legacy claim with no manual lines or deductions may not deserialize because the Rust vectors are required and have no `serde(default)`.
- A legacy supply deduction cannot be traced to the originating issue/settlement through the current Rust deduction DTO.
- Legacy action POST carries an action string and optional note/date/amount; Rust uses separate endpoint paths and a narrower action body.
- Legacy supports reject/void and draft update; the current Rust router does not register those equivalents.
- Rust submit, verify and finance review use one broad `contractors:claims:approve` permission, so separation of duties is not preserved yet.

**Required adapter/design:** create claim draft lines from approved timesheets, contract schedule items and manual measured work; retain source IDs, quantity, UOM, rate snapshot and account mapping. Add first-class supply settlement linkage and one-time application. Preserve distinct workflow actions and permissions.

### 112.3 Advance DTO

Legacy `AdvanceFormData` contains contractor, optional contract, major-unit amount, date, per-advance recovery percent, optional wallet and notes. The Rust `CreateAdvance` requires contractor, project, cost center, minor-unit amount and exactly one cash account code or wallet; it accepts contract and idempotency key. Rust recovery percentage is stored on the contract, not the advance DTO.

Consequences:
- Legacy client does not send project or cost center; the adapter must resolve them from a validated contract or an explicit project selection.
- Per-advance recovery percent has no direct Rust field and must not be silently discarded.
- The legacy client does not send the Rust idempotency key field.
- Rust has no advance update/write-off route, while the legacy UI supports recovery-percent update and write-off.

**Required adapter/design:** decide whether recovery policy belongs to contract, advance or both; preserve the effective snapshot on each advance. Require project/cost center explicitly or resolve from a validated contract/default. Add write-off/recovery operations with dedicated permissions and immutable audit.

### 112.4 Payment DTO and idempotency

Legacy `PaymentFormData` contains contractor, optional contract, major-unit amount, date, method, wallet, authorizer and notes. It creates the payment first, then supports separate allocation add/remove operations. The client places an optional idempotency key in the `Idempotency-Key` HTTP header.

Rust `CreatePayment` expects party type/ID, date, total minor units, funding account or wallet, direction, currency/method/reference, project/cost center, an `allocations` array and an optional JSON `idempotency_key`. The Rust handler reads idempotency from the JSON body; it does not extract the legacy header. The Rust allocation array is required by deserialization, while the legacy create DTO does not contain it.

Consequences:
- The current legacy request cannot be forwarded unchanged to Rust.
- The client idempotency header does not activate Rust's JSON idempotency behavior.
- Rust has no separate add/remove allocation endpoints; allocations are created with the payment.
- Rust supports allocations to claims, expenses, payroll and supplier invoices, while the legacy contractor client only allocates contractor claim IDs.
- Generic Rust payment party/funding semantics are broader than the legacy contractor-only payment DTO.

**Required adapter/design:** define a two-stage or single-stage target workflow explicitly. If payment-first/unallocated-then-allocate is retained, add transactional allocation endpoints with row locking and immutable posted allocations; otherwise update the UI to create payment plus allocations atomically. Translate idempotency header to the canonical JSON field or support the header in Rust, and test replay under concurrency.

### 112.5 A4 financial DTO gate

No contractor financial client should be switched to Rust until the canonical DTO preserves:
- contractor, contract, project and cost-center identity;
- measured work/timesheet/schedule evidence and rate snapshots;
- typed deductions and supply settlement source linkage;
- retention, advance recovery and partial release history;
- payment party, funding source, allocations and idempotency;
- minor-unit money and AFN currency;
- workflow state, actor, approval note, posting/reversal journal and audit history.

**A4 remains in progress.** The current Rust finance engine provides strong posting foundations, but its API DTOs do not yet preserve the full legacy contractor workflow.


## 113. A4 BFF routing change CI verification

The branch-specific frontend workflow filter correction is now verified:

- **Frontend validation run 48719723159 — PASS.**
  - Bun dependency installation passed.
  - Prisma client generation passed.
  - Application TypeScript typecheck passed.
  - Test TypeScript typecheck passed.
  - Full Vitest suite passed.
  - Run: https://github.com/alpamish/yakledger/actions/runs/48719723159

- **Browser acceptance run 48719730390 — IN PROGRESS at last check.**
  - Native PostgreSQL installation and disposable E2E database creation passed.
  - SQLx migrations passed.
  - Isolated fixture seeding and boundary verification completed.
  - Rust API and Next.js services started and health checks passed.
  - Playwright dependencies/Chromium installation and Playwright test typecheck passed.
  - Real browser acceptance tests were running; no final result is claimed yet.
  - Run: https://github.com/alpamish/yakledger/actions/runs/48719730390

The BFF route-prefix change and test suite are therefore covered by a successful frontend CI run. Full browser acceptance remains pending.


### 113.1 Browser acceptance final result

**Browser acceptance run 48719730390 — PASS.**
- Native PostgreSQL, isolated database and SQLx migrations passed.
- E2E companies/users/roles/projects seeded and fixture/tenant-boundary checks passed.
- Rust API and Next.js started against the isolated PostgreSQL environment and remained healthy.
- Playwright dependency installation, test typecheck and Chromium installation passed.
- Real browser acceptance tests passed.
- Service logs and Playwright diagnostics were collected/uploaded.
- Run: https://github.com/alpamish/yakledger/actions/runs/48719730390

The BFF route-prefix correction is now verified by both:
- Frontend validation run 48719723159 — PASS.
- Browser acceptance run 48719730390 — PASS.

This verifies the changed routing code/tests and the existing browser acceptance suite on the phase2a branch. It does **not** prove wallet, contractor, inventory, machinery or asset Rust API parity; those clients remain blocked by the DTO/route gaps recorded above.


## 114. A4 wallet funding/reimbursement route-path correction

A small, isolated Rust API contract defect was fixed without attempting to paper over the larger wallet-model mismatch:

- `POST /wallets/{id}/fund` and `POST /wallets/{id}/reimburse` now extract the wallet ID from the route path.
- The body `wallet_id` is optional for backward compatibility. If a caller supplies it, it must equal the path ID; mismatches return validation error.
- The handlers use the route ID for the company-scoped row lock, transaction and replay lookup.
- Added unit tests for body deserialization without a redundant wallet ID, matching body/path IDs and mismatched ID rejection.

Commit: `fc089ac9742a8f782d35fe12a59a4a576f8cef07`.

This fixes the missing-body-ID failure for the current wallet fund client and makes reimbursement routing internally consistent. It does **not** fix wallet create/update/list/transaction DTO or model mismatches in Section 104.

Verification triggered:
- Rust validation run 48720552161 — in progress at last check.
- Browser acceptance run 48720552128 — in progress at last check.

No test result is claimed until both workflows finish.


## 115. A4 inventory request/response DTO mismatch

Legacy `inventory-api` exposes relational master data and construction-specific item semantics:

- Category tree with parent/child, sort order and inherited defaults.
- Unit of measure with code, precision and active state.
- Warehouse type, location and project association.
- Item category ID, base UOM ID, nature, tracking method, accounting treatment, use area, brand/part number, oil specification, filter type and reorder level.
- Billable/free treatment, purchase and sale prices in minor units, default settlement method and machinery compatibility.
- Paginated/search/sort/filter list and a typed `ApiResponse<PaginatedResponse<Item>>` envelope.

Rust inventory currently exposes:
- Item code/name, category and unit as plain strings, inventory role, reorder level, active state and notes.
- Warehouse code/name, project ID, cost-center ID, active state and version.
- Stock movement and on-hand DTOs with quantity, value minor units, journal/source references and project/cost-center dimensions.

The current Rust route set does not register category or UOM endpoints. Its item DTO has no relational category/UOM IDs, tracking/nature/accounting treatment/use-area/brand/oil/filter/billing/compatibility fields. The Rust response is a bare JSON array/object, not the legacy nested `ApiResponse` envelope.

### 115.1 Required target inventory contract

1. Add relational category and UOM masters, preserving category inheritance and UOM precision.
2. Preserve item nature, tracking, accounting treatment, use area and machinery compatibility as explicit typed fields/relations.
3. Preserve billable/free treatment and purchase/sale price snapshots; do not infer sale price from cost.
4. Keep warehouse project/cost-center dimensions relational and same-company validated; map legacy `projectName` only through a reviewed project crosswalk.
5. Provide explicit stock movement commands for receipt, issue, return, consumption, transfer, adjustment and reversal, with idempotency and journal references.
6. Provide stock card, valuation, alerts and contractor-supply settlement DTOs with the same company/project/warehouse filters.
7. Convert the legacy paginated envelope and camelCase fields only in an explicit compatibility client; do not mutate the canonical Rust DTO.

**A4 finding:** Rust inventory has a sounder ledger foundation but is not a field- or workflow-compatible replacement for the legacy inventory client. The full item and warehouse semantics must be preserved in Inventory 2.0.


## 116. A4 fixed-asset and fuel DTO compatibility

Legacy asset/fuel DTOs combine fixed assets, operational machinery/container details, maintenance, usage and employee custody in one client family. Rust separates fixed-asset accounting from inventory/fuel and uses a different lifecycle.

| Legacy concept | Rust representation | Required target mapping |
|---|---|---|
| Asset category enum (vehicle, fuel, furniture, laptop, electronics, machinery, office equipment, other) | Relational asset category with useful life, salvage percent and depreciation method | Map category codes through a reviewed catalogue; preserve operational subtype separately from depreciation class. |
| Purchase date/price/current value | Acquisition date, cost minor, salvage minor, accumulated depreciation and derived net book value | Convert money to minor units; current value becomes derived carrying value, not a mutable client field. |
| Quantity, serial/plate, assigned employee | Serial number and project/cost center; no employee custody/plate relation in FixedAsset DTO | Add custody/assignment history and vehicle/machinery registration fields where required. |
| Fuel type/capacity/location/main container | No corresponding FixedAsset fields; fuel container belongs to separate inventory/fuel domain | Keep fuel container stock separate from capitalized fixed assets and validate any asset/container relationship. |
| Create expense/pay now/wallet | Funding type, cash account or supplier, acquisition journal | Map to one acquisition posting transaction; do not create a second expense if the fixed-asset acquisition journal already records the cost. |
| Maintenance records and costs | No Rust maintenance route/model in the inspected API | Add maintenance work order/history with expense-versus-capitalization policy and atomic asset status update. |
| Asset logs, operator, odometer, engine hours, fuel consumed | No Rust asset-log route/model | Add operational log/custody records, scoped operator and project validation, and immutable approval history. |
| Fuel purchase/transfer/issue and machinery attribution | No Rust fuel transaction/usage route family | Add separate fuel container movement and usage APIs; link usage to machine/contractor and stock source. |
| Asset status ACTIVE/IN_USE/UNDER_REPAIR/SOLD/LOST | Rust fixed-asset lifecycle includes active/disposed accounting state | Preserve operational status separately from accounting disposal status; use sale/loss/disposal events, not hard delete. |
| Depreciation | No legacy depreciation model/API; Rust has straight-line depreciation runs, reversals and disposal posting | Retain Rust depreciation as a new capability; confirm method/useful-life/residual policy and test period close/reversal. |

**A4 decision:** the Rust fixed-asset accounting module should be the accounting source of truth, while the target asset domain must add custody, maintenance, operational logs and fuel links as separate but related workflows. Do not force legacy operational asset fields into the fixed-asset accounting record.


## 117. A4 wallet client idempotency and retry safety

The Rust wallet funding, adjustment and transfer DTOs accept optional idempotency keys, but the current `wallet-api.ts` methods do not send them:
- `fund(id, { amount_minor, description })`;
- `adjust(id, { amount_minor, description })`;
- `transfer({ from_wallet_id, to_wallet_id, amount_minor, description })`.

The wallet UI can therefore retry a request after a timeout without a stable client idempotency key. The backend's optional key does not protect a caller that never supplies one. The transfer service creates distinct keys for its two ledger legs only when a request key is provided.

**Required A4 remediation:** generate one stable operation key per user action, send it in the canonical JSON DTO (or standardize header parsing), preserve it across retries, and test concurrent duplicate requests. For a transfer, derive deterministic distinct leg keys from the same operation key so both legs are idempotent as a pair. Do not generate a new key for each retry.


## 118. Wallet route-ID fix Rust CI result

**Rust validation run 48720552161 — PASS.**
- Workspace metadata validation passed.
- `cargo check --workspace --locked` passed.
- Native PostgreSQL and isolated `yakledger_test` creation passed.
- SQLx migrations passed.
- `cargo test --workspace --locked` passed, including the new wallet path/body contract unit tests.
- PostgreSQL backup/restore drill passed.
- Run: https://github.com/alpamish/yakledger/actions/runs/48720552161

This verifies the `FundWallet`/`ReimburseWallet` route-ID correction compiles and the Rust workspace suite passes against isolated PostgreSQL. Browser acceptance for this backend change and the latest frontend route-prefix parity test are still running.


## 119. A4 exit review and checkpoint closure

### A4 audit exit evidence

The frontend/API mapping audit now includes:
- Recursive Rust router inventory (135 unique paths) compared with the legacy Next.js API families.
- Actual BFF route-prefix and direct-client base URL inspection; nine stale/mismatched prefixes were removed and four real procurement route roots were added.
- Method-level inventory of the eight principal contractor/contract/machinery/inventory/asset service clients.
- Exact DTO and path mismatches for wallet, contractor/contract, claims, advances, payments, inventory and fixed assets.
- Request/response envelope, field naming, pagination and money-unit differences.
- Rust permission/scope helper inventory and the list-query SQL scope confirmation.
- Legacy versus Rust state transitions, idempotency, posting/reversal and workflow gaps.
- Existing BFF client tests, missing Rust route-level tests and browser acceptance evidence.
- A4 migration sequence and acceptance gates.

### A4 unresolved implementation blockers

The audit is complete, but the following are not declared fixed:
1. OpenAPI describes 12 paths while Rust registers 135 unique paths.
2. Wallet create/update/list/transactions DTO and model semantics remain incompatible; only the route-ID issue for funding/reimbursement has been corrected.
3. Contractor/contract/claim/advance/payment clients remain legacy direct-`/api` and have significant DTO/workflow gaps.
4. Machinery, fuel and contractor-supply route families are not registered in Rust.
5. Inventory and asset Rust routes are partial and do not yet preserve all legacy construction workflows.
6. Most Rust business route families still lack HTTP integration suites.

These are now explicit Phase B implementation gates, not undocumented assumptions. No broad frontend client migration is approved by this checkpoint.

<badge color="success">Closed</badge> **A4 — Frontend/API mapping audit complete.**

A4 closure means the route/client/DTO/permission/state/test gaps have been identified and assigned. It does not mean API parity has been implemented. The BFF route-prefix correction and wallet route-ID correction are the only application-code changes made in this A4 pass; all other API compatibility work remains for the implementation phases.

**Phase B remains blocked until A5–A7 and A8 review are complete.**


## 120. A5 complete Rust route-module authorization matrix and exit review

All 17 Rust route modules were enumerated and cross-checked for action permissions, tenant predicates and project-scope policy:

| Rust route module | Current authorization/scope pattern | A5 policy classification |
|---|---|---|
| `accounts.rs` | `accounting:view` plus current-company account/fiscal-year/period queries; create/manage actions have company-wide scope | Company-level reference/master data |
| `ai.rs` | `ai:chat`; conversations/messages constrained by company and authenticated user; project tools delegate to project/finance permission and project-scope checks | User-private assistant history; project data remains separately scoped |
| `assets.rs` | Asset/category/depreciation/disposal actions use company-wide scope and company-keyed rows; project/cost-center dimensions validated on postings | Company-wide asset accounting; project-level operational access remains a policy decision |
| `claims.rs` | Claim list/detail/lifecycle validates company, contract, project and cost-center; action permission is broad for several transitions | Project-scoped financial records; separate workflow authority still required |
| `company.rs` | Company and settings queries bind to authenticated `company_id`; domain permissions are explicit | Tenant-private settings/profile |
| `contractors.rs` | Contractor master/compliance is company-wide; contracts/advances use project dimensions and company/parent predicates | Company-wide party master; project-scoped financial child records |
| `expenses.rs` | Create/detail/reverse validate project dimensions; list filters company and project-scope IDs in SQL | Project-scoped operational expense |
| `health.rs` | Liveness/readiness endpoints have no user permission | Public operational health only; no business data |
| `inventory.rs` | Company-wide master/warehouse/stock scope; movement writes validate project/cost-center dimensions and company-owned references | Company-wide inventory control in current Rust policy; project-scoped warehouse use requires explicit decision |
| `journals.rs` | Company filter plus project-scope filtering across journal lines; detail/reverse validate dimensions | Company-wide finance permission with project-aware record visibility |
| `payments.rs` | Company-wide project scope and company-owned party/funding/target lookups | Company-wide payment authority; allocation target and party permissions remain separate |
| `payroll.rs` | Employee, attendance, advance, loan and payroll actions require company-wide scope | Company-wide HR/payroll policy; project-scoped HR access is not currently supported |
| `procurement.rs` | Supplier, PO, GRN and invoice actions require company-wide scope and validate company-owned parents/lines | Company-wide procurement policy |
| `projects.rs` | Project list/detail/member operations apply company and project membership scope; creation/member management and cost centers have distinct permissions | Project-scoped project data; membership administration separately permissioned |
| `reports.rs` | Financial statements, GL, project P&L and reconciliation endpoints require company-wide scope | Company-wide finance/reporting policy; per-project reporting is not currently exposed to scoped actors |
| `wallets.rs` | Wallet list/detail/transactions/fund/reimburse/adjust/transfer/reverse require company-wide scope and company-keyed rows | Company-wide treasury policy; wallet membership grants are a separate target capability |
| `mod.rs` | Central router registration for all route modules | Route surface is enumerated; BFF prefix alignment is now tested |

### 120.1 A5 findings that remain implementation blockers

The source audit is complete, but the identified security defects and policy gaps remain real:
1. Legacy `buildAccessScope` treats any record grant (including VIEW) as mutation scope in multiple handlers; use distinct read/manage scopes.
2. Generic record-grant listing/revocation lacks consistent owner/manage checks and can expose or mutate grants by arbitrary entity ID.
3. Generic approval queue/action/bulk endpoints are not consistently bound to company/project/record scope.
4. Legacy nested child routes and bulk operations have parent/relationship gaps for timesheets, fuel, machinery supplies, asset logs, maintenance, payments and uploads.
5. Report enrichment and aggregate queries must use the same scope as the source records.
6. Rust currently uses company-wide scope for inventory, assets, payments, payroll, procurement, wallets and financial reports. These restrictions are explicit in code, but the product role matrix must confirm whether any should become project-scoped.
7. Rust application predicates are stronger than the legacy routes, but composite tenant-safe foreign keys are sparse. Migration preflight and composite-FK hardening remain necessary.
8. Claim submit/verify/finance-review currently share a broad permission; workflow separation must be implemented.
9. The complete adversarial authorization matrix in Section 70.7 has not yet been implemented and run against isolated PostgreSQL.

### 120.2 A5 audit closure boundary

A5 has now completed the source-level authorization inventory across the legacy route families and all 17 Rust route modules, documented the five-dimension target policy, identified the legacy view/manage and approval-scope defects, checked major SQL list predicates, and recorded tenant-safe FK candidates.

The remaining items are implementation and runtime verification gates for the new ERP schema, not undiscovered audit scope. They are assigned to Phase B security foundations and the A6 accounting/schema integrity workstream.

<badge color="success">Closed</badge> **A5 — Tenant, project, record and action authorization audit complete.**

Closure does not mean the authorization defects have been fixed. Phase B remains blocked until A6–A7 and A8 review are complete, and the A5 security matrix must be implemented before production release.


## 121. A6 reconciliation and chart-of-accounts deep review

The accounting source review confirms that the posting engine is strong, but the current full reconciliation and default account-role mapping are not yet sufficient for the construction supply lifecycle.

### 121.1 Historical `as_of` is not applied

`full_reconciliation(conn, company_id, as_of)` returns the requested `as_of` date, but the underlying GL and subledger queries do not use it:
- `account_balance` sums all journals with status POSTED/REVERSED and has no posting-date cutoff.
- Supplier/contractor/retention/salary payable queries read current invoice/claim/payroll paid and released balances.
- Employee loan and contractor/employee advance queries read current balance/recovered amounts.
- Wallet reconciliation sums current wallet transactions.
- `as_of` is only copied into the response object.

Therefore the endpoint is a current-balance reconciliation labelled with a date, not a historical as-of reconciliation. Historical period close needs either immutable dated subledger events/balance snapshots or reconstructible event-ledger queries with an as-of cutoff on both GL and subledger sides.

### 121.2 Reconciliation coverage is incomplete

The current `full_reconciliation` includes supplier payable, contractor payable, retention payable, salary payable, employee loans, contractor/employee advances and active wallets. It does not reconcile:
- inventory stock-move value against inventory GL;
- GR/IR clearing against received-but-not-invoiced quantities/value;
- contractor receivable against credit/recoverable material and fuel issues;
- supply settlement balance/status against claim deductions and contractor AP;
- payment allocation totals against paid claim/invoice balances and cash/bank/wallet GL;
- machinery/fuel usage cost against fuel stock movement and related contractor supply/claim records;
- fixed-asset cost and accumulated depreciation subledger against fixed-asset GL;
- closed/inactive wallet balances (wallet reconciliation currently selects ACTIVE wallets only).

The `as_of` and missing subledger coverage must be addressed before the reconciliation report can be used as a period-close control.

### 121.3 Silent omission of missing advance account roles

`reconcile_advances` resolves contractor and employee advance account roles with `.await.ok()`. If a role mapping is missing or invalid, the corresponding reconciliation line is silently omitted rather than reporting a configuration error. A full reconciliation could therefore report `reconciled = true` while a required subledger was not checked.

**Required correction:** required roles must fail closed with an explicit configuration error. Optional subledgers must be declared in a versioned reconciliation policy and reported as “not configured”, never silently omitted.

### 121.4 Default account-role mapping conflicts

The seeded chart and `seed_role_defaults` reveal:
- Account 1110 is named “Contractor advances”.
- Both `contractor_receivable_account_id` and `contractor_advance_account_id` are seeded to account 1110.
- `AccountRole::ContractorReceivable` and `AccountRole::ContractorAdvance` are distinct role names but resolve to the same GL account.
- `ExpensePayable` is currently seeded to the supplier AP account (2002); confirm whether this is an intentional shared payable control or should be a separate expense payable role/account.
- Account 1100 is generic accounts receivable, while the contractor receivable role points to 1110.

This prevents the chart from clearly distinguishing contractor advances from recoverable contractor supplies/sales. Before enabling material/oil/filter sales or recoverable issues, define separate roles and subledgers for contractor receivable, contractor advance and recoverable supply clearing.

### 121.5 Accumulated depreciation normal-balance inconsistency

- Seed account 1310 “Accumulated depreciation” is created with root type ASSET.
- The chart seeding helper derives normal balance from root type, so every ASSET account receives DEBIT normal balance.
- `AccountRole::AccumulatedDepreciation.root_type()` currently classifies the role as EXPENSE, and `normal_balance()` therefore returns DEBIT.
- Accumulated depreciation is a contra-asset with a credit normal balance. The account root type, role root type and normal-balance metadata are inconsistent.

Correct this through an explicit contra-asset/account-role rule and a chart migration/reseed policy. Do not simply change a live account's root type without checking existing journal lines and financial statement presentation.

### 121.6 Supply accounting roles still missing

The current role catalogue has `BILLABLE_FUEL_INCOME`, but no general roles for:
- materials/oils/filters/spares sales revenue;
- cost of goods sold for contractor material sales;
- recoverable contractor supply receivable/clearing;
- settlement clearing between issue and claim deduction;
- contractor-owned/assigned machinery fuel cost versus company machinery fuel cost;
- returnable asset custody (which should be a custody register, not a receivable or expense at handover).

Do not reuse fuel-only income as a general materials-sales policy. The COA and posting matrix must explicitly represent free issue, cash sale, credit sale, recoverable issue, work deduction, return and returnable custody.

### 121.7 Existing accounting test coverage boundary

The current reconciliation integration test exercises a cash expense and employee loan. It does not prove supplier invoice/GRN, contractor claim/payment/retention, advance recovery, wallet, inventory, GR/IR, fuel or contractor supply reconciliation. The employee-loan lifecycle test is useful, but it is not a cross-domain posting suite.

**A6 required acceptance:** every source workflow must be tested at initial posting, partial settlement, full settlement, reversal, replay and concurrent duplicate attempt, with both subledger and GL balances asserted after each state transition.


## 122. A6 accounting acceptance matrix and exit review

### 122.1 Required posting matrix

| Business event | Required accounting treatment | Reconciliation invariant |
|---|---|---|
| Supplier GRN | Dr inventory; Cr GR/IR | Received-not-invoiced quantity/value equals GR/IR |
| Supplier invoice | Dr GR/IR for matched receipt or configured expense; Cr supplier AP | Posted invoice payable equals supplier AP subledger |
| Supplier payment | Dr supplier AP; Cr cash/bank/wallet | Payment allocations equal paid invoice amounts and funding GL |
| Free company stock issue | Dr project cost; Cr inventory | Stock movement value equals inventory GL reduction and project cost |
| Direct cash material sale | Dr cash/bank; Cr sales revenue; Dr COGS; Cr inventory | Cash/revenue and inventory/COGS agree to sale document |
| Direct credit material sale | Dr contractor receivable; Cr sales revenue; Dr COGS; Cr inventory | Contractor receivable equals open credit-sale subledger |
| Recoverable supply issue | Dr recoverable supply receivable/clearing; Cr inventory | Open issue settlement balance equals recoverable-supply control account |
| Supply deducted from posted claim | Dr contractor AP; Cr recoverable supply receivable/clearing | Claim deduction and issue settlement close exactly once; contractor payable is reduced |
| Return of issued material | Reverse original treatment using original cost/quantity and linked source | Stock, settlement and GL restore the exact remaining value |
| Returnable asset custody | Custody/issue register only; no expense/receivable at handover | Custody register reconciles to items on loan; loss/damage posts separately |
| Contractor claim | Dr project cost/expense; Cr contractor AP; separate retention and advance recovery lines | Claim payable, retention and advance subledgers reconcile to GL |
| Contractor payment | Dr contractor AP; Cr funding source | Allocation sum equals payment; no over-allocation or duplicate payment |
| Employee payroll | Dr salary expense; Cr salary payable; payment clears payable | Payroll run, employee balances and salary payable reconcile |
| Asset acquisition | Dr fixed asset; Cr cash/bank/AP | Asset cost register equals fixed-asset GL |
| Depreciation | Dr depreciation expense; Cr accumulated depreciation | Depreciation schedule and accumulated depreciation agree to GL |
| Asset disposal | Clear cost and accumulated depreciation; recognize proceeds/gain/loss | Disposal register and fixed-asset GL reconcile |

### 122.2 A6 mandatory test scenarios

For each row above, test:
- normal posting and source-document idempotent replay;
- partial settlement/allocation and final settlement;
- full reversal and double-reversal rejection;
- concurrent duplicate post/approve/pay/reverse;
- failed posting rollback across source row, stock, wallet, journal, audit and outbox;
- project/cost-center dimension validation and cross-company parent rejection;
- as-of date before/after each event, proving historical reconciliation is genuinely time-bounded.

### 122.3 A6 exit evidence

The accounting audit now contains:
- source-verified stock, procurement, claim, payment, advance and fixed-asset posting flows;
- account-role catalogue and seed mapping review;
- identified contractor receivable/advance role collision and accumulated depreciation normal-balance inconsistency;
- current reconciliation coverage and historical `as_of` defect;
- missing inventory/GRIR/contractor-supply/asset reconciliation lines;
- legacy and Rust test coverage boundaries;
- explicit accounting treatment matrix for all required contractor supply modes;
- named cross-domain acceptance scenarios.

### 122.4 A6 unresolved implementation blockers

The following remain implementation work and are not declared complete:
1. Approve a distinct COA/subledger policy for contractor advances, contractor receivables and recoverable supplies.
2. Correct accumulated depreciation contra-asset classification and normal balance through a reviewed chart migration.
3. Decide whether expense payable and supplier AP share one control account or require separate roles.
4. Add missing supply revenue/COGS/recoverable clearing roles and posting workflows.
5. Make reconciliation historical as-of and add inventory, GR/IR, contractor receivable/settlement, payment-allocation and fixed-asset subledgers.
6. Remove silent role omission and include inactive/closed wallet balances according to a documented close policy.
7. Add isolated PostgreSQL integration tests for every row in the posting matrix, including concurrency and reversal.

<badge color="success">Closed</badge> **A6 — Posting, accounting and reconciliation audit complete.**

A6 closure means source flows, account-role conflicts, reconciliation gaps and required posting treatments are documented. It does not mean the COA decisions, missing workflows, reconciliation fixes or cross-domain tests have been implemented. Those remain Phase B implementation gates. Phase B remains blocked until A7 and A8 review are complete.


## 123. A7 final user-confirmed business requirements crosswalk

The 19 confirmed requirements are carried forward as product acceptance requirements. “Current evidence” describes the legacy/Rust state; it does not reduce the target requirement.

| # | Confirmed requirement | Current implementation evidence | Target model/API capability | Planned phase | Acceptance coverage |
|---:|---|---|---|---|---|
| 1 | Unified identity for individuals and companies | Legacy contractor and supplier identity is fragmented; Rust has separate contractor/supplier records | Shared `BusinessPartner` identity with person/company subtype, contacts and immutable source references | B | BP-001, BP-002 |
| 2 | One party may be both contractor and supplier | Legacy supplier/vendor fields are often free text; Rust has separate supplier and contractor tables | Independent party roles over one partner; role-specific status, compliance and permissions | B | BP-001 |
| 3 | Eight contractor categories: construction, machinery, materials, plants, transport, property, services, other | Legacy categories are not a unified typed catalogue; Rust contract does not carry this category model | Versioned category catalogue and typed contractor role classification | B | CTR-004 |
| 4 | Multi-level subcontract hierarchy | Legacy contract has one contractor and free-text project; Rust contract has one contractor/project | Parent/child contract links, parent party, subcontractor party, scope and effective dates; cycle prevention | C/D | CTR-001 |
| 5 | Fixed price, unit rate, hourly/daily/monthly, milestone and mixed contracts | Legacy has selected types/rates/schedules; Rust has a basic contract record without full rate/variation endpoints | Contract type + multiple typed contract lines, rate schedules, milestones, mixed pricing and immutable approved snapshots | C | CTR-002, CTR-003 |
| 6 | Labor-only execution where the company supplies resources | Existing timesheet/manual claim flows provide partial work evidence; no complete responsibility matrix | Contract line execution mode (labor-only/company-supplied/contractor-supplied) and responsibility allocation | C/D | CTR-002, INV-002 |
| 7 | Units m³, m², ton, meter, day, hour and fixed | Legacy has UOM catalogue; Rust item unit is a plain string | Relational UOM catalogue with precision, dimension and conversion policy; contract measurement lines reference UOM IDs | C/F | CTR-002, INV-001 |
| 8 | Material issue, return, consumption, waste and reconciliation | Legacy inventory has receipt/issue/return/consumption/transfer/adjustment; Rust has partial movement/issue/adjustment | Immutable stock ledger with explicit movement types, source links, waste reason, return lineage and valuation | F | INV-002, INV-003 |
| 9 | Multiple parties per contract | Legacy `contractorId` is singular; Rust `CreateContract` also has one contractor | Contract-party relation with party role, responsibility, scope and effective dates | C | CTR-001 |
| 10 | Responsibility allocation per contract line | Not represented as a complete relational model in the legacy or current Rust contract DTO | Contract line party/responsibility assignments with measurable quantities and allocation basis | C/D | CTR-002 |
| 11 | Configurable guarantees | No complete guarantee lifecycle is evidenced in current routes | Guarantee type, amount/percentage, beneficiary, issuer, validity, claim/expiry/release and accounting treatment | C/G | CTR-003 |
| 12 | JV/consortium | No unified JV/consortium contract-party model in legacy/Rust routes | JV entity/participation relation with members, lead party, share basis and responsibility; advanced distribution rules later | C/I | CTR-001 |
| 13 | Multiple machinery per contractor; optional machine attribution | Legacy allows multiple machine rows assigned to a contractor but only one current contractor pointer per machine; Rust has no machinery routes | Temporal many-to-many contractor/machinery assignments, contract/project context and optional machine attribution per work/supply record | E | MCH-001, MCH-002 |
| 14 | Fuel from fuel stock; oils/materials from warehouse | Legacy has separate fuel transactions and inventory; cross-domain linkage is incomplete; Rust has inventory but no fuel routes | Separate fuel-container stock and warehouse stock, shared movement/valuation controls, machine/contractor source linkage | E/F | FUEL-001, INV-002 |
| 15 | Free and chargeable/recoverable issues | Legacy supports free/deductible supply paths and fuel settlements; Rust has no contractor-supply API | Explicit treatment enum and settlement lifecycle per issue | F/G | SUP-001 |
| 16 | Oils/materials can be sold, deducted later or issued free | Legacy has selected billable/free inventory and machinery-supply behavior; no unified accounting policy | Direct cash sale, credit sale, recoverable issue, work deduction, free issue and return as distinct commands | F/G | SUP-001, FIN-001 |
| 17 | Fuel/oils/materials/assets may be provided to subcontractor with optional deduction | Legacy supports some fuel/material settlement and asset assignment, but no unified subcontractor custody/supply lifecycle | Supply issue/settlement relation to subcontract party and contract; returnable asset custody separate from consumable stock | E/F/G | SUP-001, AST-001 |
| 18 | Direct sale, recoverable supply, work deduction, free issue and returnable asset are distinct | Legacy stores overlapping billing/settlement flags; Rust has no general supply treatment model | Distinct transaction types, journal mapping, source links, status transitions and reversal rules | F/G | SUP-001, FIN-001, AST-001 |
| 19 | No Qaisar-Laman hardcoding; advanced project allocation later | Current project example is business context only | Generic project/contract/party/share model; project-specific allocations are configuration/data, never code branches | C/I | CTR-001, ARCH-001 |

### 123.1 Generic Qaisar-Laman allocation validation scenario

Use the following only as a generic acceptance fixture, never as a hardcoded project rule:
- Main contractor: Aria Khan.
- User's company participation in the whole project: 50%.
- Subcontractor B receives 5% of the whole project, equivalent to 10% of the user's 50% participation.
- User's company retains 45% of the whole project.

Expected model:
- Store the main contractor relationship and the user's company participation at the project/contract level.
- Store subcontractor B as a child contract party with a 10% share of the parent company's 50% scope (effective project share 5%).
- Retain 45% as the user's company's un-subcontracted scope.
- Keep the share basis explicit: project total, parent participation or contract-line quantity/value.
- Do not automatically turn a scope share into earned revenue, a certified quantity, a claim or a payment. Measurement, approval, claim posting and payment remain separate financial events.

Acceptance test: create a different project with different parties and shares and prove the same model works without code changes.

### 123.2 Cross-cutting business rules

These confirmed rules sit alongside the 19-item crosswalk:

| Rule | Required behavior | Acceptance test |
|---|---|---|
| Contractor receivable adjustment | If the calculated receivable is below AFN 1,000, including a negative result, adjusted amount is 0; at AFN 1,000 or above, preserve the calculated amount unchanged | FIN-002: test negative, 0, 999, 1,000 and above-boundary values |
| Payroll attendance | Sick/half-day attendance counts as 50%; holiday/off counts as 100%; monthly salary calculation uses a 31-day divisor | PAY-001: full month, 30/31-day month, sick, half-day, holiday and off cases; no double deduction |
| Currency | AFN is the default company currency; all stored/posting amounts use integer minor units or explicitly defined decimal scale | FIN-003: conversion, rounding, overflow and report totals |
| Localization | Formal Dari, RTL/Vazirmatn and English/LTR; all operational PDFs and reports must preserve layout and numeric formatting | UX-002: 42 required Dari/RTL PDF outputs plus screen/browser snapshots |
| AI assistant | Bottom-right chatbot dialog/icon, not a separate page; read-only data queries only for authorized users; no write action from AI | UX-003/SEC-001: role-gated query, read-only enforcement and audit trail |

### 123.3 Deferred complexity without blocking the foundation

- Advanced multi-tier project allocation, certification and settlement waterfall are sequenced to Phase I.
- The foundational model in Phase C must already support multiple parties, parent/child contracts, share basis and line responsibility so Phase I does not require destructive schema redesign.
- Simple contract creation, measurement, claim and payment workflows should remain usable without configuring advanced JV/subcontract allocations.
- The example project and named parties must exist only as test fixtures or imported business data, not application constants.


## 124. A7 additional acceptance IDs for cross-cutting requirements

The following acceptance IDs complete the crosswalk references in Section 123:

| ID | Requirement | Minimum acceptance |
|---|---|---|
| CTR-004 | Contractor category catalogue | Exactly the eight required categories are available as typed catalogue entries; category can be extended by configuration; no category-specific code branch; individual/company partners may hold multiple roles. |
| ARCH-001 | Generic project and subcontract share allocation | Reproduce the Qaisar-Laman example as data; then create a second unrelated project with different shares and parties and get correct parent-relative/effective project shares; scope share never auto-posts earned revenue or payment. |
| FIN-002 | Contractor receivable threshold | Calculated result -1, 0, 999 → adjusted 0; 1,000 → 1,000; values above 1,000 remain unchanged; AFN minor-unit rounding is explicit. |
| PAY-001 | Payroll attendance policy | Sick/half-day = 50%; holiday/off = 100%; 31-day divisor; test 30-day/31-day month, absence, half-day, holiday/off, overtime and no double deduction. |
| FIN-003 | AFN monetary precision | Integer minor-unit storage/posting; explicit AFN currency; conversion round-trip, rounding, large values, negative values and report aggregation are deterministic. |
| UX-002 | Dari/RTL PDF/report outputs | All 42 required PDF/report outputs render in formal Dari with Vazirmatn, correct RTL ordering, tables, totals, page breaks, AFN values and selectable text; English/LTR counterpart remains correct. |
| UX-003 | AI assistant dialog | Bottom-right chatbot icon/dialog; only authorized users can read permitted company/project data; no write tools; no access to out-of-scope records; query and result are audited. |

These IDs are part of the release acceptance register and must be added to CI/browser or document-rendering suites before release.


## 125. A7 exit review and checkpoint closure

### A7 exit evidence

- All 19 confirmed requirements are mapped to target entities/capabilities, implementation phases and acceptance IDs.
- The Qaisar-Laman/Aria Khan example is explicitly a test fixture and data configuration, not a code constant.
- The subcontract share calculation distinguishes whole-project share from parent-relative share and separates scope from earned/certified/payment amounts.
- Cross-cutting contractor receivable, payroll attendance, AFN precision, Dari/RTL PDFs and AI assistant requirements have dedicated acceptance IDs.
- Advanced project allocation is deferred to Phase I without preventing the foundational contract model from supporting multi-party/JV/subcontract relationships.
- The current legacy/Rust evidence is distinguished from target behavior; no missing feature is marked implemented simply because it appears in the target plan.

### A7 remaining implementation work

The requirements are approved as the planning baseline, but the actual schema, API, UI, reports, PDFs and tests must be implemented in the assigned phases. The acceptance IDs in Sections 97 and 124 are mandatory release gates.

<badge color="success">Closed</badge> **A7 — User requirements crosswalk complete.**

A7 closure means every confirmed requirement has a target disposition and test. It does not mean the features are implemented. A8 final architecture review and approval is the remaining Phase A checkpoint; Phase B remains blocked until A8 passes.


## 126. Final CI verification for A4 routing and wallet path changes

All CI workflows triggered by the A4 application-code changes have completed successfully:

- **Frontend validation 48720959944 — PASS:** application TypeScript, test TypeScript and full Vitest suite, including the dynamic BFF-prefix-to-Axum-router parity test.
  https://github.com/alpamish/yakledger/actions/runs/48720959944
- **Rust validation 48720552161 — PASS:** workspace metadata, `cargo check --workspace --locked`, isolated PostgreSQL, SQLx migrations, `cargo test --workspace --locked`, PostgreSQL backup/restore.
  https://github.com/alpamish/yakledger/actions/runs/48720552161
- **Browser acceptance 48720552128 — PASS:** isolated PostgreSQL and migrations, E2E fixtures, Rust API/Next.js health, Playwright typecheck, Chromium and real browser acceptance tests.
  https://github.com/alpamish/yakledger/actions/runs/48720552128

The BFF prefix correction and wallet route-ID correction are therefore CI-verified on this branch. The broader wallet model/client DTO mismatch and the other API parity gaps remain documented and are not implied to be fixed.


## 127. A8 final architecture review and Phase B approval

### 127.1 Architecture review result

The reviewed architecture is coherent and supports the confirmed requirements without hardcoding the example project. The remaining issues are implementation gates with clear ownership and phase placement; none requires returning to a single-contractor/single-project legacy design.

**Decision: approve Phase B — Business Partner and Contractor foundation, with the guardrails below.**

### 127.2 Approved architecture baseline

1. **Project boundary:** YakLedger / YakLedger + NextErp remains a separate product and codebase from YakAssist. No YakAssist database, runtime or implementation assumptions are imported.
2. **Application stack:** Next.js frontend, Rust/Axum backend, PostgreSQL/SQLx as the target data platform. Prisma remains operational as a compatibility layer until Rust/API parity and migration verification are demonstrated.
3. **Legacy database:** `custom.db` is only a legacy source for selective, sanitized import/reconciliation. It is not the final database, schema baseline or runtime database.
4. **Identity:** create a company-scoped Business Partner identity for an individual or company; contractor, supplier and other capabilities are independent roles over that identity. Never auto-merge financially active or ambiguous legacy records.
5. **Contract model:** contracts support multiple parties, parent/child subcontract relationships, typed lines, measurement/rates, responsibility, guarantees and JV participation. Parent-relative and whole-project share bases are explicit.
6. **Work versus finance:** scope share, measured work, certification, claim posting, payable and payment are separate events. A percentage allocation never automatically creates earned revenue or payment.
7. **Inventory/fuel/assets:** consumable stock, fuel-container stock, fixed assets and returnable custody are distinct but linked domains. Direct sale, free issue, recoverable issue, work deduction and returnable custody have separate accounting treatments.
8. **Accounting:** immutable journal/source links, integer AFN minor units, idempotent posting, compensating reversals and subledger-to-GL reconciliation are mandatory. COA roles must be corrected before new supply posting is enabled.
9. **Authorization:** company membership, project scope, record authority, exact action permission and workflow authority remain independent dimensions. Composite tenant-safe foreign keys and scoped child relationships are required.
10. **Localization:** formal Dari/RTL with Vazirmatn and English/LTR; the required PDF/report set is a release acceptance gate.
11. **AI assistant:** bottom-right dialog/icon, permission-gated read-only data access, no AI-originated write action, audited query/result.
12. **Testing and operations:** isolated native PostgreSQL, SQLx migrations, `YL_TEST_DATABASE_URL`, required-database CI mode, Playwright browser acceptance. No Docker is introduced.

### 127.3 Phase B approved scope

Phase B is limited to the Business Partner and Contractor foundation:

- B1: canonical Business Partner schema for person/company identity, company ownership, status, code and immutable audit metadata.
- B2: partner role assignments for contractor and supplier, allowing one partner to hold both roles without duplicate identity.
- B3: contractor category catalogue with the eight confirmed categories; contractor-specific profile fields remain in a role/profile table, not the shared identity row.
- B4: contacts, addresses, private bank-account references and document metadata with masking, verification and access policy.
- B5: legacy source-link tables for contractor/supplier IDs and a sanitized importer/reconciliation workflow; ambiguous or financially active matches require manual resolution.
- B6: scoped Rust CRUD/search APIs and simple Next.js screens using canonical DTOs; no new broad UI framework or separate AI page.
- B7: composite company-safe relationships, permission tests, duplicate/replay tests, migration rollback tests and Playwright acceptance.

### 127.4 Phase B non-goals and hard gates

- Do not build the full contract/rate/variation engine in Phase B; that is Phase C.
- Do not enable material/fuel contractor settlement posting until A6 COA roles and reconciliation policy are approved and tested.
- Do not switch the legacy wallet UI to Rust until the wallet medium/ownership/access model, DTO adapter and tests are complete.
- Do not implement machinery/fuel workflows before Phases E/F.
- Do not run the `custom.db` importer against production or mutate the source database.
- Do not delete legacy Prisma models/routes until data and behavior parity is proven.
- Do not merge PR #1 or change its branch/head.
- Do not add Docker.

### 127.5 Required decisions carried into implementation

The following defaults are adopted for design, with finance/security review required before their relevant posting/release gates:
- Contractor advances and contractor receivables/recoverable supplies must have distinct subledger meaning and account-role mapping.
- Accumulated depreciation is a contra-asset with credit normal balance.
- Expense payable and supplier AP sharing one control account must be an explicit accounting policy, not an accidental seed alias.
- Wallet account medium (cash/bank/mobile/other), custodial/personal ownership, holder identity, multi-user access and opening-balance journal are separate dimensions.
- Company-wide versus project-scoped access for inventory, assets, treasury, payroll, procurement and reports must be decided per role before enabling project-level access.

### 127.6 A8 exit

- A1–A7 audit checkpoints are closed.
- Architecture boundaries, target entities, implementation sequencing, security model, accounting gates, legacy migration policy and acceptance tests are recorded.
- The Phase B scope and non-goals are explicit.
- Current CI for A4 route and wallet-path changes passed (frontend, Rust and browser acceptance).

<badge color="success">Approved</badge> **A8 — Final architecture review complete. Phase B is approved with the gates in Sections 127.3–127.5.**

This approval authorizes the Phase B foundation work only. It does not authorize production migration, PR #1 merge, broad legacy client cutover or financial posting before the relevant acceptance gates pass.


## 114. Wallet funding/reimbursement route contract correction and CI verification

The Rust wallet route contract was corrected on this branch in commit `fc089ac9742a8f782d35fe12a59a4a576f8cef07`.

- `FundWallet.wallet_id` and `ReimburseWallet.wallet_id` are now optional for compatibility; clients no longer need to duplicate the wallet ID already present in the URL.
- Both handlers extract `Path(path_wallet_id)` and use that route ID as the authoritative wallet identifier.
- A shared resolver rejects a body `wallet_id` that conflicts with the route ID, preventing a body/path mismatch from redirecting the operation to another wallet.
- Added unit tests for body omission, matching IDs and mismatched IDs.

**Verification — both workflows passed on the wallet fix commit:**
- Rust validation run **48720552161 — PASS**: workspace metadata, `cargo check --workspace --locked`, isolated PostgreSQL creation, SQLx migrations, `cargo test --workspace --locked`, and PostgreSQL backup/restore drill all passed.
- Browser acceptance run **48720552128 — PASS**: disposable PostgreSQL and SQLx migrations, isolated Argon2 fixtures and tenant-boundary checks, Rust API/Next.js startup and health checks, Playwright typecheck/Chromium, and real browser acceptance tests all passed.
- Rust run: https://github.com/alpamish/yakledger/actions/runs/48720552161
- Browser run: https://github.com/alpamish/yakledger/actions/runs/48720552128

This closes the narrow wallet funding/reimbursement path/body mismatch. It does **not** close wallet migration as a whole: create/update, transaction-list mapping, funding account semantics, access grants, adjustment/transfer behavior and complete UI DTO parity remain to be reconciled and covered by BFF contract tests.


## 115. Wallet UI contract review — migration remains blocked

A direct comparison of `src/services/wallet-api.ts`, the wallet page, the legacy Next.js wallet routes and Rust `routes/wallets.rs` shows that the funding/reimbursement path fix is only a narrow correction. The wallet resource models still differ materially.

### 115.1 Legacy UI contract

The existing company-wallet UI expects:
- wallet types such as cash/bank;
- `isActive`, major-unit `balance`, employee and user assignment collections;
- create/update operations that maintain employee/user access grants;
- a global transaction list with filters, search and pagination;
- funding, adjustment and inter-wallet transfer.

The legacy route layer enforces wallet-level user access before get/update/fund/adjust/transfer and filters the global transaction list to the caller's allowed wallet IDs.

### 115.2 Current Rust contract

Rust wallet types are `CUSTODIAL` and `PERSONAL`, with holder type/ID/name and a separate GL account. Rust currently provides:
- company-wide list/create/get/update/deactivate;
- path-scoped fund, reimburse, adjust and transaction list;
- transfer between two wallets;
- no employee/user access-grant API or per-wallet access table in this route family;
- no global filtered/paginated transaction-list endpoint.

The Rust route registration confirms the transaction path is `GET /wallets/{id}/transactions`, not `GET /wallets/transactions`.

### 115.3 Client mismatches

- `walletApi.listForEmployee` sends camelCase `employeeId`; Rust `WalletQuery` accepts snake_case `holder_id` and holder type, not the legacy employee selector.
- `walletApi.create` forwards `name/type/initialBalance/employeeIds/userIds`; Rust requires `wallet_type/holder_type/holder_name` and does not implement initial balance or access grants in that DTO.
- `walletApi.update` forwards `isActive`; Rust expects `status` and has no membership replacement.
- `walletApi.transactions` calls a non-existent global Rust route and expects a paginated result; Rust exposes only per-wallet unpaginated rows.
- `walletApi.fund` and `walletApi.adjust` translate major units to minor units correctly, but do not pass idempotency keys. Funding may require a cash account code depending on the configured route policy.
- `walletApi.transfer` maps source/target and amount fields, but does not pass idempotency; Rust returns wallet objects while the legacy UI expects a success/message response.
- Rust has a reimbursement endpoint, but the current `walletApi` does not expose it.
- Legacy `DELETE` is a soft deactivation; Rust also deactivates, but its permissions and access policy need to be reconciled with legacy `wallets:manage`.

### 115.4 Required policy decision before implementation

Do not map legacy CASH/BANK to CUSTODIAL/PERSONAL: these describe different dimensions (payment instrument versus custody/liability model). The target model should represent them independently, e.g. wallet purpose/custody type plus funding account/instrument, and retain holder identity and explicit user/employee access grants.

Before wallet cutover:
1. Define wallet ownership/custody, instrument, holder, company funding and reimbursement semantics.
2. Decide whether wallet visibility is company-wide or grant-scoped; preserve legacy grant restrictions unless the product owner explicitly changes them.
3. Add scoped Rust access-grant tables/routes and test grant add/remove/revocation.
4. Add global transaction listing only with the same allowed-wallet filtering, or migrate the UI to per-wallet transaction tabs with equivalent filters/pagination.
5. Define opening-balance posting and account mapping; never silently create a wallet with zero balance when the legacy user supplied an opening amount.
6. Add idempotency for funding, reimbursement, adjustment and both transfer legs.
7. Add BFF DTO adapters and UI tests for all of the above.

**Wallet migration remains blocked**; only the funding/reimbursement URL/body mismatch is closed. No broad wallet UI cutover was made.


## 116. A3 inventory and fixed-asset route parity review

The registered Rust route surface was compared with the actual legacy Next.js handlers, not just the service names.

### 116.1 Inventory route coverage

Rust currently registers:
- `GET/POST /inventory/items`;
- `GET/PATCH /inventory/items/{id}`;
- `GET/POST /inventory/warehouses`;
- `GET /inventory/moves`;
- `POST /inventory/issues`;
- `POST /inventory/adjustments`;
- `GET /inventory/on-hand`.

Rust DTOs currently model item category and unit as text fields. The legacy system has separate category and unit-of-measure entities, hierarchical category tree, parent-child counts, active/inactive state and dedicated CRUD. Legacy warehouse DTOs include additional warehouse configuration and lifecycle fields. Rust warehouse creation currently accepts the narrower warehouse fields and has no update/archive route.

Legacy stock transaction workflows include:
- receipt, issue, return, consumption and transfer;
- paginated/filterable stock ledger with status and source-document details;
- draft adjustment requests and separate approval;
- explicit reversal action;
- stock valuation, stock alerts, and category/UOM/warehouse/item selectors.

Rust currently exposes a posted issue path and a direct stock adjustment posting path. It does not register the legacy transaction receipt/return/consumption/transfer workflow, draft adjustment approval, transaction reversal, paginated stock card, valuation, alerts or category/UOM endpoints. Procurement GRN is a separate supplier-receipt workflow; it is not a drop-in replacement for every direct warehouse receipt/use case.

**Preserve/replace decision:** retain the legacy stock transaction workflow semantics and port them into Rust as explicit movement commands, with a shared posting engine, idempotency, stock locking, no-negative-stock checks, reversal journals and actor/company/project/warehouse scope. Keep draft adjustment request separate from approval and posting. Add category and UOM master tables instead of flattening all values into unvalidated text. Warehouse update/archive must preserve existing stock/history constraints.

### 116.2 Inventory authorization and lifecycle gate

The legacy inventory routes use action-specific permissions (`inventory:receive`, `inventory:issue`, `inventory:transfer`, `inventory:adjust`, `inventory:approve`) and service-level posting functions. The Rust route set has coarse item/warehouse create/edit and issue/adjust paths; new movement routes must preserve action-specific permission boundaries and validate item, warehouse, project, cost center and source/destination as one same-company relationship tuple.

No cutover is approved for inventory. A path prefix alone would route missing legacy operations to no Rust handler.

### 116.3 Fixed asset route coverage

Rust provides:
- asset categories list/create;
- fixed asset list/create/get and register;
- depreciation run list/create/get/reverse;
- asset disposal with posting.

This is a useful accounting foundation: acquisition, accumulated depreciation, depreciation journal, reversal ordering and disposal journal are first-class.

Legacy assets have a different operational model:
- category and status values for vehicles, machinery, electronics, office equipment and other assets;
- purchase/current value, quantity, serial/plate identifiers;
- assigned employee, images and upload;
- fuel-container fields and fuel capacity/location/main-container flag;
- optional purchase-expense and wallet-payment integration;
- dashboard and paginated filters;
- maintenance records with next-service dates, costs and vendors;
- asset logs and statistics;
- fuel transactions and fuel stock/container reports.

Rust fixed assets do not currently register update/assignment, attachment, maintenance, asset-log, fuel-container or fuel-transaction routes. Disposal is not equivalent to all legacy SOLD/LOST/UNDER_REPAIR status transitions; these need distinct custody and accounting policies. A legacy asset may represent a fleet/equipment item or a fuel container, while Rust fixed assets are depreciable capital assets. Do not force consumable inventory, machinery and fixed-asset records into one model.

**Preserve/replace decision:** keep the fixed-asset accounting lifecycle in Rust; add operational asset custody/assignment, maintenance, inspections/logs and attachments as scoped child resources. Model fuel containers and fuel stock under inventory/fuel operations, not as a fixed-asset category shortcut. Define explicit sell, loss, disposal, repair and transfer lifecycle actions with journals where required.

### 116.4 A3 inventory/asset exit gaps

Before A3 closes:
1. Review the remaining inventory item/category/UOM/warehouse child handlers and service implementations, including tenant scope and archive semantics.
2. Review transaction and adjustment service invariants and tests, including reversal and replay behavior.
3. Review asset maintenance/log/fuel transaction services, assignment and upload/download scope, and their tests.
4. Reconcile the frontend DTOs and consuming pages with canonical Rust request/response models.
5. Record preserve/replace/defer decisions for every active legacy method and verify no live UI calls a missing Rust route.

**A3 remains in progress.** This review establishes the route-level gap; it does not assert the legacy or Rust services are fully secure based on route presence alone.


## 117. A3 legacy asset operations — scope, lifecycle and test findings

The legacy maintenance, asset-log, asset and upload handlers were inspected directly.

### 117.1 Maintenance

- List/detail/create/update/delete exist. List/detail and the initial parent-asset lookup use the access-scope helpers.
- Create validates that the parent asset is accessible, then creates the maintenance row, updates the asset status for REPAIR and writes the audit log as separate database operations. These should be one transaction; otherwise a partial record/status/audit outcome is possible.
- Update performs a scoped pre-read but then updates by bare ID. A concurrent scope/ownership change between read and write is not rechecked in the write predicate.
- Delete physically removes a maintenance record. Historical maintenance and cost evidence should normally be retained with a void/correction lifecycle, not silently erased.
- The API allows repair status update but does not show a corresponding completed-repair transition that restores the asset status under an explicit policy.

### 117.2 Asset logs

- List/detail use list scope; update/approval use access scope. Create currently accepts `assetId` and `operatorId` and writes them without first resolving both through the caller's scope.
- Create and update calculate distance/engine-hour usage from meter readings but do not reject end readings lower than start readings. Negative derived usage can therefore be persisted even though individual input values are non-negative.
- `status` and `approvalStatus` are separate fields. The update path can edit operational data and recompute approval status in the same request. Approval/rejection uses `assets:edit`, not a dedicated approval permission, so separation of duties is weak.
- Asset-log audit writes are separate from the primary mutation; target should persist mutation, approval transition and audit atomically.
- No dedicated asset-log API test file was found in the current test tree. Add tests for out-of-scope asset/operator IDs, meter rollback, approval revocation on edit, creator/approver separation, project boundaries and audit atomicity.

### 117.3 Asset master and attachment

- Asset update accepts `assignedToId` without resolving the employee under the same company/project scope. Validate employee, asset and project as one tuple before update.
- Asset deletion is a physical delete despite the record's financial/custody meaning. Target should use archive, sale, loss, disposal or transfer transitions; fixed-asset disposal must post the correct journal and prevent deletion of posted acquisition/depreciation history.
- Upload endpoint calls a shared uploader and tests cover image compression, PDF acceptance, invalid declared types, size limit and authentication. The test's PDF fixture is a fake header-only PDF, so it does not prove content/signature validation. Attachments are not linked to a specific asset record at upload time. Target needs opaque private object keys, actual file signature/content validation, parent linkage, scoped download, retention and version history.
- Asset create can optionally create an expense and wallet payment; this is a cross-domain transaction boundary that needs atomicity/idempotency or an explicit compensating workflow. It must not be reimplemented as an unlinked fixed-asset acquisition.

### 117.4 Test coverage assessment

Existing tests include:
- inventory category/UOM/warehouse permission and validation flows;
- category hierarchy/cycle checks, UOM code immutability, item inheritance and soft deactivation;
- stock issue/supply billing, free vs billable treatment, settlement linkage, sale-price snapshot and valuation split;
- asset upload size/type/authentication checks.

No focused tests were found for maintenance lifecycle, asset-log meter invariants/approval, asset employee assignment scope, asset hard-delete protection, fuel container tenant tuple, or attachment parent authorization. These are explicit target test requirements.

**A3 remains open.** The most important asset migration requirement is to preserve the useful legacy operations while replacing weak write scoping, hard deletion, and mixed operational/accounting state with scoped, auditable Rust workflows.


## 118. A3 inventory master and stock workflow preservation details

Further inspection of the legacy child routes and tests refines the inventory disposition:

- **Categories:** hierarchical parent/child tree, inherited defaults (nature, tracking method, accounting treatment), active/inactive state, generated immutable code and item/child counts. Service tests reject missing parents and cycles; deactivation preserves references. Rust's current free-text category cannot preserve this.
- **Units of measure:** distinct UOM master with precision and immutable code; item references a UOM and can inherit category defaults. Rust's free-text `unit` does not preserve conversion/precision identity.
- **Warehouses:** distinct master with type and project/cost-center dimensions; update service exists in legacy. Rust only registers list/create.
- **Items:** category/UOM references, nature, tracking method, accounting treatment, billability, default settlement method, use area and machinery compatibility. Legacy item detail includes compatible machinery; Rust current item DTO is narrower.
- **Stock balances/card:** legacy stock service computes item+warehouse balances and detailed stock card; reconciliation can recompute balances from ledger. Rust `/inventory/on-hand` is a useful balance query but does not provide the same paginated card or reconciliation endpoint.
- **Movements:** legacy single transaction endpoint posts RECEIPT, ISSUE, RETURN, CONSUMPTION and TRANSFER using kind-specific permission checks. Adjustment is a separate DRAFT request, then `APPROVE_ADJUSTMENT` posts it. Posted transaction reversal is a separate action.
- **Billing:** existing integration tests verify billable supply requires cost/sale prices, sale price is snapshotted at issue, free issues do not create contractor settlement, issued/posted supply prices cannot be rewritten, and valuation splits recoverable from company-borne cost. These rules must remain separate from ordinary stock expense and generic direct sales.

The inventory service tests are substantive: category hierarchy/cycle, UOM immutability, item default inheritance, warehouse generation, invalid/inactive reference rejection and safe deactivation are covered. The API tests cover permission gating and master flows. Existing billing integration tests cover supply settlement semantics. This coverage should be ported to Rust and expanded with company/project scope, replay, concurrency, reversal and GL reconciliation tests before cutover.

**Disposition:** preserve the domain model and workflow, replace Prisma persistence with Rust/PostgreSQL services, and keep the frontend on legacy APIs until each corresponding Rust resource and test suite exists. No inventory UI migration is approved.


## 119. A3 upload implementation verification

The shared legacy `src/lib/uploads.ts` implementation was inspected after reviewing the asset upload route and tests.

- It checks the browser-supplied `file.type` against an allow-list and enforces a 10 MB limit.
- It does **not** inspect file magic bytes or parse/validate PDF content before saving. The current PDF test uses a header-only fake PDF and therefore confirms only that the declared MIME type is accepted.
- Asset files are written under `public/uploads/assets` and returned as public URL paths; there is no asset ID argument or database attachment record in `saveAssetUpload`.
- Image processing uses Sharp for JPEG/PNG/WebP, but GIF and PDF are kept as uploaded bytes.
- The upload route requires `assets:create`, but does not first validate an existing asset parent because no parent asset ID is supplied.

**Target requirement:** upload to private/object storage using an opaque server-generated key; inspect actual file signatures and safely decode images; parse PDFs under resource limits; enforce size/type limits independent of client metadata; link each attachment to a scoped parent record; require authorization on every download; retain uploader, timestamp, version and integrity hash. Publicly addressable unlinked files are not acceptable for sensitive company records.

This is an implementation finding, not merely a missing Rust route. The legacy upload flow itself needs remediation during migration.
