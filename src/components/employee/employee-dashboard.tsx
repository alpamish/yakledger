'use client';

import * as React from 'react';
import { useEmployeeStore } from '@/hooks/use-employee-store';
import { Skeleton } from '@/components/ui/skeleton';
import { employeesApi } from '@/services/employee-api';
import {
  DEPARTMENT_COLORS,
  DEPARTMENT_LABELS,
  EMPLOYEE_STATUS_COLORS,
  EMPLOYEE_STATUS_LABELS,
} from '@/types/employee';
import type { Department, Employee, EmployeeStatus } from '@/types/employee';
import { EmptyState } from '@/components/common/empty-state';
import {
  Panel,
  StatTile,
  EmployeeAvatar,
  StatusPill,
  DepartmentPill,
  afn,
  employeeTenure,
} from '@/components/employee/employee-ui';
import {
  Users,
  UserCheck,
  UserX,
  Wallet,
  TrendingUp,
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  ShieldAlert,
  Percent,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts';

interface EmployeeDashboardProps {
  onViewProfile?: (employee: Employee) => void;
}

/** HR alerts payload from /api/employees/alerts. */
interface HrAlert {
  type: string;
  severity: 'warning' | 'info' | string;
  message: string;
  employeeId?: string;
}

export function EmployeeDashboard({ onViewProfile }: EmployeeDashboardProps) {
  const { dashboardStats, fetchDashboard, isLoading } = useEmployeeStore();
  const [hasFetched, setHasFetched] = React.useState(false);
  const [alerts, setAlerts] = React.useState<HrAlert[] | null>(null);

  React.useEffect(() => {
    if (!hasFetched) {
      fetchDashboard();
      setHasFetched(true);
    }
  }, [fetchDashboard, hasFetched]);

  React.useEffect(() => {
    let cancelled = false;
    employeesApi
      .getAlerts()
      .then((r) => {
        if (!cancelled) setAlerts((r.data?.alerts as HrAlert[]) ?? []);
      })
      .catch(() => {
        if (!cancelled) setAlerts([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (isLoading && !dashboardStats) return <DashboardSkeleton />;

  if (!dashboardStats) {
    return (
      <div className="rounded-xl border bg-card">
        <EmptyState
          icon={Users}
          title="No employee data"
          description="Start adding employees to see dashboard statistics."
        />
      </div>
    );
  }

  const {
    totalEmployees,
    activeEmployees,
    inactiveEmployees,
    terminatedEmployees,
    employeesByDepartment,
    recentHires,
    totalPayroll,
    averageSalary,
  } = dashboardStats;

  const share = (n: number) => (totalEmployees > 0 ? n / totalEmployees : 0);

  const barData = employeesByDepartment
    .map((item) => ({
      label: DEPARTMENT_LABELS[item.department as Department] ?? item.department,
      count: item.count,
      key: item.department,
    }))
    .sort((a, b) => b.count - a.count);

  const topDepartments = barData.slice(0, 6);
  const maxDeptCount = barData.reduce((m, d) => Math.max(m, d.count), 0);

  const statusRows: { status: EmployeeStatus; count: number }[] = [
    { status: 'ACTIVE', count: activeEmployees },
    { status: 'INACTIVE', count: inactiveEmployees },
    { status: 'TERMINATED', count: terminatedEmployees },
  ];

  const attentionCount = alerts?.length ?? 0;

  return (
    <div className="space-y-5">
      {/* KPI strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Total Employees"
          value={totalEmployees.toLocaleString()}
          icon={Users}
          tone="emerald"
          hint={`${activeEmployees} active · ${inactiveEmployees + terminatedEmployees} off-roll`}
        />
        <StatTile
          label="Active Workforce"
          value={activeEmployees.toLocaleString()}
          icon={UserCheck}
          tone="sky"
          progress={share(activeEmployees)}
          hint={`${(share(activeEmployees) * 100).toFixed(0)}% of headcount`}
        />
        <StatTile
          label="Inactive / Terminated"
          value={`${inactiveEmployees} / ${terminatedEmployees}`}
          icon={UserX}
          tone="amber"
          progress={share(inactiveEmployees + terminatedEmployees)}
          hint="Off-roll records kept for history"
        />
        <StatTile
          label="Monthly Payroll"
          value={afn(totalPayroll)}
          icon={Wallet}
          tone="violet"
          hint={`Avg salary ${afn(averageSalary)} per employee`}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-7">
        {/* Left column: charts */}
        <div className="space-y-5 lg:col-span-4">
          <Panel
            title="Headcount by Department"
            icon={TrendingUp}
            description={`${barData.length} department${barData.length === 1 ? '' : 's'} with staff`}
          >
            {barData.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                No department data available
              </p>
            ) : (
              <div className="h-[290px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={barData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border/50" />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      tick={{ fontSize: 11 }}
                      angle={-25}
                      textAnchor="end"
                      height={64}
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
                              {payload[0].value} employee{Number(payload[0].value) === 1 ? '' : 's'}
                            </p>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="count" radius={[6, 6, 0, 0]} maxBarSize={44}>
                      {barData.map((entry) => (
                        <Cell
                          key={entry.key}
                          fill={DEPARTMENT_COLORS[entry.key as Department] ?? '#78716c'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </Panel>

          <Panel
            title="Recent Hires"
            icon={CalendarClock}
            description="Latest additions — click to open the profile"
            bodyClassName="p-2 sm:p-3"
          >
            {recentHires.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">No recent hires</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {recentHires.map((emp) => (
                  <li key={emp.id}>
                    <button
                      type="button"
                      onClick={() => onViewProfile?.(emp)}
                      className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <EmployeeAvatar
                        name={emp.fullName}
                        photo={emp.idImageFront}
                        department={emp.department}
                        size="md"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{emp.fullName}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span className="truncate">{emp.jobTitle || '—'}</span>
                          <DepartmentPill department={emp.department} size="sm" />
                          {employeeTenure(emp.hireDate) && (
                            <span className="whitespace-nowrap">{employeeTenure(emp.hireDate)} ago</span>
                          )}
                        </span>
                      </span>
                      <StatusPill status={emp.status} size="sm" />
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        {/* Right column: composition + alerts */}
        <div className="space-y-5 lg:col-span-3">
          <Panel title="Workforce Status" icon={Percent} description="Share of total headcount">
            <ul className="space-y-3">
              {statusRows.map(({ status, count }) => {
                const color = EMPLOYEE_STATUS_COLORS[status] ?? '#78716c';
                const pct = share(count) * 100;
                return (
                  <li key={status}>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <span className="font-medium text-foreground">
                        {EMPLOYEE_STATUS_LABELS[status] ?? status}
                      </span>
                      <span className="tabular-nums text-muted-foreground">
                        {count} · {pct.toFixed(0)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${pct}%`, backgroundColor: color }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>

          <Panel
            title="Top Departments"
            icon={Users}
            description="Where the workforce is concentrated"
          >
            {topDepartments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No data available</p>
            ) : (
              <ul className="space-y-2.5">
                {topDepartments.map((d) => {
                  const color = DEPARTMENT_COLORS[d.key as Department] ?? '#78716c';
                  const pct = maxDeptCount > 0 ? (d.count / maxDeptCount) * 100 : 0;
                  return (
                    <li key={d.key} className="flex items-center gap-3">
                      <span className="w-32 shrink-0 truncate text-xs font-medium">{d.label}</span>
                      <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                        <span
                          className="block h-full rounded-full"
                          style={{ width: `${pct}%`, backgroundColor: color }}
                        />
                      </span>
                      <span className="w-8 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                        {d.count}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>

          <Panel
            title="HR Alerts"
            icon={ShieldAlert}
            description={
              attentionCount > 0
                ? `${attentionCount} item${attentionCount === 1 ? '' : 's'} need attention`
                : 'Contracts, documents and probation checks'
            }
            action={
              attentionCount > 0 ? (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                  {attentionCount}
                </span>
              ) : undefined
            }
            bodyClassName="p-2 sm:p-3"
          >
            {attentionCount === 0 ? (
              <div className="flex items-center gap-2 px-2 py-4 text-sm text-muted-foreground">
                <UserCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Everything is in order — no expiring documents or contracts.
              </div>
            ) : (
              <ul className="space-y-1">
                {alerts!.map((a, i) => {
                  const warning = a.severity === 'warning';
                  return (
                    <li
                      key={`${a.type}-${i}`}
                      className="flex items-start gap-2.5 rounded-lg px-2 py-2 text-sm odd:bg-muted/30"
                    >
                      <AlertTriangle
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          warning
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-sky-600 dark:text-sky-400'
                        }`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-foreground">{a.message}</span>
                        <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
                          {a.type.replace(/_/g, ' ')}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-[112px] rounded-xl" />
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-7">
        <div className="space-y-5 lg:col-span-4">
          <Skeleton className="h-[360px] rounded-xl" />
          <Skeleton className="h-[240px] rounded-xl" />
        </div>
        <div className="space-y-5 lg:col-span-3">
          <Skeleton className="h-[180px] rounded-xl" />
          <Skeleton className="h-[200px] rounded-xl" />
          <Skeleton className="h-[180px] rounded-xl" />
        </div>
      </div>
    </div>
  );
}
