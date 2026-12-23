# Testing and Data Integrity

| Field | Value |
|---|---|
| Current suite | Vitest suite on disposable PostgreSQL 16 |
| Current strengths | PostgreSQL-backed app and integration tests, payroll, contractor, stock, fuel, permissions, reports, TypeScript checks |
| Current gaps | Prisma migration baseline and production cutover remain pending controlled review |
| Target | Test pyramid over PostgreSQL, property-based financial invariants, reconciliation gates |
| Status | PostgreSQL-only CI validation; production migration is a separate release gate |

---

## 1. Testing philosophy

Financial software fails in ways that are hard to see:

- a journal that does not balance,
- a payment posted twice,
- a retention release above the held amount,
- a stock issue that drives quantity negative,
- a payroll allocation that sums to 99.99%,
- a report that disagrees with the ledger.

Tests must target **invariants**, not only happy paths. The most valuable tests are:

1. double-entry balance,
2. exactly-once posting,
3. monotonic balances,
4. caps and limits,
5. concurrency,
6. reconciliation,
7. report arithmetic.

```mermaid
flowchart TB
  E2E[E2E: critical user journeys] --> INT[Integration: API + Postgres]
  INT --> PROP[Property: invariants]
  PROP --> UNIT[Unit: money, dates, state machines]
  UNIT --> STATIC[Static: types, lints, schema checks]
```

---

## 2. Current test baseline (2026-12-23)

Verified on the PostgreSQL-only migration branch:

- `prisma/schema.prisma` is the canonical PostgreSQL schema and generates the standard `@prisma/client`.
- `bun run test`, `test:watch`, and `test:coverage` all use `vitest.pg.config.ts`; the default `vitest.config.ts` re-exports that configuration.
- `TEST_PG_DATABASE_URL` is mandatory. `tests/pg/db-safety.ts` fails closed unless the target is a dedicated loopback PostgreSQL test database.
- Tests run single-fork against real PostgreSQL, not SQLite or a mocked database.
- CI provisions PostgreSQL 16 and runs application/test TypeScript checks, the full Vitest suite, focused PostgreSQL regression suites, Rust/SQLx migrations and tests, Prisma/SQLx coexistence checks, backup/restore rehearsal, and browser acceptance.
- The legacy project-reference helper's CI tests exercise CSV and normalization functions only; they do not open a SQLite database.

The most recent complete frontend/PostgreSQL CI run passed both jobs, including application and test typechecks and the full Vitest audit. Rust/SQLx and browser acceptance checks are run separately and must be verified against the latest commit before release.

Remaining release gate:

- The Prisma PostgreSQL migration baseline has not been established for an existing deployment. It requires a verified backup, isolated restore, exact schema comparison, SQLx metadata preservation, and separate production approval. Do not treat successful disposable-database tests as production migration approval.

Strengths:

- Real PostgreSQL semantics for locking, numeric types, indexes, constraints, and transactions.
- Broad contractor, payroll, inventory, fuel, permission, and reporting coverage.
- Dedicated safety gates that prevent tests from silently falling back to development or shared databases.

---

## 3. Target test layers

### 3.1 Static checks

| Check | Tool | Failure |
|---|---|---|
| Rust format | `cargo fmt --check` | Block |
| Rust lints | `cargo clippy -D warnings` | Block |
| No `f64` in financial crates | custom grep/Clippy | Block |
| No `unwrap` in request paths | Clippy restriction | Block |
| SQLx offline cache | `cargo sqlx prepare --check` | Block |
| TypeScript strict | `tsc --noEmit` | Block |
| ESLint | `eslint` | Block |
| Schema parity | migration vs models | Block |
| Secret scan | `gitleaks` | Block |
| Dependency licenses | `cargo-deny` | Block |
| OpenAPI breaking change | `oasdiff` | Block |

`typescript.ignoreBuildErrors` must be removed before Phase 3.

### 3.2 Unit tests

Fast, no I/O:

- money arithmetic and overflow,
- minor-unit conversion and rounding,
- date/period boundaries,
- state machine transitions,
- retention cap,
- advance recovery FIFO,
- payroll calculator,
- allocation residual,
- permission resolution,
- query key builders (frontend).

Target: < 5 seconds for the whole unit suite.

### 3.3 Property-based tests

Use `proptest` for invariants:

```rust
proptest! {
    #[test]
    fn journal_always_balances(lines in arb_balanced_lines()) {
        let journal = Journal::new(lines);
        prop_assert_eq!(journal.total_debit(), journal.total_credit());
    }

    #[test]
    fn reversal_nets_to_zero(journal in arb_posted_journal()) {
        let reversal = journal.reverse();
        prop_assert_eq!(journal.net(), reversal.net().neg());
    }

    #[test]
    fn retention_release_never_exceeds_held(
        held in 0i64..1_000_000,
        releases in prop::collection::vec(0i64..1_000_000, 0..20),
    ) {
        let mut remaining = held;
        for r in releases {
            let applied = r.min(remaining);
            remaining -= applied;
            prop_assert!(remaining >= 0);
        }
    }

    #[test]
    fn allocation_sums_exactly(total in 0i64..10_000_000, n in 1usize..20) {
        let parts = allocate_minor(total, &vec![Decimal::ONE; n]);
        prop_assert_eq!(parts.iter().sum::<i64>(), total);
    }
}
```

Also property-test:

- stock quantity never negative under valid issue sequences,
- payment allocations never exceed the payment,
- payroll project allocation sums to gross,
- trial balance always sums to zero after any sequence of balanced journals.

### 3.4 Integration tests

Use `sqlx::test` with a real PostgreSQL container.

```rust
#[sqlx::test(migrations = "./migrations")]
async fn posting_claim_creates_balanced_journal(pool: PgPool) {
    let app = TestApp::new(pool).await;
    let claim = app.create_claim(fixtures::claim()).await;

    let posted = app.post_claim(claim.id).await.unwrap();

    let journal = app.journal_for_source("contractor_claim", claim.id).await;
    assert_eq!(journal.total_debit_minor, journal.total_credit_minor);
    assert_eq!(posted.status, "POSTED");
}
```

Cover:

- every posting rule,
- every error code,
- period boundaries,
- budget STOP/WARN,
- account role resolution,
- company isolation,
- project access,
- reversal,
- idempotency,
- unique source constraint.

### 3.5 Concurrency tests

These are mandatory for financial correctness.

```rust
#[tokio::test]
async fn double_post_yields_one_journal() {
    let app = TestApp::new().await;
    let claim = app.create_and_submit_claim().await;

    let (a, b) = tokio::join!(
        app.post_claim(claim.id),
        app.post_claim(claim.id),
    );

    let successes = [a, b].iter().filter(|r| r.is_ok()).count();
    assert_eq!(successes, 1);
    assert_eq!(app.count_journals_for(claim.id).await, 1);
}
```

Also:

- two payments against one claim: total ≤ net,
- concurrent stock issue: no negative quantity,
- concurrent depreciation: one journal per asset/period,
- concurrent period close: one winner,
- concurrent idempotent retry: one side effect.

### 3.6 API contract tests

- Generate OpenAPI from Rust.
- Generate TypeScript types.
- Compile the frontend against them.
- `oasdiff` fails on breaking changes.
- Snapshot problem-details shapes.
- Test every route for:
  - 401 unauthenticated,
  - 403 wrong permission,
  - 403 wrong project,
  - 404 wrong company,
  - 422 invalid payload,
  - 200/201 happy path.

### 3.7 End-to-end tests

Playwright against a seeded environment.

Critical journeys:

1. Login → dashboard → switch project.
2. Create expense → submit → approve → pay → trial balance.
3. Create claim → submit → verify → finance review → post → pay → payable zero.
4. Payroll generate → approve → pay → salary payable zero.
5. Stock receipt → issue to project → project cost.
6. Fuel purchase → issue to machine → project cost.
7. Close period → posting blocked.
8. Reverse payment → original + reversal visible.
9. Export report → file downloads.
10. Permission-denied route.

### 3.8 Report golden tests

For each financial report:

- fixed dataset,
- expected output snapshot (CSV/JSON),
- assertion that report totals tie to trial balance,
- assertion that drill-down sums to the report line.

Reports to cover first:

- trial balance,
- income statement,
- balance sheet,
- general ledger,
- project P&L,
- contractor payable aging,
- retention,
- payroll payable,
- inventory valuation,
- budget vs actual.

### 3.9 Migration tests

- Load a production-like snapshot into a staging database.
- Run migrations.
- Run backfills.
- Assert row counts and checksums.
- Run reconciliation queries.
- Compare against the signed-off workbook.
- Run twice; assert idempotency.

### 3.10 Performance tests

Use `k6` or `locust`:

| Scenario | Target |
|---|---|
| 50 concurrent users browsing | p95 < 500 ms |
| 10 concurrent postings | p95 < 500 ms, no deadlock |
| Trial balance 1 year | p95 < 1.5 s |
| General ledger 100k lines | p95 < 1 s |
| Payroll 1,000 employees | < 30 s |
| Stock import 10,000 rows | < 60 s |
| PDF generation | < 30 s async |

Run before each phase gate and after major index changes.

### 3.11 Security tests

- Authorization matrix for every route.
- Cross-company access.
- Cross-project access.
- SQL injection attempts on filters.
- XSS payloads in text fields.
- CSRF missing/invalid token.
- Rate limit and lockout.
- File upload magic-byte mismatch.
- Session revocation and refresh reuse.
- Secret scan.

---

## 4. Test data management

### 4.1 Fixtures

- Deterministic IDs and dates.
- One company, two projects, two cost centers.
- Chart of accounts seeded.
- Contractors, employees, suppliers, items, warehouses.
- A posted opening journal.
- No random data in assertions.

### 4.2 Factories

```rust
pub struct ClaimFactory {
    gross: MoneyMinor,
    retention_pct: Decimal,
    advance_recovery: MoneyMinor,
}

impl ClaimFactory {
    pub fn simple() -> Self { ... }
    pub fn with_retention(pct: Decimal) -> Self { ... }
    pub async fn create(&self, app: &TestApp) -> Claim { ... }
}
```

### 4.3 Isolation

- Each integration test gets a transaction or a fresh schema.
- `sqlx::test` creates a database per test by default.
- No shared mutable global state.
- No test depends on execution order.

### 4.4 Production-like data

- Anonymize a production snapshot for performance and migration tests.
- Never use real salaries or national IDs in lower environments.
- Keep a small deterministic dataset for CI and a large anonymized dataset for load tests.

---

## 5. Financial invariants to test

| Invariant | Test type |
|---|---|
| Journal debit = credit | Unit, property, integration |
| Posted journal immutable | Integration, DB trigger |
| One journal per source | Integration, constraint |
| Reversal equal and opposite | Property, integration |
| Reversal at most once | Integration |
| Period closed rejects postings | Integration |
| Account belongs to company | Integration |
| Project belongs to company | Integration |
| Budget STOP blocks | Integration |
| Budget WARN allows and emits | Integration |
| Retention release ≤ held | Property |
| Advance recovery ≤ outstanding | Property |
| Payment allocation ≤ payment | Property, integration |
| Payroll allocation = gross | Property |
| Stock never negative | Property, integration |
| Stock valuation = ledger sum | Reconciliation |
| Subledger = control account | Reconciliation |
| Trial balance = zero | Report |
| Balance sheet balances | Report |
| P&L ties to retained earnings | Report |
| Project P&L ties to GL | Report |
| Idempotent retry returns same result | Integration |
| Concurrent post yields one journal | Concurrency |

---

## 6. Production data integrity

Tests are necessary but not sufficient. Run continuous checks.

### 6.1 Nightly reconciliation job

```sql
-- Journals must balance
SELECT journal_id
FROM accounting.journal_line
GROUP BY journal_id
HAVING SUM(debit_minor) <> SUM(credit_minor);
```

```sql
-- Contractor subledger vs GL
WITH subledger AS (
  SELECT company_id, SUM(net_minor - paid_minor) AS balance
  FROM contractors.claim
  WHERE status = 'POSTED'
  GROUP BY company_id
),
gl AS (
  SELECT je.company_id, SUM(jl.credit_minor - jl.debit_minor) AS balance
  FROM accounting.journal_line jl
  JOIN accounting.journal_entry je ON je.id = jl.journal_id
  JOIN accounting.account a ON a.id = jl.account_id
  WHERE je.status = 'POSTED' AND a.account_type = 'PAYABLE'
  GROUP BY je.company_id
)
SELECT * FROM subledger FULL JOIN gl USING (company_id)
WHERE subledger.balance IS DISTINCT FROM gl.balance;
```

### 6.2 Alerts

| Condition | Severity |
|---|---|
| Unbalanced journal | Critical |
| Duplicate source journal | Critical |
| Posting in closed period | Critical |
| Subledger ≠ GL | High |
| Stock valuation ≠ GL | High |
| Negative stock | High |
| Idempotency mismatch | High |
| Failed outbox event > 5 attempts | Medium |
| Outbox lag > 5 minutes | Medium |
| Slow query > 1 s | Low |

### 6.3 Period close gate

Period close fails if:

- unbalanced journals exist,
- drafts exist for the period,
- subledger reconciliation fails,
- inventory valuation fails,
- unreconciled payments exceed tolerance,
- negative stock exists,
- unposted depreciation exists.

---

## 7. CI pipeline

```mermaid
flowchart LR
  PR[Pull request] --> F[Format + lint]
  F --> T[Unit + property]
  T --> P[Postgres integration]
  P --> C[Concurrency]
  C --> O[OpenAPI diff]
  O --> S[Security scan]
  S --> B[Build]
  B --> E[E2E smoke]
  E --> M[Merge]
```

| Stage | Time budget |
|---|---|
| Format + lint | < 2 min |
| Unit + property | < 5 min |
| Integration + concurrency | < 15 min |
| OpenAPI + security | < 5 min |
| Build | < 8 min |
| E2E smoke | < 15 min |

Nightly:

- full E2E,
- load test,
- migration test on anonymized snapshot,
- dependency audit,
- container scan.

---

## 8. Coverage targets

Coverage is a guide, not a goal.

| Area | Target |
|---|---|
| Money and rounding | 100% branch |
| Posting rules | 100% rule coverage |
| State machines | 100% transition coverage |
| Permission matrix | 100% route coverage |
| Services | ≥ 85% line |
| Repositories | ≥ 70% line, all queries exercised |
| Frontend components | ≥ 70% line for critical forms |
| Overall | ≥ 80% line |

A missing branch in `posting.rs` is more serious than 10% lower coverage in a presentational component.

---

## 9. Test environment

- PostgreSQL 16 container.
- Redis optional for rate limiting; use in-memory in tests.
- S3-compatible MinIO for file tests.
- Fixed clock injection for date/period tests.
- No network access in unit tests.
- Seed script idempotent.
- One command: `make test`.

---

## 10. Definition of done for a financial feature

A feature is not done until:

- [ ] Unit tests cover money and state transitions.
- [ ] Property tests cover caps and allocations.
- [ ] Integration tests cover the posting rule.
- [ ] Concurrency test covers double submit.
- [ ] Trial balance remains balanced.
- [ ] Subledger reconciles to control account.
- [ ] Period guard is tested.
- [ ] Reversal is tested.
- [ ] Idempotency is tested.
- [ ] Authorization matrix is tested.
- [ ] Audit event is asserted.
- [ ] OpenAPI is updated.
- [ ] Frontend typechecks.
- [ ] E2E path exists.
- [ ] Runbook updated.

---

## 11. Conclusion

The current suite is a strong behavioral safety net, but it runs on a database that cannot reproduce production locking and it has no ledger to assert against. The target suite adds the missing dimensions:

- real PostgreSQL,
- property-based invariants,
- concurrency,
- reconciliation,
- report golden tests,
- contract tests,
- production integrity monitors.

The goal is not more tests. It is confidence that the numbers are right, under retries, concurrency, migration, and reporting.
