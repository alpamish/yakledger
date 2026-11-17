'use client';

import * as React from 'react';
import { format } from 'date-fns';
import { afn } from '@/lib/money';
import { useContractorStore } from '@/hooks/use-contractor-store';
import { useDebounce } from '@/hooks/use-debounce';
import { usePermissions } from '@/hooks/use-permissions';
import { SimpleDataTable } from '@/components/common/simple-data-table';
import { MachineryDetailModal } from '@/components/machinery/machinery-detail-modal';
import { StatTile, Panel, SectionEmpty } from '@/components/contractor/contractor-ui';
import {
  FUEL_TYPE_LABELS,
  FUEL_TYPE_COLORS,
  MACHINERY_STATUS_LABELS,
  MACHINERY_STATUS_COLORS,
} from '@/types/contractor';
import type { Contractor, FuelType, MachineryStatus } from '@/types/contractor';
import { CATEGORY_LABELS as EXP_CATEGORY_LABELS, CATEGORY_COLORS as EXP_CATEGORY_COLORS } from '@/types/expense';
import type { Category } from '@/types/expense';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  DollarSign,
  Eye,
  Fuel,
  Gauge,
  Receipt,
  Search,
  Timer,
  Truck,
} from 'lucide-react';

/* ─── Shared search box ──────────────────────────────────────────── */

function SearchBox({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <div className="relative">
      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} className="pl-9" />
    </div>
  );
}

/* ─── Expenses ───────────────────────────────────────────────────── */

const EXPENSE_PAGE_SIZE = 20;

export function ContractorExpensesTab({ contractor }: { contractor: Contractor }) {
  const [searchRaw, setSearch] = React.useState('');
  const search = useDebounce(searchRaw, 200);
  const [page, setPage] = React.useState(1);

  const expenses = contractor.expensesPaidTo ?? [];
  const filtered = expenses.filter((exp) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      exp.title.toLowerCase().includes(q) ||
      (EXP_CATEGORY_LABELS[exp.category as Category] ?? exp.category).toLowerCase().includes(q)
    );
  });
  const totalPages = Math.max(1, Math.ceil(filtered.length / EXPENSE_PAGE_SIZE));
  const rows = filtered.slice((page - 1) * EXPENSE_PAGE_SIZE, page * EXPENSE_PAGE_SIZE);

  const monthly = contractor.monthlyExpenses ?? [];
  const monthlyAvg =
    monthly.length > 0 ? monthly.reduce((s, m) => s + m.amount, 0) / monthly.length : 0;

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile
          label="Total Expenses Paid"
          value={afn(contractor.totalExpensesPaid ?? 0, { decimals: 2 })}
          icon={DollarSign}
          hint={`${expenses.length} expense record${expenses.length === 1 ? '' : 's'}`}
        />
        <StatTile label="Average per Month" value={afn(monthlyAvg, { decimals: 2 })} icon={Calendar} tone="sky" hint="Across months with activity" />
        <StatTile
          label="Highest Month"
          value={afn(monthly.reduce((m, x) => (x.amount > m.amount ? x : m), monthly[0] ?? { month: '', amount: 0 }).amount ?? 0, {
            decimals: 2,
          })}
          icon={Receipt}
          tone="violet"
          hint={monthly.length > 0 ? `${monthly.reduce((m, x) => (x.amount > m.amount ? x : m), monthly[0]).month}` : 'No data'}
        />
      </div>

      {monthly.length > 0 && (
        <Panel title="Monthly Breakdown" icon={Calendar} description="Expenses paid to this contractor per month">
          <div className="flex flex-wrap gap-3">
            {monthly.map((m) => (
              <div key={m.month} className="rounded-lg border px-3 py-2 text-center">
                <p className="text-xs text-muted-foreground">{m.month}</p>
                <p className="text-sm font-semibold tabular-nums">{afn(m.amount, { decimals: 2 })}</p>
              </div>
            ))}
          </div>
        </Panel>
      )}

      <SearchBox
        value={searchRaw}
        onChange={(v) => {
          setSearch(v);
          setPage(1);
        }}
        placeholder="Search expenses..."
      />

      <Panel title="Expense Records" icon={Receipt} bodyClassName="p-0" action={<Badge variant="outline">{filtered.length}</Badge>}>
        <SimpleDataTable
          columns={[
            {
              key: 'title',
              header: 'Title',
              className: 'font-medium max-w-[200px] truncate',
              render: (exp: any) => exp.title,
            },
            {
              key: 'category',
              header: 'Category',
              render: (exp: any) => {
                const catColor = EXP_CATEGORY_COLORS[exp.category as Category] ?? '#78716c';
                return (
                  <Badge
                    variant="outline"
                    className="border-0 px-1.5 py-0 text-[10px]"
                    style={{ backgroundColor: `${catColor}18`, color: catColor }}
                  >
                    {EXP_CATEGORY_LABELS[exp.category as Category] ?? exp.category}
                  </Badge>
                );
              },
            },
            {
              key: 'amount',
              header: 'Amount',
              className: 'text-right font-mono tabular-nums',
              render: (exp: any) => afn(exp.amount, { decimals: 2 }),
            },
            {
              key: 'date',
              header: 'Date',
              className: 'text-muted-foreground',
              render: (exp: any) => format(new Date(exp.expenseDate), 'MMM dd, yyyy'),
            },
            {
              key: 'method',
              header: 'Payment Method',
              className: 'text-muted-foreground',
              render: (exp: any) => exp.paymentMethod ?? '—',
            },
          ]}
          rows={rows}
          rowKey={(exp: any) => exp.id}
          emptyTitle={search ? 'No expenses match your search' : 'No expenses recorded for this contractor'}
          emptyIcon={Receipt}
        />
      </Panel>

      {filtered.length > EXPENSE_PAGE_SIZE && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            Showing {(page - 1) * EXPENSE_PAGE_SIZE + 1}–{Math.min(page * EXPENSE_PAGE_SIZE, filtered.length)} of{' '}
            {filtered.length}
          </p>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => setPage((p) => p - 1)} disabled={page <= 1}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8"
              onClick={() => setPage((p) => p + 1)}
              disabled={page >= totalPages}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Timesheets ─────────────────────────────────────────────────── */

export function ContractorTimesheetsTab({ contractorId }: { contractorId: string }) {
  const timesheets = useContractorStore((s) => s.timesheets);
  const ensureProfileData = useContractorStore((s) => s.ensureProfileData);
  const [searchRaw, setSearch] = React.useState('');
  const search = useDebounce(searchRaw, 200);

  React.useEffect(() => {
    void ensureProfileData(contractorId);
  }, [contractorId, ensureProfileData]);

  const filtered = timesheets.filter((ts) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (ts.operatorName ?? '').toLowerCase().includes(q) || (ts.workSite ?? '').toLowerCase().includes(q);
  });

  const totalHours = timesheets.reduce((sum, ts) => sum + ts.totalHours, 0);
  const totalOt = timesheets.reduce((sum, ts) => sum + ts.overtimeHours, 0);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <StatTile label="Total Hours" value={`${totalHours.toFixed(2)} hrs`} icon={Timer} hint={`${timesheets.length} timesheet record${timesheets.length === 1 ? '' : 's'}`} />
        <StatTile label="Overtime Hours" value={`${totalOt.toFixed(2)} hrs`} icon={Clock} tone="amber" hint="Hours logged beyond the standard day" />
      </div>

      <SearchBox value={searchRaw} onChange={setSearch} placeholder="Search timesheets..." />

      <Panel title="Timesheet Records" icon={Clock} bodyClassName="p-0" action={<Badge variant="outline">{filtered.length}</Badge>}>
        <SimpleDataTable
          columns={[
            {
              key: 'date',
              header: 'Date',
              className: 'text-muted-foreground',
              render: (ts: any) => format(new Date(ts.date), 'MMM dd, yyyy'),
            },
            { key: 'operator', header: 'Operator', className: 'font-medium', render: (ts: any) => ts.operatorName ?? '—' },
            { key: 'workSite', header: 'Work Site', className: 'max-w-[120px] truncate', render: (ts: any) => ts.workSite ?? '—' },
            {
              key: 'morning',
              header: 'Morning',
              className: 'text-muted-foreground',
              render: (ts: any) => (ts.startTime && ts.lunchStart ? `${ts.startTime}–${ts.lunchStart}` : ts.startTime ?? '—'),
            },
            {
              key: 'afternoon',
              header: 'Afternoon',
              className: 'text-muted-foreground',
              render: (ts: any) => (ts.lunchEnd && ts.endTime ? `${ts.lunchEnd}–${ts.endTime}` : ts.lunchEnd ?? ts.endTime ?? '—'),
            },
            { key: 'hours', header: 'Hours', className: 'text-right font-mono tabular-nums', render: (ts: any) => ts.totalHours.toFixed(2) },
            { key: 'ot', header: 'OT', className: 'text-right font-mono tabular-nums', render: (ts: any) => ts.overtimeHours.toFixed(2) },
            {
              key: 'machinery',
              header: 'Machinery',
              className: 'max-w-[150px] truncate',
              render: (ts: any) =>
                ts.machinery ? (
                  <span className="text-sm">
                    {ts.machinery.machineryName}
                    <span className="ml-1 text-xs text-muted-foreground">({ts.machinery.plateNumber ?? '—'})</span>
                  </span>
                ) : (
                  '—'
                ),
            },
          ]}
          rows={filtered}
          rowKey={(ts: any) => ts.id}
          emptyTitle={search ? 'No timesheets match your search' : 'No timesheets recorded for this contractor'}
          emptyIcon={Clock}
        />
      </Panel>
    </div>
  );
}

/* ─── Fuel usage ─────────────────────────────────────────────────── */

export function ContractorFuelTab({ contractorId }: { contractorId: string }) {
  const fuelUsages = useContractorStore((s) => s.fuelUsages);
  const ensureProfileData = useContractorStore((s) => s.ensureProfileData);
  const [searchRaw, setSearch] = React.useState('');
  const search = useDebounce(searchRaw, 200);

  React.useEffect(() => {
    void ensureProfileData(contractorId);
  }, [contractorId, ensureProfileData]);

  const filtered = fuelUsages.filter((fu) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (FUEL_TYPE_LABELS[fu.fuelType as FuelType] ?? fu.fuelType).toLowerCase().includes(q) || (fu.fuelStation ?? '').toLowerCase().includes(q);
  });

  const totalCost = fuelUsages.reduce((sum, fu) => sum + fu.totalCost, 0);
  const totalQty = fuelUsages.reduce((sum, fu) => sum + fu.quantity, 0);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <StatTile label="Total Fuel Cost" value={afn(totalCost, { decimals: 2 })} icon={DollarSign} hint={`${fuelUsages.length} fuel record${fuelUsages.length === 1 ? '' : 's'}`} />
        <StatTile label="Total Quantity" value={`${totalQty.toFixed(2)} L`} icon={Fuel} tone="amber" hint="Across all machinery" />
      </div>

      <SearchBox value={searchRaw} onChange={setSearch} placeholder="Search fuel usages..." />

      <Panel title="Fuel Records" icon={Fuel} bodyClassName="p-0" action={<Badge variant="outline">{filtered.length}</Badge>}>
        <SimpleDataTable
          columns={[
            {
              key: 'date',
              header: 'Date',
              className: 'text-muted-foreground',
              render: (fu: any) => format(new Date(fu.date), 'MMM dd, yyyy'),
            },
            {
              key: 'fuelType',
              header: 'Fuel Type',
              render: (fu: any) => {
                const fColor = FUEL_TYPE_COLORS[fu.fuelType as FuelType] ?? '#78716c';
                return (
                  <>
                    <Badge variant="outline" className="border-0 px-1.5 py-0 text-[10px]" style={{ backgroundColor: `${fColor}18`, color: fColor }}>
                      {FUEL_TYPE_LABELS[fu.fuelType as FuelType] ?? fu.fuelType}
                    </Badge>
                    {fu.billable && (
                      <Badge variant="outline" className="ml-1 border-0 bg-amber-100 px-1.5 py-0 text-[10px] text-amber-700 dark:bg-amber-500/20 dark:text-amber-400">
                        Billable
                      </Badge>
                    )}
                  </>
                );
              },
            },
            { key: 'quantity', header: 'Quantity', className: 'text-right font-mono tabular-nums', render: (fu: any) => fu.quantity.toFixed(2) },
            { key: 'unitPrice', header: 'Unit Price', className: 'text-right font-mono tabular-nums', render: (fu: any) => afn(fu.unitPrice, { decimals: 2 }) },
            {
              key: 'totalCost',
              header: 'Total Cost',
              className: 'text-right font-mono font-medium tabular-nums',
              render: (fu: any) => afn(fu.totalCost, { decimals: 2 }),
            },
            { key: 'fuelStation', header: 'Fuel Station', className: 'max-w-[120px] truncate', render: (fu: any) => fu.fuelStation ?? '—' },
            {
              key: 'machinery',
              header: 'Machinery',
              className: 'max-w-[150px] truncate',
              render: (fu: any) =>
                fu.machinery ? (
                  <span className="text-sm">
                    {fu.machinery.machineryName}
                    <span className="ml-1 text-xs text-muted-foreground">({fu.machinery.plateNumber ?? '—'})</span>
                  </span>
                ) : (
                  '—'
                ),
            },
          ]}
          rows={filtered}
          rowKey={(fu: any) => fu.id}
          emptyTitle={search ? 'No fuel records match your search' : 'No fuel usage records for this contractor'}
          emptyIcon={Fuel}
        />
      </Panel>
    </div>
  );
}

/* ─── Machinery ──────────────────────────────────────────────────── */

export function ContractorMachineryTab({ contractor }: { contractor: Contractor }) {
  const { canView } = usePermissions();
  const [detail, setDetail] = React.useState<any>(null);
  const machinery = contractor.machinery ?? [];

  if (machinery.length === 0) {
    return (
      <Panel title="Assigned Machinery" icon={Truck}>
        <SectionEmpty icon={Truck} title="No machinery assigned" description="Machinery assigned to this contractor will appear here." />
      </Panel>
    );
  }

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {machinery.map((m: any) => {
          const mStatusColor = MACHINERY_STATUS_COLORS[m.status as MachineryStatus] ?? '#78716c';
          const fColor = FUEL_TYPE_COLORS[m.fuelType as FuelType] ?? '#78716c';
          return (
            <section key={m.id} className="rounded-xl border bg-card shadow-sm">
              <header className="flex items-start justify-between border-b px-4 py-3">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold">{m.machineryName}</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">{m.machineryType}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {canView('machinery') && (
                    <Button variant="ghost" size="icon" className="h-7 w-7" title="View details" onClick={() => setDetail(m)}>
                      <Eye className="h-4 w-4" />
                      <span className="sr-only">View details</span>
                    </Button>
                  )}
                  <Badge variant="outline" className="shrink-0 border-0" style={{ backgroundColor: `${mStatusColor}18`, color: mStatusColor }}>
                    {MACHINERY_STATUS_LABELS[m.status as MachineryStatus] ?? m.status}
                  </Badge>
                </div>
              </header>
              <div className="space-y-3 p-4">
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">Plate Number</p>
                    <p className="font-medium">{m.plateNumber ?? '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Model</p>
                    <p className="font-medium">{m.model ?? '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Fuel Type</p>
                    <Badge variant="outline" className="mt-0.5 border-0 px-1.5 py-0 text-[10px]" style={{ backgroundColor: `${fColor}18`, color: fColor }}>
                      {FUEL_TYPE_LABELS[m.fuelType as FuelType] ?? m.fuelType}
                    </Badge>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Consumption Rate</p>
                    <p className="flex items-center gap-1 font-medium">
                      <Gauge className="h-3 w-3 text-muted-foreground" />
                      {m.hourlyConsumptionRate.toFixed(2)} L/hr
                    </p>
                  </div>
                </div>
                <Separator />
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">Hourly Rate</p>
                    <p className="font-medium tabular-nums">{afn(m.hourlyRate, { decimals: 2 })}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Daily Rate</p>
                    <p className="font-medium tabular-nums">{afn(m.dailyRate, { decimals: 2 })}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Monthly Rate</p>
                    <p className="font-medium tabular-nums">{afn(m.monthlyRate, { decimals: 2 })}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Contract Days/Month</p>
                    <p className="font-medium">{m.contractDaysPerMonth} days</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Contract Start</p>
                    <p className="font-medium">{m.contractStartDate ? format(new Date(m.contractStartDate), 'MMM dd, yyyy') : '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Contract End</p>
                    <p className="font-medium">{m.contractEndDate ? format(new Date(m.contractEndDate), 'MMM dd, yyyy') : '—'}</p>
                  </div>
                </div>
                {(m._count?.timesheets ?? 0) > 0 && (
                  <div className="flex items-center gap-3 border-t pt-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Clock className="h-3 w-3" /> {m._count?.timesheets ?? 0} timesheets
                    </span>
                    <span className="flex items-center gap-1">
                      <Fuel className="h-3 w-3" /> {m._count?.fuelUsages ?? 0} fuel records
                    </span>
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <MachineryDetailModal open={!!detail} onOpenChange={(open) => !open && setDetail(null)} machinery={detail} />
    </>
  );
}
