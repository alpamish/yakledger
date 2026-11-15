'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LIVE_REFRESH_POLL_MS, LIVE_REFRESH_SLOW_POLL_MS } from "@/lib/live-refresh";
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { TimesheetForm } from './timesheet-form';
import { BatchTimesheetForm } from './batch-timesheet-form';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { timesheetsApi, machineryApi } from '@/services/contractor-api';
import type { Timesheet, TimesheetMonthlySummary, TimesheetDailySummaryRow } from '@/types/contractor';
import { APPROVAL_STATUS_LABELS } from '@/types/expense';
import type { ApprovalStatus } from '@/types/expense';
import {
  Plus,
  Clock,
  Search,
  Pencil,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  BarChart3,
  CalendarDays,
  Timer,
  Briefcase,
  DollarSign,
  TrendingUp,
} from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { usePermissions } from '@/hooks/use-permissions';
import { useExpenseStore } from '@/hooks/use-expense-store';
import { useLiveRefresh } from '@/hooks/use-live-refresh';
import { useDebounce } from '@/hooks/use-debounce';
import { ApprovalStatusBadge } from '@/components/common/approval-status-badge';
import { RecordAccessDialog } from '@/components/common/record-access-dialog';

type ChartRow = TimesheetDailySummaryRow & { label: string };

interface MachineryOption {
  id: string;
  machineryName: string;
  plateNumber?: string | null;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: string }).name === 'AbortError'
  );
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'AFN',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

function ChartTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: ChartRow }> }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="rounded-lg border bg-background px-3 py-2 shadow-md text-xs">
      <p className="font-medium">{d.dateLabel}</p>
      <p className="text-emerald-600 dark:text-emerald-400">Hours: {d.totalHours.toFixed(1)}</p>
      {d.overtimeHours > 0 && (
        <p className="text-amber-600 dark:text-amber-400">OT: {d.overtimeHours.toFixed(1)}</p>
      )}
      <p className="text-muted-foreground">{d.entries} entry(ies)</p>
    </div>
  );
}

const MONTH_LABELS = [
  '', 'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function buildMonthOptions() {
  const now = new Date();
  const options: { value: string; label: string }[] = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    options.push({ value: key, label: `${MONTH_LABELS[d.getMonth() + 1]} ${d.getFullYear()}` });
  }
  return options;
}

const PAGE_SIZE = 20;

export function TimesheetPage() {
  const { canView, canCreate, canEdit, canDelete, canApprove } = usePermissions();
  const isAdmin = useExpenseStore((s) => s.user)?.role === "ADMIN";
  const canViewTimesheets = canView('timesheets');

  // ── List state ──
  const [timesheets, setTimesheets] = useState<Timesheet[]>([]);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 350);
  const [approvalStatus, setApprovalStatus] = useState<ApprovalStatus | ''>('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  // ── Monthly aggregates (server-side, one request per month/filter) ──
  const [selectedMonth, setSelectedMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [machineryFilter, setMachineryFilter] = useState('');
  const [activeTab, setActiveTab] = useState('timesheets');
  const [monthlyState, setMonthlyState] = useState<{
    key: string;
    data: TimesheetMonthlySummary;
  } | null>(null);
  const [isMonthlyLoading, setIsMonthlyLoading] = useState(false);
  const monthlyRequestRef = useRef<AbortController | null>(null);
  const loadedMonthlyKeyRef = useRef<string | null>(null);

  const [machineryItems, setMachineryItems] = useState<MachineryOption[]>([]);

  const monthOptions = useMemo(() => buildMonthOptions(), []);
  const monthlyKey = `${selectedMonth}|${machineryFilter}`;
  // Never show another month's/filter's numbers while a new summary loads.
  const monthlyData = monthlyState?.key === monthlyKey ? monthlyState.data : null;

  const [formOpen, setFormOpen] = useState(false);
  const [batchFormOpen, setBatchFormOpen] = useState(false);
  const [editingTimesheet, setEditingTimesheet] = useState<Timesheet | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{ open: boolean; timesheet: Timesheet | null }>({
    open: false,
    timesheet: null,
  });

  // ── Loaders ──
  // Each new request aborts the previous one so a slow, stale response can
  // never overwrite fresher data (e.g. while typing or changing pages).
  const listRequestRef = useRef<AbortController | null>(null);

  const fetchData = useCallback(
    async (options?: { silent?: boolean }) => {
      // Nothing to load (and no point firing a request) without view access.
      if (!canViewTimesheets) {
        setIsInitialLoading(false);
        return;
      }

      listRequestRef.current?.abort();
      const controller = new AbortController();
      listRequestRef.current = controller;

      // Background polls stay invisible; only user-driven loads show the
      // inline spinner, so the page never looks like it is "refreshing".
      if (!options?.silent) setIsRefreshing(true);
      try {
        const res = await timesheetsApi.getAll(
          {
            search: debouncedSearch || undefined,
            approvalStatus: approvalStatus || undefined,
            page,
            pageSize: PAGE_SIZE,
          },
          { signal: controller.signal }
        );
        if (listRequestRef.current !== controller) return;
        const d = res.data;
        if (d) {
          setTimesheets(d.data);
          setTotalPages(d.totalPages);
          setTotal(d.total);
        }
      } catch (error) {
        if (isAbortError(error)) return;
        if (!options?.silent) toast.error('Failed to load timesheets');
      } finally {
        if (listRequestRef.current === controller) {
          setIsRefreshing(false);
          setIsInitialLoading(false);
        }
      }
    },
    [canViewTimesheets, debouncedSearch, approvalStatus, page]
  );

  const silentFetchData = useCallback(() => {
    void fetchData({ silent: true });
  }, [fetchData]);

  const fetchMonthly = useCallback(
    async (key: string) => {
      if (!canViewTimesheets) return;

      monthlyRequestRef.current?.abort();
      const controller = new AbortController();
      monthlyRequestRef.current = controller;

      setIsMonthlyLoading(true);
      try {
        const res = await timesheetsApi.getMonthlySummary(
          { month: selectedMonth, machineryId: machineryFilter || undefined },
          { signal: controller.signal }
        );
        if (monthlyRequestRef.current !== controller) return;
        if (res.data) {
          setMonthlyState({ key, data: res.data });
          loadedMonthlyKeyRef.current = key;
        }
      } catch (error) {
        if (isAbortError(error)) return;
        loadedMonthlyKeyRef.current = null;
        toast.error('Failed to load monthly data');
      } finally {
        if (monthlyRequestRef.current === controller) setIsMonthlyLoading(false);
      }
    },
    [canViewTimesheets, selectedMonth, machineryFilter]
  );

  // Refresh everything a mutation can affect (list + open monthly tab).
  const refreshAll = useCallback(() => {
    void fetchData();
    loadedMonthlyKeyRef.current = null;
    if (activeTab !== 'timesheets') void fetchMonthly(monthlyKey);
  }, [fetchData, activeTab, fetchMonthly, monthlyKey]);

  useEffect(() => {
    machineryApi.getList().then((res) => {
      if (!res.data) return;
      setMachineryItems(
        res.data.map((m) => ({
          id: m.id,
          machineryName: m.machineryName,
          plateNumber: m.plateNumber,
        }))
      );
    }).catch(() => {});
  }, []);

  // One initial load; `fetchOnMount: false` stops the live-refresh hook from
  // firing the same request a second time on mount.
  useLiveRefresh(silentFetchData, LIVE_REFRESH_POLL_MS, { fetchOnMount: false });

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  // A new search term / status filter restarts pagination.
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, approvalStatus]);

  // Monthly aggregates load lazily: on first activation of either tab, and
  // again whenever the month/machinery filter changes.
  useEffect(() => {
    if (activeTab === 'timesheets') return;
    if (loadedMonthlyKeyRef.current === monthlyKey) return;
    void fetchMonthly(monthlyKey);
  }, [activeTab, monthlyKey, fetchMonthly]);

  // Keep an open Daily Hours / Financial tab fresh without the standard
  // polling churn — a slower cadence suffices for these heavy aggregations.
  useLiveRefresh(
    () => {
      if (activeTab !== 'timesheets') void fetchMonthly(monthlyKey);
    },
    LIVE_REFRESH_SLOW_POLL_MS,
    { fetchOnMount: false }
  );

  useEffect(
    () => () => {
      listRequestRef.current?.abort();
      monthlyRequestRef.current?.abort();
    },
    []
  );

  const handleAdd = useCallback(() => {
    setEditingTimesheet(null);
    setFormOpen(true);
  }, []);

  const handleEdit = useCallback((t: Timesheet) => {
    setEditingTimesheet(t);
    setFormOpen(true);
  }, []);

  const handleDelete = useCallback((t: Timesheet) => {
    setDeleteConfirm({ open: true, timesheet: t });
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    if (deleteConfirm.timesheet) {
      try {
        await timesheetsApi.delete(deleteConfirm.timesheet.id);
        toast.success('Timesheet deleted successfully');
        refreshAll();
      } catch {
        toast.error('Failed to delete timesheet');
      }
    }
    setDeleteConfirm({ open: false, timesheet: null });
  }, [deleteConfirm.timesheet, refreshAll]);

  const handleFormSuccess = useCallback(() => {
    refreshAll();
  }, [refreshAll]);

  const handleApprove = useCallback(async (id: string) => {
    try {
      await timesheetsApi.approve(id);
      toast.success('Timesheet approved successfully');
      refreshAll();
    } catch {
      toast.error('Failed to approve timesheet');
    }
  }, [refreshAll]);

  // ── Monthly tabs: everything below comes pre-aggregated from the server ──
  const dailyRows = monthlyData?.dailyRows ?? [];
  const chartData = useMemo<ChartRow[]>(
    () => dailyRows.map((r) => ({ ...r, label: String(r.day).padStart(2, '0') })),
    [dailyRows]
  );
  const grandTotalHours = monthlyData?.totals.totalHours ?? 0;
  const grandTotalOT = monthlyData?.totals.overtimeHours ?? 0;
  const workingDays = monthlyData?.totals.workingDays ?? 0;
  const totalEntries = monthlyData?.totals.entries ?? 0;
  const avgHoursPerDay = workingDays > 0 ? grandTotalHours / workingDays : 0;

  const totalRevenue = monthlyData?.totalRevenue ?? 0;
  const finTotalHours = monthlyData?.totals.totalHours ?? 0;
  const avgHourlyRate = monthlyData?.avgHourlyRate ?? 0;
  const byContractor = monthlyData?.byContractor ?? [];
  const byMachinery = monthlyData?.byMachinery ?? [];

  // First visit to a monthly tab (or a filter change) shows the loader; a
  // background refresh keeps the current numbers on screen.
  const showMonthlySkeleton = isMonthlyLoading && !monthlyData;

  // ── Shared filter bar for Daily Hours & Financial tabs ──
  const tabFilterBar = (
    <div className="flex items-center gap-3">
      <CalendarDays className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
      <Select value={selectedMonth} onValueChange={setSelectedMonth}>
        <SelectTrigger className="w-[200px] h-10">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {monthOptions.map((o) => (
            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={machineryFilter || '_all'} onValueChange={(v) => setMachineryFilter(v === '_all' ? '' : v)}>
        <SelectTrigger className="w-[220px] h-10">
          <SelectValue placeholder="All Machinery" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="_all">All Machinery</SelectItem>
          {machineryItems.map((m) => (
            <SelectItem key={m.id} value={m.id}>
              {m.machineryName}{m.plateNumber ? ` (${m.plateNumber})` : ''}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  // Permission guard lives after every hook so the hook order never changes.
  if (!canViewTimesheets) return null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Clock className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            Timesheets
          </h1>
          <p className="text-muted-foreground mt-1">
            Manage contractor timesheets and hours
          </p>
        </div>
        {canCreate('timesheets') && (
          <div className="flex items-center gap-2">
            <Button onClick={() => setBatchFormOpen(true)} variant="outline">
              <Plus className="mr-2 h-4 w-4" />
              Batch Entry
            </Button>
            <Button onClick={handleAdd} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              <Plus className="mr-2 h-4 w-4" />
              Add Timesheet
            </Button>
          </div>
        )}
      </div>

      {/* Search */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative max-w-sm flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name, site, or plate number..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="pl-9"
          />
          {isRefreshing && !isInitialLoading && (
            <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 animate-spin text-muted-foreground" />
          )}
        </div>
        <Select
          value={approvalStatus || '_all'}
          onValueChange={(v) => setApprovalStatus(v === '_all' ? '' : (v as ApprovalStatus))}
        >
          <SelectTrigger className="w-[140px] h-10 text-xs">
            <SelectValue placeholder="All status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="_all">All status</SelectItem>
            {(['PENDING', 'APPROVED', 'REJECTED'] as ApprovalStatus[]).map((s) => (
              <SelectItem key={s} value={s}>{APPROVAL_STATUS_LABELS[s]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList>
          <TabsTrigger value="timesheets" className="gap-1.5">
            <Clock className="h-4 w-4" /> Timesheets
          </TabsTrigger>
          <TabsTrigger value="daily-hours" className="gap-1.5">
            <BarChart3 className="h-4 w-4" /> Daily Hours
          </TabsTrigger>
          <TabsTrigger value="financial" className="gap-1.5">
            <DollarSign className="h-4 w-4" /> Financial
          </TabsTrigger>
        </TabsList>

        {/* ─── Timesheets Tab ─────────────────────────────────── */}
        <TabsContent value="timesheets">
          <Card>
            <CardContent className="p-0">
              {isInitialLoading ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : timesheets.length > 0 ? (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Contractor</TableHead>
                        <TableHead>Operator</TableHead>
                        <TableHead>Work Site</TableHead>
                        <TableHead>Driver</TableHead>
                        <TableHead className="text-right">Hours</TableHead>
                        <TableHead className="text-right">OT</TableHead>
                        <TableHead>Machinery</TableHead>
                        <TableHead>Notes</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {timesheets.map((t) => (
                        <TableRow key={t.id}>
                          <TableCell className="text-muted-foreground">{format(new Date(t.date), 'MMM dd, yyyy')}</TableCell>
                          <TableCell className="font-medium max-w-[150px] truncate">
                            {t.contractor?.contractorName ?? '\u2014'}
                          </TableCell>
                          <TableCell>{t.operatorName ?? '\u2014'}</TableCell>
                          <TableCell className="max-w-[120px] truncate">{t.workSite ?? '\u2014'}</TableCell>
                          <TableCell>{t.machinery?.driverName ?? '\u2014'}</TableCell>
                          <TableCell className="text-right font-mono tabular-nums">{t.totalHours.toFixed(2)}</TableCell>
                          <TableCell className="text-right font-mono tabular-nums">{t.overtimeHours.toFixed(2)}</TableCell>
                          <TableCell className="max-w-[150px] truncate">
                            {t.machinery ? (
                              <span>
                                {t.machinery.machineryType}
                                <span className="text-xs text-muted-foreground ml-1">({t.machinery.plateNumber ?? '\u2014'})</span>
                              </span>
                            ) : '\u2014'}
                          </TableCell>
                          <TableCell className="max-w-[200px] truncate text-muted-foreground text-sm">
                            {t.notes ?? '\u2014'}
                          </TableCell>
                          <TableCell>
                            <ApprovalStatusBadge status={t.approvalStatus} />
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-1">
                              {t.approvalStatus === 'PENDING' && canApprove('timesheets') && (
                                <Button variant="ghost" size="sm" className="text-emerald-600" onClick={() => handleApprove(t.id)}>
                                  Approve
                                </Button>
                              )}
                              {canEdit('timesheets') && (isAdmin || t.approvalStatus !== 'APPROVED') && (
                                <Button variant="ghost" size="icon" onClick={() => handleEdit(t)}>
                                  <Pencil className="h-4 w-4" />
                                </Button>
                              )}
                              {isAdmin && (
                                <RecordAccessDialog
                                  entity="timesheet"
                                  entityId={t.id}
                                  entityLabel="timesheet"
                                />
                              )}
                              {canDelete('timesheets') && (isAdmin || t.approvalStatus !== 'APPROVED') && (
                                <Button variant="ghost" size="icon" onClick={() => handleDelete(t)}>
                                  <Trash2 className="h-4 w-4 text-red-500" />
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : (
                <div className="py-12 text-center">
                  <Clock className="h-10 w-10 text-muted-foreground/40 mx-auto mb-3" />
                  <p className="text-sm text-muted-foreground">
                    {searchInput ? 'No timesheets match your search' : 'No timesheets added yet'}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
          {totalPages > 1 && (
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                Showing {timesheets.length} of {total} timesheets
              </p>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="icon" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-sm text-muted-foreground">
                  Page {page} of {totalPages}
                </span>
                <Button variant="outline" size="icon" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </TabsContent>

        {/* ─── Daily Hours Tab ────────────────────────────────── */}
        <TabsContent value="daily-hours">
          <div className="space-y-6">
            {tabFilterBar}
            {showMonthlySkeleton ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              </div>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <Card>
                    <CardContent className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-600/10">
                          <Timer className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Total Hours</p>
                          <p className="text-lg font-bold">{grandTotalHours.toFixed(1)} hrs</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-600/10">
                          <Clock className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Overtime Hours</p>
                          <p className="text-lg font-bold">{grandTotalOT.toFixed(1)} hrs</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-600/10">
                          <Briefcase className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Working Days</p>
                          <p className="text-lg font-bold">{workingDays} days</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-violet-600/10">
                          <BarChart3 className="h-5 w-5 text-violet-600 dark:text-violet-400" />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Avg Hours / Day</p>
                          <p className="text-lg font-bold">{avgHoursPerDay.toFixed(1)} hrs</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </div>
                {chartData.length > 0 ? (
                  <Card>
                    <CardContent className="p-4">
                      <div className="h-[280px]">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border/50" />
                            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12 }} className="fill-muted-foreground" />
                            <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 12 }} className="fill-muted-foreground" />
                            <Tooltip content={<ChartTooltip />} cursor={{ fill: 'hsl(var(--muted) / 0.3)' }} />
                            <Bar dataKey="totalHours" radius={[4, 4, 0, 0]} maxBarSize={40} className="fill-emerald-600 dark:fill-emerald-500" />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </CardContent>
                  </Card>
                ) : (
                  <Card>
                    <CardContent className="py-12 text-center">
                      <BarChart3 className="h-10 w-10 text-muted-foreground/40 mx-auto mb-3" />
                      <p className="text-sm text-muted-foreground">No timesheet data for this month</p>
                    </CardContent>
                  </Card>
                )}
                <Card>
                  <CardContent className="p-0">
                    {dailyRows.length > 0 ? (
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-[50px]">#</TableHead>
                              <TableHead>Date</TableHead>
                              <TableHead className="text-right">Total Hours</TableHead>
                              <TableHead className="text-right">Overtime</TableHead>
                              <TableHead className="text-right">Entries</TableHead>
                              <TableHead>Contractor(s)</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {dailyRows.map((r) => (
                              <TableRow key={r.day}>
                                <TableCell className="text-muted-foreground font-mono text-xs">{r.day}</TableCell>
                                <TableCell className="font-medium">{r.dateLabel}</TableCell>
                                <TableCell className="text-right font-mono tabular-nums font-medium">{r.totalHours.toFixed(1)}</TableCell>
                                <TableCell className="text-right font-mono tabular-nums">
                                  {r.overtimeHours > 0 ? (
                                    <span className="text-amber-600 dark:text-amber-400">{r.overtimeHours.toFixed(1)}</span>
                                  ) : (
                                    <span className="text-muted-foreground">0.0</span>
                                  )}
                                </TableCell>
                                <TableCell className="text-right font-mono tabular-nums">{r.entries}</TableCell>
                                <TableCell className="max-w-[200px] truncate text-sm text-muted-foreground">{r.contractors}</TableCell>
                              </TableRow>
                            ))}
                            <TableRow className="bg-emerald-50 dark:bg-emerald-950/20">
                              <TableCell colSpan={2} className="font-bold text-sm">TOTAL</TableCell>
                              <TableCell className="text-right font-mono tabular-nums font-bold text-sm">{grandTotalHours.toFixed(1)}</TableCell>
                              <TableCell className="text-right font-mono tabular-nums font-bold text-sm">{grandTotalOT.toFixed(1)}</TableCell>
                              <TableCell className="text-right font-mono tabular-nums font-bold text-sm">{totalEntries}</TableCell>
                              <TableCell />
                            </TableRow>
                          </TableBody>
                        </Table>
                      </div>
                    ) : (
                      <div className="py-12 text-center">
                        <CalendarDays className="h-10 w-10 text-muted-foreground/40 mx-auto mb-3" />
                        <p className="text-sm text-muted-foreground">No timesheet entries for this month</p>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </>
            )}
          </div>
        </TabsContent>

        {/* ─── Financial Tab ──────────────────────────────────── */}
        <TabsContent value="financial">
          <div className="space-y-6">
            {tabFilterBar}
            {showMonthlySkeleton ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              </div>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Card>
                    <CardContent className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-600/10">
                          <DollarSign className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Total Revenue</p>
                          <p className="text-lg font-bold">{formatCurrency(totalRevenue)}</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-600/10">
                          <Timer className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Total Hours</p>
                          <p className="text-lg font-bold">{finTotalHours.toFixed(1)} hrs</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="p-4">
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-violet-600/10">
                          <TrendingUp className="h-5 w-5 text-violet-600 dark:text-violet-400" />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">Avg Hourly Rate</p>
                          <p className="text-lg font-bold">{formatCurrency(avgHourlyRate)}</p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </div>
                <div className="grid gap-6 lg:grid-cols-2">
                  <Card>
                    <CardContent className="p-0">
                      {byContractor.length > 0 ? (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Contractor</TableHead>
                                <TableHead className="text-right">Hours</TableHead>
                                <TableHead className="text-right">Revenue</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {byContractor.map((r) => (
                                <TableRow key={r.name}>
                                  <TableCell className="font-medium">{r.name}</TableCell>
                                  <TableCell className="text-right font-mono tabular-nums">{r.hours.toFixed(1)}</TableCell>
                                  <TableCell className="text-right font-mono tabular-nums">{formatCurrency(r.revenue)}</TableCell>
                                </TableRow>
                              ))}
                              <TableRow className="bg-emerald-50 dark:bg-emerald-950/20">
                                <TableCell className="font-bold text-sm">TOTAL</TableCell>
                                <TableCell className="text-right font-mono tabular-nums font-bold text-sm">{finTotalHours.toFixed(1)}</TableCell>
                                <TableCell className="text-right font-mono tabular-nums font-bold text-sm">{formatCurrency(totalRevenue)}</TableCell>
                              </TableRow>
                            </TableBody>
                          </Table>
                        </div>
                      ) : (
                        <div className="py-12 text-center">
                          <DollarSign className="h-10 w-10 text-muted-foreground/40 mx-auto mb-3" />
                          <p className="text-sm text-muted-foreground">No financial data for this month</p>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                  <Card>
                    <CardContent className="p-0">
                      {byMachinery.length > 0 ? (
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Machinery</TableHead>
                                <TableHead>Contractor</TableHead>
                                <TableHead className="text-right">Hours</TableHead>
                                <TableHead className="text-right">Rate</TableHead>
                                <TableHead className="text-right">Revenue</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {byMachinery.map((r, i) => (
                                <TableRow key={i}>
                                  <TableCell className="font-medium max-w-[150px] truncate">
                                    {r.name}
                                    {r.plateNumber && <span className="text-xs text-muted-foreground ml-1">({r.plateNumber})</span>}
                                  </TableCell>
                                  <TableCell className="max-w-[120px] truncate text-sm">{r.contractor}</TableCell>
                                  <TableCell className="text-right font-mono tabular-nums">{r.hours.toFixed(1)}</TableCell>
                                  <TableCell className="text-right font-mono tabular-nums text-xs">{r.hourlyRate > 0 ? formatCurrency(r.hourlyRate) : '\u2014'}</TableCell>
                                  <TableCell className="text-right font-mono tabular-nums">{formatCurrency(r.revenue)}</TableCell>
                                </TableRow>
                              ))}
                              <TableRow className="bg-emerald-50 dark:bg-emerald-950/20">
                                <TableCell colSpan={2} className="font-bold text-sm">TOTAL</TableCell>
                                <TableCell className="text-right font-mono tabular-nums font-bold text-sm">{finTotalHours.toFixed(1)}</TableCell>
                                <TableCell />
                                <TableCell className="text-right font-mono tabular-nums font-bold text-sm">{formatCurrency(totalRevenue)}</TableCell>
                              </TableRow>
                            </TableBody>
                          </Table>
                        </div>
                      ) : (
                        <div className="py-12 text-center">
                          <DollarSign className="h-10 w-10 text-muted-foreground/40 mx-auto mb-3" />
                          <p className="text-sm text-muted-foreground">No financial data for this month</p>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </>
            )}
          </div>
        </TabsContent>
      </Tabs>

      <TimesheetForm open={formOpen} onOpenChange={setFormOpen} editingTimesheet={editingTimesheet} onSuccess={handleFormSuccess} />
      <BatchTimesheetForm open={batchFormOpen} onOpenChange={setBatchFormOpen} onSuccess={handleFormSuccess} />
      <ConfirmDialog
        open={deleteConfirm.open}
        onOpenChange={(open) => setDeleteConfirm({ open, timesheet: open ? deleteConfirm.timesheet : null })}
        title="Delete Timesheet"
        description="Are you sure you want to delete this timesheet? This action cannot be undone."
        onConfirm={handleDeleteConfirm}
        confirmText="Delete"
        variant="destructive"
      />
    </div>
  );
}
