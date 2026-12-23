# PostgreSQL-only runtime and test policy

**Status:** approved architecture for this branch.  
**Scope:** YakLedger / YakhshiLedger only. YakAssist is a separate project and is not covered by this document.

## Canonical database engine

PostgreSQL is the only supported database engine for YakLedger application runtime, development, CI, integration tests, and production.

- The Next.js application uses the canonical Prisma schema at `prisma/schema.prisma`, whose datasource provider is `postgresql`.
- The Rust backend uses SQLx with the PostgreSQL driver and PostgreSQL migrations under `backend/migrations/`.
- Prisma and SQLx retain explicit schema/migration ownership. Prisma manages its application schema; SQLx owns its named Rust schemas and migration history. Do not let one migration system rewrite the other's metadata.
- Disposable, loopback-only PostgreSQL databases are required for tests. Test setup must fail closed and must never fall back to development, production, shared, or legacy database URLs.
- SQLite adapters, generated clients, packages, test configurations, services, or runtime fallbacks must not be reintroduced.

Cargo may retain optional SQLx driver package records (including SQLite/MySQL) in `backend/Cargo.lock` because SQLx declares those drivers as optional dependencies. Their presence in the lockfile does not enable them. CI inspects the resolved feature graph and fails if either non-PostgreSQL driver is active; the application dependency graph must remain PostgreSQL-only.

## Legacy SQLite is not an application database

The old SQLite database is a historical migration source only. It is not a supported YakLedger runtime, development, or test database and must never be selected by `DATABASE_URL`.

The narrowly scoped scripts under `scripts/migration/` may inspect a sanitized, read-only legacy SQLite export when a one-time data migration explicitly requires it. They must:
- open the source read-only;
- never write to the source database;
- never connect to or mutate the PostgreSQL target;
- emit only reconciliation/profiling outputs needed for manual migration decisions; and
- remain separate from the application and PostgreSQL test harness.

The Python helper tests exercise pure CSV and normalization functions and do not create or connect to a SQLite database. SQLite is not part of the app dependency graph or test database stack.

## Change controls

Any proposal to add another database engine requires explicit architecture approval. A migration-only source reader does not authorize a second runtime database, a second Prisma client, or SQLite test infrastructure.

Production Prisma migration baselining remains a separate release gate: it requires a verified backup, isolated restore rehearsal, schema equivalence checks, SQLx metadata preservation, and explicit production approval. Never run baseline resolution or schema-changing commands against production as part of ordinary development or CI.
