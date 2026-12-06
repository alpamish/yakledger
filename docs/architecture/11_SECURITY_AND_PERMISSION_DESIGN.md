# Security and Permission Design

| Field | Value |
|---|---|
| Scope | Authentication, sessions, RBAC, project access, separation of duties, audit, data protection |
| Current risks | localStorage JWT, fallback secret, no rotation, no CSRF, no rate limiting, broad admin bypass |
| Target | Rust-owned auth, HttpOnly cookies, explicit permissions, server-side enforcement |
| Status | Target design |

---

## 1. Current state (verified)

### 1.1 Authentication

| Finding | Evidence |
|---|---|
| JWT secret falls back to a hard-coded string | `src/lib/auth.ts:4` — `process.env.JWT_SECRET \|\| "yakhshi-ledger-secret-key-2024"` |
| Token lifetime 7 days | `src/lib/auth.ts:22` |
| Bearer token read from header | `src/lib/auth.ts:41-49` |
| Token stored in `localStorage` | `src/hooks/use-expense-store.ts:87`; other services read `auth_token` |
| Login returns token in JSON | `src/app/api/auth/login/route.ts` |
| No refresh, rotation, or revocation | absent |
| No rate limiting or lockout | absent |
| No CSRF protection | absent |
| No security headers | absent |

A stolen token is valid for 7 days, readable by any script in the page, and cannot be revoked.

### 1.2 Authorization

| Finding | Evidence |
|---|---|
| 7 roles, ~80 permissions | `src/lib/permission-catalog.ts` |
| Route guards | `requirePermission`, `requireAnyPermission` in `src/lib/permissions.ts` |
| Per-user overrides | `UserPermission` |
| Record grants | `RecordAccess` |
| Scoped queries | `src/lib/access-control.ts` |
| Approval config | `src/lib/approvals.ts` |

Strengths:

- Fine-grained permission catalog.
- Record-level access.
- Approval entities.
- Consistent route guard in most endpoints.

Weaknesses:

- No project-scoped permission.
- Admin bypass is broad.
- Approval and posting are not always separate.
- Thresholds are not configurable per amount.
- Some routes use inline checks.
- No field-level restriction for salary or bank data.
- No session revocation.

### 1.3 Audit

- `AuditLog` with action, entity, entityId, details string, userId.
- 87 ad-hoc write sites.
- No before/after JSON, request ID, IP, user agent, or immutability.
- Domain audit tables exist for payroll and contractors.

---

## 2. Threat model

| Asset | Threat | Impact | Control |
|---|---|---|---|
| Financial journals | Unauthorized posting or edit | Fraud, misstatement | RBAC, separation of duties, immutability |
| Contractor bank accounts | Change to attacker account | Theft | Approval, audit, callback verification |
| Payroll data | Disclosure | Privacy, extortion | Field-level access, encryption, audit |
| Session token | XSS theft | Account takeover | HttpOnly cookies, CSP, rotation |
| Password database | Offline cracking | Account takeover | Argon2id, strong params |
| Database backups | Exfiltration | Full compromise | Encryption, access control, offline copies |
| Audit log | Tampering | Loss of accountability | Append-only, separate role, checksums |
| File attachments | Malware, PII leak | Compromise | Validation, scanning, signed URLs |
| API | Enumeration, abuse | Data leak, DoS | Rate limit, auth, pagination caps |
| Multi-company data | Cross-company access | Confidentiality breach | `company_id` enforcement, tests |
| Idempotency keys | Replay | Duplicate payment | Key binding, expiry, hash check |

Out of scope for v1: nation-state adversaries, physical site security, insider with database superuser access (mitigated by separation and audit, not eliminated).

---

## 3. Authentication design

### 3.1 Password storage

- Argon2id with memory 64 MiB, iterations 3, parallelism 4 (tune to hardware).
- Per-user random salt.
- Pepper from secret manager, rotated with rehash on login.
- Minimum length 12; check against a breached-password list.
- No password hints, no security questions.
- Password reset tokens: 256-bit random, hashed at rest, 30-minute expiry, single use.

### 3.2 Sessions

```mermaid
sequenceDiagram
  participant U as User
  participant N as Next BFF
  participant A as Rust API
  participant DB as PostgreSQL
  U->>N: POST /login
  N->>A: POST /api/v1/auth/login
  A->>DB: verify Argon2id hash
  A->>DB: insert session (token hash, family, expiry)
  A-->>N: access + refresh tokens
  N-->>U: Set-Cookie HttpOnly Secure SameSite
  U->>N: request with cookies
  N->>A: Bearer access token
  A->>DB: validate session, expiry, revocation
  A-->>N: response
```

| Property | Value |
|---|---|
| Access token | 15 minutes, signed JWT or opaque |
| Refresh token | 30 days, rotating |
| Storage | HttpOnly, Secure, SameSite=Lax cookie |
| Refresh path | `/api/bff/auth/refresh` only |
| Revocation | Session row revoked; refresh family revoked on reuse |
| Logout | Revoke session + clear cookies |
| Concurrent sessions | Allowed, listed to user, revocable |
| Idle timeout | 8 hours (configurable) |
| Absolute timeout | 30 days |

### 3.3 CSRF

Cookie-authenticated mutations require a double-submit token:

- `yl_csrf` cookie is readable by JS.
- Client sends `X-CSRF-Token` header.
- BFF compares header to cookie.
- SameSite=Lax is defense in depth, not the only control.

### 3.4 Rate limiting and lockout

| Endpoint | Limit |
|---|---|
| Login per IP | 10 / 5 min |
| Login per account | 5 / 15 min |
| Password reset per account | 3 / hour |
| API per user | 600 / min (burst 100) |
| Export per user | 10 / hour |
| File upload per user | 20 / hour |

After 5 failed logins, lock for 15 minutes and notify the user. Unlock via email or admin.

### 3.5 MFA

TOTP for admin and finance roles in Phase 3. Recovery codes hashed at rest. WebAuthn optional later.

---

## 4. Authorization design

### 4.1 Permission model

```text
User → Roles → Permissions
User → direct grants/denies (override)
User → Project memberships
```

Resolution:

1. Start with union of role permissions.
2. Apply user `DENY` overrides.
3. Apply user `GRANT` overrides.
4. Check project scope for project-scoped permissions.
5. Check record access for record-scoped actions.
6. Check field-level policy for sensitive fields.

### 4.2 Permission naming

`<module>.<resource>.<action>`

Examples:

- `expenses.expense.view`
- `expenses.expense.create`
- `expenses.expense.submit`
- `expenses.expense.reverse`
- `contractors.claim.verify`
- `contractors.claim.post`
- `contractors.payment.create`
- `contractors.payment.reverse`
- `payroll.run.approve`
- `payroll.payment.post`
- `accounting.journal.post`
- `accounting.period.close`
- `accounting.period.reopen`
- `projects.budget.approve`
- `projects.members.manage`
- `admin.user.manage`
- `admin.audit.view`

Actions are verbs; resources are singular; modules are stable.

### 4.3 Roles (initial)

| Role | Purpose |
|---|---|
| `SUPER_ADMIN` | System administration; explicit, audited |
| `COMPANY_ADMIN` | Company setup and users |
| `FINANCE_MANAGER` | Periods, statements, approvals, payments |
| `ACCOUNTANT` | Journals, expenses, reconciliation |
| `PROJECT_MANAGER` | Project data, claims verification, budgets |
| `SITE_ENGINEER` | Daily logs, timesheets, claims submission |
| `PAYROLL_OFFICER` | Payroll preparation |
| `HR_MANAGER` | Employee data, contracts |
| `STOREKEEPER` | Inventory receipts/issues |
| `AUDITOR` | Read-only access to ledger and audit |
| `VIEWER` | Dashboard and reports only |

Roles are seeded, not hard-coded in handlers.

### 4.4 Separation of duties

| Activity | Must not be same user |
|---|---|
| Create contractor bank account | Approve bank account change |
| Create claim | Verify claim |
| Verify claim | Post claim |
| Post claim | Approve payment |
| Approve payment | Execute payment |
| Create payroll | Approve payroll |
| Approve payroll | Pay payroll |
| Create journal | Post journal |
| Post journal | Reconcile bank |
| Close period | Reopen period |

Enforce with distinct permissions and, where configured, a `created_by <> approved_by` check.

### 4.5 Approval limits

```sql
CREATE TABLE workflow.approval_limit (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    entity_type     TEXT NOT NULL,
    role_id         UUID NOT NULL REFERENCES core.role(id),
    max_amount_minor BIGINT NOT NULL,
    currency        CHAR(3) NOT NULL,
    UNIQUE (company_id, entity_type, role_id, currency)
);
```

A payment above a user’s limit requires a higher role. Limits are enforced server-side at submit and post.

### 4.6 Project access

- `project_member` grants access.
- `projects.all` grants all projects in company.
- Service methods call `require_project`.
- List and report queries filter by scope.
- Cache keys include project scope.

### 4.7 Field-level security

| Field | Restriction |
|---|---|
| Salary, payroll lines | `payroll.salary.view` |
| Bank account numbers | `contractors.bank.view` |
| National ID | `employees.pii.view` |
| Audit details | `admin.audit.view` |
| Company tax settings | `company.settings.manage` |

Serialize responses through DTOs that omit restricted fields. Do not rely on the UI to hide them.

---

## 5. Audit design

### 5.1 Event shape

```json
{
  "id": 123456,
  "company_id": "…",
  "actor_id": "…",
  "action": "contractor.claim.post",
  "entity_type": "contractor_claim",
  "entity_id": "…",
  "before": { "status": "FINANCE_REVIEW" },
  "after": { "status": "POSTED", "journal_id": "…" },
  "reason": "Monthly progress claim 7",
  "request_id": "01J…",
  "ip_address": "…",
  "user_agent": "…",
  "occurred_at": "2026-11-20T10:00:00Z"
}
```

### 5.2 Rules

- Written in the same transaction as the mutation.
- Append-only; no update/delete permission for the application role.
- Monthly partition or archive table for volume.
- Hash chain or periodic digest for tamper evidence (optional Phase 5).
- Searchable by entity, actor, action, date, request ID.
- Export for auditors.
- Retention per statutory requirement.

### 5.3 What must be audited

- Login, logout, failed login, password reset, MFA change.
- User, role, permission changes.
- Company and project setup.
- Chart of accounts and defaults.
- Journal post, reverse, period open/close/reopen.
- Expense submit, approve, pay, reverse.
- Claim submit, verify, post, pay, reverse.
- Payroll generate, approve, pay, reverse.
- Contractor bank account and compliance changes.
- Inventory adjustment, count, reversal.
- Asset acquisition, depreciation, disposal.
- Budget approval and revision.
- Export and report run.
- Backup and restore actions.

---

## 6. Data protection

### 6.1 In transit

- TLS 1.2+ at Caddy.
- HSTS with preload after verification.
- No mixed content.
- Secure cookies only.

### 6.2 At rest

- PostgreSQL volume encryption.
- Backup encryption with a separate key.
- S3/MinIO server-side encryption.
- Secrets in a secret manager, not `.env` in the image.
- Key rotation procedure.

### 6.3 PII

- National ID, phone, address, bank account, salary.
- Minimize collection.
- Mask in logs and list views.
- Access audited.
- Retention and deletion policy defined with legal counsel.
- No PII in error messages or analytics.

### 6.4 Backups

- Daily full + WAL archiving.
- Encrypted, off-site, immutable retention.
- Restore tested monthly.
- Access limited to DBA role with break-glass audit.
- Backup restore into a separate environment, never production.

---

## 7. API and application security

### 7.1 Input validation

- Every DTO validated with `validator` or explicit checks.
- Whitelist sort and filter fields.
- Maximum page size 200.
- Maximum request body 1 MiB (except uploads).
- Maximum bulk batch 500.
- Reject unknown fields where appropriate.

### 7.2 SQL

- Bound parameters only.
- No dynamic SQL from user input.
- `sqlx::query!` compile-time checks.
- Report queries use a restricted read-only role.

### 7.3 Output

- RFC 9457 errors without internals.
- No stack traces in production.
- Security headers:
  - `Content-Security-Policy`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy`
  - `X-Frame-Options: DENY`

### 7.4 File uploads

- Size limit.
- Magic-byte validation.
- Allowed types: PDF, JPEG, PNG, WebP, XLSX, CSV.
- Virus scan (ClamAV) in the worker.
- Store with a random key, not the user filename.
- Serve via signed URL with expiry.
- Never execute or render untrusted HTML.
- Strip EXIF where appropriate.

### 7.5 CORS

- Allowlist the app origin only.
- Credentials allowed only for the BFF origin.
- No wildcard with credentials.

### 7.6 Dependency and supply chain

- `cargo-deny`, `cargo-audit`.
- `npm audit` / `pnpm audit`.
- Lockfiles committed.
- Renovate/Dependabot with review.
- No GPL/AGPL dependencies in the proprietary binary.
- SBOM generated per release.

---

## 8. Multi-company isolation

- Every query includes `company_id` from the authenticated user, never from the request body.
- Cross-company IDs return 404 or 403.
- A user belongs to one company in v1; group access later via explicit membership.
- Super-admin cross-company access is audited and requires a reason.
- Tests assert that company A cannot read company B’s journals, projects, contractors, payroll, or files.

```rust
pub fn company_id(&self) -> Uuid {
    self.company_id // from session, not from payload
}
```

Never accept `company_id` as a client-supplied authorization input.

---

## 9. Security testing

| Test | Tool | Frequency |
|---|---|---|
| SAST | `clippy`, Semgrep | Every PR |
| Dependency scan | `cargo-audit`, `npm audit` | Every PR |
| Secret scan | `gitleaks` | Every PR |
| Container scan | Trivy | Every build |
| DAST | OWASP ZAP baseline | Weekly |
| Authorization matrix | Rust integration tests | Every PR |
| Tenant isolation | Integration tests | Every PR |
| Load/abuse | k6 | Monthly |
| Penetration test | External | Before go-live, annually |

Authorization tests must cover every route: unauthenticated, wrong permission, wrong project, wrong company, correct.

---

## 10. Incident response

1. Detect via alerts, audit anomaly, or report.
2. Contain: revoke sessions, disable user, block IP, rotate keys.
3. Preserve evidence: snapshot logs and audit.
4. Assess scope: which companies, projects, records.
5. Notify per legal/contractual requirements.
6. Remediate and verify.
7. Post-incident review with corrective actions.

Runbooks for:

- compromised account,
- leaked secret,
- database exposure,
- ransomware,
- fraudulent payment,
- audit tampering.

---

## 11. Migration security steps

| Step | Action |
|---|---|
| 1 | Remove fallback JWT secret immediately |
| 2 | Add rate limiting and security headers |
| 3 | Add session table and cookie auth in Rust |
| 4 | Move Next.js to BFF; stop issuing tokens to JS |
| 5 | Migrate permissions to Rust with tests |
| 6 | Add project scope and field-level DTOs |
| 7 | Add centralized audit with before/after |
| 8 | Add MFA for finance/admin |
| 9 | Add virus scanning and signed URLs |
| 10 | Run external penetration test |

Until step 4, the legacy token remains a risk; mitigate with short expiry, HTTPS-only, CSP, and monitoring.

---

## 12. Security acceptance criteria

- No secret has a fallback value.
- No token is readable by JavaScript.
- Every route has an authorization test.
- Every mutation writes an audit event with actor and request ID.
- Posted journals cannot be updated or deleted by the application role.
- Cross-company and cross-project access is denied by tests.
- Passwords use Argon2id.
- Login is rate-limited and locked out.
- CSRF is enforced on cookie mutations.
- Backups are encrypted and restore-tested.
- Dependency and container scans pass.
- External penetration test has no critical findings.

---

## 13. Conclusion

Security is not a separate layer added after the ERP works. In a financial system, authorization, audit, and immutability are part of correctness. The target design makes them structural:

- Rust owns identity and sessions,
- cookies replace browser tokens,
- permissions are explicit and project-scoped,
- separation of duties is enforced,
- audit is transactional and append-only,
- company isolation is mandatory,
- posted financial data is immutable.

Those controls protect both the business and the people whose salaries, contracts, and bank details the system holds.
