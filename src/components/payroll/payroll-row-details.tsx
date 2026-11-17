'use client';

import * as React from 'react';
import { format } from 'date-fns';
import { formatMinor } from '@/lib/money';
import { payrollApi } from '@/services/payroll-api';
import { isPayrollEditable } from '@/lib/payroll-status';
import { ProgressMini, PayrollStatusPill } from '@/components/payroll/payroll-ui';
import { Badge } from '@/components/ui/badge';
import { Loader2, Banknote, Wallet as WalletIcon } from 'lucide-react';
import type { PayrollRecordView } from '@/components/payroll/payroll-page-types';

/**
 * Inline detail shown under an expanded payroll row: the full line breakdown
 * (every field the compact table omits) plus the recorded salary payments.
 * Payments are fetched lazily the first time a row opens. No money math here —
 * every figure is the server's, formatted only.
 */
export function PayrollRowDetails({ record }: { record: PayrollRecordView }) {
  const line = record.lines?.[0];
  const netPayMinor = Math.max(line?.netPayMinor ?? 0, 0);
  const paidMinor = record.totalPaidMinor ?? 0;
  const remainingMinor = Math.max(netPayMinor - paidMinor, 0);

  return (
    <div className="grid gap-5 bg-muted/20 p-4 lg:grid-cols-2">
      {/* Left: full line breakdown */}
      <div className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Line breakdown
        </p>
        {line ? (
          <>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
              <Fig label="Base Salary" value={formatMinor(line.baseSalaryMinor, line.currency)} />
              <Fig
                label="Attendance Days"
                value={`${line.attendanceDays}${record.daysPerMonth ? ` / ${record.daysPerMonth}` : ''}`}
              />
              {line.extraDays > 0 && (
                <Fig
                  label="Extra Days"
                  value={`${line.extraDays % 1 === 0 ? line.extraDays : line.extraDays.toFixed(1)} · ${formatMinor(line.extraDaysPayMinor, line.currency)}`}
                />
              )}
              <Fig
                label="Overtime"
                value={`${line.overtimeHours} hrs · ${formatMinor(line.overtimePayMinor, line.currency)}`}
              />
              <Fig label="Allowances" value={formatMinor(line.allowancesMinor, line.currency)} />
              <Fig label="Bonuses" value={formatMinor(line.bonusesMinor, line.currency)} />
              <Fig label="Deductions" value={formatMinor(line.deductionsMinor, line.currency)} />
              <Fig label="Loan Repayment" value={line.loanDeductionMinor ? formatMinor(line.loanDeductionMinor, line.currency) : '—'} />
              <Fig
                label="Expenses Paid"
                value={`${formatMinor(line.expensesPaidMinor ?? 0, line.currency)}${line.deductExpenses ? '' : ' *'}`}
              />
              <Fig label="Gross Pay" value={formatMinor(line.grossPayMinor, line.currency)} strong />
              <Fig label="Already Received" value={formatMinor(line.amountAlreadyReceivedMinor, line.currency)} />
              <Fig label="Previous Debt" value={line.previousDebtMinor ? formatMinor(line.previousDebtMinor, line.currency) : '—'} />
              <Fig label="Advances Deducted" value={line.advancesDeductedMinor ? formatMinor(line.advancesDeductedMinor, line.currency) : '—'} />
              <Fig label="Net Payable" value={formatMinor(line.netPayableMinor ?? line.netPayMinor, line.currency)} strong />
              <Fig
                label="Remaining Debt"
                value={line.remainingEmployeeDebtMinor ? formatMinor(line.remainingEmployeeDebtMinor, line.currency) : '—'}
              />
            </div>
            {(line.adjustmentsDeductedMinor > 0 || line.adjustmentsEarnedMinor > 0) && (
              <p className="text-xs text-muted-foreground">
                Adjustments inside gross:{' '}
                {line.adjustmentsDeductedMinor > 0 && `−${formatMinor(line.adjustmentsDeductedMinor, line.currency)} `}
                {line.adjustmentsEarnedMinor > 0 && `+${formatMinor(line.adjustmentsEarnedMinor, line.currency)}`}
              </p>
            )}
            {line.expensesPaidMinor ? (
              <p className="text-[11px] text-muted-foreground">
                * Employee-paid expenses are reimbursed separately{line.deductExpenses ? ' and deducted here' : ''}.
              </p>
            ) : null}
            {isPayrollEditable(record.status) && (
              <p className="text-[11px] text-sky-600 dark:text-sky-400">
                Turn on Edit Mode above to adjust overtime, allowances, bonuses, deductions and net payable inline.
              </p>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No line items on this payroll.</p>
        )}
      </div>

      {/* Right: payment settlement + history */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Payments</p>
          <PayrollStatusPill status={record.status} size="sm" />
        </div>

        <div className="rounded-lg border bg-card p-3">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <Banknote className="h-3.5 w-3.5" />
              Settled
            </span>
            <span className="font-mono tabular-nums">
              {formatMinor(paidMinor)} <span className="text-muted-foreground">/ {formatMinor(netPayMinor)}</span>
            </span>
          </div>
          <ProgressMini paidMinor={paidMinor} netMinor={netPayMinor} />
          <p className="mt-2 text-xs text-muted-foreground">
            {remainingMinor > 0 ? `${formatMinor(remainingMinor)} still to pay` : 'Fully settled'}
          </p>
        </div>

        <LazyPayments payrollId={record.id} />
      </div>
    </div>
  );
}

function Fig({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-[11px] text-muted-foreground">{label}</p>
      <p className={`truncate font-mono tabular-nums ${strong ? 'text-sm font-semibold' : 'text-sm'}`}>{value}</p>
    </div>
  );
}

interface PaymentRow {
  id: string;
  amountMinor: number;
  currency: string;
  paymentMethod: string;
  paidAt: string;
  note?: string | null;
  reference?: string | null;
  wallet?: { name: string } | null;
  createdBy?: { name: string } | null;
}

function LazyPayments({ payrollId }: { payrollId: string }) {
  const [payments, setPayments] = React.useState<PaymentRow[] | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    payrollApi
      .payments(payrollId)
      .then((res) => {
        if (cancelled) return;
        if (res.success) setPayments(res.data?.payments ?? []);
        else setError(res.error ?? 'Failed to load payments');
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message ?? 'Failed to load payments');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [payrollId]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading payments…
      </div>
    );
  }
  if (error) return <p className="py-2 text-xs text-destructive">{error}</p>;
  if (!payments || payments.length === 0) {
    return <p className="py-2 text-xs text-muted-foreground">No payments recorded yet.</p>;
  }

  return (
    <ul className="divide-y divide-border/60 overflow-hidden rounded-lg border bg-card">
      {payments.map((p) => (
        <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 font-medium">
              {formatMinor(p.amountMinor, p.currency)}
              <Badge variant="outline" className="border-0 bg-muted/60 px-1.5 py-0 text-[10px] font-normal">
                {p.paymentMethod.replace(/_/g, ' ')}
              </Badge>
            </p>
            <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
              {format(new Date(p.paidAt), 'MMM dd, yyyy')}
              {p.wallet && (
                <span className="inline-flex items-center gap-0.5">
                  · <WalletIcon className="h-3 w-3" /> {p.wallet.name}
                </span>
              )}
              {p.createdBy?.name && <span>· {p.createdBy.name}</span>}
            </p>
          </div>
          {p.reference && <span className="shrink-0 font-mono text-xs text-muted-foreground">{p.reference}</span>}
        </li>
      ))}
    </ul>
  );
}
