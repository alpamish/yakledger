---
version: alpha
name: Yakledger-design
description: Design contract for the Yakledger ERP — operational-instrument aesthetic, data-first surfaces.
colors:
  background: "#f8fafc"
  foreground: "#0f172a"
  card: "#ffffff"
  card-foreground: "#0f172a"
  muted: "#f1f5f9"
  muted-foreground: "#64748b"
  border: "#e2e8f0"
  primary: "#059669"
  on-primary: "#ffffff"
  accent: "#14b8a6"
  ring: "#0d9488"
  destructive: "#dc2626"
  stock-in: "#059669"
  stock-out: "#e11d48"
  stock-neutral: "#64748b"
  alert-low: "#d97706"
  alert-negative: "#e11d48"
rounded:
  sm: "calc(0.625rem - 4px)"
  md: "calc(0.625rem - 2px)"
  lg: "0.625rem"
  xl: "calc(0.625rem + 4px)"
  full: "9999px"
spacing:
  unit: "4px"
  card-padding: "16px"
  card-padding-lg: "20px"
  toolbar-gap: "12px"
  row-height: "44px"
  row-height-touch: "56px"
typography:
  display: { fontFamily: "Geist Sans, system-ui", fontSize: "24px", fontWeight: 700, letterSpacing: "-0.02em" }
  title:   { fontFamily: "Geist Sans, system-ui", fontSize: "16px", fontWeight: 600 }
  body:    { fontFamily: "Geist Sans, system-ui", fontSize: "14px", fontWeight: 400, lineHeight: 1.5 }
  caption: { fontFamily: "Geist Sans, system-ui", fontSize: "11px", fontWeight: 500, color: "{colors.muted-foreground}" }
  data-mono: { fontFamily: "Geist Mono, ui-monospace, monospace", fontSize: "13px", fontVariantNumeric: "tabular-nums" }
components:
  button-primary: { background: "{colors.primary}", foreground: "{colors.on-primary}", rounded: "{rounded.md}" }
  button-primary-hover: { background: "#047857" }
  stat-tile: { background: "{colors.card}", border: "{colors.border}", rounded: "{rounded.lg}", padding: "{spacing.card-padding}" }
  pill: { rounded: "{rounded.full}", fontSize: "11px", fontWeight: 500 }
  panel: { background: "{colors.card}", border: "{colors.border}", rounded: "{rounded.lg}" }
  table-row: { height: "{spacing.row-height}", hoverBackground: "{colors.muted}" }
---

## Overview

Audience: internal operations staff (storekeepers, finance, managers) of a construction/HR ERP in Afghanistan. The surface must read as **precise, dense, trustworthy** — an instrument, not a marketing page. Taste direction: operational instrument (Linear-class density × Stripe-class clarity). Data is the hero; chrome recedes. No gradients-as-decoration, no glass, no bounce easing, no eyebrow/title/subtitle stuffing above tables.

## Signature Element

The signed movement cell (`+9 EA` emerald / `−3 KG` rose, tabular-nums) plus the low-stock amber tint on balance rows. One visual language for "stock moved" across ledger, stock card, overview queue, and PDFs.

## Colors

Light theme values above; `.dark` redefines the same token names (slate-950 background, slate-200 text, 10%-alpha borders) — components never branch on theme, they consume tokens. Proportion discipline ~60% neutral surfaces / 30% muted text & borders / 10% accent (emerald). Semantic state colors are reserved: `stock-in`/`stock-out` only for movement direction, `alert-low` only for below-reorder, `destructive` only for irreversible actions. Contrast floor WCAG AA (muted-foreground #64748b on white = 4.76:1 ✓; on slate-950 use slate-400). Focus ring is its own token (`ring`, teal-600), not the accent reused. Nature palette (consumable sky, spare-part violet, reusable-tool amber, durable-asset slate, issued-item emerald) and use-area palette live as fixed hex maps in code mirroring `CONTRACTOR_TYPE_COLORS`.

## Typography

Two families max: Geist Sans (UI), Geist Mono (codes, quantities, money). Scale: display 24/700, title 16/600, body 14/400 lh 1.5, caption 11/500, data-mono 13 tabular. Every numeric column uses `data-mono` or `tabular-nums` — floats must align under each other. Dari/RTL runs (bilingual PDFs) keep Western digits inside RTL containers.

## Layout

Base unit 4px. Content max-width fluid; cards pad 16px (20px at ≥lg). Table scroll owner is the card container, never the page. Sticky header belongs to the table wrapper. Toolbar row: filters left, primary action right, gap 12px, wraps at sm.

## Elevation & Depth

Borders + one shadow level: `shadow-sm` on cards/tiles, `hover:shadow-md` on interactive tiles. No blanket shadows on rows; depth comes from `border` + `bg-card` layering over `background`.

## Shapes

One radius knob: `--radius: 0.625rem` drives sm/md/lg/xl (already in globals.css). Pills are `full`; panels `lg`; buttons `md`.

## Components

Primitives with required states (default/hover/focus-visible/active/disabled/loading/empty/error): Button, Input, Select, Tabs, StatTile, TintedPill, Panel, SectionEmpty, ConfirmDialog, DataTable, Skeleton rows, Tooltip-wrapped icon actions, ItemPicker (combobox via cmdk). Icon-only actions carry tooltips and ≥24×24 hit targets. Loading renders skeletons sized to final content (no layout shift); empty renders SectionEmpty with a CTA path; error renders inline message + Retry.

## Motion & Interaction

150ms ease-out micro (hover, press), 200ms accordion (tree expand, collapsibles). Nothing bounces; nothing loops except the live-indicator pulse, which is disabled under `prefers-reduced-motion` along with all transitions. Row click → profile swap is instant with skeleton, not animated.

## Do's and Don'ts

Do: tabular figures everywhere numbers matter; AFN stated once per column group; signed movements colored by direction semantics; whole-row navigation when a detail view exists; filter chips that show active count. Don't: `window.confirm/prompt/alert` anywhere (use ConfirmDialog); spinner-in-a-cell loading; raw float rendering; two unrelated entities stacked on one tab; gradient headlines; decorative icons in colored boxes without meaning; hiding the reorder alert on mobile.

## Accessibility Constraints & Accepted Debt

Keyboard: full tab order through filters→table→pagination; rows focusable, Enter opens; Escape closes dialogs and returns focus. Pointer targets ≥24×24 CSS px (WCAG 2.2 SC 2.5.8), ≥44px for mobile posting controls. Focused element never fully covered by the sticky tab strip (SC 2.4.11). Category reordering offers ▲▼ buttons as single-pointer alternative to drag (SC 2.5.7). Balance changes announced via `aria-live="polite"`. Accepted debt: virtualised rows beyond 200 disable text-selection search (Ctrl+F) — documented, accepted for performance.
