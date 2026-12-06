'use client';

/**
 * Inventory shared UI primitives (redesign Phase 0).
 *
 * Mirrors the module-scoped pattern of contractor-ui.tsx / employee-ui.tsx:
 * tinted pills driven by fixed hex colour maps, stat tiles, panels. Colour
 * tokens follow DESIGN.md — stock-in/stock-out/alert semantics are reserved
 * and never reused for decoration.
 */
import * as React from 'react';
import { cn } from '@/lib/utils';
import type {
  InventoryNature,
  InventoryUseArea,
  StockTransactionTypeValue,
  WarehouseTypeValue,
} from '@/lib/inventory-constants';

export const INVENTORY_ACCENT = '#059669';

/** Icon components in this module accept className only (lucide-compatible). */
type IconComp = React.ComponentType<{ className?: string }>;

/* ── Colour maps (fixed hex, same shape as CONTRACTOR_TYPE_COLORS) ───────── */

export const NATURE_COLORS: Record<InventoryNature, string> = {
  CONSUMABLE: '#0284c7', // sky-600
  SPARE_PART: '#7c3aed', // violet-600
  REUSABLE_TOOL: '#d97706', // amber-600
  DURABLE_ASSET: '#475569', // slate-600
  ISSUED_ITEM: '#059669', // emerald-600
};

export const USE_AREA_COLORS: Record<InventoryUseArea, string> = {
  MACHINERY: '#0d9488',
  KITCHEN: '#db2777',
  CONSTRUCTION: '#ea580c',
  OFFICE: '#2563eb',
  SAFETY: '#ca8a04',
  FUEL: '#dc2626',
  GENERAL: '#64748b',
};

export const WAREHOUSE_TYPE_COLORS: Record<WarehouseTypeValue, string> = {
  MAIN: '#059669',
  SITE: '#0284c7',
  KITCHEN: '#db2777',
  ACCOMMODATION: '#7c3aed',
  FUEL: '#dc2626',
};

/** Movement direction semantics: inbound emerald, outbound rose, neutral slate. */
export const TXN_TYPE_COLORS: Record<StockTransactionTypeValue, string> = {
  RECEIPT: '#059669',
  TRANSFER_IN: '#059669',
  RETURN: '#0d9488',
  ISSUE: '#e11d48',
  CONSUMPTION: '#e11d48',
  TRANSFER_OUT: '#e11d48',
  ADJUSTMENT: '#d97706',
  REVERSAL: '#64748b',
};

export const STOCK_ALERT_LOW = '#d97706'; // amber-600 — below reorder level
export const STOCK_ALERT_OUT = '#e11d48'; // rose-600 — zero on hand

/* ── Pills ─────────────────────────────────────────────────────────────────── */

const PILL_SIZES = {
  sm: 'px-1.5 py-0 text-[10px]',
  md: 'px-2 py-0.5 text-[11px]',
} as const;

export type PillSize = keyof typeof PILL_SIZES;

export function TintedPill({
  label,
  color,
  dot,
  size = 'md',
  className,
}: {
  label: React.ReactNode;
  color: string;
  dot?: boolean;
  size?: PillSize;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex w-fit shrink-0 items-center gap-1 rounded-full font-medium whitespace-nowrap',
        PILL_SIZES[size],
        className
      )}
      style={{ backgroundColor: `${color}1a`, color }}
    >
      {dot && <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />}
      {label}
    </span>
  );
}

export function NaturePill({ nature, size }: { nature?: string | null; size?: PillSize }) {
  if (!nature) return <Dash />;
  const color = NATURE_COLORS[nature as InventoryNature] ?? '#64748b';
  return <TintedPill size={size} label={NATURE_SHORT[nature as InventoryNature] ?? nature} color={color} />;
}

const NATURE_SHORT: Record<InventoryNature, string> = {
  CONSUMABLE: 'Consumable',
  SPARE_PART: 'Spare part',
  REUSABLE_TOOL: 'Reusable tool',
  DURABLE_ASSET: 'Durable asset',
  ISSUED_ITEM: 'Issued item',
};

export function UseAreaPill({ area, size }: { area?: string | null; size?: PillSize }) {
  if (!area) return <Dash />;
  return (
    <TintedPill
      size={size}
      label={USE_AREA_TITLE[area as InventoryUseArea] ?? area}
      color={USE_AREA_COLORS[area as InventoryUseArea] ?? '#64748b'}
    />
  );
}

const USE_AREA_TITLE: Record<InventoryUseArea, string> = {
  MACHINERY: 'Machinery',
  KITCHEN: 'Kitchen',
  CONSTRUCTION: 'Construction',
  OFFICE: 'Office',
  SAFETY: 'Safety',
  FUEL: 'Fuel',
  GENERAL: 'General',
};

export function WarehouseTypePill({ type, size }: { type?: string | null; size?: PillSize }) {
  if (!type) return <Dash />;
  return (
    <TintedPill
      size={size}
      dot
      label={WAREHOUSE_TYPE_TITLE[type as WarehouseTypeValue] ?? type}
      color={WAREHOUSE_TYPE_COLORS[type as WarehouseTypeValue] ?? '#64748b'}
    />
  );
}

const WAREHOUSE_TYPE_TITLE: Record<WarehouseTypeValue, string> = {
  MAIN: 'Main store',
  SITE: 'Site store',
  KITCHEN: 'Kitchen',
  ACCOMMODATION: 'Accommodation',
  FUEL: 'Fuel store',
};

export function TxnTypePill({ type, size }: { type?: string | null; size?: PillSize }) {
  if (!type) return <Dash />;
  return (
    <TintedPill
      size={size}
      label={TXN_TYPE_TITLE[type as StockTransactionTypeValue] ?? type}
      color={TXN_TYPE_COLORS[type as StockTransactionTypeValue] ?? '#64748b'}
    />
  );
}

const TXN_TYPE_TITLE: Record<StockTransactionTypeValue, string> = {
  RECEIPT: 'Receipt',
  ISSUE: 'Issue',
  TRANSFER_OUT: 'Transfer out',
  TRANSFER_IN: 'Transfer in',
  RETURN: 'Return',
  ADJUSTMENT: 'Adjustment',
  CONSUMPTION: 'Consumption',
  REVERSAL: 'Reversal',
};

export function Dash() {
  return <span className="text-xs text-muted-foreground/60">—</span>;
}

/* ── Signed quantity cell (the signature element) ─────────────────────────── */

export function SignedQty({
  quantity,
  direction,
  uom,
  className,
}: {
  quantity: number;
  direction: 1 | -1;
  uom?: string | null;
  className?: string;
}) {
  return (
    <span
      className={cn('font-medium tabular-nums whitespace-nowrap', className)}
      style={{ color: direction === 1 ? '#059669' : '#e11d48' }}
    >
      {direction === 1 ? '+' : '−'}
      {formatQty(quantity)}
      {uom ? <span className="ml-1 text-[10px] font-normal opacity-70">{uom}</span> : null}
    </span>
  );
}

/* ── Numeric formatting (DESIGN.md: data-mono, tabular, pinned precision) ── */

/** Quantity with up to 3 decimals, trailing zeros trimmed (matches UoM precision ≤3). */
export function formatQty(n: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(n);
}

/** Money from integer minor units → grouped major with 2dp. AFN is stated once per column group. */
export function formatMinor(minor: number | null | undefined): string {
  if (minor == null) return '—';
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
}

/** Short relative time ("2h ago", "3d ago") falling back to a date. */
export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const diff = Date.now() - then;
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/* ── Stat tile ─────────────────────────────────────────────────────────────── */

const TONES = {
  emerald: { fg: '#059669', bar: 'bg-emerald-500' },
  sky: { fg: '#0284c7', bar: 'bg-sky-500' },
  violet: { fg: '#7c3aed', bar: 'bg-violet-500' },
  amber: { fg: '#d97706', bar: 'bg-amber-500' },
  rose: { fg: '#e11d48', bar: 'bg-rose-500' },
  slate: { fg: '#475569', bar: 'bg-slate-400' },
} as const;

export type StatTone = keyof typeof TONES;

export function StatTile({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'emerald',
  progress,
  loading,
  onClick,
  className,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: IconComp;
  tone?: StatTone;
  /** 0..1 share bar under the value. */
  progress?: number;
  loading?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const t = TONES[tone];
  const pct = typeof progress === 'number' ? Math.max(0, Math.min(1, progress)) * 100 : null;
  const interactive = !!onClick;
  return (
    <div
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={onClick}
      onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined}
      className={cn(
        'rounded-xl border bg-card p-4 shadow-sm transition-shadow',
        interactive && 'cursor-pointer hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        className
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        {Icon && (
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: `${t.fg}1a`, color: t.fg }}
          >
            <Icon className="h-3.5 w-3.5" />
          </span>
        )}
      </div>
      <p className="mt-2 text-xl font-semibold tracking-tight tabular-nums" style={{ color: t.fg }}>
        {loading ? <span className="inline-block h-5 w-16 animate-pulse rounded bg-muted" /> : value}
      </p>
      {pct !== null && (
        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-muted">
          <div className={cn('h-full rounded-full', t.bar)} style={{ width: `${pct}%` }} />
        </div>
      )}
      {hint && <p className="mt-1.5 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

/* ── Panel ─────────────────────────────────────────────────────────────────── */

export function Panel({
  title,
  icon: Icon,
  description,
  action,
  children,
  className,
  bodyClassName,
}: {
  title: React.ReactNode;
  icon?: IconComp;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn('rounded-xl border bg-card shadow-sm', className)}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            {Icon && <Icon className="h-4 w-4" />}
            {title}
          </h3>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {action}
      </header>
      <div className={cn('p-4 sm:p-5', bodyClassName)}>{children}</div>
    </section>
  );
}

/* ── Empty state ───────────────────────────────────────────────────────────── */

export function SectionEmpty({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: IconComp;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-10 text-center">
      <Icon className="h-6 w-6 text-muted-foreground/60" />
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="max-w-xs text-xs text-muted-foreground">{description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/* ── Detail row (profile meta) ─────────────────────────────────────────────── */

export function DetailRow({
  icon: Icon,
  label,
  value,
  mono,
}: {
  icon?: IconComp;
  label: string;
  value?: React.ReactNode;
  mono?: boolean;
}) {
  const isEmpty = value === null || value === undefined || value === '';
  return (
    <div className="flex items-start gap-3 py-1.5">
      {Icon && <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground/70" />}
      <div className="min-w-0 flex-1">
        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
        {isEmpty ? (
          <p className="text-sm text-muted-foreground/60">—</p>
        ) : (
          <p className={cn('truncate text-sm font-medium text-foreground', mono && 'font-mono tabular-nums')}>
            {value}
          </p>
        )}
      </div>
    </div>
  );
}
