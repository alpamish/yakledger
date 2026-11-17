'use client';

import * as React from 'react';
import { format } from 'date-fns';
import { cashAdvanceApi, attendanceApi, expensesApi } from '@/services/api';
import { employeesApi } from '@/services/employee-api';
import type { Employee, AttendanceSummary } from '@/types/employee';
import {
  CASH_TRANSACTION_TYPE_LABELS,
  CASH_TXN_TYPE_COLORS,
  CATEGORY_COLORS,
  CATEGORY_LABELS,
} from '@/types/expense';
import type { Category, CashTransactionType, LedgerEntry } from '@/types/expense';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Panel,
  StatTile,
  SectionEmpty,
  afn,
} from '@/components/employee/employee-ui';
import { pdf } from '@react-pdf/renderer';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
  Calculator,
  Wallet,
  UserCheck,
  TrendingUp,
  TrendingDown,
  Receipt,
  Clock,
  ChevronLeft,
  ChevronRight,
  Scale,
  Banknote,
  HandCoins,
  ArrowDownLeft,
  ArrowUpRight,
} from 'lucide-react';

type DrilldownKind = null | 'salary' | 'rewards' | 'spent';

/** Server-aggregated figures only — no money math happens in this component. */
export function EmployeeFinancialTab({
  employee,
  canViewSalary,
  onOpenStatement,
}: {
  employee: Employee;
  canViewSalary: boolean;
  onOpenStatement?: () => void;
}) {
  const [summary, setSummary] = React.useState<any | null>(null);
  const [walletBalance, setWalletBalance] = React.useState<number | null>(null);
  const [attendance, setAttendance] = React.useState<AttendanceSummary | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [failed, setFailed] = React.useState<string | null>(null);

  // The ledger is paged and date-filtered separately so it never blocks the KPI row.
  const [ledger, setLedger] = React.useState<LedgerEntry[]>([]);
  const [ledgerTotal, setLedgerTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [pageSize] = React.useState(10);
  const [dateFrom, setDateFrom] = React.useState('');
  const [dateTo, setDateTo] = React.useState('');
  const [ledgerLoading, setLedgerLoading] = React.useState(false);

  const [drilldown, setDrilldown] = React.useState<DrilldownKind>(null);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(null);
    Promise.allSettled([
      canViewSalary ? employeesApi.getFinancialSummary(employee.id) : Promise.resolve(null),
      cashAdvanceApi.getEmployeeWallet(employee.id),
      attendanceApi.getSummary({
        employeeId: employee.id,
        dateFrom: safeFormat(employee.hireDate, 'yyyy-MM-dd'),
        dateTo: format(new Date(), 'yyyy-MM-dd'),
      }),
    ])
      .then(([summaryRes, walletRes, attendanceRes]) => {
        if (cancelled) return;
        setSummary(summaryRes.status === 'fulfilled' ? summaryRes.value?.data ?? null : null);
        setWalletBalance(
          walletRes.status === 'fulfilled'
            ? walletRes.value?.data?.account?.currentBalance ?? 0
            : null
        );
        setAttendance(attendanceRes.status === 'fulfilled' ? attendanceRes.value?.data ?? null : null);
        setLoading(false);
      })
      .catch((err: any) => {
        if (cancelled) return;
        setFailed(err?.message ?? 'Failed to load financial data');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canViewSalary, employee.hireDate, employee.id]);

  React.useEffect(() => {
    let cancelled = false;
    setLedgerLoading(true);
    cashAdvanceApi
      .getEmployeeWallet(employee.id, {
        page,
        pageSize,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      })
      .then((res) => {
        if (cancelled) return;
        setLedger(res.data?.ledger ?? []);
        setLedgerTotal(res.data?.total ?? 0);
      })
      .catch(() => {
        if (!cancelled) setLedger([]);
      })
      .finally(() => {
        if (!cancelled) setLedgerLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [employee.id, page, pageSize, dateFrom, dateTo]);

  const outstanding = summary?.outstanding ?? 0;
  const companyOwes = outstanding >= 0;

  return (
    <div className="space-y-5">
      <Panel
        title="Financial Position"
        icon={Calculator}
        description="Aggregated server-side from approved payroll, attendance and expenses"
        action={
          onOpenStatement && (
            <Button variant="outline" size="sm" onClick={onOpenStatement}>
              <Scale className="mr-2 h-4 w-4" />
              Statement
            </Button>
          )
        }
      >
        {loading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-[104px] rounded-xl" />
            ))}
          </div>
        ) : failed ? (
          <SectionEmpty icon={Calculator} title="Could not load figures" description={failed} />
        ) : !canViewSalary ? (
          <SectionEmpty
            icon={Calculator}
            title="Restricted"
            description="You do not have permission to view this employee's payroll figures."
          />
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatTile
                label="Base Salary"
                value={afn(employee.salary)}
                icon={Wallet}
                tone="emerald"
                hint={`÷ ${summary?.daysPerMonth ?? 30} days / month`}
              />
              <StatTile
                label="Earned to Date"
                value={afn(summary?.earnedSalary)}
                icon={TrendingUp}
                tone="sky"
                hint={`${round1(summary?.daysWorked ?? 0)} effective days`}
              />
              <StatTile
                label="Settled via Payroll"
                value={afn(summary?.payrollPaid)}
                icon={UserCheck}
                tone="violet"
                hint={`Approved earnings ${afn(summary?.payrollEarned)}`}
              />
              <StatTile
                label={companyOwes ? 'Company Owes' : 'Employee Owes'}
                value={afn(Math.abs(outstanding))}
                icon={companyOwes ? HandCoins : TrendingDown}
                tone={companyOwes ? 'amber' : 'rose'}
                hint="Earned + reimbursements − received"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatTile
                label="Advance Balance"
                value={afn(walletBalance, { signed: true })}
                icon={Banknote}
                tone="violet"
                hint={(walletBalance ?? 0) >= 0 ? 'Owing to the company' : 'Overdrawn'}
              />
              <StatTile
                label="Advances Received"
                value={afn(summary?.advancesReceived)}
                icon={ArrowDownLeft}
                tone="slate"
              />
              <StatTile
                label="Loans Outstanding"
                value={afn(summary?.loansOutstanding)}
                icon={ArrowUpRight}
                tone="amber"
                hint={`Issued ${afn(summary?.loansIssued)}`}
              />
              <StatTile
                label="Overtime Pay"
                value={afn(summary?.overtimePay)}
                icon={Clock}
                tone="sky"
                hint={`${(summary?.totalOvertimeHours ?? 0).toFixed(1)} hrs × rate ${employee.overtimeRate ?? 1.25}`}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <StatLink
                label="Salary Payments"
                value={afn(summary?.salaryPaid)}
                icon={UserCheck}
                tone="emerald"
                onClick={() => setDrilldown('salary')}
              />
              <StatLink
                label="Rewards & Paid To"
                value={afn(summary?.expensesPaidTo)}
                icon={TrendingUp}
                tone="sky"
                onClick={() => setDrilldown('rewards')}
              />
              <StatLink
                label="Reimbursements"
                value={afn(summary?.reimbursements)}
                icon={Receipt}
                tone="amber"
                onClick={() => setDrilldown('spent')}
              />
            </div>

            {attendance && attendance.totalDays > 0 && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Attendance basis</span>
                <span>Present {attendance.presentDays}</span>
                <span>Half day {attendance.halfDays}</span>
                <span>Absent {attendance.absentDays}</span>
                <span>Leave {attendance.leaveDays}</span>
                <span>Holiday {attendance.holidayDays}</span>
                <span className="ml-auto font-mono tabular-nums">
                  Effective {round1(attendance.effectiveDays)} / {attendance.totalDays} days
                </span>
              </div>
            )}
          </div>
        )}
      </Panel>

      <Panel
        title="Cash Account Ledger"
        icon={Wallet}
        description="Advances, returns, adjustments, salary payments and transfers"
        bodyClassName="p-0"
        action={
          <div className="flex items-center gap-2">
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="h-8 w-[132px] text-xs"
              aria-label="Ledger from date"
            />
            <span className="text-xs text-muted-foreground">→</span>
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="h-8 w-[132px] text-xs"
              aria-label="Ledger to date"
            />
            {(dateFrom || dateTo) && (
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                  setPage(1);
                }}
              >
                Clear
              </Button>
            )}
          </div>
        }
      >
        {ledgerLoading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : ledger.length === 0 ? (
          <div className="p-4">
            <SectionEmpty
              icon={Wallet}
              title="No ledger entries"
              description={
                dateFrom || dateTo
                  ? 'No transactions match this date range.'
                  : 'No cash activity recorded for this employee.'
              }
            />
          </div>
        ) : (
          <>
            <ul className="divide-y divide-border/60">
              {ledger.map((entry) => {
                const color = CASH_TXN_TYPE_COLORS[entry.type as CashTransactionType] ?? '#78716c';
                return (
                  <li key={entry.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <span className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">
                      {safeFormat(entry.date, 'MMM dd')}
                    </span>
                    <Badge className="shrink-0 border-0" style={{ backgroundColor: `${color}1a`, color }}>
                      {CASH_TRANSACTION_TYPE_LABELS[entry.type as CashTransactionType] ?? entry.type}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{entry.description}</span>
                    <span
                      className={cn(
                        'w-24 shrink-0 text-right font-mono tabular-nums',
                        entry.amount >= 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      )}
                    >
                      {afn(entry.amount, { signed: true })}
                    </span>
                    <span className="hidden w-24 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground sm:block">
                      {afn(entry.runningBalance)}
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className="flex items-center justify-between border-t px-4 py-2.5 text-xs text-muted-foreground">
              <span className="tabular-nums">
                Page {page} of {Math.max(1, Math.ceil(ledgerTotal / pageSize))} · {ledgerTotal} entries
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous ledger page"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7"
                  disabled={page >= Math.ceil(ledgerTotal / pageSize)}
                  onClick={() => setPage((p) => p + 1)}
                  aria-label="Next ledger page"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </>
        )}
      </Panel>

      <ExpenseDrilldownDialog employee={employee} kind={drilldown} onKindChange={setDrilldown} />
    </div>
  );
}

function StatLink({
  label,
  value,
  icon,
  tone,
  onClick,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: 'emerald' | 'sky' | 'amber';
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <StatTile label={label} value={value} icon={icon} tone={tone} hint="View records →" className="transition-shadow hover:shadow-md" />
    </button>
  );
}

/** Lists the expense rows behind one of the KPI tiles. */
function ExpenseDrilldownDialog({
  employee,
  kind,
  onKindChange,
}: {
  employee: Employee;
  kind: DrilldownKind;
  onKindChange: (kind: DrilldownKind) => void;
}) {
  const [rows, setRows] = React.useState<any[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(false);
  const pageSize = 10;

  React.useEffect(() => {
    if (!kind) return;
    let cancelled = false;
    setLoading(true);
    const filters: Record<string, unknown> = { page, pageSize };
    if (kind === 'spent') filters.paidById = employee.id;
    else {
      filters.paidToId = employee.id;
      filters.categories = kind === 'salary' ? ['SALARY'] : ['REWARD', 'BONUS'];
    }
    expensesApi
      .getAll(filters as any)
      .then((res) => {
        if (cancelled) return;
        setRows(res.data?.data ?? []);
        setTotal(res.data?.total ?? 0);
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, page, employee.id]);

  const title =
    kind === 'salary'
      ? 'Salary Payments'
      : kind === 'rewards'
      ? 'Rewards & Bonuses'
      : 'Expenses Paid By Employee';

  return (
    <Dialog
      open={!!kind}
      onOpenChange={(open) => {
        if (!open) {
          onKindChange(null);
          setPage(1);
          setRows([]);
        }
      }}
    >
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {employee.fullName} — {total} record{total === 1 ? '' : 's'}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-1 flex-1 overflow-y-auto px-1">
          {loading ? (
            <div className="space-y-2 py-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <SectionEmpty
              icon={Receipt}
              title="Nothing recorded"
              description="No matching expense rows in this category."
            />
          ) : (
            <ul className="divide-y divide-border/60">
              {rows.map((exp) => {
                const color = CATEGORY_COLORS[exp.category as Category] ?? '#78716c';
                return (
                  <li key={exp.id} className="flex items-center gap-3 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{exp.title}</p>
                      <div className="mt-0.5 flex items-center gap-2">
                        <Badge className="border-0 text-[10px]" style={{ backgroundColor: `${color}1a`, color }}>
                          {CATEGORY_LABELS[exp.category as Category] ?? exp.category}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          {safeFormat(exp.expenseDate, 'MMM dd, yyyy')}
                        </span>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono tabular-nums">{afn(exp.amount)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <DialogFooter className="items-center gap-2 border-t pt-3 sm:justify-between">
          <span className="text-xs tabular-nums text-muted-foreground">
            Page {page} of {Math.max(1, Math.ceil(total / pageSize))}
          </span>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" className="h-7 text-xs" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              disabled={page >= Math.ceil(total / pageSize) || loading}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface EmployeePdfSections {
  personalInfo: boolean;
  jobInfo: boolean;
  salarySummary: boolean;
  expensesPaidTo: boolean;
  expensesPaidBy: boolean;
  ledger: boolean;
}

/**
 * Full employee financial report PDF (the same document the list menu uses).
 * `sections` mirrors the caller's permissions so salary and cash data never end
 * up in a file handed to someone who cannot see them on screen.
 */
export function useEmployeePdfExport(employee: Employee, sections?: Partial<EmployeePdfSections>) {
  const [isGenerating, setIsGenerating] = React.useState(false);

  const download = React.useCallback(
    async (opts?: { dateFrom?: string; dateTo?: string }) => {
      setIsGenerating(true);
      try {
        const wantMoney =
          sections?.salarySummary !== false ||
          sections?.expensesPaidTo !== false ||
          sections?.expensesPaidBy !== false ||
          sections?.ledger !== false;
        const [walletRes, empRes] = await Promise.all([
          wantMoney ? cashAdvanceApi.getEmployeeWallet(employee.id) : Promise.resolve(null),
          employeesApi.getById(employee.id),
        ]);
        const balance = walletRes?.data?.account?.currentBalance ?? 0;
        const full = empRes.data ?? employee;
        let paidBy = (full.expensesPaidBy ?? []).filter(Boolean) as any[];
        let paidTo = (full.expensesPaidTo ?? []).filter(Boolean) as any[];
        if (opts?.dateFrom) {
          paidBy = paidBy.filter((e) => e.expenseDate >= opts.dateFrom!);
          paidTo = paidTo.filter((e) => e.expenseDate >= opts.dateFrom!);
        }
        if (opts?.dateTo) {
          paidBy = paidBy.filter((e) => e.expenseDate <= opts.dateTo!);
          paidTo = paidTo.filter((e) => e.expenseDate <= opts.dateTo!);
        }

        const { default: EmployeePDFDocument } = await import('@/components/pdf/employee-pdf-document');
        const blob = await pdf(
          <EmployeePDFDocument
            employee={full}
            expensesPaidBy={paidBy}
            expensesPaidTo={paidTo}
            walletBalance={balance}
            filters={{ dateFrom: opts?.dateFrom || undefined, dateTo: opts?.dateTo || undefined }}
            showPersonalInfo={sections?.personalInfo ?? true}
            showJobInfo={sections?.jobInfo ?? true}
            showSalarySummary={sections?.salarySummary ?? true}
            showExpensesPaidTo={sections?.expensesPaidTo ?? true}
            showExpensesPaidBy={sections?.expensesPaidBy ?? true}
            showLedger={sections?.ledger ?? true}
          />
        ).toBlob();

        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `employee-${employee.fullName.replace(/\s+/g, '-').toLowerCase()}-${format(new Date(), 'yyyy-MM-dd')}.pdf`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        toast.success('Employee PDF report downloaded');
      } catch (err) {
        console.error('Failed to generate employee PDF:', err);
        toast.error('Failed to generate the employee PDF report');
      } finally {
        setIsGenerating(false);
      }
    },
    [employee, sections]
  );

  return { download, isGenerating };
}

function round1(v: number): string {
  return `${Math.round(v * 10) / 10}`;
}

function safeFormat(value: string | Date | null | undefined, pattern: string): string {
  if (!value) return '—';
  try {
    return format(new Date(value), pattern);
  } catch {
    return String(value);
  }
}
