'use client';

/**
 * Machinery Supplies tab (Phase 3): issues from the inventory store to
 * machinery — oils, filters, spare parts — with contractor settlement
 * tracking (PENDING → APPLIED on a claim → POSTED) and installation /
 * replacement records. Server aggregates money; this component only formats.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { LoadingSpinner } from '@/components/common/loading-spinner';
import { fromMinor } from '@/lib/money';
import { usePermissions } from '@/hooks/use-permissions';
import {
  inventoryItemsApi,
  warehousesApi,
  machinerySuppliesApi,
  type InventoryItem,
  type MachinerySupply,
  type MachinerySupplyListResponse,
  type SupplySettlement,
  type SupplyConsumptionRow,
  type MachinerySupplyIssuePayload,
  type MachinerySupplyFilters,
} from '@/services/inventory-api';
import { machineryApi, contractorsApi } from '@/services/contractor-api';
import { contractorFinancialsApi } from '@/services/contractor-financials-api';
import { emitRefresh } from '@/lib/live-refresh';
import type { ContractorClaim } from '@/types/contractor-financials';
import type { Machinery } from '@/types/contractor';
import { Wrench, Plus, Undo2, Cog, Receipt } from 'lucide-react';

const fmtMoney = (minor: number | null | undefined) =>
  minor == null
    ? '—'
    : fromMinor(minor).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (n: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(n);
const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString() : '—');

const NONE = '__none__';

const SUPPLY_TYPE_LABELS: Record<string, string> = {
  OIL: 'Oil / Lubricant',
  FILTER: 'Filter',
  SPARE_PART: 'Spare part',
  OTHER: 'Other',
};
const PURPOSE_LABELS: Record<string, string> = {
  TOPUP: 'Top-up',
  SCHEDULED_REPLACEMENT: 'Scheduled replacement',
  REPAIR: 'Repair',
  OTHER: 'Other',
};
const SETTLEMENT_BADGE: Record<string, { label: string; className: string }> = {
  NOT_APPLICABLE: { label: 'No settlement', className: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
  PENDING: { label: 'Pending deduction', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  APPLIED: { label: 'Applied to claim', className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  POSTED: { label: 'Posted', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' },
  REVERSED: { label: 'Reversed', className: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' },
};

interface InstallationsFiltersResp {
  data: Array<{ machinerySupplyId: string }>;
}

interface Props {
  onRefreshSignal?: number;
}

export function MachinerySuppliesTab({ onRefreshSignal }: Props) {
  const { hasPermission } = usePermissions();
  const canIssue = hasPermission('machinerySupplies:create');
  const canReverse = hasPermission('machinerySupplies:approve');
  const canApplySettlement = hasPermission('machinerySupplies:settlement');

  const [subTab, setSubTab] = useState<'supplies' | 'installations' | 'settlements' | 'report'>('supplies');
  const [loading, setLoading] = useState(false);
  const [machineOptions, setMachineOptions] = useState<Machinery[]>([]);
  const [contractorOptions, setContractorOptions] = useState<{ id: string; contractorName: string }[]>([]);
  const [itemOptions, setItemOptions] = useState<InventoryItem[]>([]);

  // Supplies list state
  const [list, setList] = useState<MachinerySupplyListResponse | null>(null);
  const [filterMachinery, setFilterMachinery] = useState<string>(NONE);
  const [filterSettlement, setFilterSettlement] = useState<string>(NONE);
  const [page, setPage] = useState(1);

  // Installations state
  const [installedSupplyIds, setInstalledSupplyIds] = useState<Set<string>>(new Set());

  // Pending settlements
  const [pending, setPending] = useState<SupplySettlement[]>([]);

  // Consumption report
  const [report, setReport] = useState<SupplyConsumptionRow[]>([]);
  const [reportFrom, setReportFrom] = useState('');
  const [reportTo, setReportTo] = useState('');

  // Issue dialog
  const [issueOpen, setIssueOpen] = useState(false);
  const [warehouses, setWarehouses] = useState<{ id: string; name: string; code: string }[]>([]);
  const [issueForm, setIssueForm] = useState({
    recipientType: 'MACHINERY' as 'MACHINERY' | 'CONTRACTOR',
    itemId: NONE,
    warehouseId: NONE,
    machineryId: NONE,
    contractorId: NONE,
    quantity: '',
    supplyType: 'OIL',
    purpose: 'TOPUP',
    settlementMethod: 'FREE_COMPANY_SUPPLIED',
    issueDate: '',
    workOrderRef: '',
    notes: '',
  });
  const [submitting, setSubmitting] = useState(false);

  // Reverse dialog
  const [reverseTarget, setReverseTarget] = useState<MachinerySupply | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseOpen, setReverseOpen] = useState(false);

  // Apply-to-claim dialog (from the pending-settlements tab)
  const [applyTarget, setApplyTarget] = useState<SupplySettlement | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyClaimId, setApplyClaimId] = useState('');
  const [applyClaims, setApplyClaims] = useState<ContractorClaim[]>([]);
  const [applyLoading, setApplyLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  const loadOptions = useCallback(async () => {
    try {
      const [machineryRes, itemsRes, whRes, contractorsRes] = await Promise.all([
        machineryApi.getAll(),
        inventoryItemsApi.getAll({ pageSize: 500 }),
        warehousesApi.getAll(),
        contractorsApi.getList('ACTIVE'),
      ]);
      const m = machineryRes.data ?? [];
      setMachineOptions(Array.isArray(m) ? m : m.data ?? []);
      const items = itemsRes.data?.data ?? itemsRes.data ?? [];
      setItemOptions(Array.isArray(items) ? items : []);
      setWarehouses(whRes.data ?? []);
      setContractorOptions(contractorsRes.data ?? []);
    } catch (e) {
      console.error('loadOptions', e);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [suppliesRes, installRes, settlementsRes, reportRes] = await Promise.all([
        machinerySuppliesApi.getAll({
          machineryId: filterMachinery === NONE ? undefined : filterMachinery,
          settlementStatus: (filterSettlement === NONE ? undefined : filterSettlement) as MachinerySupplyFilters['settlementStatus'],
          page,
          pageSize: 25,
        }),
        machinerySuppliesApi.getInstallations(),
        machinerySuppliesApi.getPendingSettlements(),
        machinerySuppliesApi.getConsumptionReport({
          from: reportFrom || undefined,
          to: reportTo || undefined,
        }),
      ]);
      setList(suppliesRes.data ?? null);
      const installed = installRes.data ?? [];
      setInstalledSupplyIds(new Set(installed.map((i) => i.machinerySupplyId)));
      setPending(settlementsRes.data ?? []);
      setReport(reportRes.data ?? []);
    } catch (e) {
      console.error('load supplies', e);
      toast.error('Failed to load machinery supplies');
    } finally {
      setLoading(false);
    }
    // keep the raw array out of deps to avoid identity loops
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterMachinery, filterSettlement, page, reportFrom, reportTo, onRefreshSignal]);

  useEffect(() => {
    loadOptions();
  }, [loadOptions]);

  useEffect(() => {
    load();
  }, [load]);

  const submitIssue = async () => {
    const needsMachine = issueForm.recipientType === 'MACHINERY';
    const needsContractor = issueForm.recipientType === 'CONTRACTOR';
    if (
      issueForm.itemId === NONE ||
      issueForm.warehouseId === NONE ||
      (needsMachine && issueForm.machineryId === NONE) ||
      (needsContractor && issueForm.contractorId === NONE) ||
      !issueForm.quantity ||
      Number(issueForm.quantity) <= 0
    ) {
      toast.error('Item, warehouse, recipient and a positive quantity are required');
      return;
    }
    setSubmitting(true);
    try {
      const payload: MachinerySupplyIssuePayload = {
        itemId: issueForm.itemId,
        warehouseId: issueForm.warehouseId,
        machineryId: needsMachine ? issueForm.machineryId : null,
        contractorId: needsContractor ? issueForm.contractorId : null,
        quantity: Number(issueForm.quantity),
        supplyType: issueForm.supplyType as MachinerySupplyIssuePayload['supplyType'],
        purpose: issueForm.purpose as MachinerySupplyIssuePayload['purpose'],
        settlementMethod: issueForm.settlementMethod as MachinerySupplyIssuePayload['settlementMethod'],
        issueDate: issueForm.issueDate || null,
        workOrderRef: issueForm.workOrderRef || null,
        notes: issueForm.notes || null,
      };
      await machinerySuppliesApi.issue(payload);
      toast.success('Supply issued — stock deducted, settlement recorded');
      setIssueOpen(false);
      setIssueForm((f) => ({ ...f, quantity: '', notes: '', workOrderRef: '' }));
      load();
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to issue supply';
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const submitReverse = async () => {
    if (!reverseTarget || !reverseReason.trim()) {
      toast.error('A reversal reason is required');
      return;
    }
    setSubmitting(true);
    try {
      await machinerySuppliesApi.reverse(reverseTarget.id, reverseReason.trim());
      toast.success('Supply reversed — stock returned to store');
      setReverseOpen(false);
      setReverseReason('');
      setReverseTarget(null);
      load();
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to reverse supply';
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const suppplyName = (id: string) => {
    const m = machineOptions.find((x) => x.id === id);
    return m ? m.machineryName : id;
  };

  const openApply = async (settlement: SupplySettlement) => {
    setApplyTarget(settlement);
    setApplyOpen(true);
    setApplyClaimId('');
    setApplyClaims([]);
    setApplyLoading(true);
    try {
      const res = await contractorFinancialsApi.listClaims({
        contractorId: settlement.contractorId,
        status: 'DRAFT',
        pageSize: '50',
      });
      const claims = res.data ?? [];
      setApplyClaims(claims);
      if (claims.length > 0) setApplyClaimId(claims[0].id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load draft claims');
    } finally {
      setApplyLoading(false);
    }
  };

  const submitApply = async () => {
    if (!applyTarget || !applyClaimId) {
      toast.error('Select a draft claim');
      return;
    }
    setApplying(true);
    try {
      await machinerySuppliesApi.applyToClaim(applyClaimId, applyTarget.id);
      toast.success('Deduction applied to the draft claim');
      setApplyOpen(false);
      setApplyTarget(null);
      load();
      emitRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to apply the deduction');
    } finally {
      setApplying(false);
    }
  };

  // Charge preview: billable items are billed at the sale price, free ones at cost.
  const selectedItem = useMemo(
    () => itemOptions.find((i) => i.id === issueForm.itemId) ?? null,
    [itemOptions, issueForm.itemId]
  );
  const selectedMachine = useMemo(
    () => machineOptions.find((m) => m.id === issueForm.machineryId) ?? null,
    [machineOptions, issueForm.machineryId]
  );
  const isDirectSale = issueForm.recipientType === 'CONTRACTOR';
  const isCompanyOwned = !isDirectSale && selectedMachine?.ownershipType === 'COMPANY';
  // A direct-to-contractor sale is always chargeable when the item is billable;
  // a machinery issue is chargeable only for contractor-owned machines.
  const canDeduct = Boolean(selectedItem?.isBillable) && (isDirectSale || (Boolean(selectedMachine) && !isCompanyOwned));
  const previewQty = Number(issueForm.quantity) || 0;
  const previewUnitMinor = selectedItem?.salePriceMinor ?? selectedItem?.purchasePriceMinor ?? null;
  const previewChargeMinor =
    issueForm.settlementMethod === 'DEDUCT_FROM_CONTRACTOR' && previewUnitMinor != null
      ? Math.round(previewUnitMinor * previewQty)
      : null;

  const totals = useMemo(() => {
    if (!list?.aggregates) return null;
    const deducted = list.aggregates.find((a) => a.settlementMethod === 'DEDUCT_FROM_CONTRACTOR');
    const free = list.aggregates.find((a) => a.settlementMethod === 'FREE_COMPANY_SUPPLIED');
    return {
      // Charge (sale price) side, with the underlying company cost alongside.
      deductedMinor: deducted?.billedMinor ?? 0,
      deductedCostMinor: deducted?.totalCostMinor ?? 0,
      deductedCount: deducted?.count ?? 0,
      freeMinor: free?.totalCostMinor ?? 0,
      freeCount: free?.count ?? 0,
    };
  }, [list]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={filterMachinery} onValueChange={(v) => { setFilterMachinery(v); setPage(1); }}>
            <SelectTrigger className="w-52"><SelectValue placeholder="All machinery" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>All machinery</SelectItem>
              {machineOptions.map((m) => (
                <SelectItem key={m.id} value={m.id}>{m.machineryName}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filterSettlement} onValueChange={(v) => { setFilterSettlement(v); setPage(1); }}>
            <SelectTrigger className="w-44"><SelectValue placeholder="Settlement" /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>All settlements</SelectItem>
              {Object.entries(SETTLEMENT_BADGE).map(([value, meta]) => (
                <SelectItem key={value} value={value}>{meta.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {canIssue && (
          <Button onClick={() => setIssueOpen(true)} className="bg-emerald-600 hover:bg-emerald-700 text-white">
            <Plus className="mr-2 h-4 w-4" /> Issue Supply
          </Button>
        )}
      </div>

      {totals && (
        <div className="grid gap-3 sm:grid-cols-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Issues (filtered)</CardTitle></CardHeader>
            <CardContent className="text-lg font-semibold">{list?.total ?? 0}</CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Charged to contractors</CardTitle></CardHeader>
            <CardContent className="text-lg font-semibold">
              {fmtMoney(totals.deductedMinor)} AFN <span className="text-xs text-muted-foreground">({totals.deductedCount})</span>
              <div className="text-xs font-normal text-muted-foreground">cost {fmtMoney(totals.deductedCostMinor)} AFN</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Free company supplies</CardTitle></CardHeader>
            <CardContent className="text-lg font-semibold">{fmtMoney(totals.freeMinor)} AFN <span className="text-xs text-muted-foreground">({totals.freeCount})</span></CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Pending deductions</CardTitle></CardHeader>
            <CardContent className="text-lg font-semibold">{pending.length}</CardContent>
          </Card>
        </div>
      )}

      <Tabs value={subTab} onValueChange={(v) => setSubTab(v as typeof subTab)}>
        <TabsList>
          <TabsTrigger value="supplies">Supplies</TabsTrigger>
          <TabsTrigger value="installations">Installations</TabsTrigger>
          <TabsTrigger value="settlements">Pending Settlements</TabsTrigger>
          <TabsTrigger value="report">Consumption Report</TabsTrigger>
        </TabsList>

        <TabsContent value="supplies" className="mt-4">
          <Card>
            <CardContent className="p-0">
              {loading ? (
                <div className="py-16 flex justify-center"><LoadingSpinner /></div>
              ) : !list || list.data.length === 0 ? (
                <div className="py-16 text-center text-sm text-muted-foreground">No machinery supplies recorded yet.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="border-b bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2">SUP #</th>
                        <th className="px-3 py-2">Date</th>
                        <th className="px-3 py-2">Machinery</th>
                        <th className="px-3 py-2">Type / Purpose</th>
                        <th className="px-3 py-2">Qty</th>
                        <th className="px-3 py-2 text-right">Total (AFN)</th>
                        <th className="px-3 py-2">Settlement</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.data.map((s) => (
                        <tr key={s.id} className={`border-b ${s.status === 'REVERSED' ? 'opacity-50' : ''}`}>
                          <td className="px-3 py-2 font-medium">{s.supplyNumber}</td>
                          <td className="px-3 py-2">{fmtDate(s.issueDate)}</td>
                          <td className="px-3 py-2">
                            {s.machinery?.machineryName ?? s.contractor?.contractorName ?? s.machineryId ?? 'Direct'}
                            {!s.machinery && <span className="ml-1 text-xs text-muted-foreground">(direct)</span>}
                          </td>
                          <td className="px-3 py-2">{SUPPLY_TYPE_LABELS[s.supplyType] ?? s.supplyType} · {PURPOSE_LABELS[s.purpose] ?? s.purpose}</td>
                          <td className="px-3 py-2">{fmtQty(s.quantity)}</td>
                          <td className="px-3 py-2 text-right">{fmtMoney(s.totalCostMinor)}</td>
                          <td className="px-3 py-2">
                            <Badge className={SETTLEMENT_BADGE[s.settlementStatus]?.className ?? ''}>
                              {SETTLEMENT_BADGE[s.settlementStatus]?.label ?? s.settlementStatus}
                            </Badge>
                          </td>
                          <td className="px-3 py-2">{s.status}</td>
                          <td className="px-3 py-2 text-right space-x-1">
                            {s.status === 'ACTIVE' && canIssue && !installedSupplyIds.has(s.id) && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                  // quick install dialog is not open here; use the Installations tab
                                  setSubTab('installations');
                                }}
                                title="Record installation from the Installations tab"
                              >
                                <Cog className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            {s.status === 'ACTIVE' && canReverse && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => { setReverseTarget(s); setReverseOpen(true); }}
                                title="Reverse — returns stock to store"
                              >
                                <Undo2 className="h-3.5 w-3.5" />
                              </Button>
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
        </TabsContent>

        <TabsContent value="installations" className="mt-4">
          <InstallationsPanel loading={loading} installedSupplyIds={installedSupplyIds} canRecord={canIssue} onChanged={load} />
        </TabsContent>

        <TabsContent value="settlements" className="mt-4">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base"><Receipt className="h-4 w-4" /> Pending supply deductions</CardTitle>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="py-10 flex justify-center"><LoadingSpinner /></div>
              ) : pending.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  No pending deductions. Deductable supplies appear here after issue; apply them to a draft claim from the claim screen.
                </div>
              ) : (
                <table className="w-full text-sm">
                  <thead className="border-b bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Supply</th>
                      <th className="px-3 py-2">Machinery</th>
                      <th className="px-3 py-2">Contractor</th>
                      <th className="px-3 py-2">Issue date</th>
                      <th className="px-3 py-2 text-right">Amount (AFN)</th>
                      {canApplySettlement && <th className="px-3 py-2 text-right">Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {pending.map((p) => {
                      const contractorName =
                        p.supply?.contractor?.contractorName ??
                        contractorOptions.find((c) => c.id === p.contractorId)?.contractorName ??
                        p.contractorId;
                      return (
                        <tr key={p.id} className="border-b">
                          <td className="px-3 py-2 font-medium">{p.supply?.supplyNumber ?? p.machinerySupplyId}</td>
                          <td className="px-3 py-2">{p.supply?.machinery?.machineryName ?? (p.machineryId ? suppplyName(p.machineryId) : 'Direct')}</td>
                          <td className="px-3 py-2">{contractorName}</td>
                          <td className="px-3 py-2">{fmtDate(p.supply?.issueDate ?? p.createdAt)}</td>
                          <td className="px-3 py-2 text-right">{fmtMoney(p.amountMinor)}</td>
                          {canApplySettlement && (
                            <td className="px-3 py-2 text-right">
                              <Button size="sm" variant="outline" onClick={() => openApply(p)}>
                                Apply to claim
                              </Button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="report" className="mt-4">
          <Card>
            <CardHeader className="pb-2 flex flex-col gap-2">
              <CardTitle className="text-base">Machinery consumption &amp; cost</CardTitle>
              <div className="flex flex-wrap gap-2 items-end">
                <div>
                  <Label className="text-xs">From</Label>
                  <Input type="date" value={reportFrom} onChange={(e) => setReportFrom(e.target.value)} className="w-40" />
                </div>
                <div>
                  <Label className="text-xs">To</Label>
                  <Input type="date" value={reportTo} onChange={(e) => setReportTo(e.target.value)} className="w-40" />
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {loading ? (
                <div className="py-10 flex justify-center"><LoadingSpinner /></div>
              ) : report.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted-foreground">No supply data for the selected period.</div>
              ) : (
                <table className="w-full text-sm">
                  <thead className="border-b bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Machinery</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2 text-right">Issues</th>
                      <th className="px-3 py-2 text-right">Total qty</th>
                      <th className="px-3 py-2 text-right">Total cost (AFN)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.map((r) => (
                      <tr key={r.machineryId} className="border-b">
                        <td className="px-3 py-2 font-medium">{r.machineryName}</td>
                        <td className="px-3 py-2">{r.machineryType ?? '—'}</td>
                        <td className="px-3 py-2 text-right">{r.suppliesCount}</td>
                        <td className="px-3 py-2 text-right">{fmtQty(r.totalQuantity)}</td>
                        <td className="px-3 py-2 text-right">{fmtMoney(r.totalCostMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Issue dialog */}
      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Wrench className="h-4 w-4" /> Issue supply / sell parts</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div>
              <Label className="text-xs">Recipient type *</Label>
              <Select
                value={issueForm.recipientType}
                onValueChange={(v) =>
                  setIssueForm((f) => ({
                    ...f,
                    recipientType: v as 'MACHINERY' | 'CONTRACTOR',
                    // Reset the opposite recipient + settlement when switching.
                    machineryId: NONE,
                    contractorId: NONE,
                    settlementMethod: 'FREE_COMPANY_SUPPLIED',
                  }))
                }
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="MACHINERY">To machinery (oil / filter / part)</SelectItem>
                  <SelectItem value="CONTRACTOR">Direct to contractor (sale)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {isDirectSale ? (
              <div>
                <Label className="text-xs">Contractor *</Label>
                <Select value={issueForm.contractorId} onValueChange={(v) => setIssueForm((f) => ({ ...f, contractorId: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select contractor" /></SelectTrigger>
                  <SelectContent>
                    {contractorOptions.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.contractorName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div>
                <Label className="text-xs">Machinery *</Label>
                <Select value={issueForm.machineryId} onValueChange={(v) => setIssueForm((f) => ({ ...f, machineryId: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select machinery" /></SelectTrigger>
                  <SelectContent>
                    {machineOptions.map((m) => (
                      <SelectItem key={m.id} value={m.id}>{m.machineryName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div>
              <Label className="text-xs">Item *</Label>
              <Select
                value={issueForm.itemId}
                onValueChange={(v) => {
                  const item = itemOptions.find((i) => i.id === v);
                  const method =
                    item?.isBillable
                      ? (item.defaultSettlementMethod ?? 'FREE_COMPANY_SUPPLIED')
                      : 'FREE_COMPANY_SUPPLIED';
                  setIssueForm((f) => ({ ...f, itemId: v, settlementMethod: method }));
                }}
              >
                <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
                <SelectContent>
                  {itemOptions.map((i) => (
                    <SelectItem key={i.id} value={i.id}>
                      {i.itemCode} — {i.name}
                      {i.isBillable && i.salePriceMinor != null
                        ? ` · ${fromMinor(i.salePriceMinor).toFixed(2)} AFN/unit`
                        : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">From warehouse *</Label>
              <Select value={issueForm.warehouseId} onValueChange={(v) => setIssueForm((f) => ({ ...f, warehouseId: v }))}>
                <SelectTrigger><SelectValue placeholder="Select warehouse" /></SelectTrigger>
                <SelectContent>
                  {warehouses.map((w) => (
                    <SelectItem key={w.id} value={w.id}>{w.code} — {w.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Quantity *</Label>
                <Input type="number" step="any" min="0" value={issueForm.quantity}
                  onChange={(e) => setIssueForm((f) => ({ ...f, quantity: e.target.value }))} />
              </div>
              <div>
                <Label className="text-xs">Supply type</Label>
                <Select value={issueForm.supplyType}
                  onValueChange={(v) => setIssueForm((f) => ({ ...f, supplyType: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(SUPPLY_TYPE_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Purpose</Label>
                <Select value={issueForm.purpose} onValueChange={(v) => setIssueForm((f) => ({ ...f, purpose: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(PURPOSE_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label className="text-xs">Settlement treatment</Label>
              <Select
                value={issueForm.settlementMethod}
                onValueChange={(v) => setIssueForm((f) => ({ ...f, settlementMethod: v }))}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="FREE_COMPANY_SUPPLIED">Free / company cost (no deduction)</SelectItem>
                  <SelectItem value="DEDUCT_FROM_CONTRACTOR" disabled={!canDeduct}>
                    {isDirectSale ? 'Sell — charge contractor (pending claim deduction)' : 'Deduct from contractor (pending claim deduction)'}
                  </SelectItem>
                </SelectContent>
              </Select>
              {!canDeduct && (
                <p className="text-xs text-muted-foreground mt-1">
                  {selectedItem && !selectedItem.isBillable
                    ? 'This item is not billable — issuance is a free company cost.'
                    : isCompanyOwned
                      ? 'Company-owned machinery cannot be charged to a contractor.'
                      : isDirectSale
                        ? 'Select a billable item to sell it to the contractor.'
                        : 'Select a billable item issued to contractor-owned machinery to charge it.'}
                </p>
              )}
              {previewChargeMinor != null && (
                <p className="text-xs font-medium mt-1">
                  Charge to contractor: {fmtMoney(previewChargeMinor)} AFN
                  {previewUnitMinor != null && previewQty > 0 && (
                    <span className="text-muted-foreground font-normal">
                      {' '}({fmtQty(previewQty)} × {fmtMoney(previewUnitMinor)})
                    </span>
                  )}
                </p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Issue date</Label>
                <Input type="date" value={issueForm.issueDate}
                  onChange={(e) => setIssueForm((f) => ({ ...f, issueDate: e.target.value }))} />
              </div>
              <div>
                <Label className="text-xs">Work order ref</Label>
                <Input value={issueForm.workOrderRef}
                  onChange={(e) => setIssueForm((f) => ({ ...f, workOrderRef: e.target.value }))} />
              </div>
            </div>
            <div>
              <Label className="text-xs">Notes</Label>
              <Textarea rows={2} value={issueForm.notes}
                onChange={(e) => setIssueForm((f) => ({ ...f, notes: e.target.value }))} />
            </div>
            <p className="text-xs text-muted-foreground">
              The company cost is the item&apos;s current moving-average value in the chosen warehouse at
              posting time. Billable supplies are charged to the contractor at the item&apos;s sale price
              and create one pending deduction, applied to a draft contractor claim.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIssueOpen(false)} disabled={submitting}>Cancel</Button>
            <Button onClick={submitIssue} disabled={submitting} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              {submitting ? <LoadingSpinner className="h-4 w-4" /> : 'Issue'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reverse dialog */}
      <Dialog open={reverseOpen} onOpenChange={setReverseOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Reverse {reverseTarget?.supplyNumber}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            The stock returns to the store. A pending or applied deduction will be reversed; deductions
            already locked on a submitted claim block the reversal.
          </p>
          <div className="space-y-2">
            <Label className="text-xs">Reversal reason *</Label>
            <Textarea rows={2} value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReverseOpen(false)} disabled={submitting}>Cancel</Button>
            <Button variant="destructive" onClick={submitReverse} disabled={submitting}>
              {submitting ? <LoadingSpinner className="h-4 w-4" /> : <Undo2 className="mr-2 h-4 w-4" />} Reverse
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Apply pending deduction to a draft claim */}
      <Dialog open={applyOpen} onOpenChange={setApplyOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Apply deduction to a draft claim</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {applyTarget?.supply?.supplyNumber ?? 'This charge'} — AFN{' '}
              {fmtMoney(applyTarget?.amountMinor)}. The deduction is added to the selected draft claim and
              posts when that claim is approved.
            </p>
            {applyLoading ? (
              <div className="py-6 flex justify-center"><LoadingSpinner /></div>
            ) : applyClaims.length === 0 ? (
              <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
                This contractor has no DRAFT claim. Create a draft claim first, then apply the deduction.
              </p>
            ) : (
              <div className="space-y-1.5">
                <Label className="text-xs">Draft claim *</Label>
                <Select value={applyClaimId} onValueChange={setApplyClaimId}>
                  <SelectTrigger><SelectValue placeholder="Select a draft claim" /></SelectTrigger>
                  <SelectContent>
                    {applyClaims.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.claimNumber} — {c.title} (net {fmtMoney(Math.round(c.netAmount * 100))} AFN)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setApplyOpen(false)} disabled={applying}>Cancel</Button>
            <Button
              onClick={submitApply}
              disabled={applying || applyLoading || applyClaims.length === 0 || !applyClaimId}
            >
              {applying ? <LoadingSpinner className="h-4 w-4" /> : 'Apply deduction'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Installations ────────────────────────────────────────────────────────────

function InstallationsPanel({
  loading,
  installedSupplyIds,
  canRecord,
  onChanged,
}: {
  loading: boolean;
  installedSupplyIds: Set<string>;
  canRecord: boolean;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<Array<{
    id: string;
    machinery: { machineryName: string; machineryType: string };
    supply?: { supplyNumber: string; supplyType: string };
    itemId: string;
    quantity: number;
    installDate: string;
    meterReading: number;
    meterType: string;
    expectedIntervalValue?: number | null;
    expectedIntervalUnit?: string | null;
    nextDueMeter?: number | null;
    nextDueDate?: string | null;
    technician?: string | null;
  }>>([]);
  const [supplies, setSupplies] = useState<MachinerySupply[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    machinerySupplyId: NONE,
    installDate: new Date().toISOString().slice(0, 10),
    meterReading: '',
    meterType: 'HOURS',
    expectedIntervalValue: '',
    expectedIntervalUnit: 'HOURS',
    technician: '',
    workOrderRef: '',
    notes: '',
  });

  const loadData = useCallback(async () => {
    setLoadingState();
    async function setLoadingState() {
      try {
        const [instRes, supRes] = await Promise.all([
          machinerySuppliesApi.getInstallations(),
          machinerySuppliesApi.getAll({ status: 'ACTIVE', pageSize: 200 }),
        ]);
        setRows(instRes.data ?? []);
        setSupplies(supRes.data?.data?.filter((s) => (s.purpose !== 'TOPUP')) ?? []);
      } catch (e) {
        console.error('installations load', e);
      }
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData, installedSupplyIds.size]);

  const submit = async () => {
    const supplyId = form.machinerySupplyId;
    const meter = Number(form.meterReading);
    if (!supplyId || !form.installDate || Number.isNaN(meter) || meter < 0) {
      toast.error('Supply, date and a non-negative meter reading are required');
      return;
    }
    setSubmitting(true);
    try {
      await machinerySuppliesApi.install(supplyId, {
        installDate: new Date(form.installDate).toISOString(),
        meterReading: meter,
        meterType: form.meterType as 'HOURS' | 'KM',
        expectedIntervalValue: form.expectedIntervalValue ? Number(form.expectedIntervalValue) : null,
        expectedIntervalUnit: form.expectedIntervalValue ? (form.expectedIntervalUnit as 'HOURS' | 'KM' | 'DAYS') : null,
        technician: form.technician || null,
        workOrderRef: form.workOrderRef || null,
        notes: form.notes || null,
      });
      toast.success('Installation recorded');
      setDialogOpen(false);
      onChanged();
      loadData();
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to record installation';
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const candidates = supplies.filter((s) => !installedSupplyIds.has(s.id));

  return (
    <div className="space-y-3">
      {canRecord && (
        <div className="flex justify-end">
          <Button onClick={() => setDialogOpen(true)} variant="outline">
            <Plus className="mr-2 h-4 w-4" /> Record Installation
          </Button>
        </div>
      )}
      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-12 flex justify-center"><LoadingSpinner /></div>
          ) : rows.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">No installation records yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Supply</th>
                    <th className="px-3 py-2">Machinery</th>
                    <th className="px-3 py-2">Install date</th>
                    <th className="px-3 py-2">Meter @ install</th>
                    <th className="px-3 py-2">Next due</th>
                    <th className="px-3 py-2">Technician</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-b">
                      <td className="px-3 py-2 font-medium">{r.supply?.supplyNumber ?? '—'}</td>
                      <td className="px-3 py-2">{r.machinery?.machineryName}</td>
                      <td className="px-3 py-2">{fmtDate(r.installDate)}</td>
                      <td className="px-3 py-2">{r.meterReading} {r.meterType}</td>
                      <td className="px-3 py-2">
                        {r.nextDueMeter != null
                          ? `@ ${r.nextDueMeter} ${r.meterType}`
                          : r.nextDueDate
                            ? fmtDate(r.nextDueDate)
                            : '—'}
                      </td>
                      <td className="px-3 py-2">{r.technician ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Record installation</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div>
              <Label className="text-xs">Supply issue *</Label>
              <Select value={form.machinerySupplyId}
                onValueChange={(v) => setForm((f) => ({ ...f, machinerySupplyId: v }))}>
                <SelectTrigger><SelectValue placeholder="Select supply" /></SelectTrigger>
                <SelectContent>
                  {candidates.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.supplyNumber} · {SUPPLY_TYPE_LABELS[s.supplyType] ?? s.supplyType} · {s.machinery?.machineryName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {candidates.length === 0 && (
                <p className="text-xs text-muted-foreground mt-1">No active, not-yet-installed supplies (top-ups are not installed).</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Install date *</Label>
                <Input type="date" value={form.installDate}
                  onChange={(e) => setForm((f) => ({ ...f, installDate: e.target.value }))} />
              </div>
              <div>
                <Label className="text-xs">Meter type</Label>
                <Select value={form.meterType} onValueChange={(v) => setForm((f) => ({ ...f, meterType: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="HOURS">Hours</SelectItem>
                    <SelectItem value="KM">Kilometres</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label className="text-xs">Meter reading at installation *</Label>
              <Input type="number" min="0" step="any" value={form.meterReading}
                onChange={(e) => setForm((f) => ({ ...f, meterReading: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Replacement interval</Label>
                <Input type="number" min="0" step="any" value={form.expectedIntervalValue}
                  onChange={(e) => setForm((f) => ({ ...f, expectedIntervalValue: e.target.value }))} />
              </div>
              <div>
                <Label className="text-xs">Interval unit</Label>
                <Select value={form.expectedIntervalUnit}
                  onValueChange={(v) => setForm((f) => ({ ...f, expectedIntervalUnit: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="HOURS">Hours</SelectItem>
                    <SelectItem value="KM">Kilometres</SelectItem>
                    <SelectItem value="DAYS">Days</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Technician</Label>
                <Input value={form.technician}
                  onChange={(e) => setForm((f) => ({ ...f, technician: e.target.value }))} />
              </div>
              <div>
                <Label className="text-xs">Work order ref</Label>
                <Input value={form.workOrderRef}
                  onChange={(e) => setForm((f) => ({ ...f, workOrderRef: e.target.value }))} />
              </div>
            </div>
            <div>
              <Label className="text-xs">Notes</Label>
              <Textarea rows={2} value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={submitting}>Cancel</Button>
            <Button onClick={submit} disabled={submitting} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              {submitting ? <LoadingSpinner className="h-4 w-4" /> : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
