# Payroll → Rust: Rust-first redesign (phased)

| Field | Value |
|---|---|
| Date | 2026-11-25 |
| Status | Draft — awaiting approval |
| Scope of this phase | Backend only (Rust payroll run API). No UI switch. |

## 1. Intent & why

Move payroll off the legacy Next.js per-employee model onto the Rust `payroll_run`
+ `payroll_line` model so the system ends with **one** payroll model. The
immediate driver is the Phase 6 frontend-to-Rust migration; payroll is the
largest remaining gap.

## 2. The facts that shaped this design

- **Different domain models.** Legacy `Payroll` is one row **per employee** per
  period with rich per-line fields, nested `payments[]`, `adjustments[]`,
  advance/loan/project allocations, and a `NEEDS_RECALCULATION` lifecycle.
  Rust `payroll_run` is a **company-level batch** with `payroll_line` per
  employee and a `DRAFT → APPROVED → POSTED → REVERSED` lifecycle.
- **No shared identity.** Legacy employee IDs are cuid; Rust employee IDs are
  uuid. **No Rust payroll row can link to legacy adjustments/allocations/advances
  by employee.** A partial UI switch is therefore impossible.
- **Missing supporting domains in Rust.** Legacy payroll *computation* reads
  `attendance` (overtime, extra days), salary history, `cashTransaction`
  advances/returns/off-payroll salary, `loanService`, `PayrollAdjustment`, and
  employee-paid `expense`s. Rust has **none** of these (only a
  `payroll.employee_advance` table with no routes).
- **Wide legacy surface.** 13 API routes, 8 components, `hr.service.ts` (~3.4k
  lines), payroll PDF export, dashboard summary, employee-profile payroll tab,
  and attendance/approvals recalculation hooks all depend on legacy payroll.

## 3. Goals / non-goals / anti-goals

**Goals (this phase)**
- Rust payroll run API carries the **common per-line fields** and supports
  generate → approve → post → pay (partial) → reverse, plus paginated list and a
  summary.
- Fully tested against the dev PostgreSQL; no UI change.

**Non-goals (deferred to later phases)**
- Attendance-driven overtime / extra-day pay.
- Advance allocation, loan deduction, salary-history lookup.
- Manual adjustments, employee-paid expense netting, project allocations.
- Payroll PDF export, dashboard summary, employee-profile payroll tab.
- Switching the payroll UI to Rust; removing legacy payroll.

**Anti-goals**
- Two payroll models kept forever.
- Silent feature loss (deferred corners must keep working on legacy until ported).
- Breaking legacy payroll while the migration is in flight.

## 4. Approaches considered

- **A — Extend Rust payroll in place, backend-first, then flip the UI after the
  corners are ported, then remove legacy. (chosen)**
- B — Thin adapter reshaping Rust runs into the per-employee list shape: keeps
  two models and cannot bridge cuid↔uuid; rejected.
- C — Leave payroll on legacy, port a cleaner module first: rejected by the
  user's "continue with payroll" choice.

Chosen because it is the only path that satisfies Rust-first **and** keeps the
deferred corners working during the transition. Because employee identity is not
shared, the UI flip must wait until the corner domains are also in Rust — hence
backend-first.

## 5. Design (this phase)

### 5.1 Schema (migration `0016_payroll_common_fields.sql`)

`payroll.payroll_run` — add:
- `type TEXT NOT NULL DEFAULT 'STANDARD' CHECK (type IN ('STANDARD','FINAL_SETTLEMENT'))`
- `days_per_month INT NOT NULL DEFAULT 30 CHECK (days_per_month IN (28,30))`
- `wallet_id UUID REFERENCES wallets.wallet(id)`

`payroll.payroll_line` — add:
- `base_salary_minor BIGINT NOT NULL DEFAULT 0 CHECK (base_salary_minor >= 0)`
- `salary_snapshot_minor BIGINT NOT NULL DEFAULT 0 CHECK (salary_snapshot_minor >= 0)` — monthly salary at generation time, used by PATCH recompute (see 5.2a); `0` marks a line not created by `generate`.
- `work_days INT NOT NULL DEFAULT 0 CHECK (work_days >= 0)`
- `allowances_minor BIGINT NOT NULL DEFAULT 0 CHECK (allowances_minor >= 0)`
- `bonuses_minor BIGINT NOT NULL DEFAULT 0 CHECK (bonuses_minor >= 0)`
- `deductions_minor BIGINT NOT NULL DEFAULT 0 CHECK (deductions_minor >= 0)`
- `net_payable_minor BIGINT NOT NULL DEFAULT 0`
- `payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID','PARTIAL','PAID'))`

All columns defaulted → existing rows remain valid; no data backfill needed.

**Constraint impact (review item 2).** The existing line/run CHECKs
`net_minor = gross_minor − advance_offset_minor − loan_offset_minor` and
`gross_minor >= 0` are **kept unchanged**. This phase forces
`advance_offset_minor = loan_offset_minor = 0`, so `net_minor = gross_minor = net_payable_minor`, and the accrual journal (Dr expense gross / Cr salary payable
gross) stays balanced. A deduction set that would make gross negative is
**rejected with 422** rather than clamped, so gross never goes below zero and no
payable is ever stranded. `0016` only adds columns; it does not drop CHECKs.

### 5.2 Calculation (Rust, common fields only)

```
snapshot         = employee.salary_minor at generation time (stored on line)
base_salary_minor = round(snapshot × work_days ÷ days_per_month)
gross_minor       = base_salary_minor + allowances + bonuses − deductions   (must be >= 0)
net_payable_minor = gross_minor − advance_offset_minor − loan_offset_minor   (offsets = 0 this phase)
net_minor         = net_payable_minor
```

`work_days` defaults to `min(period length, days_per_month)`; callers may
override. Offsets stay 0 this phase (no advance/loan proposal) — so
`net_payable = net = gross`. Deductions that exceed `base + allowances + bonuses`
are rejected (422), never clamped.

### 5.2a PATCH recompute (review items 2 & 5)

`PATCH /payroll/runs/{id}/lines/{line_id}` recomputes from the **stored
`salary_snapshot_minor`**, not the current `employee.salary_minor`, so a later
salary change cannot retroactively alter a draft run. It:
1. scales `base_salary_minor = round(snapshot × work_days ÷ days_per_month)`;
2. recomputes `gross_minor`/`net_payable_minor`/`net_minor` (offsets 0);
3. **rolls up run totals** (`gross_minor`, `net_minor`, offsets) in the same
   transaction so the run-level CHECK and `post` stay valid;
4. is allowed only while the run is `DRAFT` and the line has
   `salary_snapshot_minor > 0` (generated lines). Manual lines (snapshot 0) are
   rejected with 422 and must be edited via the manual path.

### 5.2b Manual run creation (review item 4)

`POST /payroll/runs` (manual) stays mounted but is **legacy-input only**: it
writes `gross_minor`/`net_minor` with snapshot 0 and is excluded from PATCH
recompute. The go-forward path is `POST /payroll/runs/generate`.

### 5.3 Endpoints (Rust, new/extended)

- `POST /payroll/runs/generate` — body: `period_start`, `period_end`,
  `employee_ids?`, `allowances_minor?`, `bonuses_minor?`, `deductions_minor?`,
  `work_days?`, `days_per_month?`, `type?`, `wallet_id?`. Builds one run + one
  line per employee, computing figures per 5.2. **Employee selection:** status
  `IN ('ACTIVE','ON_LEAVE')` (see 5.3a). **Dimensions:** each line takes the
  employee's `project_id`/`cost_center_id`; an employee with **both null** is
  skipped and returned in `errors[]` (the `payroll_line` CHECK requires a
  dimension, review item 3). Employees already in a run for that period are
  skipped (`skipped` count). Response: `{ run, lines, generated, skipped, errors }`.
- `GET /payroll/runs` — extend to support `status`, `page`, `page_size`, and
  return `{ runs, total, page, page_size, total_pages, summary }` (review item 9
  semantics: `summary.unpaid_payrolls` = count of `POSTED` runs with
  `paid_minor < net_minor`; `summary.outstanding_salary_minor` = Σ those
  `net_minor − paid_minor`).
- `GET /payroll/runs/{id}` — already returns `{ run, lines }`; extend line
  fields.
- `PATCH /payroll/runs/{id}/lines/{line_id}` — per 5.2a.
- `GET /payroll/summary` — `{ outstanding_salary_minor, unpaid_payrolls }`, same
  definitions as above.
- Existing `approve` / `post` / `reverse` reused.
- `pay` (review items 1, 4, 6) — extend to update per-line `paid_minor` and
  `payment_status` in the same transaction:
  - if `employee_id` is supplied, allocate the payment to that line;
  - if omitted, allocate **FIFO across the run's lines** (oldest/employee order)
    until the amount is exhausted;
  - each line's `payment_status` = `PAID` when `paid_minor >= net_payable_minor`,
    `PARTIAL` when `0 < paid_minor < net_payable_minor`, else `UNPAID`;
  - run `paid_minor` remains the sum of its lines' `paid_minor`;
  - `run.wallet_id` (5.1) is the **default funding wallet**: `pay` uses it when
    neither `wallet_id` nor `cash_account_code` is supplied (existing
    "exactly one of cash_account_code/wallet_id" rule otherwise stands).
- `GET /payroll/payments` — unchanged.

### 5.3a Decisions settled as builder calls

- **`type` is metadata** this phase: stored and returned, but `FINAL_SETTLEMENT`
  does **not** change employee selection or `work_days` defaults (today's legacy
  final-settlement window logic stays on legacy). Revisit when the corners are
  ported.
- **`ON_LEAVE` employees are included** in generation (they are still staff and
  may be paid); `TERMINATED` are excluded.
- **Generic `POST /payments` with `target_type='PAYROLL'`** (review item 4) is
  out of scope: it debits Salary Payable but does not touch `payroll_run.paid_minor`.
  `summary` and `payment_status` are therefore authoritative **only for payments
  recorded through `pay_payroll`**. This limitation is documented; making
  `/payments` payroll-aware is deferred to the corners phase.

### 5.4 Permissions
Reuse `payroll:view`, `payroll:manage`, `payroll.run.approve`,
`payroll.payment.post`.

### 5.5 UI
No change this phase. Legacy payroll page stays on legacy routes.

## 6. Later phases (out of scope now, recorded for direction)

1. **Identity strategy first.** Decide how legacy employees (cuid) map to Rust
   employees (uuid): migrate legacy employees into `payroll.employee`, or add a
   `legacy_id` bridge column. Nothing UI-facing can switch before this exists.
2. Port corner domains (attendance, advances, loans, adjustments, allocations,
   employee-expense netting) into Rust, including making generic `/payments`
   payroll-aware so `summary`/`payment_status` are authoritative for every path.
3. Flip the payroll UI (page, dialogs, PDF, dashboard, employee tab) to Rust.
4. Remove legacy payroll routes, services, and Prisma models; drop tables.

## 7. Verification

- Migration applies cleanly on the dev DB; `cargo build -p yl-api` clean.
- Live test: generate → list (summary) → patch line → approve → post → pay
  (partial) → reverse; assert balanced journals and `paid_minor`/`payment_status`.
- `cargo test` (accounting integration suite) still green.
- Legacy payroll page untouched and still loads.

## 8. Left to the builder

- Exact shape of the `generate` `errors[]` entries (message string vs structured).
- Whether `GET /payroll/runs` always returns the object-with-summary shape or
  gates it behind `?summary=1` (UI not switching this phase, so either is fine).
- Default `work_days` clamping edge cases (period crossing month end).
- Whether `POST /payroll/runs` (manual) is eventually hard-deprecated.
