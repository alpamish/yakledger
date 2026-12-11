# A8 Phase A Evidence — B1 Business Partner Artifact and CI Review

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Reviewed code commit:** `6887aa5582cac6ac5701a0c495bc8efa33dad4a8`  
**Status:** **B1 ARTIFACT REVIEW COMPLETE; RUST CI BLOCKED BY TWO LEGACY TEST FIXTURES; PHASE B FROZEN**  
**Authorization:** read-only review and documentation only. No migration execution, B1 code/test/schema edit, rerun, merge or deployment was performed.

## 1. Executive result

The pre-existing B1 artifacts are internally aligned with the documented identity model at the source level:
- migration `0038_business_partner_foundation.sql`;
- PostgreSQL integration test `business_partner_foundation.rs`;
- the pre-0038 backfill rehearsal in `.github/workflows/rust-validation.yml`;
- the B1 design/acceptance document `phase-b-business-partner-foundation.md`.

The migration rehearsal step passed on code commit `6887aa5582cac6ac5701a0c495bc8efa33dad4a8`. It created a disposable database, applied migrations 0001–0037, seeded deliberately similar contractor/supplier profiles, applied migration 0038, and asserted that the two profiles remained distinct, unclassified, role-state-preserving and source-traceable.

The Rust workspace test step then failed in two existing embedded claims tests because the test fixtures insert a contractor without the now-required `contractors.contractor.business_partner_id`. PostgreSQL rejected those inserts with SQLSTATE `23502` (NOT NULL violation). The test target reported 42 passed and 2 failed.

The browser acceptance workflow passed on the same code commit. This is useful frontend/API acceptance evidence, but it does not make the Rust workspace green.

## 2. Artifact review

### 2.1 Migration 0038

Reviewed `backend/migrations/0038_business_partner_foundation.sql`.

Source-level design observed:
- company-scoped canonical identity, partner-role and source-link tables;
- composite same-company references for partner profiles and audit actors;
- existing contractor/supplier profile IDs remain unchanged;
- one unclassified partner is created per existing profile;
- no identity merge by name, phone, address or tax ID;
- contractor and supplier role statuses are copied independently;
- exact source links are recorded;
- the profile partner columns are made NOT NULL and protected by same-company foreign keys;
- a final assertion block fails migration if profiles are missing role/source traceability.

The design is consistent with the stated B1 no-auto-merge compatibility goal. This is a source review, not an independent execution or proof of all edge cases.

### 2.2 Business Partner integration test

Reviewed `backend/crates/api/tests/business_partner_foundation.rs`.

The test uses only `YL_TEST_DATABASE_URL`; it does not fall back to runtime `DATABASE_URL`. It locally skips without the isolated test URL and fails when `YL_TEST_DATABASE_REQUIRED` is enabled but the URL is missing.

The integration test exercises:
- one partner holding both contractor and supplier roles;
- separate role-profile IDs;
- same-name/same-tax candidates remaining separate;
- duplicate role-profile prevention;
- cross-company profile rejection;
- unique source-link enforcement;
- same-company audit-actor enforcement.

CI step results for this test target are part of the failed Rust workspace test step; the available failure output specifically identifies two claims tests, not this Business Partner test. Do not infer that the whole workspace passed.

### 2.3 Pre-0038 migration rehearsal

Reviewed `.github/workflows/rust-validation.yml`.

The rehearsal uses a separate disposable PostgreSQL database, applies migrations before 0038, inserts same-name/same-tax contractor and supplier profiles with distinct role statuses, applies 0038, and asserts separate identities, UNCLASSIFIED type, preserved role statuses and two linked source records.

On run **48723180779**, step **11 — Rehearse Business Partner backfill with existing profiles — succeeded**. It is a successful historical execution on the reviewed code commit. It must not be repeated while the Phase B freeze is in effect.

### 2.4 Browser acceptance

Reviewed `.github/workflows/browser-acceptance.yml`.

On run **48723180786**, all listed steps succeeded, including:
- applying backend migrations in a disposable PostgreSQL database;
- seeding isolated companies/users/roles/projects;
- tenant-boundary fixture checks;
- starting Rust API and Next.js;
- Playwright typecheck and Chromium setup;
- real browser acceptance tests.

This run is tied to the same code commit as the Rust failure. It does not test or replace the failing Rust claims unit/integration fixtures.

## 3. Exact CI provenance and failure

Code commit: `6887aa5582cac6ac5701a0c495bc8efa33dad4a8`.

| Workflow | Run | Result | Meaning |
|---|---:|---|---|
| Rust validation | [48723180779](https://github.com/alpamish/yakledger/actions/runs/48723180779) | **Failed** | Migration rehearsal passed; workspace test step failed |
| Browser acceptance | [48723180786](https://github.com/alpamish/yakledger/actions/runs/48723180786) | **Passed** | E2E/browser path passed on same commit |

Rust job step results:
- Workspace metadata validation: passed.
- `cargo check --workspace --locked`: passed.
- Isolated PostgreSQL setup: passed.
- SQLx migrations: passed.
- Pre-0038 B1 backfill rehearsal: passed.
- `cargo test --workspace --locked`: failed.
- PostgreSQL backup/restore drill: skipped because the workspace test step failed.

### 3.1 Failure details

1. `routes::claims::concurrent_advance_recovery_tests::second_claim_reads_advance_balance_after_first_recovery_commits`
   - Fixture insert location: `backend/crates/api/src/routes/claims.rs:1502`.
   - Failure: null `business_partner_id` violates the NOT NULL constraint on `contractors.contractor`.

2. `routes::claims::project_scoped_advance_recovery_tests::claim_recovery_reads_only_open_advances_from_the_claim_project`
   - Fixture insert location: `backend/crates/api/src/routes/claims.rs:1310`.
   - Failure: same null `business_partner_id` NOT NULL violation.

The failing row details in the GitHub Actions log confirm that the fixture supplies the legacy contractor fields but leaves `business_partner_id` null. This is a test fixture/schema compatibility defect exposed by migration 0038. The logs do not show a failure in the claim recovery business logic; both tests fail while inserting their contractor fixture, before reaching the intended assertion path.

## 4. Required remediation proposal — not applied

When the owner authorizes B1 remediation, update the two test fixtures in `backend/crates/api/src/routes/claims.rs` so each creates a valid same-company Business Partner and matching CONTRACTOR role/source-link records, then inserts the contractor profile with that partner ID.

Preferred approach:
1. Reuse a shared test fixture helper if one exists or introduce a narrowly scoped helper for these claims tests.
2. Create the partner in the same company/transaction as the contractor fixture.
3. Create its CONTRACTOR role and source-link record with a unique source ID.
4. Insert `contractors.contractor` with `business_partner_id`.
5. Keep the test's existing project/advance/claim behavior and assertions unchanged.
6. Run both targeted tests, then the full required Rust workspace suite on isolated PostgreSQL.
7. Confirm the pre-0038 rehearsal remains passing and the browser acceptance run passes on the same resulting code commit.
8. Confirm the backup/restore drill runs after the Rust suite succeeds.

Do not weaken or remove the NOT NULL/composite-FK constraints to accommodate incomplete test fixtures. Do not introduce a default or shared placeholder partner across companies.

## 5. B1 acceptance status

| Gate | Evidence | Status |
|---|---|---|
| Migration source reviewed | 0038 reviewed | Source review complete |
| Partner role/source-link model | Migration + integration test reviewed | Source review complete |
| No automatic identity merging | Migration logic + rehearsal assertions | Passed in historical rehearsal |
| Existing profile backfill | Pre-0038 rehearsal run 48723180779, step 11 | **Passed** |
| Workspace compile | Rust run 48723180779, step 7 | **Passed** |
| Full Rust workspace tests | Rust run 48723180779, step 12 | **Failed: 2 fixture failures** |
| Browser acceptance | Run 48723180786 | **Passed** |
| Backup/restore drill on this commit | Rust run skipped step 13 | **Not run** |
| Same-head fully green CI | Rust failure remains | **Not satisfied** |
| B1 closure | Requires remediation and same-head verification | **Open** |

## 6. Phase boundary

- Migration 0038 was not applied by this review.
- The pre-0038 migration rehearsal was inspected through existing CI evidence only; it was not rerun.
- No Rust code, migration, test fixture, workflow or frontend file was changed.
- No branch, PR, merge, deployment, import or production database was touched.
- The failure is not waived by the passing browser workflow.

**Disposition:** B1 migration/backfill design has a successful historical isolated rehearsal, but B1 is not CI-green because two existing claims test fixtures do not satisfy the new contractor schema. Keep B1 open and Phase B frozen. The next code action requires explicit authorization to remediate those two fixtures and rerun same-head CI.
