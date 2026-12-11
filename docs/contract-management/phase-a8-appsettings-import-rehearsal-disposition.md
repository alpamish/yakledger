# A8 Phase A Evidence — AppSettings Import Rehearsal Disposition

**Repository:** `alpamish/yakledger`  
**Branch:** `phase2a/contractor-contract-management`  
**Status:** **SYNTHETIC DATABASE/HTTP REHEARSAL IMPLEMENTED IN SOURCE; POPULATED LEGACY-SOURCE REHEARSAL BLOCKED BY EMPTY SNAPSHOT**  
**Authorization:** no production import or data migration is authorized. Phase B remains frozen.

## 1. Result

The AppSettings importer has meaningful PostgreSQL-backed and real Axum HTTP test coverage using sanitized synthetic values. The previously uploaded `custom.db` snapshot was read-only profiled and contained zero rows in all 75 tables, including zero `AppSettings` rows. Therefore a source-faithful rehearsal against a populated legacy export cannot be completed from that snapshot.

This is a data-availability limitation, not a reason to invent values or to declare the production source empty.

## 2. Verified implementation and test assets

- Target schema receipt: `backend/migrations/0033_legacy_app_settings_import.sql` creates a company-scoped, unique source-key receipt with source hash, source timestamps, importer, result and import timestamp.
- Runtime implementation: `backend/crates/api/src/routes/company.rs` provides dry-run/apply modes, source hashing, conflict reporting, explicit overwrite confirmation, expected company version and settings timestamp checks, idempotent receipts, transactional audit and safe mapping of legacy `allowSignup` into `legacyCompatibility.allowSignup`.
- Synthetic fixture: `backend/crates/api/tests/fixtures/legacy_app_settings_sanitized.json`.
- Database-backed test: `backend/crates/api/tests/company_settings.rs`, test `legacy_app_settings_import_is_dry_run_conflict_checked_and_idempotent`.
- HTTP integration test: `backend/crates/api/tests/company_settings_http.rs`, test `legacy_app_settings_import_http_route_supports_preview_review_apply_and_replay`.
- Existing rehearsal record: `docs/implementation/legacy-appsettings-import-rehearsal.md`.

The database-backed test covers dry-run, conflict detection, explicit overwrite, stale company-version rejection, stale settings-timestamp rejection, preservation of unrelated preferences, mapping of company name/tax ID/logo/address/phone/email/website, safe compatibility storage for `allowSignup`, idempotent replay and changed-source conflict.

The HTTP test exercises the real Axum route with a session cookie and permissions, preview, rejected unconfirmed overwrite, confirmed apply, database readback, audit receipt and replay.

## 3. What has and has not been rehearsed

| Stage | Evidence | Disposition |
|---|---|---|
| Sanitized synthetic source fixture | Committed JSON fixture following legacy camelCase AppSettings schema | Complete |
| PostgreSQL importer behavior | Source test covers dry-run/apply/conflict/stale versions/idempotency | Implemented in source; historical CI evidence must be revalidated on the intended current code head |
| Real HTTP route | Axum session-cookie and permission integration test | Implemented in source; historical CI evidence must be revalidated on intended current code head |
| Populated legacy AppSettings export | Uploaded `custom.db` has zero AppSettings rows | **Blocked — no source row exists in supplied snapshot** |
| Source-faithful preview/apply rehearsal | Cannot derive a source-faithful payload from an empty source | **Blocked pending populated sanitized export** |
| Production import | No production source or target database was accessed | Not performed; separate explicit approval required |

## 4. Required next steps when a populated source export exists

1. Obtain a sanitized, read-only export of the actual legacy `AppSettings` row from the intended source database. Do not assume the uploaded empty `custom.db` is the production source.
2. Preserve source provenance: export timestamp, source database identifier (non-secret), schema version, row count, file hash and sanitization record.
3. Validate the exported JSON against the legacy schema; do not include secrets, session material or private credentials.
4. Run preview against an isolated disposable PostgreSQL database with a seeded company/settings state.
5. Review every conflict and mapping, including company name/tax ID and the legacy compatibility field.
6. Apply only after explicit reviewer confirmation in the isolated copy.
7. Verify resulting company/settings rows, import receipt hash, audit event, idempotent replay and changed-source conflict.
8. Save sanitized before/after evidence and test logs. Do not run the importer against production as part of this Phase A task.

## 5. Safety and phase boundary

- `custom.db` remains a legacy source only; it is not the final ERP database or schema baseline.
- The supplied snapshot's empty tables do not prove the live/operational legacy database is empty.
- No source database was modified.
- No production database was accessed.
- No importer was run against a live company.
- No migration was applied as part of this evidence review.
- No B1/B2–B7 implementation work was performed.

**Disposition:** synthetic importer behavior is covered in source and tests; populated-source rehearsal remains blocked by missing source data. Keep this as an explicit A8 hold item until a populated sanitized export is available. Phase B remains FROZEN.
