# Cost Center Administration (Phase 2.4)

## Scope

The Rust API is the authoritative company-wide cost-center service. The frontend management page is available from **Finance → Cost Centers** and uses the existing authenticated BFF routes; it does not call Prisma.

## Implemented management experience

- Company-wide hierarchy listing, with parent-first indentation and archived records retained for historical visibility.
- Create a top-level or child cost center. Codes are optional; the Rust service generates the next CC- sequence when omitted.
- Create group nodes and posting-leaf nodes.
- Edit name, parent, group/leaf designation, and ACTIVE/INACTIVE state.
- Optimistic concurrency: updates and archive requests carry expected_version; stale writes are rejected and the page refreshes after a stale-version response.
- Archive is a separate, confirmed action. The UI explains that archive is blocked while the node has non-archived children or is referenced by project defaults or budget lines.
- Permission-aware controls use projects:view, projects:costCenters:create, projects:costCenters:edit, and projects:costCenters:archive.

## Server-side invariants remain authoritative

The UI does not attempt to replace backend validation. Rust enforces company-wide project scope and permissions, active-group parent selection, no hierarchy cycles, group nodes for parents with children, child and active-project-default constraints on deactivation, and project-default/budget-line/child reference checks on archive. Every create/update/archive is audited by the Rust service.

Company-wide cost-center listing is not available to project-scoped users. The page surfaces the API denial and explains the scope boundary rather than exposing an incomplete or misleading catalogue.

## Fiscal-dimension integration

The cost-center API is already used by the Rust-backed project-expense form and project budget dimensions. Project default cost-center inheritance and explicit expense override are documented in PROJECT_BUDGET_CONTROLS.md. This page administers the shared dimension; it does not silently rewrite existing project defaults or budget lines when a center is renamed, deactivated, or archived.

## Verification status

The frontend API contract suite covers list, create, update, archive, URL encoding, optimistic version payloads, and preservation of server-side conflict messages. Current-head CI and browser-level acceptance remain pending. No production cost-center records are modified by this implementation.
