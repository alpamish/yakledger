# YakhshiLedger Assets & Resource Management

## Implementation Plan --- Architecture, Workflows, Data Model, and Delivery Roadmap

**Project:** YakhshiLedger / ExpenseTracker\
**Module:** Assets & Resource Management\
**Status:** Proposed implementation specification\
**Primary currency:** AFN\
**Application stack:** Next.js App Router, React, TypeScript, Prisma,
SQLite/PostgreSQL, Bun\
**Audience:** Product owner, developer, QA, and finance/operations
stakeholders

------------------------------------------------------------------------

## 1. Executive summary

Build the Assets module as a practical, auditable resource-management
system for a construction company. It must distinguish items that are
consumed from items that are reused or retained as durable assets. A
purchase must **not** automatically create a fixed asset.

The design has five core operational domains:

1.  **Asset Register** --- durable machinery, vehicles, appliances,
    furniture, computers, and other individually controlled assets.
2.  **Inventory & Consumables** --- items held in stock and consumed or
    issued, including machinery oils, lubricants, filters, spare parts,
    fuel, construction materials, kitchen supplies, office supplies, and
    safety supplies.
3.  **Machinery Supplies & Maintenance** --- issues and installations of
    oils, filters, and spare parts linked to a specific machine,
    including whether the cost is deducted from a contractor's machinery
    work amount or supplied free by the company.
4.  **Tools & Reusable Equipment** --- reusable low-value tools and
    controlled equipment that may be expensed on purchase but still
    require issue, return, location, and condition tracking.
5.  **Kitchen & Accommodation** --- kitchen inventory, food consumption,
    kitchen equipment, and related operational costs.

All stock and asset movements must be traceable. Financial consequences
must be explicit and linked to the source transaction. The system must
preserve historical records and must not silently delete financial or
operational history.

## 2. Product goals and non-goals

### Goals

-   Classify purchased items correctly by operational nature and
    accounting treatment.
-   Maintain accurate stock balances through transactions rather than
    manual balance edits.
-   Link machinery-related supplies to the exact machinery record.
-   Support contractor deductions and free company supplies without
    confusing the two.
-   Track durable assets through assignment, movement, maintenance,
    depreciation/valuation where applicable, and disposal.
-   Track reusable tools and issued items without forcing every item
    into fixed-asset accounting.
-   Track kitchen purchases, stock, issues, and consumption.
-   Provide project, machinery, warehouse, category, date, supplier, and
    settlement reporting.
-   Enforce permissions, approval rules, audit history, and tenant
    boundaries.
-   Keep the interface understandable for storekeepers, supervisors,
    accountants, and administrators.

### Non-goals for the first release

-   Full enterprise procurement and supplier portal.
-   Automatic IoT/telematics integrations.
-   Complex manufacturing/BOM management.
-   Automatic tax or statutory accounting treatment without a
    company-approved policy.
-   Full double-entry general ledger replacement.
-   Predictive maintenance using machine-learning models.

These can be considered after the core inventory and asset ledgers are
reliable.

## 3. Classification model: use independent dimensions

Do not create one large category enum that mixes item nature, tracking
method, and accounting treatment. Store these as separate concepts.

### 3.1 Item nature

  -----------------------------------------------------------------------
  Nature                  Meaning                 Examples
  ----------------------- ----------------------- -----------------------
  `CONSUMABLE`            Used up, depleted, or   Diesel, engine oil,
                          discarded through       grease, cement, rice,
                          normal operations       flour, tea

  `SPARE_PART`            Replacement component   Oil filter, fuel
                          held in stock and       filter, air filter,
                          installed on equipment  hydraulic filter, tire,
                                                  belt, bearing

  `REUSABLE_TOOL`         Reused over time and    Hammer, shovel, drill,
                          may be issued/returned  grinder, ladder

  `DURABLE_ASSET`         Retained and controlled Excavator, dumper,
                          as an individual asset  generator, vehicle,
                                                  refrigerator, computer

  `ISSUED_ITEM`           Supplied to a person or Helmet, boots, vest,
                          team; may be reusable   radio, uniform
                          or consumable           
  -----------------------------------------------------------------------

`ISSUED_ITEM` is primarily an operational tracking classification. A
helmet can be expensed and issued; a reusable radio may be individually
tracked. Do not let this classification override accounting treatment.

### 3.2 Tracking method

  -----------------------------------------------------------------------
  Method                              Use
  ----------------------------------- -----------------------------------
  `QUANTITY`                          Count or measure stock by unit

  `BATCH`                             Track a group/lot with a batch or
                                      lot number

  `SERIALIZED`                        Track each item by serial number

  `INDIVIDUAL`                        Track each physical unit even if it
                                      has no manufacturer serial

  `METER_BASED`                       Track usage or replacement by
                                      operating hours, kilometres, or
                                      another meter
  -----------------------------------------------------------------------

An item may support more than one method where necessary. For the first
release, select one primary stock tracking method per item and add
batch/serial detail only where enabled.

### 3.3 Accounting treatment

  -----------------------------------------------------------------------
  Treatment                           Meaning
  ----------------------------------- -----------------------------------
  `INVENTORY`                         Held as stock until
                                      issued/consumed/installed

  `EXPENSE_ON_PURCHASE`               Expensed when purchased, but may
                                      still be operationally tracked

  `FIXED_ASSET`                       Capitalized and depreciated/valued
                                      according to approved policy

  `POLICY_CONTROLLED`                 Requires an accounting decision or
                                      configurable threshold
  -----------------------------------------------------------------------

Store accounting treatment separately from item nature. A low-cost drill
may be expensed but tracked as reusable equipment. A high-value
generator may be a fixed asset. A filter is normally inventory until
installed/issued.

## 4. Navigation and user experience

Recommended module navigation:

-   Overview
-   Asset Register
-   Inventory
    -   All Items
    -   Consumables
    -   Oils & Lubricants
    -   Filters
    -   Spare Parts
    -   Fuel & Petroleum
    -   Kitchen & Food Supplies
    -   Construction Materials
    -   Office Supplies
    -   Safety Supplies
-   Machinery Supplies
    -   Issue to Machinery
    -   Installation / Replacement History
    -   Contractor Settlement
-   Tools & Reusable Equipment
    -   Issue
    -   Return
    -   Transfer
-   Kitchen & Accommodation
    -   Kitchen Stock
    -   Daily Issues / Consumption
    -   Kitchen Equipment
-   Maintenance
-   Stock Transfers
-   Reports
-   Settings

Avoid duplicating the same inventory item across multiple modules. Oils,
filters, and kitchen food should be inventory items with category and
use-area metadata. Dedicated screens should be filtered views/workflows
over shared inventory services.

## 5. Core workflows

### 5.1 Purchase and receiving

1.  Record a purchase or goods receipt.
2.  Select or create an item.
3.  Select warehouse/location, quantity, unit of measure, unit cost,
    supplier, date, project (if applicable), and supporting document.
4.  Validate item nature, tracking method, and accounting treatment.
5.  Post the receipt to the stock ledger.
6.  Record the financial expense/payable according to the existing
    finance workflow.
7.  Prevent a duplicate stock receipt if the same purchase is submitted
    twice.
8.  Require approval according to configured limits and permissions.

**Important:** A purchase record and stock receipt must be linked. Do
not create stock merely by saving a draft purchase. Define clear draft,
submitted/posted, cancelled, and reversed states.

### 5.2 Stock issue and consumption

1.  Select item and source warehouse.
2.  Enter quantity, date, destination/use area, project, recipient, and
    purpose.
3.  For machinery-related supplies, select the machinery.
4.  Validate available quantity and unit compatibility.
5.  Post an immutable stock issue transaction.
6.  Record the operational and financial treatment.
7.  Allow correction only through reversal and replacement transactions,
    not silent edits to posted movements.

### 5.3 Machinery oils and lubricants

Create inventory categories for:

-   Engine oil
-   Hydraulic oil
-   Gear oil
-   Transmission oil
-   Grease
-   Brake oil
-   Coolant
-   Other configurable lubricants

Every machinery oil issue should record:

-   Inventory item and oil specification/grade
-   Machinery/vehicle
-   Quantity and unit (litre, kg, container, etc.)
-   Unit cost and total cost
-   Issue date and, if applicable, installation/change date
-   Current machinery meter reading and meter type (hours or kilometres)
-   Project/site
-   Warehouse and recipient/storekeeper
-   Supplier/reference document where relevant
-   Settlement treatment
-   Approval and audit metadata

Support oil consumption and oil-change history. Do not assume every oil
issue is an oil change; allow issue/use purpose such as top-up,
scheduled replacement, repair, or other.

### 5.4 Machinery filters

Include at least:

-   Oil filter
-   Fuel filter
-   Air filter
-   Hydraulic filter
-   Transmission filter
-   Water separator / fuel-water separator
-   Other configurable filter types

Record manufacturer/part number, brand, compatible machinery or
machinery model, quantity, unit cost, stock location, and replacement
interval. Compatibility should be configurable; do not hard-code a
universal filter-to-machine mapping.

When a filter is installed, record:

-   Machinery
-   Filter item and part number
-   Quantity installed
-   Installation date
-   Meter reading at installation
-   Expected replacement interval (hours, kilometres, date, or
    configurable rule)
-   Next due meter/date, where calculable
-   Technician/recipient
-   Work order or maintenance reference
-   Settlement treatment

A filter merely issued from the store is not necessarily installed. Keep
issue and installation as separate events when the business needs to
track unused/returned items or actual replacement intervals.

### 5.5 Contractor settlement for machinery supplies

For every eligible oil, filter, or spare-part issue linked to contractor
machinery, require an explicit settlement treatment:

-   `DEDUCT_FROM_CONTRACTOR`
-   `FREE_COMPANY_SUPPLIED`
-   Optionally, `PENDING_DECISION` for drafts only; posted transactions
    must have a final decision.

Example:

  Description                             Amount
  ----------------------------- ----------------
  Machinery work amount              AFN 100,000
  Oil supplied, deductible             AFN 9,000
  Filter supplied, deductible          AFN 1,500
  Contractor payable              **AFN 89,500**

If the oil/filter is free:

  Description                        Amount
  ----------------------- -----------------
  Machinery work amount         AFN 100,000
  Oil supplied free               AFN 9,000
  Filter supplied free            AFN 1,500
  Contractor payable        **AFN 100,000**
  Company supply cost            AFN 10,500

**Critical accounting rule:** Free means no deduction from contractor
payable. It does not mean the supply has zero cost. The company must
still retain the inventory cost and record the appropriate company
expense/project cost.

Design this as a linked settlement adjustment, not as a manual reduction
of the machinery work amount. Each deduction must point to its
originating supply issue. Prevent duplicate deductions, duplicate
posting, and deductions against the wrong contractor or machinery.

For company-owned machinery, contractor settlement is not applicable.
The supply should be treated as company machinery operating/maintenance
cost.

### 5.6 Spare parts

Include filters, tires, hoses, belts, bearings, batteries, lamps, and
other configurable parts. Track:

-   Part number and description
-   Compatible machinery/models
-   Stock quantity and unit
-   Reorder level
-   Unit cost
-   Issue and installation history
-   Machinery and maintenance/work-order reference
-   Settlement method if supplied to contractor machinery

Most replacement parts should remain inventory until issued/installed,
subject to the company's accounting policy. Major components may require
a separate capitalization decision.

### 5.7 Kitchen and accommodation

Create a distinct operational area called **Kitchen & Accommodation**,
while using the same inventory ledger and asset register.

**Kitchen consumables:** - Rice, flour, cooking oil, vegetables, meat,
tea, sugar, salt, spices, drinking water, cleaning materials, gas, and
other supplies.

**Reusable kitchen equipment:** - Pots, pans, plates, utensils, gas
cylinders, and reusable containers.

**Durable kitchen assets:** - Refrigerator, freezer, stove, oven, water
cooler, generator, and other durable equipment.

Track purchases, receipts, issues, daily consumption, stock balance,
kitchen/store location, responsible employee, project/site, and monthly
cost. For food, allow units such as kg, litre, bag, carton, and piece.
Avoid forcing per-person meal costing into the first release unless the
company wants that workflow.

### 5.8 Tools and issued items

Track reusable tools and equipment by quantity or individual unit.
Support:

-   Issue to employee/supervisor/team
-   Project/site and location
-   Issue date and expected return date
-   Condition at issue
-   Return date and condition
-   Transfer between employees/sites
-   Lost, damaged, written-off, or disposed status
-   Responsible person and approval

For safety equipment, allow issue and replacement history. Do not treat
every issued item as a fixed asset.

### 5.9 Durable asset lifecycle

For machinery, vehicles, generators, computers, refrigerators,
furniture, and similar assets:

1.  Register asset and unique asset code.
2.  Record ownership (company-owned, leased, rented, contractor-owned,
    or other).
3.  Record acquisition/purchase information and accounting treatment.
4.  Record serial/chassis/engine number where relevant.
5.  Assign to project, site, department, employee, or operator.
6.  Track transfers and location history.
7.  Track maintenance and linked spare parts/consumables.
8.  Track meter readings where applicable.
9.  Record condition, downtime, and service status.
10. Record depreciation/valuation only under approved accounting policy.
11. Retire, sell, dispose, or write off through a controlled workflow.

Do not delete an asset that has historical transactions. Use
inactive/retired/disposed states.

## 6. Data model proposal

This is a conceptual model, not a drop-in Prisma schema. Align names and
relations with the existing application before migration.

### 6.1 Master data

**InventoryItem** - id - itemCode (unique within tenant/company) -
name - description - categoryId - itemNature - trackingMethod -
accountingTreatment - baseUnitOfMeasureId - brand (optional) -
partNumber (optional) - reorderLevel (optional) - isActive - createdAt /
updatedAt - createdBy / updatedBy - tenant/company scope if multi-tenant

**InventoryCategory** - id, name, code, parentId, itemNature defaults,
active state

**UnitOfMeasure** - id, code, name, precision/decimal scale, conversion
group

**Warehouse** - id, name, code, location/site, active state

**Asset** - id, assetCode - name, categoryId - ownershipType -
acquisitionDate - acquisitionCost (exact monetary representation) -
residualValue (exact monetary representation) - usefulLifeMonths
(optional) - serialNumber / chassisNumber / engineNumber (optional) -
status - currentLocationId / assignedProjectId (derived or carefully
maintained) - createdAt / updatedAt - tenant/company scope

**MachineryCompatibility** - inventoryItemId - machineryId or
machineryModelId - compatibility notes - optional effective dates

### 6.2 Transactions and history

**StockTransaction** - id, itemId, warehouseId - transactionType
(receipt, issue, transfer-out, transfer-in, return, adjustment,
reversal, installation, consumption) - quantity and base-unit quantity -
unitCost and totalCost - transactionDate - source/reference type and
ID - projectId / siteId - createdBy, approvedBy, postedAt - status -
reversalOfTransactionId (optional) - tenant/company scope

**StockBalance** - Prefer a derived balance from posted stock
transactions for correctness. - If performance requires a cached
balance, update it atomically with the transaction and provide
reconciliation tooling. - Never allow users to edit the authoritative
stock balance directly.

**MachinerySupply** - id - stockTransactionId - machineryId -
contractorId (nullable for company-owned machinery) - supplyType (oil,
filter, spare part, other) - settlementMethod - settlementStatus -
issueDate - installationDate (optional) - meterReading / meterType
(optional) - workOrderId (optional) - projectId - totalCost - notes -
createdBy / approvedBy

**ContractorSettlementAdjustment** - id - contractorId - machineryId -
machineryWorkPeriodId or timesheet/payment reference -
sourceMachinerySupplyId (unique where one deduction per supply is
allowed) - amount - status (draft, approved, posted, reversed) -
createdAt / approvedAt / postedAt - createdBy / approvedBy

**AssetMovement** - assetId - fromLocation / toLocation - fromProject /
toProject - fromAssignee / toAssignee - movementDate - reason -
approvedBy

**AssetMaintenance** - assetId - maintenanceType - date - meterReading -
description - cost - supplier/technician - linked inventory
issues/parts - next service due

**InstallationRecord** - machineryId - inventoryItemId - quantity -
installedAt - meterReadingAtInstallation - expectedInterval -
nextDueMeter / nextDueDate - maintenance reference

**InventoryIssueRecipient / ToolAssignment** - item or serialized unit -
quantity - employee/team - project/site - issue and return details -
condition and responsibility

### 6.3 Monetary and quantity precision

-   Do not use binary floating-point for financial amounts.
-   Use integer minor units where the existing AFN design supports it,
    or Prisma Decimal with a documented precision and conversion layer.
-   Never mix major-unit Float values with minor-unit integers in the
    same calculation path.
-   Quantities need decimal precision appropriate to the unit: litres,
    kilograms, metres, pieces, bags, etc.
-   Centralize rounding and currency formatting.
-   Store the unit cost captured at transaction time; do not recalculate
    historical issue cost from today's purchase price.
-   For weighted-average/FIFO stock valuation, select and document one
    policy before implementation. Do not silently mix valuation methods.

## 7. Business rules and validations

1.  A posted stock transaction cannot be silently edited or deleted.
2.  Correct posted transactions through reversal and replacement.
3.  Stock cannot go negative unless an authorized, explicitly configured
    exception exists.
4.  Quantity must be positive; unit conversions must be valid.
5.  Stock issue must reference an active item and valid warehouse.
6.  Machinery supply must reference a valid machinery/asset record.
7.  Contractor deductions are allowed only for eligible
    contractor-owned/contracted machinery and approved settlement
    methods.
8.  Free supplies must never create contractor deductions.
9.  A deductible supply must create at most one active settlement
    adjustment.
10. Reversing a supply must reverse or cancel its linked deduction
    consistently.
11. A contractor payment must not include the same supply deduction
    twice.
12. Company-owned machinery supplies must be charged to the appropriate
    company/project cost, not a contractor settlement.
13. Filter installation compatibility should be validated where
    compatibility data is configured.
14. Meter readings must not move backwards without an approved
    correction; warn on unusual jumps.
15. Replacement reminders should use the configured meter type and
    interval.
16. Asset retirement must not remove history.
17. Every financial or stock mutation must have an audit event in the
    same database transaction.
18. Enforce user permissions and record-level scope on every API route,
    not only in the UI.
19. Every tenant-owned record and relation must be scoped to the same
    tenant/company.
20. Use idempotency protection for submissions that may be retried.

## 8. Permissions and approvals

Suggested permissions (adapt to the existing permission naming
convention):

-   `assets:view`
-   `assets:create`
-   `assets:edit`
-   `assets:retire`
-   `inventory:view`
-   `inventory:item:create`
-   `inventory:item:edit`
-   `inventory:receive`
-   `inventory:issue`
-   `inventory:transfer`
-   `inventory:adjust`
-   `inventory:approve`
-   `machinery-supplies:view`
-   `machinery-supplies:create`
-   `machinery-supplies:approve`
-   `machinery-supplies:settlement`
-   `maintenance:view`
-   `maintenance:create`
-   `maintenance:approve`
-   `reports:assets:view`
-   `reports:inventory:view`

Approval rules should be configurable by amount, transaction type, and
role. A creator should not automatically approve their own high-risk
adjustment unless company policy explicitly allows it. The server must
enforce permissions and approval separation.

## 9. Reporting and dashboards

### Asset reports

-   Asset register by category, ownership, status, project, and location
-   Acquisition cost and accumulated depreciation where supported
-   Asset movement history
-   Maintenance cost by asset
-   Downtime and upcoming service

### Inventory reports

-   Current stock by warehouse/item/category
-   Stock card / transaction ledger
-   Receipts, issues, returns, and adjustments
-   Stock valuation
-   Reorder and low-stock report
-   Slow-moving and unused stock
-   Consumption by project/site/date/category
-   Inventory adjustment and reversal report

### Machinery supply reports

-   Oil consumption by machinery and month
-   Filter replacement history by machinery
-   Spare-parts cost by machinery
-   Cost per operating hour where reliable meter data exists
-   Deductible versus free supplies
-   Contractor deductions by contractor, machine, and work period
-   Supplies issued but not installed/returned
-   Upcoming filter/oil replacement reminders

### Kitchen reports

-   Purchases and consumption by month
-   Stock balance and wastage/adjustment
-   Kitchen cost by project/site
-   Consumption by item and period

### Dashboard cards

-   Total durable assets
-   Inventory value (if valuation is implemented)
-   Low-stock items
-   Pending receipts/issues/approvals
-   Machinery service due
-   Oil/filter consumption this month
-   Contractor supply deductions pending
-   Free company supplies this month
-   Kitchen consumption this month

Do not show a financial KPI unless its calculation and source
transactions are defined.

## 10. Architecture and implementation standards

-   Keep a modular monolith; do not introduce microservices for this
    module.
-   Separate domain services from API route handlers and UI components.
-   Suggested service boundaries:
    -   `inventory.service`
    -   `stock-transaction.service`
    -   `asset.service`
    -   `asset-movement.service`
    -   `machinery-supply.service`
    -   `contractor-settlement.service`
    -   `maintenance.service`
    -   `kitchen-consumption.service`
    -   `asset-inventory-report.service`
-   Keep validation schemas close to domain contracts and share them
    between server and client where safe.
-   Use database transactions for stock posting, cost posting,
    settlement adjustment, and audit logging.
-   Keep posted ledgers immutable; use reversals.
-   Use server-side pagination, filtering, sorting, and scoped queries.
-   Use TanStack Query for server state and existing form conventions
    for create/edit workflows.
-   Use Zustand only for appropriate client-side state; do not use it as
    the source of truth for financial or stock balances.
-   Keep UI components reusable: item selector, warehouse selector,
    machinery selector, settlement selector, quantity/unit input,
    meter-reading input, attachment uploader.
-   Support English and Afghan Dari labels and right-to-left layouts
    using the application's established i18n conventions.
-   Use accessible forms, clear validation errors, loading states, empty
    states, and confirmation for irreversible posting/reversal actions.

## 11. Delivery roadmap

Implement in small, verifiable phases. Do not build every screen before
the transaction model is stable.

### Phase 0 --- Existing-system audit and decisions

**Deliverables** - Inspect current Assets module source, Prisma schema,
migrations, APIs, permissions, UI, audit log, expense integration, and
existing data. - Map existing Asset, FuelStock, FuelUsage, Maintenance,
Expense, Machinery, Contractor, Project, User, and AuditLog models. -
Identify duplicate concepts and migration risks. - Decide stock
valuation method, AFN money representation, unit-of-measure precision,
approval thresholds, and ownership rules. - Produce a migration plan
that preserves current records.

**Exit criteria** - Existing schema and routes documented. - No
unresolved conflict between old and new models. - Data migration and
rollback strategy approved.

### Phase 1 --- Shared foundations

**Deliverables** - Inventory categories, items, units of measure,
warehouses/locations. - Item nature, tracking method, and accounting
treatment. - Permission matrix and tenant/company scoping. - Shared
validation schemas and service layer. - Audit and transaction
conventions. - Seed data for common construction, machinery, kitchen,
office, and safety categories.

**Exit criteria** - Items can be created and categorized correctly. -
Permissions and record scopes are tested. - No financial stock mutation
is possible outside the service layer.

### Phase 2 --- Stock ledger

**Deliverables** - Goods receipt. - Stock issue/consumption. - Transfer
between warehouses. - Return and adjustment with approval. - Reversal
workflow. - Stock card and current stock views. - Reconciliation
utility.

**Exit criteria** - Every balance can be reconstructed from posted
transactions. - Concurrent issues cannot overspend stock. - Duplicate
submissions do not duplicate stock. - Audit event and stock transaction
commit atomically.

### Phase 3 --- Machinery oils, filters, and supplies

**Deliverables** - Oils/lubricants and filters categories and item
fields. - Machinery compatibility. - Machinery supply issue workflow. -
Separate installation/replacement event. - Meter reading capture and
service intervals. - Deduct-from-contractor and free-company-supply
settlement methods. - Linked contractor settlement adjustment with
duplicate protection and reversal. - Machinery-wise consumption and cost
reports.

**Exit criteria** - Deductible supply reduces contractor payable exactly
once. - Free supply never reduces contractor payable. - Both treatments
preserve inventory cost and company/project cost. - Reversal restores
stock and reverses settlement consistently. - Contractor payment
calculations reconcile to the source work amount and adjustments.

### Phase 4 --- Kitchen, construction, office, and safety consumables

**Deliverables** - Kitchen & Accommodation area. - Food and kitchen
supply receipts/issues/consumption. - Construction materials, office
consumables, and safety supplies categories. - Consumption by
project/site and period. - Kitchen stock and expense reports.

**Exit criteria** - Kitchen stock and consumption reconcile. -
Consumables are not incorrectly created as fixed assets. - Costs are
traceable to the relevant project/site or overhead area.

### Phase 5 --- Durable assets, tools, and assignments

**Deliverables** - Asset register and unique asset codes. - Ownership
and accounting treatment. - Asset assignment and movement history. -
Reusable tool issue/return. - Condition, loss, damage, retirement, and
disposal workflows. - Maintenance and linked parts/supplies.

**Exit criteria** - No deletion of assets with history. - Assignment and
movement history is complete. - Reusable low-value tools can be tracked
without forced capitalization.

### Phase 6 --- Reports, dashboards, and operational polish

**Deliverables** - Asset, stock, machinery supplies, contractor
deduction, and kitchen reports. - Dashboard cards with validated
calculations. - Export to PDF/Excel where the existing app supports
it. - Search, filters, server pagination, and saved/common filter
presets. - English and Afghan Dari UI checks; RTL validation.

**Exit criteria** - Report totals reconcile to ledger transactions. -
Exported reports match on-screen filters and totals. - Users can trace
report totals to individual source records.

### Phase 7 --- Hardening and release

**Deliverables** - Unit, integration, API authorization, and end-to-end
tests. - Migration rehearsal on a copy of production data. - Performance
tests for large stock ledgers. - Backup and restore verification. -
Monitoring and error logging. - User acceptance testing with
storekeeper, supervisor, accountant, and admin roles. - Release notes
and short user guide.

**Exit criteria** - No unresolved critical/high severity defects. -
Backup restore tested. - Financial and stock reconciliation signed
off. - Migration and rollback procedures documented.

## 12. Minimum test scenarios

### Inventory

-   Receive 500 bags of cement; issue 100; balance is 400.
-   Transfer 50 bags between warehouses; total company stock remains
    400.
-   Attempt to issue more than available stock; reject or require an
    explicitly authorized exception.
-   Reverse a posted issue; stock is restored once.
-   Submit the same receipt twice; only one receipt is posted.

### Machinery oils and filters

-   Issue 20 litres of engine oil to a contractor excavator with
    deductible treatment; stock decreases and one contractor deduction
    is created.
-   Issue a fuel filter as free company supply; stock decreases, company
    cost is recorded, and contractor payable is unchanged.
-   Issue a hydraulic filter, then install it at 2,450 operating hours;
    replacement reminder is calculated from the configured interval.
-   Issue an item but do not install it; it appears as issued/not
    installed.
-   Return an unused filter; stock is restored through a return
    transaction.
-   Reverse a deductible supply; linked contractor adjustment is
    reversed and stock is restored consistently.
-   Attempt to post a second deduction for the same supply; reject.
-   Supply a company-owned machine; record company/project cost with no
    contractor settlement.

### Kitchen

-   Receive 100 kg of rice; issue 15 kg to kitchen; balance is 85 kg.
-   Record daily kitchen consumption and monthly cost.
-   Register a refrigerator as a durable asset, not as consumable stock.
-   Issue reusable pots to a kitchen employee and later record their
    return/condition.

### Durable assets and tools

-   Register a generator and assign it to a project.
-   Transfer the generator to another site; preserve movement history.
-   Issue 10 hammers to a supervisor; return 8 and record 2
    damaged/missing.
-   Retire an asset with history; historical records remain accessible.

### Security and finance

-   User without inventory approval cannot post an adjustment.
-   User cannot access another user's restricted records where
    record-level scope applies.
-   Tenant A cannot read or modify Tenant B records.
-   Audit record is committed with the business transaction; a failed
    transaction leaves neither partial stock movement nor orphan audit
    event.
-   Contractor payable reconciles to work amount less approved
    deductible supplies and other valid adjustments, with no duplicate
    deductions.

## 13. Key implementation decisions to confirm before coding

These should be confirmed during Phase 0, not guessed in the
implementation:

1.  **Stock valuation:** weighted average or FIFO. Use one consistent
    method.
2.  **AFN precision:** integer minor units or Prisma Decimal, aligned
    with the existing finance module.
3.  **Negative stock:** normally prohibited; decide whether an emergency
    override is allowed.
4.  **Approval thresholds:** which roles approve receipts, issues,
    adjustments, and contractor deductions?
5.  **Contractor deduction timing:** at supply issue, at installation,
    or after approval? Recommended: create a pending adjustment at
    approved issue/installation according to company policy, and post it
    into the relevant machinery work settlement once approved.
6.  **Ownership:** distinguish company-owned, contractor-owned, rented,
    and leased machinery.
7.  **Free supply cost allocation:** define whether free supplies are
    charged to a project/site, central overhead, or another cost center.
8.  **Filter compatibility:** machine-specific, model-specific, or
    manually selected with warning.
9.  **Meter types:** operating hours, kilometres, or both, depending on
    machinery.
10. **Kitchen costing:** simple stock consumption first; meal/person
    costing can be a later enhancement.
11. **Multi-tenancy:** enforce tenant/company scope in every relevant
    model and query if SaaS tenancy is in scope.
12. **Legacy migration:** determine how current assets, fuel records,
    maintenance history, and expenses map into the new structure.

## 14. Recommended first release scope

To control risk, the first usable release should include:

-   Item/category/unit/warehouse master data.
-   Stock receipts, issues, transfers, returns, adjustments, and
    reversals.
-   Machinery oils and filters linked to machinery.
-   Deductible versus free contractor supply treatment.
-   Basic installation and meter-reading history.
-   Kitchen consumables and kitchen equipment classification.
-   Durable asset register and reusable tool assignments.
-   Stock card, low-stock report, machinery supply report, and
    contractor deduction report.
-   Permissions, audit trail, and reconciliation tests.

Defer advanced depreciation schedules, complex procurement, predictive
maintenance, and meal/person costing until the core ledgers are stable.

## 15. Definition of done

The module is ready for production only when:

-   Consumables, spare parts, reusable tools, issued items, and durable
    assets are correctly distinguished.
-   Purchases do not automatically create fixed assets.
-   All inventory balances are supported by posted stock transactions.
-   Machinery oils, filters, and spare parts can be traced from receipt
    to issue and installation.
-   Contractor-deductible supplies reduce the correct contractor
    settlement once only.
-   Free supplies retain their company cost and never reduce contractor
    payable.
-   Kitchen stock and durable kitchen equipment follow the correct
    workflows.
-   Historical transactions are immutable and correctable through
    reversals.
-   Financial values use exact arithmetic and centralized rounding.
-   Permissions, record scope, tenant scope, and audit logging are
    enforced server-side.
-   Reports reconcile to underlying transactions.
-   Existing data is migrated and verified without loss.
-   Backup, restore, monitoring, and rollback procedures are tested.

------------------------------------------------------------------------

## 16. Developer execution instruction

Before changing code, inspect the actual repository and report:

1.  Current schema and relevant models.
2.  Existing routes, services, and UI pages.
3.  Existing permissions and record-level scopes.
4.  Existing expense, contractor payment, machinery, fuel, maintenance,
    and audit integrations.
5.  Existing money and quantity precision conventions.
6.  Existing migrations and production database provider differences.

Then propose a file-by-file implementation plan that reuses existing
patterns where sound. Do not create duplicate models or parallel
financial ledgers without first explaining why they are needed.

Implement one phase at a time. For each phase:

-   Explain the intended schema/API/UI changes.
-   Add migrations that preserve existing data.
-   Add validation and authorization.
-   Add service-level transactions and audit logging.
-   Add tests before marking the phase complete.
-   Run type checking, linting, tests, and production build.
-   Summarize changed files, migration steps, risks, and manual
    verification steps.

Do not silently alter existing contractor payroll/payment calculations.
Integrate supply deductions through explicit, traceable settlement
adjustments and reconcile them against current machinery work/payment
logic.

**Core principle:** Inventory records what the company owns in stock;
the Asset Register records durable items the company controls; Machinery
Supplies records what was issued/installed on a machine; Contractor
Settlement records whether and how the contractor is charged. These are
linked domains, not interchangeable records.
