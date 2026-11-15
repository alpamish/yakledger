'use client';

import * as React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CheckCircle2, XCircle, Loader2, Inbox, ExternalLink } from 'lucide-react';
import ExpenseDetailModal from '@/components/expense/expense-detail-modal';
import type { Expense } from '@/types/expense';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { approvalsApi, expensesApi } from '@/services/api';
import { usePermissions } from '@/hooks/use-permissions';
import { emitRefresh } from '@/lib/live-refresh';
import type { ApprovalItem, ApprovalStatus } from '@/types/expense';

const PAGE_SIZE = 50;

const ENTITY_LABELS: Record<string, string> = {
  expense: 'Expense',
  timesheet: 'Timesheet',
  fuelUsage: 'Fuel Usage',
  cashTransaction: 'Cash Transaction',
  transfer: 'Transfer',
  attendance: 'Attendance',
  assetLog: 'Asset Log',
  loan: 'Loan',
  contractorClaim: 'Contractor Claim',
};

// Entity colors come from the design-token system (see globals.css:
// --entity-*), so badges adapt to light/dark mode instead of hardcoding hex.
const ENTITY_COLORS: Record<string, string> = {
  expense: 'var(--entity-expense)',
  timesheet: 'var(--entity-timesheet)',
  fuelUsage: 'var(--entity-fuel-usage)',
  cashTransaction: 'var(--entity-cash-transaction)',
  transfer: 'var(--entity-transfer)',
  attendance: 'var(--entity-attendance)',
  assetLog: 'var(--entity-asset-log)',
  loan: 'var(--entity-loan)',
  contractorClaim: 'var(--entity-contractor-claim)',
};

function formatAmount(value?: number): string {
  if (value === undefined) return '';
  return value.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

export function ApprovalsPage() {
  const t = useTranslations('approvals');
  const tCommon = useTranslations('common');
  const { canApprove, hasPermission } = usePermissions();
  const [status, setStatus] = useState<ApprovalStatus>('PENDING');
  const [entity, setEntity] = useState<string>('all');
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [actingId, setActingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkApproving, setBulkApproving] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailExpense, setDetailExpense] = useState<Expense | null>(null);
  const [detailLoading, setDetailLoading] = useState<string | null>(null);

  const canApproveAny = canApprove('expenses') || canApprove('timesheets') || canApprove('fuelUsage') || canApprove('cashAdvance') || canApprove('employees') || canApprove('assets') || hasPermission('contractors:claims:approve');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await approvalsApi.getAll({ status, entity: entity === 'all' ? undefined : entity, page, pageSize: PAGE_SIZE });
      setItems(res.data?.items ?? []);
      setCounts(res.data?.counts ?? {});
      setTotal(res.data?.total ?? 0);
      setTotalPages(res.data?.totalPages ?? 1);
    } catch {
      toast.error(t('toast.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [status, entity, page, t]);

  useEffect(() => {
    load();
  }, [load]);

  const changeEntity = (key: string) => {
    setEntity(key);
    setPage(1);
  };

  const changeStatus = (value: ApprovalStatus) => {
    setStatus(value);
    setPage(1);
    setSelected(new Set());
  };

  const entityTabs = useMemo(() => {
    const tabs: { key: string; label: string; count: number }[] = [
      { key: 'all', label: t('entities.all'), count: Object.values(counts).reduce((a, b) => a + b, 0) },
    ];
    for (const key of ['expense', 'timesheet', 'fuelUsage', 'cashTransaction', 'transfer', 'attendance', 'assetLog', 'loan', 'contractorClaim']) {
      // Prefer the localized label; fall back to the English map if a key is missing.
      const label = t.has(`entities.${key}`) ? t(`entities.${key}`) : (ENTITY_LABELS[key] ?? key);
      tabs.push({ key, label, count: counts[key] ?? 0 });
    }
    return tabs;
  }, [counts, t]);

  const handleAction = useCallback(async (item: ApprovalItem, action: 'approve' | 'reject') => {
    setActingId(`${action}:${item.entity}:${item.id}`);
    try {
      if (action === 'approve') {
        await approvalsApi.approve(item.entity, item.id);
        toast.success(t('toast.approved'));
      } else {
        await approvalsApi.reject(item.entity, item.id);
        toast.success(t('toast.rejected'));
      }
      load();
      emitRefresh();
    } catch {
      toast.error(action === 'approve' ? t('toast.approveFailed') : t('toast.rejectFailed'));
    } finally {
      setActingId(null);
    }
  }, [load, t]);

  const toggleSelect = (item: ApprovalItem) => {
    const key = `${item.entity}:${item.id}`;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelected((prev) => {
      const keys = items.map((i) => `${i.entity}:${i.id}`);
      const allSelected = keys.length > 0 && keys.every((k) => prev.has(k));
      if (allSelected) return new Set();
      return new Set(keys);
    });
  };

  const handleBulkApprove = async () => {
    const bulkItems = Array.from(selected).map((key) => {
      const idx = key.indexOf(':');
      return { entity: key.slice(0, idx), id: key.slice(idx + 1) };
    });
    if (bulkItems.length === 0) return;

    setBulkApproving(true);
    try {
      const res = await approvalsApi.approveMany(bulkItems);
      const { approved, skipped } = res.data ?? { approved: 0, skipped: 0 };
      toast.success(
        skipped > 0 ? t('toast.bulkApprovedSkipped', { approved, skipped }) : t('toast.bulkApproved', { approved }),
      );
      setSelected(new Set());
      load();
      emitRefresh();
    } catch {
      toast.error(t('toast.bulkApproveFailed'));
    } finally {
      setBulkApproving(false);
    }
  };

  const handleRowClick = useCallback(async (item: ApprovalItem) => {
    if (item.entity !== 'expense') return;
    const key = `${item.entity}:${item.id}`;
    setDetailLoading(key);
    setDetailOpen(true);
    try {
      const res = await expensesApi.getById(item.id);
      if (res.data) {
        setDetailExpense(res.data);
      } else {
        setDetailOpen(false);
        toast.error(t('toast.expenseNotFound'));
      }
    } catch {
      setDetailOpen(false);
      toast.error(t('toast.expenseLoadFailed'));
    } finally {
      setDetailLoading(null);
    }
  }, [t]);

  if (!canApproveAny) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-center">
        <Inbox className="h-12 w-12 text-muted-foreground mb-4" />
        <p className="text-muted-foreground">{t('noPermission')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 font-vazirmatn">
      <div>
        <h1 className="text-2xl font-bold">{t('title')}</h1>
        <p className="text-muted-foreground text-sm">
          {t('subtitle')}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {entityTabs.map((tab) => (
          <Button
            key={tab.key}
            variant={entity === tab.key ? 'default' : 'outline'}
            size="sm"
            onClick={() => changeEntity(tab.key)}
            className={entity === tab.key ? 'bg-emerald-600 hover:bg-emerald-700' : ''}
          >
            {tab.label}
            <span className="ml-1 rounded-full px-1.5 text-xs">
              {tab.count}
            </span>
          </Button>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <Select value={status} onValueChange={(v) => changeStatus(v as ApprovalStatus)}>
          <SelectTrigger className="w-[160px]">
            <SelectValue placeholder={t('statusPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="PENDING">{t('status.PENDING')}</SelectItem>
            <SelectItem value="APPROVED">{t('status.APPROVED')}</SelectItem>
            <SelectItem value="REJECTED">{t('status.REJECTED')}</SelectItem>
          </SelectContent>
        </Select>
        {status === 'PENDING' && (
          <Button
            variant="default"
            size="sm"
            className="bg-emerald-600 hover:bg-emerald-700"
            onClick={handleBulkApprove}
            disabled={selected.size === 0 || bulkApproving}
          >
            {bulkApproving ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <CheckCircle2 className="h-3.5 w-3.5 mr-1" />}
            {t('approveSelected', { count: selected.size })}
          </Button>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            {status === 'PENDING' ? t('pendingTitle') : status === 'APPROVED' ? t('approvedTitle') : t('rejectedTitle')}
          </CardTitle>
          <CardDescription>
            {t('recordCount', { count: total })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <CheckCircle2 className="h-10 w-10 text-emerald-500 mb-3" />
              <p className="text-muted-foreground">{t('noRecords')}</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    {status === 'PENDING' && (
                      <TableHead className="w-10">
                        <Checkbox
                          checked={items.length > 0 && items.every((i) => selected.has(`${i.entity}:${i.id}`))}
                          onCheckedChange={toggleSelectAll}
                        />
                      </TableHead>
                    )}
                    <TableHead>{t('table.type')}</TableHead>
                    <TableHead>{t('table.details')}</TableHead>
                    <TableHead>{t('table.amount')}</TableHead>
                    <TableHead>{t('table.hours')}</TableHead>
                    <TableHead>{t('table.date')}</TableHead>
                    <TableHead>{t('table.submittedBy')}</TableHead>
                    {status === 'REJECTED' && <TableHead>{t('table.note')}</TableHead>}
                    {status === 'PENDING' && <TableHead className="text-right">{t('table.actions')}</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => {
                    const isExpense = item.entity === 'expense';
                    const rowKey = `${item.entity}:${item.id}`;
                    const isLoading = detailLoading === rowKey;
                    return (
                    <TableRow
                      key={rowKey}
                      className={isExpense ? 'cursor-pointer hover:bg-muted/50' : ''}
                      onClick={isExpense ? () => handleRowClick(item) : undefined}
                    >
                      {status === 'PENDING' && (
                        <TableCell>
                          <Checkbox
                            checked={selected.has(`${item.entity}:${item.id}`)}
                            onCheckedChange={() => toggleSelect(item)}
                          />
                        </TableCell>
                      )}
                      <TableCell>
                        <Badge
                          variant="outline"
                          className="gap-1"
                          style={{
                            borderColor: `color-mix(in srgb, ${ENTITY_COLORS[item.entity]} 25%, transparent)`,
                            color: ENTITY_COLORS[item.entity],
                          }}
                        >
                          <span className="size-2 rounded-full inline-block" style={{ backgroundColor: ENTITY_COLORS[item.entity] }} />
                          {t.has(`entities.${item.entity}`) ? t(`entities.${item.entity}`) : (ENTITY_LABELS[item.entity] ?? item.entity)}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-[300px] truncate">
                        {isLoading ? (
                          <span className="flex items-center gap-1.5 text-muted-foreground">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {tCommon('loading')}
                          </span>
                        ) : (
                          <span className="flex items-center gap-1.5">
                            {item.summary}
                            {isExpense && <ExternalLink className="h-3 w-3 text-muted-foreground/50 shrink-0" />}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>{formatAmount(item.amount)}</TableCell>
                      <TableCell>{item.totalHours !== undefined ? `${item.totalHours} h` : '—'}</TableCell>
                      <TableCell>{item.date ? new Date(item.date).toLocaleDateString() : '—'}</TableCell>
                      <TableCell>{item.createdBy?.name ?? 'Unknown'}</TableCell>
                      {status === 'REJECTED' && (
                        <TableCell>{item.approvalNote ?? '—'}</TableCell>
                      )}
                      {status === 'PENDING' && (
                        <TableCell className="text-right space-x-2">
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-primary hover:bg-primary/10 border-primary/30"
                            onClick={() => handleAction(item, 'approve')}
                            disabled={actingId === `approve:${item.entity}:${item.id}`}
                          >
                            {actingId === `approve:${item.entity}:${item.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                            {tCommon('approve')}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-destructive hover:bg-destructive/10 border-destructive/30"
                            onClick={() => handleAction(item, 'reject')}
                            disabled={actingId === `reject:${item.entity}:${item.id}`}
                          >
                            {actingId === `reject:${item.entity}:${item.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <XCircle className="h-3.5 w-3.5" />}
                            {tCommon('reject')}
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {total > PAGE_SIZE && (
            <div className="flex items-center justify-between mt-4 text-xs text-muted-foreground">
              <span>
                {t('showing', { from: (page - 1) * PAGE_SIZE + 1, to: Math.min(page * PAGE_SIZE, total), total })}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  {tCommon('previous')}
                </Button>
                <span className="px-2">
                  {page} / {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={page >= totalPages || loading}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  {tCommon('next')}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <ExpenseDetailModal
        open={detailOpen && !!detailExpense}
        onOpenChange={(o) => {
          setDetailOpen(o);
          if (!o) setDetailExpense(null);
        }}
        expense={detailExpense}
        onEdit={() => {
          setDetailOpen(false);
          setDetailExpense(null);
        }}
        onDelete={() => {
          setDetailOpen(false);
          setDetailExpense(null);
        }}
      />
    </div>
  );
}
