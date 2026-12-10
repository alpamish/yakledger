# AppSettings Center — NextErp-Inspired Expansion Plan

Status: proposed implementation plan  
Project: YakLedger  
Branch: `phase1c/financial-data-integrity`

## 1. Objective

Evolve the small legacy Prisma `AppSettings` record into a company-scoped Settings Center suitable for a construction ERP. The goal is a coherent settings experience inspired by the breadth of NextErp, not a literal copy of another product's schema or behavior.

The Settings Center is a navigation and administration surface. It must not become one unvalidated global JSON record or a bypass around domain authorization.

## 2. Compatibility and migration boundary

The legacy `AppSettings` record currently contains:

- `companyName`, `companyLogo`
- `address`, `phone`, `email`, `website`, `taxId`
- `allowSignup`
- `lastSyncTimestamp`, `updatedAt`

Migration rules:

1. Preserve the company name in `core.company.name`.
2. Preserve logo and contact/registration fields in the company settings namespace.
3. Preserve `allowSignup` only as legacy compatibility metadata. It must never enable or disable authentication, user creation, or public registration in the Rust authorization system.
4. Preserve source timestamps as import metadata; do not treat them as destination update timestamps.
5. A logo path is metadata only. File transfer/storage migration is a separate task and must verify the actual file.
6. Preview, conflict detection, explicit apply, source re-read, optimistic version checks, audit logging, and idempotent replay are mandatory.
7. Prisma remains the active legacy path until parity is independently verified. No production import is part of CI.

## 3. Settings Center information architecture

### 3.1 Company profile and branding

- Legal and display name
- Registration/tax identifiers
- Logo and document branding
- Address and contact channels
- Company identity documents and report header/footer defaults

### 3.2 Regional and localization

- Default currency (AFN for the Afghanistan deployment)
- Display language and fallback language
- RTL support and locale direction
- Time zone
- Date, time, decimal, and number formats

### 3.3 Finance and accounting

- Fiscal-year and accounting-period defaults
- Base currency and rounding policy
- Tax configuration and tax-inclusive/exclusive defaults
- Invoice, voucher, and journal numbering policies
- Posting and period-lock controls
- Approval thresholds and financial control defaults

These settings must integrate with existing accounting and budget domain services. They must not silently rewrite posted transactions.

### 3.4 Projects and construction

- Project code/numbering defaults
- Cost-center defaults and hierarchy policies
- Budget control defaults (STOP/WARN/IGNORE)
- Contractor and project document defaults
- Retention and claim workflow defaults

Existing posted-expense budget enforcement remains authoritative.

### 3.5 Inventory and procurement

- Warehouse and stock-location defaults
- Units of measure and conversion policies
- Stock valuation method
- Negative-stock policy (default prohibited)
- Reorder thresholds and procurement defaults
- Inventory document numbering

Inventory valuation and stock movement rules require dedicated domain validation and ledger tests.

### 3.6 Human resources and payroll

- Payroll period and salary defaults
- Attendance and holiday calendars
- Leave and absence policies
- Payroll rounding and deduction defaults
- Employee document defaults

Existing payroll rules remain authoritative until the settings-backed implementation has equivalent regression coverage.

### 3.7 Documents and printing

- PDF page size and margins
- Dari/English templates and RTL typography
- Company header/footer, logo, signatures and stamp placeholders
- Number/date/currency presentation
- Per-document template selection and versioning

### 3.8 Users, security and approvals

- Role and permission administration links
- Approval workflow policies
- Session/security policy visibility
- Audit and privileged-change history

Security controls must be enforced server-side. A UI preference must never grant a permission.

### 3.9 Notifications and integrations

- Email and notification preferences
- Integration connection status
- Webhook/API configuration metadata
- Secret references stored outside ordinary settings payloads

Secrets must be encrypted or delegated to a secrets store; never return them in read APIs or audit payloads.

### 3.10 Backup and operations

- Backup status, schedules and retention visibility
- Import/export tools
- Synchronization status
- System health and maintenance information

Backup operations require dedicated privileged endpoints and audit records; they are not ordinary company preferences.

## 4. Data and API architecture

1. Keep company identity in the company aggregate.
2. Keep settings grouped by domain, with explicit schemas and version fields.
3. Use a tenant/company key for every settings row and enforce it in queries and database constraints.
4. Use typed request/response DTOs and server-side validation; reject unknown or unsupported critical values.
5. Separate read and edit permissions per settings domain (for example company profile, finance, inventory, HR, security).
6. Use optimistic concurrency for updates and record actor, company, domain, changed keys, and timestamp in the audit trail.
7. Do not place credentials, API secrets, passwords, or private keys in generic JSON settings.
8. Provide safe defaults in code and migrations; missing settings must not weaken security or financial controls.
9. Domain services remain the source of truth for enforcement. Settings configure validated policies; they do not bypass domain invariants.

## 5. UI requirements

- One Settings Center entry with grouped sections and search.
- Section landing pages show current values, description, permission requirements, and last-updated metadata.
- Read-only users can inspect settings only where their permissions allow.
- Save actions show validation errors and stale-version conflicts clearly.
- Destructive/security-sensitive changes require explicit confirmation and re-authentication where appropriate.
- Support Dari/English labels, RTL layout, keyboard navigation, and responsive screens.
- Do not expose settings sections to users who lack the corresponding view permission.
- Keep the legacy settings importer separate from normal settings editing and hide it after the migration is formally closed.

## 6. Delivery sequence

### A. Finish and verify legacy import rehearsal

- Use the screenshot-derived row only in the isolated E2E Prisma database.
- Verify preview, conflicts, stale version rejection, explicit apply, read-back, idempotent replay, and changed-source conflict.
- Verify no production database or real company data is touched.
- Keep Phase 2 open until all checks pass.

### B. Settings Center foundation

- Inventory existing settings endpoints, components, permission codes, and consumers.
- Define domain settings contracts and company-scoped persistence.
- Add audit/version/concurrency behavior and permission matrix.
- Build the grouped Settings Center shell and navigation.
- Add API and component tests before migrating individual setting consumers.

### C. Company profile and localization

- Migrate legacy company profile fields into the canonical company profile UI.
- Add localization preferences with explicit defaults.
- Verify RTL, AFN formatting, date/time display, and document output.

### D. Finance and project settings

- Add typed finance and construction preferences.
- Wire settings to existing domain services.
- Add regression tests proving posted ledger values and existing budget controls are unchanged by preference edits.

### E. Inventory, procurement, HR and payroll settings

- Implement each domain separately.
- Preserve inventory and payroll invariants with integration and browser tests.
- Do not expose a setting until its behavior is actually implemented.

### F. Documents, integrations and operations

- Add document templates and branding.
- Add notification/integration configuration with safe secret handling.
- Add backup/operations controls with privileged authorization and audit.

## 7. Required verification

For each domain:

- Tenant isolation and cross-company denial
- View/edit permission matrix
- Input validation and invalid enum rejection
- Stale-version conflict behavior
- Audit event completeness
- Safe defaults when settings are absent
- API integration tests and browser acceptance
- Regression tests for the domain behavior affected by the setting

For the Settings Center as a whole:

- Search and navigation visibility by permission
- Dari/English and RTL layout
- Refresh persistence and session restoration
- No accidental changes to legacy Prisma settings before parity approval
- No production migration/import in CI

## 8. Explicit non-goals

- Do not copy NextErp internals or assume its schema.
- Do not put every configuration into one untyped `AppSettings` JSON blob.
- Do not use `allowSignup` as an authorization switch.
- Do not auto-import production data.
- Do not silently change accounting, payroll, inventory, or project records when a setting changes.
- Do not claim a setting is implemented merely because its UI control exists.
