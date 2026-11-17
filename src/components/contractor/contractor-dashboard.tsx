'use client';

import * as React from 'react';
import { useContractorStore } from '@/hooks/use-contractor-store';
import { Skeleton } from '@/components/ui/skeleton';
import { Panel, StatTile, ContractorAvatar, ContractorStatusPill, contractorInitials } from '@/components/contractor/contractor-ui';
import { CONTRACTOR_TYPE_LABELS, CONTRACTOR_TYPE_COLORS } from '@/types/contractor';
import type { Contractor, ContractorType } from '@/types/contractor';
import { afn } from '@/lib/money';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Clock,
  DollarSign,
  Fuel,
  HardHat,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

/**
 * Contractors overview: headline KPIs, type mix, 6-month payment trend, and
 * click-through rankings. All figures are the dashboard endpoint's
 * server-side aggregates — no money math happens here.
 */
export function ContractorDashboard({
  onViewProfile,
}: {
  onViewProfile?: (contractor: Contractor) => void;
}) {
  const dashboardStats = useContractorStore((s) => s.dashboardStats);
  const fetchDashboard = useContractorStore((s) => s.fetchDashboard);
  const isLoading = useContractorStore((s) => s.isLoading);

  React.useEffect(() => {
    void fetchDashboard();
  }, [fetchDashboard]);

  const stats = dashboardStats;

  const typeData = React.useMemo(
    () =>
      (stats?.contractorsByType ?? [])
        .filter((t) => t.count > 0)
        .map((t) => ({
          key: t.type,
          label: CONTRACTOR_TYPE_LABELS[t.type as ContractorType] ?? t.type,
          count: t.count,
        }))
        .sort((a, b) => b.count - a.count),
    [stats]
  );

  const trendData = React.useMemo(
    () =>
      (stats?.monthlyPaymentTrend ?? []).map((m) => ({
        month: (() => {
          try {
            return new Date(m.month + '-01').toLocaleDateString('en-US', { month: 'short' });
          } catch {
            return m.month;
          }
        })(),
        amount: m.amount,
      })),
    [stats]
  );

  if (isLoading && !stats) {
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <div className="grid gap-5 lg:grid-cols-7">
          <Skeleton className="h-80 rounded-xl lg:col-span-4" />
          <Skeleton className="h-80 rounded-xl lg:col-span-3" />
        </div>
      </div>
    );
  }

  if (!stats) return null;

  const attentionCount = stats.suspendedContractors;

  return (
    <div className="space-y-5">
      {/* Attention banner */}
      {attentionCount > 0 && (
        <div className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <p>
            <span className="font-semibold">{attentionCount}</span> suspended contractor
            {attentionCount === 1 ? '' : 's'} — payments are blocked until reinstated.
          </p>
        </div>
      )}

      {/* KPI band */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Total Contractors"
          value={stats.totalContractors}
          icon={Users}
          hint={`${stats.activeContractors} active · ${stats.inactiveContractors} inactive`}
        />
        <StatTile
          label="Expenses Paid"
          value={afn(stats.totalContractorExpenses, { decimals: 2 })}
          icon={DollarSign}
          tone="violet"
          hint="All recorded contractor expenses"
        />
        <StatTile
          label="Timesheet Hours"
          value={stats.totalTimesheetHours.toLocaleString('en-US', { maximumFractionDigits: 0 })}
          icon={Clock}
          tone="sky"
          hint="Across all machinery timesheets"
        />
        <StatTile
          label="Fuel Cost"
          value={afn(stats.totalFuelCost, { decimals: 2 })}
          icon={Fuel}
          tone="amber"
          hint="All fuel usage records"
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-7">
        {/* Left column: charts */}
        <div className="space-y-5 lg:col-span-4">
          <Panel
            title="Contractors by Type"
            icon={HardHat}
            description={`${typeData.length} type${typeData.length === 1 ? '' : 's'} in use`}
          >
            {typeData.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No contractor data available</p>
            ) : (
              <div className="h-[290px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={typeData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border/50" />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 10 }}
                      angle={-30}
                      textAnchor="end"
                      height={70}
                      interval={0}
                    />
                    <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11 }} allowDecimals={false} width={32} />
                    <Tooltip
                      cursor={{ fill: 'hsl(var(--muted) / 0.3)' }}
                      content={({ active, payload, label }) => {
                        if (!active || !payload?.length) return null;
                        return (
                          <div className="rounded-lg border bg-background px-3 py-2 text-xs shadow-lg">
                            <p className="font-medium">{label}</p>
                            <p className="text-emerald-600 dark:text-emerald-400">
                              {payload[0].value} contractor{Number(payload[0].value) === 1 ? '' : 's'}
                            </p>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="count" radius={[6, 6, 0, 0]} maxBarSize={44}>
                      {typeData.map((entry) => (
                        <Cell key={entry.key} fill={CONTRACTOR_TYPE_COLORS[entry.key as ContractorType] ?? '#78716c'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Panel>

          <Panel title="Monthly Payments" icon={TrendingUp} description="Expenses paid to contractors over the last 6 months">
            {trendData.every((t) => t.amount === 0) ? (
              <p className="py-10 text-center text-sm text-muted-foreground">No payments recorded yet</p>
            ) : (
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={trendData} margin={{ top: 8, right: 8, left: -4, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border/50" />
                    <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 10 }}
                      width={56}
                      tickFormatter={(v: number) => (v >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v))}
                    />
                    <Tooltip
                      cursor={{ fill: 'hsl(var(--muted) / 0.3)' }}
                      content={({ active, payload, label }) => {
                        if (!active || !payload?.length) return null;
                        return (
                          <div className="rounded-lg border bg-background px-3 py-2 text-xs shadow-lg">
                            <p className="font-medium">{label}</p>
                            <p className="text-emerald-600 tabular-nums dark:text-emerald-400">
                              {afn(Number(payload[0].value), { decimals: 2 })}
                            </p>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="amount" fill="#059669" radius={[6, 6, 0, 0]} maxBarSize={44} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Panel>
        </div>

        {/* Right column: rankings */}
        <div className="space-y-5 lg:col-span-3">
          <Panel
            title="Top Contractors by Spend"
            icon={DollarSign}
            description="Highest recorded expenses"
            bodyClassName="p-2 sm:p-3"
          >
            {stats.topContractorsByExpense.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No expense data yet</p>
            ) : (
              <ul className="space-y-1">
                {stats.topContractorsByExpense.map((top, i) => (
                  <li key={top.id}>
                    <button
                      type="button"
                      onClick={() => onViewProfile?.({ id: top.id, contractorName: top.contractorName } as Contractor)}
                      className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="w-5 shrink-0 text-center text-xs font-bold text-muted-foreground/60">{i + 1}</span>
                      <ContractorAvatar name={top.contractorName} size="sm" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{top.contractorName}</span>
                      <span className="shrink-0 text-sm font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                        {afn(top.totalAmount, { decimals: 0 })}
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/40" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel
            title="Recently Added"
            icon={CalendarClock}
            description="Latest contractor records — click to open the profile"
            bodyClassName="p-2 sm:p-3"
          >
            {stats.recentContractors.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No contractors yet</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {stats.recentContractors.slice(0, 6).map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => onViewProfile?.(c)}
                      className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ContractorAvatar name={c.contractorName} contractorType={c.contractorType} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{c.contractorName}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {c.companyName ?? contractorInitials(c.contractorName)}
                        </span>
                      </span>
                      <ContractorStatusPill status={c.status} size="sm" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
