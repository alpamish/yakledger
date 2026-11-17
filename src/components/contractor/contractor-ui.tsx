'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import {
  CONTRACTOR_STATUS_COLORS,
  CONTRACTOR_STATUS_LABELS,
  CONTRACTOR_TYPE_COLORS,
  CONTRACTOR_TYPE_LABELS,
} from '@/types/contractor';
import type { ContractorStatus, ContractorType } from '@/types/contractor';

export const CONTRACTOR_ACCENT = '#059669';

/** "Ahmad Yakhshi Construction" -> "AY". */
export function contractorInitials(name: string): string {
  return (
    name
      .split(' ')
      .map((n) => n[0])
      .filter(Boolean)
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?'
  );
}

const PILL_SIZES = {
  sm: 'px-1.5 py-0 text-[10px]',
  md: 'px-2 py-0.5 text-[11px]',
} as const;

export type ContractorPillSize = keyof typeof PILL_SIZES;

const AVATAR_SIZES = {
  sm: 'h-8 w-8 text-[11px]',
  md: 'h-10 w-10 text-xs',
  lg: 'h-14 w-14 text-base',
  xl: 'h-20 w-20 text-xl',
} as const;

export function ContractorAvatar({
  name,
  photo,
  contractorType,
  size = 'md',
  className,
}: {
  name: string;
  photo?: string | null;
  contractorType?: string;
  size?: keyof typeof AVATAR_SIZES;
  className?: string;
}) {
  const accent = CONTRACTOR_TYPE_COLORS[contractorType as ContractorType] ?? CONTRACTOR_ACCENT;
  return (
    <span
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold ring-1 ring-inset ring-black/5',
        AVATAR_SIZES[size],
        className
      )}
      style={{ backgroundColor: `${accent}1f`, color: accent }}
      aria-hidden="true"
    >
      {photo ? (
        <img src={photo} alt="" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        contractorInitials(name)
      )}
    </span>
  );
}

/** Tinted pill driven by the module's own colour maps. */
export function TintedPill({
  label,
  color,
  dot,
  size = 'md',
  className,
}: {
  label: string;
  color: string;
  dot?: boolean;
  size?: ContractorPillSize;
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
      {dot && (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
      )}
      {label}
    </span>
  );
}

export function ContractorStatusPill({
  status,
  size,
}: {
  status?: string | null;
  size?: ContractorPillSize;
}) {
  if (!status) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <TintedPill
      size={size}
      dot
      label={CONTRACTOR_STATUS_LABELS[status as ContractorStatus] ?? status}
      color={CONTRACTOR_STATUS_COLORS[status as ContractorStatus] ?? '#78716c'}
    />
  );
}

export function ContractorTypePill({
  type,
  size,
}: {
  type?: string | null;
  size?: ContractorPillSize;
}) {
  if (!type) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <TintedPill
      size={size}
      label={CONTRACTOR_TYPE_LABELS[type as ContractorType] ?? type}
      color={CONTRACTOR_TYPE_COLORS[type as ContractorType] ?? '#78716c'}
    />
  );
}

/** Label/value row used across profile sections. */
export function DetailRow({
  icon: Icon,
  label,
  value,
  mono,
  href,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  label: string;
  value?: React.ReactNode;
  mono?: boolean;
  href?: string;
}) {
  const isEmpty = value === null || value === undefined || value === '';
  return (
    <div className="flex items-start gap-3 py-1.5">
      {Icon && <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground/70" />}
      <div className="min-w-0 flex-1">
        <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
        {isEmpty ? (
          <p className="text-sm text-muted-foreground/60">—</p>
        ) : href ? (
          <a
            href={href}
            className={cn(
              'block truncate text-sm font-medium text-primary hover:underline',
              mono && 'font-mono tabular-nums'
            )}
          >
            {value}
          </a>
        ) : (
          <p
            className={cn(
              'truncate text-sm font-medium text-foreground',
              mono && 'font-mono tabular-nums'
            )}
          >
            {value}
          </p>
        )}
      </div>
    </div>
  );
}

/** Bordered group with an icon-titled header. */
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
  icon?: React.ComponentType<{ className?: string }>;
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
            {Icon && <Icon className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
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

const TONES = {
  emerald: { fg: '#059669', bar: 'bg-emerald-500' },
  sky: { fg: '#0284c7', bar: 'bg-sky-500' },
  violet: { fg: '#7c3aed', bar: 'bg-violet-500' },
  amber: { fg: '#d97706', bar: 'bg-amber-500' },
  rose: { fg: '#e11d48', bar: 'bg-rose-500' },
  slate: { fg: '#475569', bar: 'bg-slate-400' },
} as const;

export type StatTone = keyof typeof TONES;

/** Compact metric tile: label, value, optional share bar and footnote. */
export function StatTile({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'emerald',
  progress,
  loading,
  className,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  tone?: StatTone;
  /** 0..1 — renders a share bar under the value. */
  progress?: number;
  loading?: boolean;
  className?: string;
}) {
  const t = TONES[tone];
  const pct = typeof progress === 'number' ? Math.max(0, Math.min(1, progress)) * 100 : null;
  return (
    <div
      className={cn(
        'rounded-xl border bg-card p-4 shadow-sm transition-shadow hover:shadow-md',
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

export function SectionEmpty({
  icon: Icon,
  title,
  description,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed py-8 text-center">
      <Icon className="h-6 w-6 text-muted-foreground/60" />
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="max-w-xs text-xs text-muted-foreground">{description}</p>
    </div>
  );
}
