# Phase B — Business Partner and Contractor Foundation

Status: **B1 schema foundation in progress**  
Branch: `phase2a/contractor-contract-management`  
Repository: `alpamish/yakledger`

## 1. Objective

Introduce a shared, company-scoped Business Partner identity for individuals and companies. Contractor and supplier are independent roles over that identity. Preserve existing contractor/supplier profile IDs, foreign-key history and API behavior while the new foundation is introduced.

This phase does not replace the legacy Prisma models or migrate all UI clients. It adds the canonical identity layer and compatibility links first.

## 2. Existing PostgreSQL baseline

- `contractors.contractor` is defined in migration `0007_contractors.sql`.
- `procurement.supplier` is defined in migration `0010_procurement.sql`.
- Both are company-scoped, but they are separate records with separate UUIDs and no shared party identity.
- Contractor and supplier profiles each contain overlapping name/contact/tax/address fields.
- Their child tables generally reference profile IDs independently; the existing API validates company ownership in queries, but composite tenant-safe FKs are not yet comprehensive.
- Migration `0020_legacy_identity_mapping.sql` is for user identity mapping, not Business Partners.
- No Business Partner, partner-role or partner-source-link table existed before migration `0038`.

## 3. B1 data model

### 3.1 `core.business_partner`

Canonical identity row:
- `id`, `company_id`;
- `party_type`: `PERSON`, `COMPANY`, or `UNCLASSIFIED` (legacy backfill only);
- `display_name`, optional `legal_name`, `tax_id`, `national_id`, optional shared partner code;
- identity status, audit timestamps/actors and optimistic version;
- unique `(company_id, id)` for composite same-company references.

Do not impose unique tax/national IDs in B1; existing data may contain duplicates and identity matching must be reviewed.

### 3.2 `core.business_partner_role`

Independent role assignment:
- role codes `CONTRACTOR` and `SUPPLIER` for B1;
- role-specific status (for example contractor SUSPENDED while supplier remains ACTIVE);
- company/partner composite FK;
- unique `(company_id, business_partner_id, role_code)`.

A single partner may hold both roles. Role status must not silently change the identity or the other role.

### 3.3 `core.business_partner_source_link`

Traceability to source records:
- company, partner, source system, source type, source ID and link status;
- unique `(company_id, source_system, source_type, source_id)`;
- current Rust contractor/supplier IDs are recorded as source links;
- future `custom.db`/Prisma import IDs can be linked after sanitized reconciliation.

### 3.4 Existing role-profile tables

Keep `contractors.contractor` and `procurement.supplier` as role profiles for compatibility. Add a required `business_partner_id` and composite same-company FK to `core.business_partner(company_id,id)`. Add `UNIQUE(company_id,business_partner_id)` to each profile table, allowing one contractor profile and one supplier profile to share a partner while preventing duplicate profiles of the same role.

Keep all existing profile IDs unchanged. Do not rewrite contract, claim, advance, PO, GRN or invoice foreign keys.

## 4. Legacy backfill policy

- Backfill each existing contractor row to its own new Business Partner.
- Backfill each existing supplier row to its own new Business Partner.
- Set legacy `party_type = UNCLASSIFIED`; do not infer PERSON/COMPANY from name, legal name, contact person, tax ID or national ID.
- Preserve current name/legal name/tax/national ID on the identity row; leave detailed contacts/address on the existing role profile until B3.
- Preserve each profile's current role status in `business_partner_role`.
- Record source links to the exact existing Rust profile UUID.
- Do **not** merge a contractor and supplier because their names, phones, addresses or IDs look alike. A later explicit review may link both role profiles to one verified Business Partner with an auditable action.
- Do not mutate `custom.db` or import it during B1.

## 5. B1 migration order

1. Create `core.business_partner`, `core.business_partner_role` and `core.business_partner_source_link`.
2. Add nullable `business_partner_id` columns to contractor and supplier profiles.
3. Backfill one identity per existing profile row using a stable source-row mapping CTE.
4. Insert the corresponding role assignment and source link.
5. Assert no contractor/supplier row remains unlinked and every profile has exactly one matching role/source link.
6. Add composite unique keys and same-company foreign keys, including same-company audit actor references.
7. Set both profile `business_partner_id` columns NOT NULL.
8. Keep all old fields and IDs unchanged.

## 6. Follow-on Phase B work

- B2: typed contractor category catalogue with the eight confirmed categories.
- B3: shared partner contacts and addresses with primary/contact-purpose rules.
- B4: private bank-account records, verification/default state and masked read DTOs. Do not store plaintext bank account numbers or log them; encryption/key management must be designed before implementation.
- B5: private document metadata and authorized download references; no public `document_url` as the canonical file location.
- B6: scoped Rust CRUD/search API with canonical DTOs and explicit role-specific permissions.
- B7: simple Next.js partner/contractor/supplier screens and legacy ID mapping/import rehearsal.

## 7. Security and data integrity

- Every row is company-scoped.
- Role/profile/source links and audit actors use composite same-company FKs.
- No endpoint accepts an arbitrary partner/profile ID without company and role validation.
- Role permissions, record authority and project scope remain separate.
- Bank and document data are private and masked.
- Source links and identity changes are audited.
- Financially active records cannot be merged automatically.
- No deletion of an identity referenced by a contract, claim, advance, purchase order, receipt or invoice; use archive/deactivate and explicit reassignment workflows.
- All partner mutations, role changes and source-link changes must call `yl_core::audit::record` in the same transaction as the mutation. Mutable timestamps alone are not an audit trail.

## 8. B1 acceptance

- Clean SQLx migration applies on isolated PostgreSQL.
- A separate pre-0038 migration rehearsal seeds existing contractor/supplier rows with identical identity hints and proves they remain separate after backfill.
- Existing contractor/supplier profile IDs and all child FK counts remain unchanged.
- Every existing contractor/supplier row has exactly one Business Partner link and matching role.
- Contractor and supplier profiles remain distinct even when their names/tax IDs match.
- A verified partner can hold both CONTRACTOR and SUPPLIER roles without duplicate identity.
- Cross-company partner/profile and audit-actor links are rejected by database constraints.
- Legacy source links are unique and traceable.
- Migration fails closed if any profile remains unlinked.
- `cargo test --workspace --locked` and browser acceptance pass on the phase2a branch.

## 9. Non-goals

B1 does not implement contract hierarchy/rates/variations, machinery/fuel, inventory settlement, contractor financial posting, wallet redesign, broad API cutover, or destructive legacy merging. Those remain in their assigned phases.


## 11. B1 implementation record

Implemented on `phase2a/contractor-contract-management`:
- `backend/migrations/0038_business_partner_foundation.sql` creates the shared identity, role and source-link tables; adds required partner links to existing contractor/supplier profiles; preserves profile UUIDs; backfills one unclassified identity per existing profile; and adds same-company composite FKs for profiles and audit actors.
- The migration deliberately does not match/merge rows by name, tax ID, phone or address. Same-name/same-tax contractor and supplier profiles remain separate until explicitly reviewed.
- `backend/crates/api/tests/business_partner_foundation.rs` tests multiple roles on one partner, duplicate same-name/tax candidates, duplicate profile/source rejection, cross-company profile rejection and same-company audit actor enforcement.
- `.github/workflows/rust-validation.yml` now creates a separate disposable pre-0038 database, applies migrations 0001–0037, seeds same-name/same-tax contractor and supplier rows with different role statuses, applies 0038, and asserts the rows remain separate with their roles/source links preserved.

CI verification for this B1 implementation is pending. The migration and test must pass Rust validation and the browser acceptance workflow before B1 is closed.
