# Inventory Module — UI Redesign Plan

**Scope:** `src/components/inventory/*`, `src/components/machinery/machinery-supplies-tab.tsx` (the Issue/Sales tab), plus the small API additions the UI needs.
**Evidence base:** code read of ~5,050 lines across 9 components + 3 services; live captures at 1440×900 and 375×812 against the dev server (:8080) logged in as ADMIN; DB row counts from `prisma/db/custom.db`.
**Status:** proposal only — no code changed, no rendered verdict claimed for the redesign itself.

---

## 1. What the module is today

Inventory is a single-page section reached from **Assets → Inventory**, built as six top-level tabs:

| Tab | Component | Lines | Purpose |
|---|---|---|---|
| All Items | `inventory-page.tsx` → `ItemsPanel` | 655 (file) | Item master data, search + 3 filters, pagination |
| Stock | `stock-tab.tsx` | 727 | Nested tabs: Balance / Ledger / Adjustments / Stock Card, plus 5 posting buttons |
| Issue / Sales | `machinery-supplies-tab.tsx` | 996 | Contractor-facing issues & settlements (borrowed from Machinery) |
| Valuation | `valuation-tab.tsx` | 368 | 4 KPI cards + warehouse/category breakdowns + item table |
| Categories | `inventory-page.tsx` → `CategoriesPanel` | — | Flat table pretending to be a tree |
| Warehouses & Units | `inventory-page.tsx` → 2 panels | — | Two stacked tables on one tab |

Five form dialogs (`item-form-dialog` 501, `movement-form-dialog` 289, `category-form-dialog` 258, `warehouse-form-dialog` 182, `unit-form-dialog` 162).

**Data model is genuinely good.** Three independent classification axes (nature / tracking method / accounting treatment) that the constants file explicitly warns never to merge; per-warehouse moving-average balances; append-only ledger with `direction`, idempotency keys, transfer pairs, reversal chains; adjustment drafts gated behind approval. The backend enforces integrity properly — `stock-transaction.service.ts:138` does a *conditional decrement* that refuses to go negative, reversals are single-use (`reversalOfId @unique`), and reconciliation recomputes every balance from the ledger.

**So the gap is not the domain logic. It's that none of that richness reaches the screen.** The UI is a set of generic CRUD tables over a system that deserves an operations console.

Live data shape: 25 items, 20 categories, 2 warehouses, 8 UoM, 13 transactions, **4 balance rows**. 20 of 25 items carry a `reorderLevel` — and nothing displays it.

---

## 2. Findings

### Critical

**C1 — There is no overview, so stock health is invisible.**
The page opens straight into the Items list. A storekeeper who wants to know *"what do I need to order, what's missing, what's stuck in approval?"* has to visit four tabs and mentally combine them. `InventoryItem.reorderLevel` is stored, validated (`validation/inventory.ts:59`), editable in the form — and never surfaced anywhere: not in the items table, not in balances, not as an alert. Meanwhile the Fuel module already solved this (`fuel-page.tsx:608` computes `lowStockContainers` and renders a warning banner). Inventory has the better data model and the worse presentation.

**C2 — No item detail view exists, though the API is ready.**
`/api/inventory/items/[id]` exposes GET and PUT, yet no component calls `getById`. Clicking an item row goes nowhere. Everything the module knows about one item — its balance per warehouse, its movement history, its stock card, its machinery compatibilities, whether it's billable — lives in separate tabs keyed by different IDs, and the user stitches them together by hand. This is the single biggest structural miss: Contractors and Employees both got drill-down profiles (`contractor-profile-view.tsx`, `employee-profile-view.tsx`) with breadcrumb navigation and browser-back handling; Inventory is the only major module without one.

**C3 — Native `window.confirm` / `window.prompt` guard irreversible money and stock actions.**
Three sites in `stock-tab.tsx`: reconcile-all (line 218), reverse-a-posted-movement (line 354 — the reason is collected through `window.prompt`, a bare text box with no validation and no cancel affordance beyond Esc), approve-adjustment (line 570). These open unstyled OS dialogs that ignore the app theme, can't show the affected record, and on mobile are indistinguishable from a browser warning. The project already owns `components/common/confirm-dialog.tsx`, used correctly by `contractor-page.tsx:249`.

### High

**H1 — Six tabs is too many, and two of them are duplicates in spirit.**
"Valuation" is mostly a second way of reading "Stock → Balance"; "Warehouses & Units" packs two unrelated entities onto one tab purely because neither deserved its own. The tab strip is already clipped at 1440px (see capture) and overflows at mobile. The fix isn't fewer tabs — it's grouping by *intent*: look at stock, move stock, manage masters.

**H2 — Cross-tab refresh runs on a private DOM event, while two proper rails already exist unused.**
`window.dispatchEvent(new Event('inventory-stocks-changed'))` (`stock-tab.tsx:179`) is heard by three daughter panels that each refetch. Consequences: posting a receipt re-fetches everything regardless of what changed; the mechanism breaks silently if a panel forgets a listener; no dedupe, no cancellation, no stale indicator. The repo already has (a) TanStack Query mounted app-wide via `layout.tsx:51` — consumed by exactly one file, `use-expense-query.ts` — and (b) a cross-module refresh bus in `lib/live-refresh.ts` (`emitRefresh()`/`subscribeRefresh()`, powering `use-live-refresh` and the Approvals page). Inventory uses neither, so an adjustment approved on the Approvals page does not refresh the inventory queue until a manual reload. Contractor/employee modules centralise state in zustand stores instead.

**H3 — Every numeric column lacks `tabular-nums`, and currency units float inconsistently.**
Balance quantities render as `{b.quantity}` raw — a Float field with UoM precision up to 3 decimals, so 9.5 and 9.50 and 9.500 mix across rows. Money columns say "(AFN)" in the header but the KPI cards don't, and the valuation "Billed vs cost" card crams three figures plus margin into one 11px footnote (`valuation-tab.tsx:183`). Right-aligned floats without tabular figures don't line up under any font.

**H4 — The category "tree" is a flat table with 18px of inline padding.**
`inventory-page.tsx:403` fakes hierarchy with `style={{ paddingLeft: c.parentId ? 18 : 0 }}`. There's no expand/collapse, no parent aggregation, no way to see how many items roll up under a branch. `_count.items` shows only direct children. With 20 categories and real nesting, this reads as a list, not a taxonomy — and the defaults a category carries (`defaultNature`, `defaultTrackingMethod`, `defaultAccountingTreatment`) are invisible except for nature.

**H5 — Mobile is unusable for the primary task.**
At 375px the items table clips after two columns with no scroll affordance (verified: `documentElement.scrollWidth === 375`, so the overflow is hidden inside the card rather than reachable); the filter row stacks into five full-width controls before the user sees any data; the tab strip scrolls horizontally with no fade or arrow. Storekeepers issue stock from a warehouse floor, likely on a tablet or phone — this is the module where mobile matters most and it currently works least.

**H6 — Search fires a request per keystroke.**
`ItemsPanel` puts raw `search` into the `fetchItems` dependency array (`inventory-page.tsx:175`), so typing "engine oil" costs ten round-trips. `use-debounce.ts` exists and contractor ops tabs use it at 200ms. Same pattern in `LedgerPanel` (line 338).

### Medium

**M1 — Zero-state design is absent.** Empty states are a centred grey sentence inside a `<td colSpan>` ("No items found", "No stock recorded yet — post a receipt first"). On a fresh install the module shows five empty tables and no path forward. The house style has `common/empty-state.tsx` and `contractor-ui.tsx:SectionEmpty` (dashed border, icon, title, description) which Inventory never uses.

**M2 — Loading is a spinner in a cell, not a skeleton.** Each table swaps in `<Loader2 className="animate-spin">`, causing layout shift between states. Contractor pages use `<Skeleton>` blocks sized to the eventual content (`contractor-page.tsx:287`).

**M3 — Row density and action discoverability.** Every table ends in a lone pencil icon with no tooltip and a 40px column; nothing indicates a row is clickable because none are. Nature/Accounting/Area render as plain text or default `Badge variant="secondary"` — visually identical greys, so the colour conveys nothing. Contrast of muted-on-card text sits near the AA floor in dark mode.

**M4 — Posting actions are a flat button bar with equal weight.** Receipt, Issue, Consumption, Transfer, Request adjustment all share one row (`stock-tab.tsx:107-142`), differentiated only by outline vs solid. There's no keyboard shortcut (contractors/expense/machinery all have Alt+N), no recent-action memory, no way to repeat the last issue.

**M5 — The Stock Card picker doesn't scale.** `stock-card-panel.tsx` receives the `items` array loaded once with `pageSize: 100` (`stock-tab.tsx:94`) — beyond 100 items the card silently can't reach them. Its client-side filter feeds a Radix `SelectContent`, which is not a searchable combobox. `command.tsx` (cmdk) is in the repo and unused here.

**M6 — Classification fields overwhelm the item form.** Nine required-ish selects/inputs in a 3-column grid with no explanation of what nature vs tracking vs accounting *means*, despite the constants file carrying an excellent rationale comment. A user picking "Meter Based" tracking gets no hint that batch/serial fields will matter downstream.

**M7 — Currency/date formatting is ad-hoc.** Four private `formatMoney` helpers across three files, `toLocaleDateString()` with no locale pinning, `'—'` as the empty marker in some tables and blank cells in others.

### Low / polish

- L1 — Header subtitle is static prose ("Items, categories, warehouses…") while contractor's shows a live record count.
- L2 — Toast stack: the login toast overlaps table footers in every capture; sonner positioning is global, not module-aware.
- L3 — `normalizeItem()` (`inventory-page.tsx:329`) is an identity function kept alive by a comment about ISO dates that it doesn't actually handle.
- L4 — Footer credits "Built with Next.js" on a private ERP.
- L5 — Print/PDF parity: fuel has `fuel-stock-pdf-document.tsx`; inventory stock reports have no equivalent even though valuation is audit-relevant.

---

## 3. Target experience

Reframe the module from **"six tables of inventory data"** to **"a stock-control desk with three jobs"**:

```
Inventory
├── Overview            ← new: the landing screen. Health, alerts, quick posts.
│     stat tiles · low-stock queue · pending approvals · value by warehouse
├── Items               ← list → click-through to Item Profile (new)
│     dense table, saved filters, bulk actions
│       └── Item Profile  ← new: one item, everything about it
│             balance per WH · stock card · movements · compatibilities · billing
├── Movements           ← merges Stock(Balance+Ledger+Adjustments) + Issue/Sales
│     post bar (Receipt primary, rest secondary) · ledger · approval queue
├── Valuation           ← keeps KPIs, gains charts + CSV/PDF export
└── Setup               ← Categories (real tree) · Warehouses · Units (sub-tabs)
```

Design principles, in priority order:

1. **Surfaces decisions, not records.** Every screen answers "what needs my attention?" before "what exists?".
2. **One item = one place.** Drill down instead of switching tabs.
3. **Follow the house style, don't invent one.** Reuse `StatTile`, `TintedPill`, `Panel`, `SectionEmpty`, `ConfirmDialog`, `Skeleton`, `useDebounce`, `use-permissions`.
4. **Numbers are the product.** Tabular figures, pinned decimals, explicit AFN, signed movements with consistent colour semantics.
5. **Mobile-first for postings, table→cards for lists.**

---

## 4. Design system contract

There is **no DESIGN.md in this repo** (checked root and `docs/`). Per the frontend gate, no component code should land before one exists. Recommended: extract it from the tokens already in `globals.css` rather than authoring fresh — the app has a coherent foundation (OKLCH slate neutrals, emerald-600 primary, teal-500 accent, single `--radius: 0.625rem` knob driving sm/md/lg/xl).

What the contract must add for Inventory specifically:

| Group | Decision to record |
|---|---|
| `colors:` | Semantic stock tokens: `stock-in` (emerald-600 `#059669`), `stock-out` (rose-600 `#e11d48`), `stock-neutral` (slate-500 `#64748b`), `alert-low` (amber-600 `#d97706`), `alert-negative` (rose). Each paired with `on-*`. Focus ring as its own token, not the accent reused. |
| `colors:` | Nature palette (5 values) and use-area palette (7 values) — fixed hex map like `CONTRACTOR_TYPE_COLORS`, so pills are consistent across Items, Valuation, Stock Card and PDF. |
| typography | One numeric step: `data-mono` = tabular-nums at 13px for codes/qty/money; body floor 13px, caption 11px. Dari/RTL fallback stack (reports already ship bilingual PDFs). |
| spacing | 4px base; card padding 16/20; toolbar gutter 12; row height 44 desktop / 56 touch. |
| components | Rows for: `StatTile`, `TintedPill`, `Panel`, `SectionEmpty`, `DataTable` (sticky header, sortable, resizable, empty/loading/error), `ItemPicker` (combobox), `AmountCell`, `QtyCell`, `SignedQtyCell`. Each with default/hover/focus-visible/active/disabled/loading/empty/error. |
| Motion | 150ms ease-out micro-interactions; 200ms accordion for tree expand; nothing bounces; full `prefers-reduced-motion` branch that disables the pulse on live indicators. |
| Elevation | Borders + one shadow level (`shadow-sm` on cards, `hover:shadow-md` on tiles) — matches contractor panels; no blanket shadows on table rows. |
| Accessibility | ≥24×24 CSS px hit targets (current pencil icons are borderline); focused row never hidden under the sticky tab strip; the reorder/drag alternative for category sort; AA contrast on muted text over `--card`. |

Taste direction: **operational instrument** — Linear-class density meets Stripe-class clarity. Not marketing-clean, not glassy. Data is the hero; chrome recedes. Anti-slop checklist to enforce in review: no gradient headline, no icon-in-coloured-box filler, no eyebrow/title/subtitle stacking above tables, no uniform 3-column card grids where a table belongs, no rounded-everything softness.

---

## 5. Screen-by-screen specification

### 5.1 Overview (new)

**Purpose:** answer four questions in one glance. Layout: 4-up `StatTile` row → two-column split (alerts left, activity right).

- **Tiles:** Total stock value (AFN, from `/api/inventory/valuation`), Items below reorder level, Pending adjustments (`/api/inventory/adjustments?status=DRAFT` count), Movements this month. Each tile links to its filtered destination.
- **Low-stock queue:** table of item × warehouse where `balance.quantity <= item.reorderLevel` (reorderLevel non-null). Columns: item, warehouse, on-hand, reorder point, shortfall, last receipt date, [Issue] [Receive] inline. Rows sorted by shortfall ratio. Amber tint on the pill, rose when quantity is 0.
- **Dead stock:** balance > 0 but `lastMovementAt` older than 90 days — capital tied up. Collapsible, capped at 10 rows + "view all".
- **Recent movements:** last 10 ledger rows, signed qty, type pill, relative timestamps ("2h ago"), link into the ledger.
- **Approval strip:** if `canApprove('inventory')` and drafts exist, a highlighted band with count + Review button, mirroring the approvals page pattern.

*Needs:* `GET /api/inventory/alerts` returning `{ lowStock[], deadStock[], pendingAdjustments, monthMovements }` computed server-side (no money math in components, per AGENTS.md). One query, joins balance+item+uom.

### 5.2 Items list (revamp)

- Toolbar: debounced search (200ms via `useDebounce`), filter chips for Category/Nature/Use area collapsed behind a "Filters (n)" popover when inactive, active-filter pills below with individual ✕, saved-view dropdown (localStorage per user), `[Alt+N] New Item` primary button right-aligned.
- Table becomes virtualisation-ready (`@tanstack/react-virtual` is installed) and adds columns: **On hand** (aggregate across warehouses, or per selected warehouse), **Reorder pt**, **Value (AFN)**, **Last moved**. Sortable headers wired to the existing `sortBy/sortOrder` params (`itemCode`, `name`, `nature`, `useArea`, `isActive`, `createdAt`, `updatedAt` are already whitelisted server-side; extend whitelist with balance-derived sorts once the endpoint supports them).
- Row: whole row clickable → Item Profile. Pencil moves to a `⋯` dropdown (Edit / View stock card / Receive / Issue / Deactivate) with tooltips. Inactive rows get 60% opacity + outline pill.
- Bulk select checkbox column → bulk activate/deactivate/set-category (mirrors contractor bulk actions with `ConfirmDialog`).
- States: skeleton rows on first load; `SectionEmpty` with "Create your first item" CTA when total===0 and no filters; distinct "No results for these filters" + Clear-filters when total>0; error row with Retry.
- Pagination: replace Prev/Next text with the existing `ui/pagination.tsx`, showing "1–20 of 25".

### 5.3 Item Profile (new — the anchor)

Route: in-section view state like contractors (`selectedItemId` + `returnView` ref + popstate handler copied from `contractor-page.tsx:98-107`), so browser Back closes the profile instead of leaving Inventory.

Header: item code (mono), name, category path breadcrumb, nature/tracking/accounting pills, UoM, edit button. Below: 4 tiles — Total on hand, Value at avg cost, Billable status, Last movement.

Sub-tabs:
1. **Stock** — balance per warehouse (qty, avg unit cost, value, last movement) + "where used" summary. Empty → "No stock recorded — post a receipt".
2. **Movements** — ledger filtered to this item, warehouse selector, running-balance toggle (= today's Stock Card, embedded).
3. **Billing** — purchase/sale price, settlement method, margin %, issues-to-contractors history from the supplies tab scoped to item. Only visible with `machinerySupplies:view`.
4. **Compatibility** — machinery this spare part fits (`MachineryCompatibility` relation exists in schema, unused in UI).
5. **Meta** — created/updated by + timestamps, description, brand/part/oil-spec/filter-type block using `DetailRow`.

Actions in header: Receive / Issue / Transfer / Adjust — open the same `MovementFormDialog` pre-seeded with this item, so posting is one click from context.

### 5.4 Movements (merge of Stock + Issue/Sales)

- Post bar redesigned: **Receive** solid primary; Issue, Transfer, Consumption, Adjust as outlined with icon + label; group separated by a divider before Adjust (which is a request, not a posting). Add `Alt+R` receive / `Alt+I` issue shortcuts consistent with the module-wide Alt+N convention.
- Sub-tabs: Balances · Ledger · Adjustments (approval queue) · Issue/Sales (existing machinery supplies content, relabelled "Contractor issues").
- Balances: warehouse segmented control (All / each WH) instead of a Select; low-stock rows highlighted; click row → Item Profile scrolled to Stock; footer totals row (Σ value) aggregated server-side.
- Ledger: add date-range picker (currently absent — you can't ask "what moved last week"), type/status filters as chips, exported CSV. REVERSED rows keep strikethrough + muted, with a link to the reversing row (`reversalOfId` is in the payload). DRAFT rows show "pending approval" amber.
- Reverse flow: replace `window.prompt` with a `ConfirmDialog` variant containing a required Textarea for the reason, showing txn number, item, qty, and the resulting balance. Approve-adjustment likewise.
- Reconcile: move out of the toolbar into a "Danger/admin" menu with typed confirmation, since it recomputes all balances.

### 5.5 Valuation (polish)

- Tiles → `StatTile` with tone + progress bars (recoverable % of value, billed vs cost margin). Values pinned to 2dp with `tabular-nums`, "AFN" inside the tile label not the header.
- Breakdowns: horizontal bar chart (recharts is installed) for value-by-warehouse and treemap or stacked bar for value-by-category, themed through the `chart-N` tokens rather than config literals; tables remain underneath for exact figures.
- Item table: add Qty·cost derivation transparency column ("avg cost × qty"), sortable by value desc, top-20 default with "show all".
- Export: CSV now, PDF later (reuse the contractor statement PDF plumbing — bilingual EN/Dari is already proven there).

### 5.6 Setup (Categories · Warehouses · Units)

- **Categories:** real tree with expand/collapse, chevron indentation, per-node item count rolled up from descendants, drag-to-sort (with a keyboard-accessible ▲▼ alternative per WCAG 2.5.7), and the three inherited defaults shown as small pills on the node. Side panel shows the selected category's items rather than navigating away.
- **Warehouses:** card grid instead of table — code, name, type pill, location, project, item count, total value, active toggle. Type is immutable after creation (`inventory.service.ts:220`) → the form must disable the select in edit mode with an explanatory hint instead of letting the user hit a 400.
- **Units:** compact table is fine; add usage count and block deletion implicitly (relation is `onDelete: Restrict`) by showing "used by N items" and disabling the row action. Code immutability (`service:123`) gets the same treatment.

---

## 6. Technical recommendations

1. **Replace the ad-hoc DOM-event bus with TanStack Query.** The provider is *already mounted app-wide* (`layout.tsx:51`, 30s staleTime / 5min gcTime / retry 1) but exactly one file consumes it — `hooks/use-expense-query.ts`. Inventory instead invents its own `window` event (`stock-tab.tsx:179`) while a second, proper cross-module bus already exists in `lib/live-refresh.ts` (`emitRefresh()` + `subscribeRefresh()`, used by `use-live-refresh` to coordinate with the Approvals page). So inventory is off *both* rails. Build `hooks/use-inventory.ts` on the query client (`useItems(filters)`, `useBalances(wh)`, `useLedger(q)`, `useAlerts()`, `usePostMovement()`); mutations invalidate `['inventory','balances'|'ledger'|'alerts']` and call `emitRefresh()` so other modules (approvals, dashboard) hear it too. Free dedupe, cancellation, background refetch, `isStale` styling; kills H2 outright.
2. **Server-aggregate everything numeric.** Low-stock, dead-stock, totals, and balance-derived sorts belong in services (AGENTS.md forbids money math in components). Add `reorderLevel` + aggregated quantity to the balances response rather than joining client-side.
3. **Shared formatters module.** One `lib/format.ts` with `fmtMinor(minor)` (2dp, grouped, tabular), `fmtQty(n, precision)` (honour UoM precision), `fmtSigned`, `fmtDate(d, 'short'|'relative')`. Delete the four local `formatMoney`s. Pin locale to `en-US` explicitly and prepare a Dari/RTL branch since reports are bilingual.
4. **Adopt the house primitives, don't fork them.** Promote `contractor-ui.tsx`'s `StatTile`/`TintedPill`/`Panel`/`SectionEmpty` into `components/common/` (they're module-agnostic except the colour maps) so Inventory, Machinery, Assets and Fuel stop each reinventing them. Inventory then contributes `INVENTORY_NATURE_COLORS` / `USE_AREA_COLORS` maps alongside the contractor ones.
5. **Dialog discipline.** Every destructive/irreversible action goes through `common/confirm-dialog.tsx` with the affected record named. Forms use react-hook-form + zod mirrors that already exist (`item-form-dialog.tsx:63`) — extend the same pattern to movement and adjustment, mapping server field errors onto inputs.
6. **Virtualisation threshold.** Enable `@tanstack/react-virtual` on Items/Ledger past ~200 rows; keep plain DOM below so sticky headers and print behave.
7. **Performance budget (before/after, same profile).** Metric: LCP on the Overview route, judged on a mid-tier desktop (1440×900, cable) via Lighthouse lab run against :8080 with seeded data; baseline captured *first*. Targets: LCP < 2.5s, INP < 200ms on row-click→profile transition, CLS < 0.1 (skeletons fix the spinner swap). Budget, not adjective — record the numbers in the PR, attribute the LCP element (likely the tab strip + first table paint).
8. **Accessibility pass.** Keyboard: tab order through filter → table → pagination; rows focusable with Enter to open; Escape closes dialogs returning focus. Contrast: verify muted-foreground on card in dark mode ≥4.5:1 (it's slate-500 on slate-950 ≈ borderline — darken to slate-400 for captions). Touch targets ≥44px for the post bar on mobile. Announce balance changes via `aria-live="polite"` region.
9. **Responsive contract.** 1440: full table + side filters. 768: filters collapse into a sheet, table drops to 5 priority columns (code/name/on-hand/reorder/value), horizontal scroll inside the card with edge fade. 375: list becomes stacked cards (item name bold, code mono caption, qty/value right-aligned, actions in a bottom sheet); post bar becomes a single "+ Move" FAB opening an action sheet. Never hide the reorder alert on mobile — it's the highest-value signal there.
10. **Locale/CJK note:** Afghan/Dari labels appear in PDF exports; ensure Arabic-script strings get `dir="rtl"` containers and don't inherit the Latin truncation ellipsis behaviour, and that numerals stay Western digits inside RTL runs (already the convention in the bilingual statements).

---

## 7. Suggested build sequence

Four phases, each independently shippable and each ending with screenshots at 1440/768/375 compared against this spec.

| Phase | Deliverables | Depends on | Est. |
|---|---|---|---|
| **0 — Contract & foundations** | `DESIGN.md` extracted from globals.css + inventory tokens; promote common primitives; `lib/format.ts`; query hooks scaffold | — | 1 day |
| **1 — Quick wins (high ROI, low risk)** | Debounced search; skeletons; `ConfirmDialog` replacing all 3 native dialogs; tabular-nums + pinned decimals; tooltips on icon actions; empty states; header live count | 0 | 1–2 days |
| **2 — Overview + alerts API** | `/api/inventory/alerts` service+route+permission; Overview screen with tiles, low-stock queue, dead stock, recent movements, approval strip | 0,1 | 2–3 days |
| **3 — Item Profile + drill-down** | In-section routing w/ popstate; profile sub-tabs; header actions seeding `MovementFormDialog`; compatibility + billing panels | 2 | 3–4 days |
| **4 — Information architecture** | Merge Stock+Issue/Sales into Movements; date-range + CSV export; real category tree; warehouse cards; units usage; valuations charts | 3 | 3–4 days |
| **5 — Mobile + a11y + perf hardening** | Responsive card layouts, FAB post sheet, keyboard/a11y pass, virtualisation, Lighthouse before/after | 1–4 | 2 days |

Phase 1 alone removes the worst usability defects for ~2 days of work and touches no backend. Phase 2–3 deliver the actual reframe. Phase 4–5 are refinement. If time boxes force a cut, ship 0–3 and defer 4–5.

Tests to add alongside: route tests for `/api/inventory/alerts` following `tests/helpers.ts` patterns (`seedUsers()` tokens, `buildRequest()`); component-state tests through roles/visible text (row → profile navigation, confirm dialog blocks until reason entered, low-stock row appears when quantity ≤ reorderLevel); keep the existing schema-parity test green if any Prisma field is added for aggregates.

---

## 8. Open questions for you

1. **DESIGN.md** — extract the contract now (Phase 0) or treat the existing visual language as implicit and start at Phase 1?
2. **Item Profile routing** — in-section state (matches Contractors/Employees today) or real URLs (`/inventory/item/:id`) given the app is single-page with hash-less section switching?
3. **Alerts endpoint** — new `/api/inventory/alerts` vs extending `/api/inventory/stock` with `?include=reorder`?
4. **Charts** — recharts is installed but unused in Inventory; want value-by-warehouse/category visualised, or keep valuation strictly tabular for audit?
5. **Mobile depth** — is the warehouse-floor use case real (justifies FAB + card list), or is this a desktop-first back-office tool where 768px is the floor?
