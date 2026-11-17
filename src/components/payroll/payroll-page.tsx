"use client";

import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LIVE_REFRESH_POLL_MS } from "@/lib/live-refresh";
import {
  useReactTable,
  getCoreRowModel,
  flexRender,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { EmptyState } from "@/components/common/empty-state";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { PayrollActions } from "@/components/payroll/payroll-actions";
import { PayrollGenerateDialog } from "@/components/payroll/payroll-generate-dialog";
import { PayrollAdjustmentDialog } from "@/components/payroll/payroll-adjustment-dialog";
import { PayrollExportDropdown } from "@/components/payroll/payroll-export-dropdown";
import {
  PayrollFiltersBar,
  DEFAULT_PAYROLL_FILTERS,
  type PayrollFilters,
} from "@/components/payroll/payroll-filters";
import {
  PaymentStateBadge,
  PAYROLL_COLUMN_OPTIONS,
  COLUMN_PRESETS,
  matchPreset,
} from "@/components/payroll/payroll-ui";
import { PayrollRowDetails } from "@/components/payroll/payroll-row-details";
import { EmployeeAvatar } from "@/components/employee/employee-ui";
import { Panel, StatTile } from "@/components/employee/employee-ui";
import { payrollApi, type PayrollListParams, type UpdatePayrollLineBody } from "@/services/payroll-api";
import { walletApi } from "@/services/wallet-api";
import { formatMinor, toMinor } from "@/lib/money";
import { PAYROLL_TYPE_LABELS, isPayrollEditable } from "@/lib/payroll-status";
import type {
  PayrollRecordView as PayrollRecord,
  PayrollListResponseView as PayrollListResponse,
  PayrollSummaryView as PayrollSummary,
} from "@/components/payroll/payroll-page-types";
import { usePermissions } from "@/hooks/use-permissions";
import { useDebounce } from "@/hooks/use-debounce";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  Wallet,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Plus,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  CheckCheck,
  X,
  Banknote,
  Receipt,
  PiggyBank,
  AlertTriangle,
} from "lucide-react";

const PAGE_SIZES = [10, 25, 50, 100];

// Which column headers drive a server-side sort. Money columns are not
// server-sortable (Prisma cannot order by a related line field), so they stay
// unsorted rather than pretending to sort just the current page.
const SORT_COLUMN_MAP: Record<string, string> = {
  period: "period",
  employee: "employee",
  payment: "status",
};

interface PayrollView {
  filters: PayrollFilters;
  page: number;
  pageSize: number;
  sorting: SortingState;
  columnVisibility: Record<string, boolean>;
}

const VIEW_KEY = "payroll.view.v1";
const DEFAULT_VIEW: PayrollView = {
  filters: DEFAULT_PAYROLL_FILTERS,
  page: 1,
  pageSize: 10,
  sorting: [{ id: "period", desc: true }],
  columnVisibility: {},
};

function loadStoredView(): PayrollView {
  if (typeof window === "undefined") return DEFAULT_VIEW;
  try {
    const raw = sessionStorage.getItem(VIEW_KEY);
    if (!raw) return DEFAULT_VIEW;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_VIEW,
      page: typeof parsed?.page === "number" ? parsed.page : DEFAULT_VIEW.page,
      pageSize:
        typeof parsed?.pageSize === "number" ? parsed.pageSize : DEFAULT_VIEW.pageSize,
      filters: { ...DEFAULT_PAYROLL_FILTERS, ...(parsed?.filters ?? {}) },
      sorting:
        Array.isArray(parsed?.sorting) && parsed.sorting.length
          ? parsed.sorting
          : DEFAULT_VIEW.sorting,
      columnVisibility: parsed?.columnVisibility ?? {},
    };
  } catch {
    return DEFAULT_VIEW;
  }
}

function parseMinor(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? toMinor(n) : undefined;
}

function fmtDate(d?: string | null) {
  if (!d) return "—";
  const date = new Date(d);
  if (isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function SortableHeader({
  column,
  children,
}: {
  column: { getIsSorted: () => false | "asc" | "desc"; toggleSorting: (asc: boolean) => void };
  children: React.ReactNode;
}) {
  const sorted = column.getIsSorted();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ml-3 h-8 text-[11px] font-semibold uppercase tracking-wide"
      onClick={() => column.toggleSorting(sorted === "asc")}
    >
      {children}
      {sorted === "asc" ? (
        <ArrowUp className="ml-1 h-4 w-4" />
      ) : sorted === "desc" ? (
        <ArrowDown className="ml-1 h-4 w-4" />
      ) : (
        <ArrowUpDown className="ml-1 h-4 w-4 opacity-50" />
      )}
    </Button>
  );
}

function PlainHeader({ children }: { children: React.ReactNode }) {
  return <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</span>;
}

export function PayrollPage() {
  const { hasPermission } = usePermissions();
  const canView = hasPermission("employees:payroll:view");
  const canManage = hasPermission("employees:payroll:manage");

  const [data, setData] = useState<PayrollListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<PayrollView>(() => loadStoredView());
  const [generateOpen, setGenerateOpen] = useState(false);
  const [adjustmentOpen, setAdjustmentOpen] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [savingLineId, setSavingLineId] = useState<string | null>(null);
  const [wallets, setWallets] = useState<{ id: string; name: string; balance: number; currency?: string }[]>([]);

  // Row expansion + bulk selection (client-only, per page).
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  const { filters, page, pageSize, sorting, columnVisibility } = view;

  const patchView = useCallback(
    (patch: Partial<PayrollView>) => setView((v) => ({ ...v, ...patch })),
    []
  );
  const patchFilters = useCallback(
    (patch: Partial<PayrollFilters>) =>
      setView((v) => ({ ...v, filters: { ...v.filters, ...patch }, page: 1 })),
    []
  );
  const resetFilters = useCallback(
    () => setView((v) => ({ ...v, filters: DEFAULT_PAYROLL_FILTERS, page: 1 })),
    []
  );

  const debouncedSearch = useDebounce(filters.search, 300);

  // Wallet list powers both the wallet filter and the inline wallet editor.
  useEffect(() => {
    if (!canView) return;
    walletApi
      .list()
      .then((res) => setWallets(res.data ?? []))
      .catch(() => setWallets([]));
  }, [canView]);

  // Remember the whole view (filters, page, sorting, columns) for this tab.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
    } catch {
      // Storage unavailable (private mode) — filters just won't persist.
    }
  }, [view]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sortId = sorting[0]?.id;
      const params: PayrollListParams = {
        page,
        pageSize,
        search: debouncedSearch || undefined,
        status: filters.status || undefined,
        paymentState: filters.paymentState || undefined,
        periodStart: filters.dateFrom || undefined,
        periodEnd: filters.dateTo || undefined,
        department: filters.department || undefined,
        walletId: filters.walletId || undefined,
        type: filters.type || undefined,
        minNetMinor: parseMinor(filters.minNet),
        maxNetMinor: parseMinor(filters.maxNet),
        sort: sortId ? SORT_COLUMN_MAP[sortId] ?? "period" : "period",
        dir: sorting[0]?.desc === false ? "asc" : "desc",
      };
      const res = await payrollApi.list(params);
      if (res.success) setData(res.data);
    } catch (e: any) {
      toast.error(e?.message || "Failed to load payroll");
    } finally {
      setLoading(false);
    }
  }, [
    page,
    pageSize,
    debouncedSearch,
    filters.status,
    filters.paymentState,
    filters.dateFrom,
    filters.dateTo,
    filters.department,
    filters.walletId,
    filters.type,
    filters.minNet,
    filters.maxNet,
    sorting,
  ]);

  useEffect(() => {
    if (canView) load();
  }, [load, canView]);

  // Live refresh keeps the ledger in sync, but a poll landing mid-edit would
  // clobber unsaved inline values — so polling pauses while Edit Mode is on.
  const loadRef = useRef(load);
  loadRef.current = load;
  const stableReload = useCallback(() => loadRef.current(), []);
  useLiveRefresh(stableReload, LIVE_REFRESH_POLL_MS, { fetchOnMount: false, enabled: !editMode });

  // Clear transient row state when the underlying page/filters change so stale
  // expansions and selections never point at rows that are no longer shown.
  useEffect(() => {
    setExpanded(new Set());
    setSelectedIds(new Set());
  }, [page, pageSize, debouncedSearch, filters.status, filters.paymentState, filters.dateFrom, filters.dateTo, filters.department, filters.walletId, filters.type]);

  // Payrolls whose salary was recorded as an approved SALARY expense (rather
  // than through the Record Payment flow) can be marked settled from that
  // evidence. No new transactions are created by this action.
  const handleReconcile = async () => {
    setReconciling(true);
    try {
      const res = await payrollApi.reconcilePayments();
      if (res.success && res.data) {
        const { updated, paid, partiallyPaid } = res.data;
        if (updated > 0) {
          toast.success(
            `Reconciled ${updated} payroll${updated === 1 ? "" : "s"}: ` +
              `${paid} paid, ${partiallyPaid} partially paid`
          );
        } else {
          toast.success("All payrolls already match their linked salary expenses");
        }
        setReconcileOpen(false);
        await load();
      } else {
        toast.error(res.error ?? "Failed to reconcile payroll payments");
      }
    } catch (e: any) {
      toast.error(e?.message || "Failed to reconcile payroll payments");
    } finally {
      setReconciling(false);
    }
  };

  const rows: PayrollRecord[] = data?.data ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  const summary = data?.summary ?? ({} as PayrollSummary);

  // Draft rows on the current page are the only ones eligible for bulk approve.
  const draftIdsOnPage = useMemo(
    () => rows.filter((r) => r.status === "DRAFT").map((r) => r.id),
    [rows]
  );
  const selectedDraftCount = useMemo(
    () => rows.filter((r) => selectedIds.has(r.id) && r.status === "DRAFT").length,
    [rows, selectedIds]
  );

  const toggleExpand = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const allDraftsSelected = draftIdsOnPage.length > 0 && draftIdsOnPage.every((id) => selectedIds.has(id));
  const toggleSelectAllDrafts = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (draftIdsOnPage.every((id) => next.has(id))) {
        draftIdsOnPage.forEach((id) => next.delete(id));
      } else {
        draftIdsOnPage.forEach((id) => next.add(id));
      }
      return next;
    });
  }, [draftIdsOnPage]);

  const handleBulkApprove = useCallback(async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await payrollApi.bulkApprove(ids);
      if (res.success && res.data) {
        const { approved, skipped, failed } = res.data;
        const parts: string[] = [];
        if (approved) parts.push(`${approved} approved`);
        if (skipped) parts.push(`${skipped} skipped (not draft)`);
        if (failed.length) parts.push(`${failed.length} failed`);
        const msg = parts.join(", ") || "Nothing to approve";
        if (failed.length) toast.warning(msg);
        else toast.success(msg);
        setSelectedIds(new Set());
        await load();
      } else {
        toast.error(res.error ?? "Failed to approve payrolls");
      }
    } catch (e: any) {
      toast.error(e?.message || "Failed to approve payrolls");
    } finally {
      setBulkBusy(false);
      setBulkConfirmOpen(false);
    }
  }, [selectedIds, load]);

  const exportFilters = useMemo<PayrollListParams>(
    () => ({
      status: filters.status || undefined,
      paymentState: filters.paymentState || undefined,
      search: debouncedSearch || undefined,
      periodStart: filters.dateFrom || undefined,
      periodEnd: filters.dateTo || undefined,
      department: filters.department || undefined,
      walletId: filters.walletId || undefined,
      type: filters.type || undefined,
      minNetMinor: parseMinor(filters.minNet),
      maxNetMinor: parseMinor(filters.maxNet),
      sort: sorting[0] ? SORT_COLUMN_MAP[sorting[0].id] ?? "period" : "period",
      dir: sorting[0]?.desc === false ? "asc" : "desc",
    }),
    [filters, debouncedSearch, sorting]
  );

  const pageNumbers = useMemo(() => {
    const pages: number[] = [];
    const current = page;
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      if (current > 3) pages.push(-1);
      for (let i = Math.max(2, current - 1); i <= Math.min(totalPages - 1, current + 1); i++) {
        pages.push(i);
      }
      if (current < totalPages - 2) pages.push(-1);
      pages.push(totalPages);
    }
    return pages;
  }, [totalPages, page]);

  async function handleInlineSave(
    payrollId: string,
    lineId: string,
    field: string,
    value: number | boolean | string
  ) {
    setSavingLineId(lineId);
    try {
      const body: UpdatePayrollLineBody = { lineId, [field]: value };
      const res = await payrollApi.updateLine(payrollId, body);
      if (res.success) {
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            data: prev.data.map((p) =>
              p.id === payrollId ? { ...p, lines: res.data.lines, wallet: res.data.wallet ?? p.wallet } : p
            ),
          };
        });
      } else {
        toast.error(res.error || "Update failed");
      }
    } catch (e: any) {
      toast.error(e?.message || "Update failed");
    } finally {
      setSavingLineId(null);
    }
  }

  // Inline numeric editor shared by every editable money/hours cell.
  const renderNumberEditor = (
    record: PayrollRecord,
    field: keyof import("@/components/payroll/payroll-page-types").PayrollLineView & string,
    opts: { step?: number; minorField: boolean; width?: string } = { minorField: true }
  ) => {
    const line = record.lines?.[0];
    if (!line) return <span className="font-mono">—</span>;
    const raw = (line as unknown as Record<string, number>)[field] ?? 0;
    const defaultValue = opts.minorField ? raw / 100 : raw;
    const isEditable = isPayrollEditable(record.status);
    if (editMode && isEditable) {
      return (
        <div className="flex items-center gap-1">
          <Input
            type="number"
            min={0}
            step={opts.step ?? 1}
            defaultValue={defaultValue}
            className={cn("h-7 text-xs font-mono", opts.width ?? "w-20")}
            disabled={savingLineId === line.id}
            onBlur={(e) => {
              const val = parseFloat(e.target.value);
              const next = isNaN(val) ? 0 : Math.max(opts.minorField ? 0 : -Infinity, val);
              if (next !== defaultValue) {
                handleInlineSave(record.id, line.id, field, next);
              }
            }}
          />
          {savingLineId === line.id && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
        </div>
      );
    }
    return <span className="font-mono tabular-nums">{opts.minorField ? formatMinor(raw, line.currency) : raw}</span>;
  };

  const columns = useMemo<ColumnDef<PayrollRecord>[]>(
    () => [
      {
        id: "expand",
        header: () => <span className="sr-only">Expand</span>,
        enableSorting: false,
        size: 36,
        cell: ({ row }) => {
          const open = expanded.has(row.original.id);
          return (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label={open ? "Collapse details" : "Expand details"}
              aria-expanded={open}
              onClick={(e) => {
                e.stopPropagation();
                toggleExpand(row.original.id);
              }}
            >
              <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
            </Button>
          );
        },
      },
      ...(canManage
        ? [
            {
              id: "select" as const,
              header: () =>
                draftIdsOnPage.length > 0 ? (
                  <Checkbox
                    checked={allDraftsSelected}
                    onCheckedChange={toggleSelectAllDrafts}
                    aria-label="Select all drafts on this page"
                  />
                ) : null,
              enableSorting: false,
              size: 40,
              cell: ({ row }: { row: { original: PayrollRecord } }) =>
                row.original.status === "DRAFT" ? (
                  <div onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={selectedIds.has(row.original.id)}
                      onCheckedChange={() => toggleSelect(row.original.id)}
                      aria-label={`Select ${row.original.employee?.fullName ?? "payroll"}`}
                    />
                  </div>
                ) : null,
            },
          ]
        : []),
      {
        id: "period",
        accessorFn: (row) => row.periodStart,
        header: ({ column }) => <SortableHeader column={column}>Period</SortableHeader>,
        cell: ({ row }) => (
          <div className="whitespace-nowrap">
            <span className="text-sm">
              {fmtDate(row.original.periodStart)} → {fmtDate(row.original.periodEnd)}
            </span>
            {row.original.daysPerMonth && (
              <span className="ml-1.5 text-[11px] text-muted-foreground">/{row.original.daysPerMonth}d</span>
            )}
            {row.original.type === "FINAL_SETTLEMENT" && (
              <Badge
                variant="outline"
                className="ml-2 border-amber-500 text-amber-600 dark:text-amber-400"
              >
                {PAYROLL_TYPE_LABELS.FINAL_SETTLEMENT}
              </Badge>
            )}
          </div>
        ),
      },
      {
        id: "employee",
        accessorFn: (row) => row.employee?.fullName ?? "",
        header: ({ column }) => <SortableHeader column={column}>Employee</SortableHeader>,
        cell: ({ row }) => {
          const emp = row.original.employee;
          return (
            <div className="flex min-w-0 items-center gap-2.5">
              <EmployeeAvatar name={emp?.fullName ?? "?"} size="sm" />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{emp?.fullName ?? "—"}</p>
                {emp?.employeeNumber && (
                  <p className="truncate font-mono text-xs text-muted-foreground">{emp.employeeNumber}</p>
                )}
              </div>
            </div>
          );
        },
        size: 200,
      },
      {
        id: "overtime",
        accessorFn: (row) => row.lines?.[0]?.overtimeHours ?? 0,
        header: () => <PlainHeader>OT Hours</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => renderNumberEditor(row.original, "overtimeHours", { minorField: false, step: 0.5 }),
      },
      {
        id: "gross",
        accessorFn: (row) => row.lines?.[0]?.grossPayMinor ?? 0,
        header: () => <PlainHeader>Gross</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          const deducted = line?.adjustmentsDeductedMinor ?? 0;
          const earned = line?.adjustmentsEarnedMinor ?? 0;
          return (
            <div className="leading-tight">
              <span className="font-mono text-sm tabular-nums">
                {line ? formatMinor(line.grossPayMinor ?? line.netPayMinor, line.currency) : "—"}
              </span>
              {(deducted > 0 || earned > 0) && (
                <div
                  className="text-[11px] text-muted-foreground whitespace-nowrap"
                  title="Manual payroll adjustments applied inside gross"
                >
                  Adj:{" "}
                  {deducted > 0 ? `−${formatMinor(deducted)}` : ""}
                  {deducted > 0 && earned > 0 ? " / " : ""}
                  {earned > 0 ? `+${formatMinor(earned)}` : ""}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: "expenses",
        accessorFn: (row) => row.lines?.[0]?.expensesPaidMinor ?? 0,
        header: () => <PlainHeader>Expenses</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          return (
            <span className="font-mono text-sm tabular-nums" title="Employee-paid expenses are reimbursed separately from salary">
              {line ? formatMinor(line.expensesPaidMinor ?? 0) : "—"}
            </span>
          );
        },
      },
      {
        id: "allowances",
        accessorFn: (row) => row.lines?.[0]?.allowancesMinor ?? 0,
        header: () => <PlainHeader>Allowances</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => renderNumberEditor(row.original, "allowancesMinor"),
      },
      {
        id: "bonuses",
        accessorFn: (row) => row.lines?.[0]?.bonusesMinor ?? 0,
        header: () => <PlainHeader>Bonuses</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => renderNumberEditor(row.original, "bonusesMinor"),
      },
      {
        id: "extraDaysPay",
        accessorFn: (row) => row.lines?.[0]?.extraDaysPayMinor ?? 0,
        header: () => <PlainHeader>Extra Day Pay</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          const extraDays = line?.extraDays ?? 0;
          return (
            <div className="leading-tight">
              {renderNumberEditor(row.original, "extraDaysPayMinor")}
              {extraDays > 0 && !(editMode && isPayrollEditable(row.original.status)) && (
                <div
                  className="text-[11px] text-muted-foreground"
                  title="Worked days beyond the payroll's month base, from approved attendance"
                >
                  {extraDays % 1 === 0 ? extraDays : extraDays.toFixed(1)} extra day(s)
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: "deductions",
        accessorFn: (row) => row.lines?.[0]?.deductionsMinor ?? 0,
        header: () => <PlainHeader>Deductions</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => renderNumberEditor(row.original, "deductionsMinor"),
      },
      {
        id: "received",
        accessorFn: (row) => row.lines?.[0]?.amountAlreadyReceivedMinor ?? 0,
        header: () => <PlainHeader>Already Received</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          return (
            <span className="font-mono text-sm tabular-nums">
              {line ? formatMinor(line.amountAlreadyReceivedMinor ?? 0) : "—"}
            </span>
          );
        },
      },
      {
        id: "prevDebt",
        accessorFn: (row) => row.lines?.[0]?.previousDebtMinor ?? 0,
        header: () => <PlainHeader>Prev Debt</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          const prevDebt = line?.previousDebtMinor ?? 0;
          const prevDeducted = line?.previousAdjustmentsDeductedMinor ?? 0;
          const prevEarned = line?.previousAdjustmentsEarnedMinor ?? 0;
          return (
            <div className="leading-tight">
              <span className="font-mono text-sm tabular-nums">
                {prevDebt === 0 ? "—" : formatMinor(prevDebt)}
              </span>
              {(prevDeducted > 0 || prevEarned > 0) && (
                <div
                  className="text-[11px] text-muted-foreground whitespace-nowrap"
                  title="Advance-edit adjustment already itemised inside previous debt"
                >
                  Adj:{" "}
                  {prevDeducted > 0 ? `−${formatMinor(prevDeducted)}` : ""}
                  {prevDeducted > 0 && prevEarned > 0 ? " / " : ""}
                  {prevEarned > 0 ? `+${formatMinor(prevEarned)}` : ""}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: "loanDeduction",
        accessorFn: (row) => row.lines?.[0]?.loanDeductionMinor ?? 0,
        header: () => <PlainHeader>Loan Repayment</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          const loanDeduction = line?.loanDeductionMinor ?? 0;
          if (editMode && isPayrollEditable(row.original.status)) {
            return renderNumberEditor(row.original, "loanDeductionMinor");
          }
          return (
            <span className="font-mono text-sm tabular-nums">
              {loanDeduction === 0 ? "—" : formatMinor(loanDeduction)}
            </span>
          );
        },
      },
      {
        id: "netPayable",
        accessorFn: (row) => row.lines?.[0]?.netPayableMinor ?? 0,
        header: () => <PlainHeader>Net Payable</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          if (editMode && isPayrollEditable(row.original.status)) {
            return renderNumberEditor(row.original, "netPayableMinor", { minorField: true, width: "w-24" });
          }
          return (
            <span className="font-mono text-sm font-semibold tabular-nums">
              {line ? formatMinor(line.netPayableMinor ?? line.netPayMinor) : "—"}
            </span>
          );
        },
      },
      {
        id: "remainingDebt",
        accessorFn: (row) => row.lines?.[0]?.remainingEmployeeDebtMinor ?? 0,
        header: () => <PlainHeader>Remaining Debt</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          const remaining = line?.remainingEmployeeDebtMinor ?? 0;
          if (editMode && isPayrollEditable(row.original.status)) {
            return renderNumberEditor(row.original, "remainingEmployeeDebtMinor", { minorField: true, width: "w-24" });
          }
          return (
            <span className="font-mono text-sm tabular-nums">
              {remaining === 0 ? "—" : formatMinor(remaining)}
            </span>
          );
        },
      },
      {
        id: "payment",
        accessorFn: (row) => row.status,
        header: ({ column }) => <SortableHeader column={column}>Payment</SortableHeader>,
        cell: ({ row }) => {
          const line = row.original.lines?.[0];
          return (
            <PaymentStateBadge
              status={row.original.status}
              netPayMinor={Math.max(line?.netPayMinor ?? 0, 0)}
              paidMinor={row.original.totalPaidMinor ?? 0}
              paymentMethod={line?.paymentMethod}
            />
          );
        },
      },
      {
        id: "wallet",
        accessorFn: (row) => row.wallet?.name ?? "",
        header: () => <PlainHeader>Wallet</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => {
          const isEditable = isPayrollEditable(row.original.status);
          if (editMode && isEditable) {
            return (
              <Select
                value={row.original.walletId ?? ""}
                onValueChange={(val) => handleInlineSave(row.original.id, row.original.lines?.[0]?.id ?? "", "walletId", val)}
              >
                <SelectTrigger className="h-7 w-36 text-xs">
                  <SelectValue placeholder="Cash / no wallet" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="no-wallet">No wallet</SelectItem>
                  {wallets.map((w) => (
                    <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            );
          }
          return (
            <span className="text-sm text-muted-foreground">
              {row.original.wallet?.name ?? "—"}
            </span>
          );
        },
      },
      {
        id: "approvedBy",
        accessorFn: (row) => row.approvedBy?.name ?? row.createdBy?.name ?? "",
        header: () => <PlainHeader>By</PlainHeader>,
        enableSorting: false,
        cell: ({ row }) => (
          <span className="text-sm text-muted-foreground">
            {row.original.approvedBy?.name ?? row.original.createdBy?.name ?? "—"}
          </span>
        ),
      },
      ...(canManage
        ? [
            {
              id: "actions" as const,
              header: () => <PlainHeader>Actions</PlainHeader>,
              cell: ({ row }: { row: { original: PayrollRecord } }) => (
                <div onClick={(e) => e.stopPropagation()}>
                  <PayrollActions
                    payrollId={row.original.id}
                    employeeId={row.original.employeeId}
                    status={row.original.status}
                    defaultWalletId={row.original.walletId ?? undefined}
                    netPayMinor={row.original.lines?.[0]?.netPayMinor ?? 0}
                    totalPaidMinor={row.original.totalPaidMinor ?? 0}
                    onChanged={load}
                  />
                </div>
              ),
              enableSorting: false,
              size: 56,
            },
          ]
        : []),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canManage, load, editMode, savingLineId, wallets, expanded, selectedIds, draftIdsOnPage, allDraftsSelected, toggleExpand, toggleSelect, toggleSelectAllDrafts]
  );

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, columnVisibility: columnVisibility as VisibilityState },
    onSortingChange: (updater) => {
      const next = typeof updater === "function" ? updater(sorting) : updater;
      patchView({ sorting: next, page: 1 });
    },
    onColumnVisibilityChange: (updater) => {
      const next =
        typeof updater === "function" ? updater(columnVisibility) : updater;
      patchView({ columnVisibility: next as Record<string, boolean> });
    },
    getCoreRowModel: getCoreRowModel(),
    manualPagination: true,
    manualSorting: true,
  });

  if (!canView) return null;

  const startIndex = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIndex = Math.min(page * pageSize, total);
  const activePreset = matchPreset(columnVisibility);

  const applyPreset = (hidden: string[]) => {
    const map: Record<string, boolean> = {};
    for (const opt of PAYROLL_COLUMN_OPTIONS) map[opt.id] = !hidden.includes(opt.id);
    patchView({ columnVisibility: map });
  };

  const summaryTiles: {
    label: string;
    value: string;
    icon: typeof Wallet;
    tone?: "emerald" | "sky" | "violet" | "amber" | "rose" | "slate";
    hint?: string;
    highlight?: boolean;
  }[] = [
    { label: "Total Payable", value: formatMinor(summary.totalPayableMinor ?? 0), icon: Banknote, tone: "emerald" },
    { label: "Paid", value: formatMinor(summary.totalPaidMinor ?? 0), icon: CheckCheck, tone: "sky" },
    {
      label: "Remaining to Pay",
      value: formatMinor(summary.totalOutstandingMinor ?? 0),
      icon: AlertTriangle,
      tone: "amber",
      highlight: true,
    },
    { label: "Total Gross", value: formatMinor(summary.totalGrossMinor ?? 0), icon: Receipt, tone: "violet" },
    { label: "Expenses", value: formatMinor(summary.totalExpensesMinor ?? 0), icon: Wallet, tone: "slate" },
    { label: "Already Received", value: formatMinor(summary.totalAlreadyReceivedMinor ?? 0), icon: PiggyBank, tone: "emerald" },
  ];

  // Only surface employee debt when someone actually owes the company (an
  // advance larger than their salary); otherwise it just reads as a misleading
  // 0.00 next to the salary figures.
  if ((summary.totalRemainingDebtMinor ?? 0) > 0) {
    summaryTiles.push({
      label: "Employee owes (advances)",
      value: formatMinor(summary.totalRemainingDebtMinor),
      icon: AlertTriangle,
      tone: "rose",
    });
  }

  // Skeleton loading for initial load
  if (loading && rows.length === 0) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Skeleton className="h-6 w-6 rounded" />
              <Skeleton className="h-8 w-32" />
            </div>
            <Skeleton className="h-4 w-64 mt-2" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 w-40" />
            <Skeleton className="h-9 w-24" />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <Panel title="Payroll Records" icon={Wallet}>
          <div className="space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-8 w-8 rounded-full" />
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-4 w-20" />
                <Skeleton className="h-5 w-24 rounded-full" />
              </div>
            ))}
          </div>
        </Panel>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Wallet className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            Payroll
          </h1>
          <p className="text-muted-foreground mt-1">
            Generate, approve, and track employee payroll records
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <Button
              onClick={() => setGenerateOpen(true)}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <Plus className="mr-2 h-4 w-4" />
              Generate Payroll
            </Button>
          )}
          {canManage && (
            <Button variant="outline" onClick={() => setAdjustmentOpen(true)}>
              <SlidersHorizontal className="mr-2 h-4 w-4" />
              Adjustment
            </Button>
          )}
          {canManage && (
            <Button
              variant="outline"
              onClick={() => setReconcileOpen(true)}
              disabled={reconciling}
              title="Mark payrolls paid / partially paid from their linked salary expenses (no new transactions)"
            >
              {reconciling ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-2 h-4 w-4" />
              )}
              Sync Payments
            </Button>
          )}
          <PayrollExportDropdown filters={exportFilters} />
        </div>
      </div>

      {/* KPI band — totals across every record matching the filters */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-medium">Filtered totals</span>
          <span className="text-muted-foreground">
            · {total} record{total === 1 ? "" : "s"} · {summary.paidLines ?? 0} paid ·{" "}
            {summary.unpaidLines ?? 0} unpaid
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          {summaryTiles.map((t) => (
            <StatTile
              key={t.label}
              label={t.label}
              value={t.value}
              icon={t.icon}
              tone={t.tone}
              hint={t.hint}
              className={t.highlight ? "ring-1 ring-emerald-500/40" : undefined}
            />
          ))}
        </div>
      </div>

      {/* Toolbar: search + filters + column presets */}
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-3 shadow-sm">
        <PayrollFiltersBar
          filters={filters}
          onChange={patchFilters}
          onReset={resetFilters}
          wallets={wallets}
          columnOptions={PAYROLL_COLUMN_OPTIONS.map((c) => ({ id: c.id, label: c.label }))}
          columnVisibility={columnVisibility}
          onToggleColumn={(id) =>
            patchView({
              columnVisibility: {
                ...columnVisibility,
                [id]: columnVisibility[id] === false ? true : false,
              },
            })
          }
          onShowAllColumns={() => patchView({ columnVisibility: {} })}
        />
        {/* Column preset quick-select */}
        <div className="flex flex-wrap items-center gap-1.5 border-t pt-2.5">
          <span className="mr-1 text-xs font-medium text-muted-foreground">Columns:</span>
          {COLUMN_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => applyPreset(preset.hidden)}
              aria-pressed={activePreset === preset.key}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                activePreset === preset.key
                  ? "bg-emerald-600 text-white"
                  : "border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              {preset.label}
            </button>
          ))}
          {editMode && (
            <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
              <Loader2 className="h-3 w-3" /> Auto-refresh paused while editing
            </span>
          )}
        </div>
      </div>

      {/* Bulk action bar */}
      {canManage && selectedDraftCount > 0 && (
        <div className="sticky bottom-4 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 shadow-lg dark:border-emerald-800 dark:bg-emerald-950/70">
          <span className="ml-1 text-sm font-semibold">
            {selectedDraftCount} draft{selectedDraftCount === 1 ? "" : "s"} selected
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              className="bg-emerald-600 text-white hover:bg-emerald-700"
              onClick={() => setBulkConfirmOpen(true)}
              disabled={bulkBusy}
            >
              {bulkBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCheck className="mr-2 h-4 w-4" />}
              Approve selected
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())} className="text-muted-foreground">
              <X className="mr-1 h-4 w-4" />
              Clear
            </Button>
          </div>
        </div>
      )}

      {/* Table */}
      <Panel title="Payroll Records" icon={Wallet} bodyClassName="p-0">
        {/* Edit Mode toggle */}
        {canManage && (
          <div className="flex items-center gap-2 border-b px-4 py-2.5">
            <Switch id="edit-mode" checked={editMode} onCheckedChange={setEditMode} />
            <Label htmlFor="edit-mode" className="cursor-pointer text-sm font-medium">
              Edit Mode
            </Label>
            {editMode && (
              <span className="ml-2 text-xs text-muted-foreground">
                Click any field in an open row to edit (paid rows are locked)
              </span>
            )}
          </div>
        )}

        {rows.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title="No payroll records"
            description={
              total === 0 && !loading
                ? "Try adjusting your search or filters, or generate a payroll draft to get started."
                : "Loading payroll records…"
            }
          />
        ) : (
          <div className="relative overflow-x-auto">
            <Table className="min-w-[1100px]">
              <TableHeader className="sticky top-0 z-10 bg-muted/60 backdrop-blur">
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow key={headerGroup.id} className="border-b hover:bg-transparent">
                    {headerGroup.headers.map((header) => (
                      <TableHead
                        key={header.id}
                        style={{ width: header.getSize() !== 150 ? header.getSize() : undefined }}
                        className="h-10 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                      >
                        {header.isPlaceholder
                          ? null
                          : flexRender(header.column.columnDef.header, header.getContext())}
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => {
                  const isOpen = expanded.has(row.original.id);
                  const isSelected = selectedIds.has(row.original.id);
                  return (
                    <React.Fragment key={row.id}>
                      <TableRow
                        data-state={isSelected ? "selected" : undefined}
                        onClick={() => toggleExpand(row.original.id)}
                        className={cn(
                          "cursor-pointer border-b-0 transition-colors last:border-0 hover:bg-muted/60",
                          isSelected && "bg-emerald-50/60 dark:bg-emerald-950/30",
                          editMode && isPayrollEditable(row.original.status) && "bg-sky-50/40 dark:bg-sky-950/20"
                        )}
                      >
                        {row.getVisibleCells().map((cell) => (
                          <TableCell key={cell.id} className="py-2.5 align-middle">
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </TableCell>
                        ))}
                      </TableRow>
                      {isOpen && (
                        <TableRow className="hover:bg-transparent">
                          <TableCell colSpan={row.getVisibleCells().length} className="p-0">
                            <PayrollRowDetails record={row.original} />
                          </TableCell>
                        </TableRow>
                      )}
                    </React.Fragment>
                  );
                })}
              </TableBody>
            </Table>
            {/* Updating indicator */}
            {loading && rows.length > 0 && (
              <div className="pointer-events-none absolute right-3 top-3 flex items-center gap-1.5 rounded-full border bg-background/90 px-2.5 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur">
                <Loader2 className="h-3 w-3 animate-spin text-emerald-600" />
                Updating…
              </div>
            )}
          </div>
        )}
      </Panel>

      {/* Pagination */}
      {total > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="text-sm text-muted-foreground">
            Showing <span className="font-medium text-foreground">{startIndex}</span> to{" "}
            <span className="font-medium text-foreground">{endIndex}</span> of{" "}
            <span className="font-medium text-foreground">{total}</span> results
          </div>
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">Rows:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  patchView({ pageSize: Number(e.target.value), page: 1 });
                }}
                className="h-8 rounded-md border bg-transparent px-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
              >
                {PAGE_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                onClick={() => patchView({ page: Math.max(1, page - 1) })}
                disabled={page <= 1}
                aria-label="Previous page"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              {pageNumbers.map((pg, idx) =>
                pg === -1 ? (
                  <span key={`ellipsis-${idx}`} className="px-2 text-muted-foreground">
                    …
                  </span>
                ) : (
                  <Button
                    key={pg}
                    variant={pg === page ? "default" : "outline"}
                    size="icon"
                    className={cn("h-8 w-8", pg === page && "bg-emerald-600 text-white hover:bg-emerald-700")}
                    onClick={() => patchView({ page: pg })}
                    aria-current={pg === page ? "page" : undefined}
                  >
                    {pg}
                  </Button>
                )
              )}
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                onClick={() => patchView({ page: Math.min(totalPages, page + 1) })}
                disabled={page >= totalPages}
                aria-label="Next page"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      )}

      <PayrollGenerateDialog
        open={generateOpen}
        onOpenChange={setGenerateOpen}
        scopeLabel="all active employees"
        onGenerated={() => {
          patchView({ page: 1 });
          load();
        }}
      />

      <PayrollAdjustmentDialog
        open={adjustmentOpen}
        onOpenChange={setAdjustmentOpen}
        onCreated={() => load()}
      />

      <ConfirmDialog
        open={reconcileOpen}
        onOpenChange={setReconcileOpen}
        title="Sync payments from expenses"
        description="Payrolls marked Approved or Partially Paid will be updated to Paid / Partially Paid based on their approved SALARY expenses. No payment, cash, expense or accounting transactions are created."
        confirmText={reconciling ? "Syncing..." : "Sync payments"}
        onConfirm={handleReconcile}
      />

      <ConfirmDialog
        open={bulkConfirmOpen}
        onOpenChange={setBulkConfirmOpen}
        title="Approve selected payrolls"
        description={`This approves ${selectedDraftCount} draft payroll${selectedDraftCount === 1 ? "" : "s"}, refreshing attendance, adjustments and loan figures for each. No payments are created. This matches approving them one by one.`}
        confirmText={bulkBusy ? "Approving..." : "Approve"}
        onConfirm={handleBulkApprove}
      />
    </div>
  );
}
