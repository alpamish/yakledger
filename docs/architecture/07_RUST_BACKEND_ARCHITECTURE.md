# Rust Backend Architecture

| Field | Value |
|---|---|
| Language | Rust (stable, edition 2024) |
| Web framework | Axum |
| Async runtime | Tokio |
| Database | PostgreSQL via SQLx |
| Serialization | Serde |
| API docs | Utoipa + OpenAPI 3.1 |
| Money | `i64` minor units + `rust_decimal::Decimal` |
| Architecture | Modular monolith + background worker |
| Status | Target design |

---

## 1. Why a modular monolith

YakhshiLedger is a single-team product with tightly coupled financial invariants. Microservices would add:

- distributed transactions,
- eventual consistency across ledgers,
- network failure modes,
- deployment and observability overhead,
- cross-service authorization complexity.

A modular monolith provides:

- one database transaction per business event,
- one posting authority,
- simple deployment,
- clear module boundaries enforced by the compiler and CI,
- a clean path to extract a worker or a service later.

The worker is separate because reporting, PDF generation, exports, backups, and outbox processing are long-running and should not block API requests.

```mermaid
flowchart LR
  subgraph API["api binary"]
    R[Router] --> MW[Middleware]
    MW --> H[Handlers]
    H --> S[Services]
    S --> REPO[Repositories]
    REPO --> DB[(PostgreSQL)]
  end
  subgraph W["worker binary"]
    O[Outbox consumer] --> J[Jobs]
    J --> DB
    J --> S3[(S3/MinIO)]
  end
  DB -. outbox .-> O
```

---

## 2. Workspace layout

```text
backend/
├── Cargo.toml
├── crates/
│   ├── api/                 # HTTP binary: router, middleware, handlers
│   ├── worker/              # background binary: jobs, outbox, reports
│   ├── core/                # config, errors, auth, audit, ids, time, money
│   ├── db/                  # pool, migrations, transaction helpers
│   ├── domain/              # shared domain primitives and enums
│   ├── modules/
│   │   ├── company/
│   │   ├── projects/
│   │   ├── accounting/
│   │   ├── payments/
│   │   ├── expenses/
│   │   ├── contractors/
│   │   ├── workforce/
│   │   ├── payroll/
│   │   ├── machinery/
│   │   ├── fuel/
│   │   ├── inventory/
│   │   ├── procurement/
│   │   ├── assets/
│   │   ├── contracts/
│   │   ├── workflow/
│   │   └── reporting/
│   └── integrations/        # S3, email, PDF, bank import
├── migrations/
└── tests/
```

### Module internal layout

```text
modules/contractors/
├── Cargo.toml
├── src/
│   ├── lib.rs
│   ├── domain.rs        # entities, enums, invariants
│   ├── dto.rs           # request/response types
│   ├── repo.rs          # SQLx queries
│   ├── service.rs       # use cases and transactions
│   ├── posting.rs       # mapping events to accounting commands
│   ├── routes.rs        # Axum router
│   └── errors.rs
└── tests/
```

### Dependency rules

```mermaid
flowchart TD
  API[api] --> MOD[modules]
  WORKER[worker] --> MOD
  MOD --> CORE[core]
  MOD --> DOMAIN[domain]
  MOD --> DB[db]
  ACCT[accounting] --> CORE
  PAY[payments] --> ACCT
  EXP[expenses] --> PAY
  CON[contractors] --> ACCT
  PAYR[payroll] --> ACCT
  INV[inventory] --> ACCT
  PROC[procurement] --> INV
  PROC --> PAY
  ASSETS[assets] --> ACCT
  REPORT[reporting] --> ACCT
```

Rules:

- A module may depend on `core`, `domain`, `db`, and `accounting` (for posting commands).
- A module must not depend on another operational module’s repository.
- Cross-module reads go through a public query interface or a read model.
- Cross-module writes go through a command/service call or an outbox event.
- `accounting` never depends on operational modules.
- No circular crate dependencies.

Enforce with `cargo-deny`, `cargo-machete`, and a CI script that parses `Cargo.toml` dependencies.

---

## 3. Layering

| Layer | Responsibility | Rules |
|---|---|---|
| Handler | HTTP parsing, auth extraction, status codes | No SQL, no business rules |
| Service | Use case, transaction boundary, authorization | Owns invariants |
| Repository | SQLx queries | No business decisions |
| Posting adapter | Maps domain event to journal commands | No HTTP |
| Domain | Types and invariants | No I/O |
| Core | Config, errors, auth, audit, money, IDs | No domain knowledge |

A handler calls exactly one service method. A service opens one transaction. Repositories accept `&mut PgConnection` or `&mut Transaction`.

---

## 4. Core crate

### 4.1 Configuration

```rust
#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub database_max_connections: u32,
    pub bind_addr: SocketAddr,
    pub public_base_url: String,
    pub session_cookie_name: String,
    pub session_ttl: Duration,
    pub cookie_secure: bool,
    pub s3: Option<S3Config>,
    pub otel_endpoint: Option<String>,
    pub environment: Environment,
}
```

Loaded from environment with `envy` or `figment`. Fail fast on missing secrets. No fallback secrets in any environment.

### 4.2 Error model

```rust
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("validation failed: {0}")]
    Validation(String),
    #[error("unauthorized")]
    Unauthorized,
    #[error("forbidden")]
    Forbidden,
    #[error("not found")]
    NotFound,
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("period is closed")]
    PeriodClosed,
    #[error("budget exceeded: {0}")]
    BudgetExceeded(String),
    #[error("idempotency key reused with different payload")]
    IdempotencyMismatch,
    #[error("database error")]
    Database(#[from] sqlx::Error),
    #[error("internal error")]
    Internal(#[from] anyhow::Error),
}
```

`IntoResponse` maps errors to RFC 9457 problem details:

```json
{
  "type": "https://yakshi.example/errors/period-closed",
  "title": "Accounting period is closed",
  "status": 409,
  "detail": "Period 2026-10 is closed",
  "request_id": "01J..."
}
```

Never leak SQL, secrets, or stack traces.

### 4.3 Money

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct MoneyMinor(pub i64);

impl MoneyMinor {
    pub const ZERO: Self = Self(0);
    pub fn checked_add(self, other: Self) -> Result<Self, MoneyError> { ... }
    pub fn checked_sub(self, other: Self) -> Result<Self, MoneyError> { ... }
    pub fn checked_neg(self) -> Result<Self, MoneyError> { ... }
    pub fn from_decimal(value: Decimal, currency: Currency) -> Result<Self, MoneyError> { ... }
    pub fn to_decimal(self, currency: Currency) -> Decimal { ... }
}
```

Rules:

- `MoneyMinor` is the only amount type in financial structs.
- `Decimal` is used for rates, quantities, percentages, FX.
- `f64` is forbidden. A Clippy lint and CI grep enforce it.
- Currency minor-unit exponent is explicit: AFN 2, USD 2, JPY 0.
- Rounding is half-up at the document boundary, then stored exactly.

### 4.4 IDs

- UUIDv7 for time-ordered primary keys.
- Business numbers are generated by a `sequence` table inside the transaction.
- Never derive a business number from a count or a timestamp.

```sql
CREATE TABLE core.sequence (
    company_id UUID NOT NULL,
    key        TEXT NOT NULL,
    next_value BIGINT NOT NULL,
    prefix     TEXT,
    padding    SMALLINT NOT NULL DEFAULT 5,
    PRIMARY KEY (company_id, key)
);
```

---

## 5. Authentication and request context

### 5.1 Session model

- Login verifies Argon2id password hash.
- Server creates a session row with a random 256-bit token hash.
- Cookie is `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`.
- Access token lifetime: 15 minutes.
- Refresh token lifetime: 30 days, rotated on every use.
- Reuse detection revokes the session family.
- Logout revokes the session.
- CSRF: double-submit token for state-changing requests from the BFF.

```sql
CREATE TABLE core.session (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    token_hash      BYTEA NOT NULL UNIQUE,
    family_id       UUID NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ NOT NULL,
    revoked_at      TIMESTAMPTZ,
    ip_address      INET,
    user_agent      TEXT
);
```

### 5.2 Extractor

```rust
pub struct AuthUser {
    pub user_id: Uuid,
    pub company_id: Uuid,
    pub permissions: PermissionSet,
    pub project_ids: ProjectScope,
}
```

`AuthUser` is inserted by middleware. Handlers never read the token themselves.

### 5.3 Authorization

```rust
#[derive(Debug, Clone)]
pub struct PermissionSet(HashSet<Permission>);

pub fn require(&self, permission: Permission) -> Result<(), AppError>;

pub fn require_project(&self, project_id: Uuid) -> Result<(), AppError>;
```

Every service method takes `&AuthUser` or an explicit `Actor`. There is no “admin bypass” that skips audit or project scope; super-admin is an explicit permission with a reason field.

### 5.4 Audit

```rust
pub struct AuditEvent {
    pub action: &'static str,
    pub entity_type: &'static str,
    pub entity_id: Uuid,
    pub before: Option<serde_json::Value>,
    pub after: Option<serde_json::Value>,
    pub reason: Option<String>,
}
```

Written by the service in the same transaction. The middleware adds request ID, IP, user agent, and actor.

---

## 6. API conventions

| Concern | Convention |
|---|---|
| Base path | `/api/v1` |
| Resource naming | plural nouns, kebab-case (`/contractor-claims`) |
| IDs | UUID in path |
| List | cursor pagination: `?limit=50&cursor=...` |
| Filter | explicit query params, whitelisted |
| Sort | `?sort=posting_date:desc` |
| Errors | RFC 9457 `application/problem+json` |
| Idempotency | `Idempotency-Key` header on POST |
| Concurrency | `If-Match` or `version` in body |
| Dates | ISO 8601 (`YYYY-MM-DD`) |
| Timestamps | RFC 3339 UTC |
| Money | integer minor units + `currency` |
| Bulk | explicit `/bulk` endpoints, max batch size |
| Deprecation | `Sunset` header |

### Example route

```rust
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/contractor-claims", post(create_claim).get(list_claims))
        .route("/contractor-claims/{id}", get(get_claim))
        .route("/contractor-claims/{id}/submit", post(submit_claim))
        .route("/contractor-claims/{id}/post", post(post_claim))
        .route("/contractor-claims/{id}/reverse", post(reverse_claim))
}
```

### Example handler

```rust
#[utoipa::path(
    post,
    path = "/api/v1/contractor-claims/{id}/post",
    params(("id" = Uuid, Path, description = "Claim ID")),
    responses(
        (status = 200, body = ClaimResponse),
        (status = 409, description = "Already posted or period closed"),
    ),
    security(("session" = []))
)]
pub async fn post_claim(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<Uuid>,
    Json(req): Json<PostClaimRequest>,
) -> Result<Json<ClaimResponse>, AppError> {
    let claim = state.contractors.post_claim(&user, id, req).await?;
    Ok(Json(claim))
}
```

---

## 7. Transactions and posting

The service owns the transaction:

```rust
pub async fn post_claim(
    &self,
    actor: &AuthUser,
    claim_id: Uuid,
    req: PostClaimRequest,
) -> Result<ClaimResponse, AppError> {
    let mut tx = self.db.begin().await?;

    let claim = self.repo.lock_claim(&mut tx, claim_id).await?;
    claim.ensure_postable()?;
    self.auth.require_project(actor, claim.project_id)?;
    self.periods.ensure_open(&mut tx, claim.company_id, claim.posting_date).await?;
    self.budget.check(&mut tx, &claim).await?;

    let journal = self.posting.claim_journal(&claim)?;
    self.accounting.post(&mut tx, actor, journal).await?;

    self.repo.mark_posted(&mut tx, claim_id, actor.user_id).await?;
    self.audit.record(&mut tx, actor, AuditEvent { ... }).await?;
    self.outbox.emit(&mut tx, "claim.posted", &claim).await?;
    self.idempotency.store(&mut tx, ...).await?;

    tx.commit().await?;
    Ok(claim.into())
}
```

Rules:

- `SELECT ... FOR UPDATE` on the source document.
- Period and budget checks inside the transaction.
- Accounting post inserts journal + lines and validates balance.
- Source status update in the same transaction.
- Audit and outbox in the same transaction.
- Commit only after all checks pass.

### Posting service interface

```rust
pub struct JournalCommand {
    pub company_id: Uuid,
    pub journal_type: JournalType,
    pub posting_date: NaiveDate,
    pub source_type: SourceType,
    pub source_id: Uuid,
    pub description: String,
    pub currency: Currency,
    pub lines: Vec<JournalLineCommand>,
}

pub struct JournalLineCommand {
    pub account_role: AccountRole,
    pub debit: MoneyMinor,
    pub credit: MoneyMinor,
    pub project_id: Option<Uuid>,
    pub cost_center_id: Option<Uuid>,
    pub party: Option<PartyRef>,
    pub description: Option<String>,
}
```

Operational modules specify **account roles**, not account IDs. The accounting module resolves roles to accounts through `company_account_default` and validates the result.

---

## 8. Outbox and worker

### 8.1 Outbox

Every side effect is an outbox event:

- `claim.posted` → notify finance, generate PDF,
- `payment.posted` → update read model, send receipt,
- `payroll.approved` → generate payslips,
- `period.closed` → snapshot reports,
- `inventory.low` → alert.

The API writes the event in the business transaction. The worker polls with `FOR UPDATE SKIP LOCKED`:

```sql
WITH batch AS (
  SELECT id FROM core.outbox_event
  WHERE processed_at IS NULL AND occurred_at <= now()
  ORDER BY occurred_at
  LIMIT 50
  FOR UPDATE SKIP LOCKED
)
UPDATE core.outbox_event o
SET attempts = attempts + 1
FROM batch
WHERE o.id = batch.id
RETURNING o.*;
```

### 8.2 Jobs

| Job | Trigger | Notes |
|---|---|---|
| Outbox dispatch | continuous | at-least-once; handlers idempotent |
| PDF generation | event/request | S3 object + signed URL |
| Excel/CSV export | request | S3 object + expiry |
| Depreciation run | monthly | idempotent per asset/period |
| Recurring journals | scheduled | template-based |
| Reconciliation | nightly | subledger vs GL |
| Backup verification | daily | restore into scratch DB |
| Cleanup | daily | expired sessions, idempotency keys, exports |

The worker uses the same module crates as the API. It does not bypass service invariants.

---

## 9. Observability

- `tracing` with JSON logs in production.
- `tracing-opentelemetry` for traces.
- Request ID generated at the edge and propagated.
- Metrics: request latency, error rate, DB pool, outbox lag, posting failures, reconciliation differences.
- Health endpoints:
  - `/health/live` — process alive,
  - `/health/ready` — DB reachable, migrations current.
- No PII or salary amounts in logs.
- Slow query logging above 200 ms.

---

## 10. Testing

| Level | Tool | Scope |
|---|---|---|
| Unit | `cargo test` | Money, dates, state machines, calculators |
| Property | `proptest` | Journal balance, retention cap, allocation sums, rounding |
| Integration | `sqlx::test` + Testcontainers | Real Postgres, transactions, constraints |
| API | `axum-test` | Status codes, auth, validation, idempotency |
| Concurrency | Tokio tasks | Double post, parallel payments, stock decrement |
| Contract | OpenAPI diff | Breaking changes |
| Load | `k6` | Posting throughput, report latency |

No SQLite tests. No mocked repositories for financial invariants.

---

## 11. Dependencies

Curated, minimal, audited:

| Crate | Purpose |
|---|---|
| `axum` | HTTP |
| `tokio` | async runtime |
| `tower` / `tower-http` | middleware |
| `sqlx` | Postgres |
| `serde` / `serde_json` | serialization |
| `utoipa` | OpenAPI |
| `rust_decimal` | decimal arithmetic |
| `uuid` | IDs |
| `chrono` | dates/time |
| `thiserror` / `anyhow` | errors |
| `tracing` | observability |
| `argon2` | password hashing |
| `rand` | tokens |
| `validator` | DTO validation |
| `object_store` or `aws-sdk-s3` | files |
| `askama` or `typst` | PDF templates |

Policy:

- `cargo-deny` for licenses and advisories.
- `cargo-audit` in CI.
- No GPL/AGPL dependencies in the proprietary binary.
- Pin major versions; review upgrades monthly.

---

## 12. Deployment

```mermaid
flowchart LR
  C[Caddy / TLS] --> A[api]
  C --> N[Next.js]
  A --> P[(PostgreSQL primary)]
  A --> R[(PostgreSQL replica read)]
  W[worker] --> P
  W --> S[(S3/MinIO)]
  A --> S
  P -. WAL .-> B[(Backup storage)]
```

- `api` and `worker` are separate containers from the same image.
- Migrations run as a one-shot job before deployment.
- Read replica is optional; reports can start on primary.
- Graceful shutdown drains requests and finishes transactions.
- Resource limits and horizontal scaling for `api`; one worker per queue.
- No schema changes on startup.

---

## 13. Performance targets

| Operation | Target |
|---|---|
| Create expense | p95 < 150 ms |
| Post claim | p95 < 300 ms |
| Post journal | p95 < 250 ms |
| Trial balance (1 year, 1 company) | p95 < 1.5 s |
| Project P&L | p95 < 800 ms |
| General ledger drill-down | p95 < 500 ms |
| List page | p95 < 300 ms |
| PDF generation | async, < 30 s |

Techniques:

- Cursor pagination.
- Covering indexes for report queries.
- Monthly account balance materialization.
- Read-only report connection.
- Batching for imports.
- No N+1 queries; SQLx `query!` with explicit joins.

---

## 14. Security baseline

- Argon2id password hashing.
- HttpOnly, Secure, SameSite cookies.
- CSRF protection on cookie-authenticated mutations.
- Rate limiting per IP and per user.
- Account lockout after repeated failures.
- Session revocation and rotation.
- Strict CORS allowlist.
- Security headers (HSTS, CSP, frame-ancestors).
- File upload validation by magic bytes, size, and extension.
- Signed, expiring download URLs.
- Secrets from environment/secret manager, never committed.
- SQL exclusively through bound parameters.
- Audit of every state transition and permission change.

---

## 15. Module boundaries in practice

| Module | Owns | Emits | Consumes |
|---|---|---|---|
| `company` | company, settings | company.updated | — |
| `projects` | project, budget, cost center | project.created, budget.approved | accounting.actuals |
| `accounting` | account, period, journal | journal.posted, period.closed | — |
| `payments` | payment, allocation | payment.posted | accounting |
| `expenses` | expense | expense.submitted | accounting, payments |
| `contractors` | contractor, contract, claim | claim.posted, claim.paid | accounting, payments |
| `payroll` | payroll run, line | payroll.approved | accounting, payments |
| `inventory` | item, warehouse, ledger | stock.posted | accounting |
| `procurement` | supplier, PO, receipt, invoice | po.approved, grn.posted | inventory, accounting, payments |
| `assets` | asset, depreciation | depreciation.posted | accounting |
| `reporting` | report definitions, snapshots | report.generated | accounting |

If a module needs data from another, it calls a public query or reads a view. It does not join across schemas in a write transaction unless the accounting invariant requires it.

---

## 16. Build and CI

```yaml
# .github/workflows/backend.yml (target)
jobs:
  check:
    steps:
      - cargo fmt --check
      - cargo clippy -- -D warnings
      - cargo test --workspace
      - cargo sqlx prepare --check
      - cargo deny check
      - cargo audit
  integration:
    services: [postgres]
    steps:
      - sqlx migrate run
      - cargo test --workspace --features integration
```

Required checks:

- No `f64` in financial crates.
- No `unwrap`/`expect` in request paths.
- No raw SQL string concatenation.
- No new dependency without review.
- OpenAPI diff is non-breaking.
- Migration is reversible by restore (forward-only).

---

## 17. Conclusion

The Rust backend is a modular monolith with a single accounting authority. Its most important properties are not performance or framework choice; they are:

- one transaction per business event,
- account roles instead of hard-coded accounts,
- integer minor units,
- immutable posted journals,
- period and budget checks inside the transaction,
- audit and outbox in the same commit,
- explicit module boundaries.

Those properties make the financial core provable. The Next.js frontend can then be a thin, typed client over a stable API.
