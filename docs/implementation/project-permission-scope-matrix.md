# Permission and project-scope verification matrix

This matrix records the current Rust API policy and the regression coverage in `backend/crates/api/tests/project_scope.rs`, `backend/crates/api/tests/user_permissions.rs`, and the browser acceptance suite.

## Authorization invariants

- Company identity is always taken from the authenticated session, never from a client-supplied company ID.
- Every project lookup is constrained by the actor's company.
- `ProjectScope { all: true }` means all projects in the actor's company; it never grants access to another company.
- A scoped actor may access only project IDs in the authenticated scope.
- Out-of-scope project records are returned as not-found to avoid disclosing their existence.
- Project and cost-center dimensions must belong to the same company. A project-scoped actor cannot use a company-wide cost-center catalogue.
- Module permission and project scope are separate checks. Possessing `expenses:view`, for example, does not grant access to every project.
- Sensitive master-data/operations endpoints that have not implemented row-level project filtering require company-wide project scope.

## Route-family matrix

| Route family | Permission gate | Project-scope rule | Regression evidence |
|---|---|---|---|
| Project list/detail | `projects:view` | List/detail filtered by scope; foreign-company and out-of-scope projects hidden | `project_and_financial_routes_hide_other_projects_unassigned_rows_and_other_companies` |
| Project create and cost-center administration | `projects:create`, `projects:costCenters:create` (and their respective edit/archive permissions) | Company-wide scope required for company-wide administration | Same project-scope test |
| Project membership list | `projects:view` | Actor must be in scope for the project | `project_membership_crud_is_company_scoped_and_audited` |
| Project membership create/update/remove | `projects:members:manage` | Actor must be in scope; target user must belong to same company; roles restricted to MANAGER, ENGINEER, FINANCE, VIEWER | Same membership test; browser acceptance verifies fresh-session revocation |
| Expenses | `expenses:view/create/edit/...` | Project and cost-center dimensions checked; list and detail filtered to allowed project rows; unassigned and mixed/other-project rows hidden | Project/financial route test |
| Journals | `accounting:view/create/...` | Every line dimension checked; mixed-project journal hidden from a single-project actor | Project/financial route test |
| Contractor contracts | `contractors:view` and action-specific permissions | Contract project must be in scope; list/detail filtered | `contractor_contracts_claims_and_claim_transitions_are_project_scoped` |
| Contractor claims and transitions | `contractors:claims:view/submit/verify/finance-review/approve` | Claim's project and cost center checked on reads and state transitions; blocked transition must not mutate | Same claim-scope test |
| Assets | `assets:view/create/edit/...` | Company-wide scope required until row-level project filtering is implemented | `project_scope_policy_matrix_blocks_company_wide_catalogues_and_operations` |
| Inventory items, warehouses and stock operations | `inventory:view/create/edit/...` | Company-wide scope required until project-filtered stock views and operations are implemented; supplied dimensions still checked against company | Same policy-matrix test; inventory API tests |
| Procurement suppliers, purchase orders, receipts and invoices | `suppliers:* / procurement-specific permissions` | Company-wide scope required for the current procurement route family | Same policy-matrix test; procurement tests |
| Employees, attendance, advances, loans and payroll | `employees:* / payroll-specific permissions` | Company-wide scope required for the current payroll route family | Same policy-matrix test; payroll tests |
| Payments | `payments:view/create/reverse` | Company-wide scope required for current payment list/detail and posting operations | Same policy-matrix test; payment tests |
| User permission overrides | `users:managePermissions` | Target user must be in actor's company; actor cannot grant a permission they do not hold; super-admin protections apply | `user_permissions.rs` |
| Company settings domains | `settings:{domain}:view/edit` | Session company scope; cross-tenant rows are never returned | `company_settings_http.rs` |

## Role and scope expectations

| Actor profile | Project scope | Expected access |
|---|---|---|
| Company administrator | All projects in own company | Company-wide master data and operational endpoints, subject to explicit module permissions |
| Project manager | Assigned project IDs | Project CRUD/detail within assigned scope where permitted; member administration only with `projects:members:manage`; project-linked financial records only within scope |
| Project finance user | Assigned project IDs | Read/write only to permitted finance functions and records carrying an allowed project dimension |
| Project viewer | Assigned project IDs | Read-only access to permitted project and project-linked records; no writes or membership changes |
| User with no project assignment | Empty project scope | No project-specific records; no implicit company-wide access |

## Current verification and limits

- The existing PostgreSQL route-level tests cover company boundaries, project list/detail, project-linked expenses/journals, contracts/claims, membership CRUD, permission override least privilege, and non-mutation after denied claim transitions.
- The added policy-matrix test verifies both sides of the policy: a user who has the module view permission but only one-project scope is denied from asset, inventory, warehouse, supplier, employee, payment, and contractor company-wide catalogue endpoints; a company-wide actor with the same module permissions can successfully list each catalogue.
- The HTTP settings test exercises cookie authentication and tenant isolation through the actual Axum router.
- Browser acceptance previously verified project permission boundaries, tenant isolation, project membership assignment/removal, and fresh-session revocation.

## Explicit follow-up gate

This matrix verifies the currently implemented access model; it does not claim that project-scoped access is available for assets, inventory, procurement, payroll, or payments. Those routes intentionally fail closed for project-scoped users. Enabling those users later requires project-filtered list/detail SQL, write-dimension checks, and corresponding allow/deny tests for every route—not removal of the company-wide guard alone.
