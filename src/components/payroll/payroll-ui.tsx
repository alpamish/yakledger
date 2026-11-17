'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { formatMinor } from '@/lib/money';
import { PAYROLL_STATUS_LABELS } from '@/lib/payroll-status';
import type { PayrollStatus } from '@/lib/payroll-status';

/**
 * Shared payroll display primitives. Status colours live here (not in the
 * table) so the list, expanded rows and bulk bar agree on one vocabulary.
 */

export const PAYROLL_ACCENT = '#059669';

// Tinted status vocabulary: draft is neutral, approved is informational,
// partial is a warning, paid is success, cancelled/rejected is destructive.
const STATUS_COLORS: Record<string, string> = {
  DRAFT: '#78716c',
  APPROVED: '#0284c7',
  PARTIALLY_PAID: '#d97706',
  PAID: '#059669',
  CANCELLED: '#e11d48',
  REJECTED: '#e11d48',
};

const PILL_SIZES = {
  sm: 'px-1.5 py-0 text-[10px]',
  md: 'px-2 py-0.5 text-[11px]',
} as const;

export type PayrollPillSize = keyof typeof PILL_SIZES;

function TintedPill({
  label,
  color,
  dot,
  size = 'md',
  className,
}: {
  label: string;
  color: string;
  dot?: boolean;
  size?: PayrollPillSize;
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

/** Workflow status pill (DRAFT / APPROVED / …). */
export function PayrollStatusPill({
  status,
  size,
}: {
  status?: string | null;
  size?: PayrollPillSize;
}) {
  if (!status) return <span className="text-xs text-muted-foreground">—</span>;
  const color = STATUS_COLORS[status] ?? '#78716c';
  const label = PAYROLL_STATUS_LABELS[status as PayrollStatus] ?? status.replace(/_/g, ' ');
  return <TintedPill size={size} dot label={label} color={color} />;
}

/**
 * Payment-state pill derived from recorded payments (authoritative), not the
 * line marker. `paidMinor >= netPayMinor` → Paid; any positive paid → Partially
 * paid; otherwise falls back to the workflow status label.
 */
export function PaymentStateBadge({
  status,
  netPayMinor,
  paidMinor,
  paymentMethod,
  size,
}: {
  status: string;
  netPayMinor: number;
  paidMinor: number;
  paymentMethod?: string | null;
  size?: PayrollPillSize;
}) {
  const fullyPaid = status === 'PAID' || (netPayMinor > 0 && paidMinor >= netPayMinor);
  const partiallyPaid = !fullyPaid && paidMinor > 0;

  if (fullyPaid) {
    return (
      <TintedPill
        size={size}
        dot
        color={STATUS_COLORS.PAID}
        label={`Paid${paymentMethod ? ` · ${paymentMethod}` : ''}`}
      />
    );
  }
  if (partiallyPaid) {
    return (
      <TintedPill
        size={size}
        dot
        color={STATUS_COLORS.PARTIALLY_PAID}
        label={`Partially paid · ${formatMinor(paidMinor)}`}
      />
    );
  }
  // Nothing paid yet — show the workflow status (Approved awaiting payment,
  // Draft, etc.).
  return <PayrollStatusPill status={status} size={size} />;
}

/** Thin paid/remaining progress bar for money already settled against a net. */
export function ProgressMini({
  paidMinor,
  netMinor,
  className,
}: {
  paidMinor: number;
  netMinor: number;
  className?: string;
}) {
  const pct = netMinor > 0 ? Math.max(0, Math.min(1, paidMinor / netMinor)) * 100 : 0;
  const tone = pct >= 100 ? 'bg-emerald-500' : pct > 0 ? 'bg-amber-500' : 'bg-slate-300 dark:bg-slate-600';
  return (
    <div
      className={cn('h-1.5 w-full overflow-hidden rounded-full bg-muted', className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
    >
      <div className={cn('h-full rounded-full transition-all', tone)} style={{ width: `${pct}%` }} />
    </div>
  );
}

/* ─── Column presets ─────────────────────────────────────────────── */

export interface ColumnOption {
  id: string;
  label: string;
  /** Group used by the "All columns" menu. */
  group: 'core' | 'money' | 'admin';
}

// Every toggleable column with its grouping. Actions/period/employee stay
// pinned in the table and are omitted here.
export const PAYROLL_COLUMN_OPTIONS: ColumnOption[] = [
  { id: 'overtime', label: 'OT Hours', group: 'money' },
  { id: 'gross', label: 'Gross', group: 'money' },
  { id: 'expenses', label: 'Expenses', group: 'money' },
  { id: 'allowances', label: 'Allowances', group: 'money' },
  { id: 'bonuses', label: 'Bonuses', group: 'money' },
  { id: 'extraDaysPay', label: 'Extra Day Pay', group: 'money' },
  { id: 'deductions', label: 'Deductions', group: 'money' },
  { id: 'received', label: 'Already Received', group: 'money' },
  { id: 'prevDebt', label: 'Prev Debt', group: 'money' },
  { id: 'loanDeduction', label: 'Loan Repayment', group: 'money' },
  { id: 'netPayable', label: 'Net Payable', group: 'core' },
  { id: 'remainingDebt', label: 'Remaining Debt', group: 'money' },
  { id: 'payment', label: 'Payment', group: 'core' },
  { id: 'wallet', label: 'Wallet', group: 'admin' },
  { id: 'approvedBy', label: 'By', group: 'admin' },
];

/** Visibility maps for the quick preset buttons. Hidden ids map to false. */
export const COLUMN_PRESETS: { key: string; label: string; hidden: string[] }[] = [
  {
    key: 'essential',
    label: 'Essential',
    // Show only net payable + payment; hide every other optional column.
    hidden: PAYROLL_COLUMN_OPTIONS.filter((c) => c.id !== 'netPayable' && c.id !== 'payment').map(
      (c) => c.id
    ),
  },
  {
    key: 'standard',
    label: 'Standard',
    // Add gross + wallet/by; keep the deep money detail columns hidden.
    hidden: ['overtime', 'expenses', 'allowances', 'bonuses', 'extraDaysPay', 'received', 'prevDebt', 'loanDeduction', 'remainingDebt'],
  },
  {
    key: 'all',
    label: 'All',
    hidden: [],
  },
];

/** Which preset (if any) the current visibility map matches. */
export function matchPreset(columnVisibility: Record<string, boolean>): string | null {
  const isHidden = (id: string) => columnVisibility[id] === false;
  for (const preset of COLUMN_PRESETS) {
    const hiddenSet = new Set(preset.hidden);
    const allOptional = PAYROLL_COLUMN_OPTIONS.map((c) => c.id);
    const matches = allOptional.every((id) => (hiddenSet.has(id) ? isHidden(id) : !isHidden(id)));
    if (matches) return preset.key;
  }
  return null;
}
