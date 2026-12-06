# Next.js Frontend Architecture

| Field | Value |
|---|---|
| Framework | Next.js App Router |
| UI | React 19, TypeScript strict, Tailwind CSS, shadcn/ui |
| Server state | TanStack Query |
| UI state | Zustand (UI only) |
| Forms | React Hook Form + Zod |
| Auth | HttpOnly cookies via Next.js BFF |
| Status | Target design; current frontend uses Zustand for server state and `localStorage` JWT |

---

## 1. What changes and what stays

### Stays

- App Router and the existing page structure.
- shadcn/ui components and Tailwind design language.
- Bilingual Dari/RTL layouts.
- 42 PDF report designs.
- The module navigation and workflows users already know.
- Client components for complex forms and tables.

### Changes

| Current | Target |
|---|---|
| JWT in `localStorage` | HttpOnly rotating session cookies |
| Zustand stores hold server data | TanStack Query owns server state |
| Hand-written fetch in stores | Typed API client generated from OpenAPI |
| Client-side permission checks | Server-enforced; client hides only |
| Client-side PDF/XLSX | Server-generated files, signed URLs |
| `typescript.ignoreBuildErrors: true` | Strict typecheck in CI |
| Free-text project | Project selector with scoped access |
| No query cache invalidation | Explicit query keys and invalidation |

---

## 2. Architecture

```mermaid
flowchart TB
  subgraph Browser
    RSC[Server Components]
    CC[Client Components]
    Q[TanStack Query cache]
    Z[Zustand UI store]
    F[React Hook Form]
  end
  subgraph Next[Next.js server]
    BFF[Route Handlers /api/bff]
    SESS[Session cookie handling]
    API[Typed API client]
  end
  subgraph Rust[Rust API]
    R[/api/v1/*]
  end
  RSC --> API
  CC --> Q --> API
  CC --> Z
  CC --> F
  API --> BFF --> SESS --> R
```

### Why a BFF

- Keeps tokens out of JavaScript.
- Centralizes cookie handling, refresh, and CSRF.
- Allows response shaping for UI.
- Provides a same-origin API for the browser.
- Enables server-side rendering with the user’s session.

The BFF is thin. It does not contain business rules.

---

## 3. Folder structure

```text
src/
├── app/
│   ├── (auth)/
│   │   ├── login/page.tsx
│   │   └── layout.tsx
│   ├── (app)/
│   │   ├── layout.tsx
│   │   ├── dashboard/page.tsx
│   │   ├── projects/
│   │   │   ├── page.tsx
│   │   │   └── [id]/
│   │   │       ├── page.tsx
│   │   │       ├── budget/page.tsx
│   │   │       └── pnl/page.tsx
│   │   ├── expenses/page.tsx
│   │   ├── payments/page.tsx
│   │   ├── contractors/
│   │   │   ├── page.tsx
│   │   │   ├── [id]/page.tsx
│   │   │   └── claims/page.tsx
│   │   ├── payroll/page.tsx
│   │   ├── inventory/page.tsx
│   │   ├── machinery/page.tsx
│   │   ├── fuel/page.tsx
│   │   ├── assets/page.tsx
│   │   ├── accounting/
│   │   │   ├── journal/page.tsx
│   │   │   ├── trial-balance/page.tsx
│   │   │   ├── pnl/page.tsx
│   │   │   └── balance-sheet/page.tsx
│   │   ├── reports/page.tsx
│   │   └── settings/page.tsx
│   └── api/
│       └── bff/
│           ├── auth/[...path]/route.ts
│           └── [...path]/route.ts
├── components/
│   ├── ui/                  # shadcn primitives
│   ├── layout/
│   ├── data-table/
│   ├── forms/
│   ├── charts/
│   └── pdf/                 # templates only, not rendering
├── features/
│   ├── expenses/
│   │   ├── api.ts
│   │   ├── queries.ts
│   │   ├── mutations.ts
│   │   ├── schemas.ts
│   │   └── components/
│   ├── contractors/
│   ├── accounting/
│   └── ...
├── lib/
│   ├── api-client/
│   │   ├── generated.ts     # OpenAPI types
│   │   └── fetch.ts
│   ├── auth/
│   ├── permissions/
│   ├── format/
│   ├── dates/
│   └── query-client.ts
├── stores/                  # UI-only Zustand
└── types/
```

Feature folders own their API, queries, mutations, schemas, and components. Shared UI lives in `components/ui`.

---

## 4. Authentication flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant N as Next.js BFF
  participant R as Rust API
  B->>N: POST /api/bff/auth/login {email,password}
  N->>R: POST /api/v1/auth/login
  R-->>N: access + refresh tokens (JSON)
  N-->>B: Set-Cookie access (HttpOnly) + refresh (HttpOnly)
  B->>N: GET /api/bff/me
  N->>R: GET /api/v1/auth/me (Bearer from cookie)
  R-->>N: user + permissions
  N-->>B: user + permissions
```

Rules:

- Cookies are `HttpOnly`, `Secure`, `SameSite=Lax`.
- Access token is short-lived; refresh rotates.
- The browser never reads the token.
- Server Components call the Rust API with the cookie.
- `middleware.ts` redirects unauthenticated users to `/login`.
- Logout clears cookies and revokes the session server-side.

### Cookie names

- `yl_at` — access token, 15 minutes.
- `yl_rt` — refresh token, 30 days, path `/api/bff/auth`.
- `yl_csrf` — readable CSRF token for double-submit.

---

## 5. API client

Types are generated from the Rust OpenAPI schema:

```bash
npx openapi-typescript http://localhost:8080/api-docs/openapi.json -o src/lib/api-client/generated.ts
```

```ts
// src/lib/api-client/fetch.ts
export class ApiError extends Error {
  constructor(
    public status: number,
    public problem: ProblemDetails,
  ) {
    super(problem.title);
  }
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`/api/bff${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init.headers,
    },
    credentials: "same-origin",
  });

  if (!res.ok) {
    const problem = await res.json().catch(() => ({
      title: res.statusText,
      status: res.status,
    }));
    throw new ApiError(res.status, problem);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}
```

No `any`. No duplicated response interfaces. Generated types are committed and diffed in CI.

---

## 6. TanStack Query conventions

### Query keys

```ts
export const expenseKeys = {
  all: ["expenses"] as const,
  lists: () => [...expenseKeys.all, "list"] as const,
  list: (filters: ExpenseFilters) => [...expenseKeys.lists(), filters] as const,
  detail: (id: string) => [...expenseKeys.all, "detail", id] as const,
};
```

Rules:

- Keys are hierarchical and serializable.
- Filters are part of the key.
- No ad-hoc string keys.
- Company and project scope are part of every key.

### Queries

```ts
export function useExpenses(filters: ExpenseFilters) {
  return useQuery({
    queryKey: expenseKeys.list(filters),
    queryFn: () => apiFetch<Paginated<Expense>>(`/expenses?${toQuery(filters)}`),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
}
```

### Mutations

```ts
export function usePostExpense() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PostExpenseInput) =>
      apiFetch<Expense>(`/expenses/${input.id}/post`, {
        method: "POST",
        body: JSON.stringify(input),
        headers: { "Idempotency-Key": crypto.randomUUID() },
      }),
    onSuccess: (expense) => {
      qc.invalidateQueries({ queryKey: expenseKeys.all });
      qc.setQueryData(expenseKeys.detail(expense.id), expense);
    },
  });
}
```

Rules:

- Invalidate on success; do not manually patch lists unless the shape is identical.
- Use `setQueryData` for detail.
- Use optimistic updates only for UI state that can roll back cleanly; never for financial postings.
- Financial mutations show a pending state and a server-confirmed receipt.
- Errors map to form fields via problem details.

### What not to put in TanStack Query

- Sidebar collapse, theme, column visibility, draft filters → Zustand.
- Form draft values → React Hook Form.
- Modal open/close → local state.

---

## 7. Zustand usage

Zustand is for client-only UI state:

- sidebar collapsed,
- theme,
- selected project context (also reflected in URL),
- table column presets,
- command palette,
- unsaved filter panels.

It must not store:

- user profile,
- permissions,
- financial lists,
- server data that can be refetched.

Project context is stored in Zustand **and** in the URL (`?project=...`) so links are shareable and server components can read it.

---

## 8. Forms and validation

- React Hook Form for form state.
- Zod schemas for client validation.
- The same constraints are enforced in Rust; client validation is UX only.
- Money inputs are strings parsed to minor units with a shared helper.
- Dates use a date-only input and ISO strings.
- Project, account, contractor, and item selectors are async comboboxes with server search.
- Submit is disabled while pending; idempotency key is generated once per submit intent.

```ts
const expenseSchema = z.object({
  date: z.string().date(),
  categoryId: z.string().uuid(),
  projectId: z.string().uuid().nullable(),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
  description: z.string().min(3).max(500),
});
```

Server errors:

```ts
if (error instanceof ApiError && error.status === 422) {
  for (const [field, messages] of Object.entries(error.problem.errors ?? {})) {
    form.setError(field as keyof ExpenseForm, { message: messages[0] });
  }
}
```

---

## 9. Permissions in the UI

- `GET /api/bff/me` returns permissions and project scope.
- A `Can` component hides actions the user cannot perform.
- Route guards redirect unauthorized users.
- The server is always authoritative; hidden buttons are not security.
- Approval actions show the required role and threshold.
- Salary, bank, and compliance fields have field-level visibility.

```tsx
<Can permission="contractors.claim.post">
  <Button onClick={postClaim}>Post claim</Button>
</Can>
```

Permission names mirror the Rust catalog, not ad-hoc strings.

---

## 10. Project context

```mermaid
flowchart LR
  U[URL ?project=uuid] --> P[ProjectProvider]
  P --> Q[Query keys]
  P --> Z[Zustand]
  P --> S[Server Components]
  Q --> API[Rust API]
```

Rules:

- Project selector is global in the app shell.
- Selection is persisted per user.
- Every project-scoped query includes `projectId`.
- Switching project invalidates project-scoped queries.
- Server components read the project from search params.
- Unauthorized project IDs return 403, not an empty page.

---

## 11. RTL and localization

- `<html lang="fa" dir="rtl">` for Dari.
- Tailwind logical properties (`ms-`, `me-`, `ps-`, `pe-`) instead of left/right.
- Numbers and currency formatted with `Intl.NumberFormat("fa-AF")` when in Dari mode; financial values remain Latin digits in tables where precision matters, configurable.
- Shamsi dates for display; ISO dates for transport.
- PDF templates support both languages and RTL.
- No hard-coded English strings in shared components; use a message catalog.

---

## 12. Tables and large data

- Server-side pagination, filtering, and sorting.
- Cursor-based API; UI shows next/previous.
- Column presets stored per user in Zustand + server preference.
- Virtualization for long lists.
- Totals come from the server, never from summing the current page.
- Export requests go to the worker and return a signed URL.
- Empty, loading, and error states are explicit.

---

## 13. Financial UI rules

1. Never compute a financial total in the browser for reporting.
2. Display server-provided debit/credit and balances.
3. Show currency and minor-unit formatting consistently.
4. Posted documents show a lock and a reversal action, not an edit action.
5. Journal entry form shows a live debit/credit difference and blocks submit when non-zero.
6. Trial balance and statements show drill-down to journal and source document.
7. Project P&L shows the GL query filters used, so the number is explainable.
8. Any “as of” report shows the period and posting date.
9. Reversal requires a reason and permission.
10. Errors from the posting engine are shown verbatim but without internal details.

---

## 14. PDF and export

Current: client-side `@react-pdf/renderer` and `xlsx`.

Target:

```mermaid
sequenceDiagram
  participant B as Browser
  participant N as BFF
  participant R as Rust API
  participant W as Worker
  participant S as S3
  B->>N: POST /api/bff/reports/{id}/export
  N->>R: POST /api/v1/reports/{id}/export
  R->>R: insert job
  R-->>B: 202 {jobId}
  W->>W: render PDF/XLSX
  W->>S: upload
  B->>N: GET /api/bff/jobs/{jobId}
  N-->>B: {status, url}
```

- Templates remain in the frontend repository for design review, but rendering runs in the worker.
- The worker uses a shared template contract (HTML/CSS or Typst).
- Files expire; access is signed.
- Large exports do not block the UI.
- Export events are audited.

---

## 15. Error and loading states

- Route-level `error.tsx` and `loading.tsx`.
- Query-level skeletons, not spinners for whole pages.
- Mutations show inline errors and preserve form state.
- 401 → redirect to login with return URL.
- 403 → access denied page with request ID.
- 409 → conflict dialog with refresh action.
- 422 → field errors.
- 5xx → retry with backoff, show request ID.

---

## 16. Migration plan

| Step | Action |
|---|---|
| 1 | Add BFF auth routes; keep legacy login behind a flag |
| 2 | Add TanStack Query provider and generated client |
| 3 | Migrate one module (expenses) to query/mutation |
| 4 | Move project selection to URL + provider |
| 5 | Replace client permission checks with `/me` permissions |
| 6 | Move PDF/XLSX to worker |
| 7 | Remove localStorage token and legacy stores |
| 8 | Enable strict typecheck and block build on errors |
| 9 | Delete dead components and stores |

Each step is shippable. No big-bang frontend rewrite.

---

## 17. Testing

| Level | Tool | Scope |
|---|---|---|
| Unit | Vitest | formatters, schemas, query key helpers |
| Component | Testing Library | forms, tables, permission gating |
| Integration | MSW | API error and loading states |
| E2E | Playwright | login, expense post, claim post, payroll, report |
| Visual | Playwright screenshots | RTL and LTR layouts |
| Contract | OpenAPI types | compile-time mismatch |

Critical E2E flows:

1. Login → dashboard → project switch.
2. Create and post an expense → see it in trial balance.
3. Create, submit, verify, post a contractor claim → pay → see payable zero.
4. Generate payroll → approve → pay → see salary payable.
5. Receive and issue stock → see inventory and project cost.
6. Close period → posting blocked.
7. Reverse a payment → original and reversal visible.

---

## 18. Performance

- Server Components for initial data.
- Streaming for slow panels.
- Prefetch on hover for detail routes.
- `staleTime` tuned per domain: reference data 5 min, lists 30 s, detail 30 s.
- Avoid waterfalls: parallel queries with `Promise.all`.
- Bundle analysis in CI.
- No moment.js; use `date-fns` or `Intl`.
- PDF and XLSX libraries are not in the main bundle.

---

## 19. Summary

The frontend should remain familiar to users and become stricter underneath:

- cookies instead of localStorage tokens,
- TanStack Query instead of Zustand for server data,
- generated types instead of hand-written interfaces,
- server-enforced permissions,
- project context in the URL,
- server-side exports,
- strict TypeScript.

The design goal is not a visual redesign. It is to make the UI a reliable, typed client of an accountable financial backend.
