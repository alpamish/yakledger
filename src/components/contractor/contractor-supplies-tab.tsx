'use client';

/**
 * Contractor Supplies & Issues tab: read-only history of parts / oils / filters
 * issued to this contractor — both direct-to-contractor sales and supplies
 * issued to the machinery assigned to them — with settlement status. Issuing
 * happens from the Inventory / Machinery pages; this view only displays.
 * Server aggregates money; this component only formats.
 */
import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LoadingSpinner } from '@/components/common/loading-spinner';
import { fromMinor } from '@/lib/money';
import {
  machinerySuppliesApi,
  type MachinerySupplyListResponse,
  type SupplySettlement,
} from '@/services/inventory-api';
import { PackageSearch, Undo2 } from 'lucide-react';

const fmtMoney = (minor: number | null | undefined) =>
  minor == null
    ? '—'
    : fromMinor(minor).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (n: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(n);
const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString() : '—');

const NONE = '__all__';

const SUPPLY_TYPE_LABELS: Record<string, string> = {
  OIL: 'Oil / Lubricant',
  FILTER: 'Filter',
  SPARE_PART: 'Spare part',
  OTHER: 'Other',
};
const SETTLEMENT_BADGE: Record<string, { label: string; className: string }> = {
  NOT_APPLICABLE: { label: 'No charge', className: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
  PENDING: { label: 'Pending deduction', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  APPLIED: { label: 'Applied to claim', className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  POSTED: { label: 'Posted', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' },
  REVERSED: { label: 'Reversed', className: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' },
};

interface Props {
  contractorId: string;
  canReverse?: boolean;
}

export function ContractorSuppliesTab({ contractorId, canReverse }: Props) {
  const [list, setList] = useState<MachinerySupplyListResponse | null>(null);
  const [pending, setPending] = useState<SupplySettlement[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>(NONE);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const pageSize = 25;

  const load = useCallback(async () => {
    if (!contractorId) return;
    setLoading(true);
    try {
      const [suppliesRes, settlementsRes] = await Promise.all([
        machinerySuppliesApi.getAll({
          contractorId,
          settlementStatus: (statusFilter === NONE ? undefined : statusFilter) as never,
          page,
          pageSize,
        }),
        machinerySuppliesApi.getPendingSettlements(contractorId),
      ]);
      setList(suppliesRes.data ?? null);
      setPending(settlementsRes.data ?? []);
    } catch {
      // handled by caller's error state via empty list
    } finally {
      setLoading(false);
    }
  }, [contractorId, statusFilter, page]);

  useEffect(() => {
    load();
  }, [load]);

  const totals = (() => {
    if (!list?.aggregates) return null;
    const deducted = list.aggregates.find((a) => a.settlementMethod === 'DEDUCT_FROM_CONTRACTOR');
    const free = list.aggregates.find((a) => a.settlementMethod === 'FREE_COMPANY_SUPPLIED');
    return {
      chargedMinor: deducted?.billedMinor ?? 0,
      chargedCostMinor: deducted?.totalCostMinor ?? 0,
      chargedCount: deducted?.count ?? 0,
      freeMinor: free?.totalCostMinor ?? 0,
      freeCount: free?.count ?? 0,
    };
  })();

  const pendingAmountMinor = pending.reduce((sum, p) => sum + (p.amountMinor ?? 0), 0);

  return (
    <div className="space-y-4">
      {totals && (
        <div className="grid gap-3 sm:grid-cols-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Issues (this contractor)</CardTitle></CardHeader>
            <CardContent className="text-lg font-semibold">{list?.total ?? 0}</CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Charged to contractor</CardTitle></CardHeader>
            <CardContent className="text-lg font-semibold">
              {fmtMoney(totals.chargedMinor)} AFN <span className="text-xs text-muted-foreground">({totals.chargedCount})</span>
              <div className="text-xs font-normal text-muted-foreground">cost {fmtMoney(totals.chargedCostMinor)} AFN</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Free company supplies</CardTitle></CardHeader>
            <CardContent className="text-lg font-semibold">{fmtMoney(totals.freeMinor)} AFN <span className="text-xs text-muted-foreground">({totals.freeCount})</span></CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Pending deductions</CardTitle></CardHeader>
            <CardContent className="text-lg font-semibold">
              {pending.length} <span className="text-xs text-muted-foreground">({fmtMoney(pendingAmountMinor)} AFN)</span>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="flex items-center justify-between gap-3">
        <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1); }}>
          <SelectTrigger className="w-48"><SelectValue placeholder="All statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>All settlement statuses</SelectItem>
            {Object.entries(SETTLEMENT_BADGE).map(([value, meta]) => (
              <SelectItem key={value} value={value}>{meta.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <PackageSearch className="h-4 w-4" /> Parts, oils &amp; filters issued or sold
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-16 flex justify-center"><LoadingSpinner /></div>
          ) : !list || list.data.length === 0 ? (
            <div className="py-16 text-center text-sm text-muted-foreground">
              No supplies or sales recorded for this contractor yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">SUP #</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Recipient</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">Charge (AFN)</th>
                    <th className="px-3 py-2 text-right">Company cost (AFN)</th>
                    <th className="px-3 py-2">Settlement</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.map((s) => (
                    <tr key={s.id} className={`border-b ${s.status === 'REVERSED' ? 'opacity-50' : ''}`}>
                      <td className="px-3 py-2 font-medium">{s.supplyNumber}</td>
                      <td className="px-3 py-2">{fmtDate(s.issueDate)}</td>
                      <td className="px-3 py-2">
                        {s.machinery?.machineryName ?? 'Direct sale'}
                        {!s.machinery && <span className="ml-1 text-xs text-muted-foreground">(contractor)</span>}
                      </td>
                      <td className="px-3 py-2">{SUPPLY_TYPE_LABELS[s.supplyType] ?? s.supplyType}</td>
                      <td className="px-3 py-2 text-right">{fmtQty(s.quantity)}</td>
                      <td className="px-3 py-2 text-right">
                        {s.settlementMethod === 'DEDUCT_FROM_CONTRACTOR' ? fmtMoney(s.billingAmountMinor ?? s.totalCostMinor) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">{fmtMoney(s.totalCostMinor)}</td>
                      <td className="px-3 py-2">
                        <Badge className={SETTLEMENT_BADGE[s.settlementStatus]?.className ?? ''}>
                          {SETTLEMENT_BADGE[s.settlementStatus]?.label ?? s.settlementStatus}
                        </Badge>
                      </td>
                      <td className="px-3 py-2">
                        {s.status === 'REVERSED' ? (
                          <span className="inline-flex items-center gap-1 text-xs text-rose-600 dark:text-rose-400">
                            <Undo2 className="h-3 w-3" /> Reversed
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">Active</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {list && list.totalPages > 1 && (
        <div className="flex items-center justify-between mt-2 text-sm">
          <span className="text-muted-foreground">Page {list.page} of {list.totalPages} ({list.total} rows)</span>
          <div className="space-x-2">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Prev</Button>
            <Button size="sm" variant="outline" disabled={page >= list.totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}
