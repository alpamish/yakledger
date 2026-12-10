# Legacy AppSettings import rehearsal record

## Source snapshot inspection

The uploaded `custom.db` was inspected through a read-only SQLite connection. It has the Prisma `AppSettings` schema but contains zero rows. All 75 tables in that snapshot are empty. Therefore there is no real AppSettings row to export from this snapshot and no source-specific values were imported.

## Sanitized fixture

A synthetic, non-personal fixture is stored at `backend/crates/api/tests/fixtures/legacy_app_settings_sanitized.json`. It follows the legacy camelCase schema exactly and contains only synthetic company, contact, tax, and account values.

## Rehearsal coverage

The PostgreSQL-backed test `legacy_app_settings_import_is_dry_run_conflict_checked_and_idempotent` reads the fixture with `include_str!` and verifies read-only dry-run, conflict detection, explicit overwrite confirmation, stale-version rejection, mapping of company name and tax ID, mapping of logo/address/phone/email/website, preservation of unrelated preferences, safe storage of `allowSignup` under `legacyCompatibility.allowSignup`, idempotent replay, and changed-source conflict.

The HTTP integration test `legacy_app_settings_import_http_route_supports_preview_review_apply_and_replay` exercises the real Axum route with a session cookie and permission grants, including preview, rejected unconfirmed overwrite, confirmed apply, database readback, audit receipt, and replay.

## Safety decision

No import was run against a real company database. Prisma remains operational until a populated sanitized export is reviewed and production migration is explicitly authorized. The empty `custom.db` snapshot cannot establish that the operational source is empty.

## Closure gate

The importer implementation and synthetic rehearsal are covered. A real source rehearsal remains a data-dependent acceptance step and requires a populated sanitized AppSettings export. Do not infer or fabricate source values to fill the missing row.
