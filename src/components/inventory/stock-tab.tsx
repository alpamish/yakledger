'use client';

/**
 * Stock tab (Phase 2): derived balances, the posting dialogs, the append-only
 * ledger with reversals, and the adjustment approval queue.
 * All money is integer minor units server-side; converted at the edge.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  XCircle,
  ClipboardCheck,
  DollarSign,
  History,
  Loader2,
  PackageSearch,
  Plus,
  Undo2,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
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
import { useDebounce } from '@/hooks/use-debounce';
import { emitRefresh, subscribeRefresh } from '@/lib/live-refresh';
import {
  stockApi,
  inventoryItemsApi,
  warehousesApi,
  type InventoryItem,
  type Warehouse,
  type InventoryBalance,
  type StockTransaction,
  type StockMovementKind,
} from '@/services/inventory-api';
import {
  STOCK_TRANSACTION_TYPES,
  TRANSACTION_TYPE_LABELS,
  type StockTransactionTypeValue,
} from '@/lib/inventory-constants';
import { fromMinor } from '@/lib/money';
import { MovementFormDialog } from './movement-form-dialog';
import { StockCardPanel } from './stock-card-panel';
import { CanonicalStockMovementsPanel } from './canonical-stock-movements-panel';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { SignedQty, TxnTypePill, formatMinor, formatQty } from './inventory-ui';

const NONE = '__all__';

interface Props {
  canPost: boolean; // inventory:receive / issue / transfer holders
  canAdjust: boolean; // inventory:adjust
  canApprove: boolean; // inventory:approve
  canReverseStock: boolean; // inventory:adjust + accounting:reverse + company-wide project scope
  canViewCanonical: boolean; // canonical stock endpoints require company-wide project scope
  /** Open a movement dialog owned by the parent page instead of locally. */
  onRequestMovement?: (kind: StockMovementKind, itemId?: string | null) => void;
  /** Hide the local movement bar/dialog (parent owns them). */
  externalMovement?: boolean;
  /** Navigate to the Item Profile from balance/ledger rows. */
  onOpenItem?: (itemId: string) => void;
}

export function StockTab({ canPost, canAdjust, canApprove, canReverseStock, canViewCanonical, onRequestMovement, externalMovement, onOpenItem }: Props) {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [movementOpen, setMovementOpen] = useState(false);
  const [defaultKind, setDefaultKind] = useState<StockMovementKind>('RECEIPT');
  const [subTab, setSubTab] = useState('balances');
  const [requestSignal, setRequestSignal] = useState(0);

  const requestAdjustmentDialog = () => {
    setSubTab('adjustments');
    setRequestSignal((s) => s + 1);
  };

  useEffect(() => {
    (async () => {
      try {
        const [itemsRes, warehousesRes] = await Promise.all([
          inventoryItemsApi.getAll({ pageSize: 100 }),
          warehousesApi.getAll(),
        ]);
        setItems(itemsRes.data?.data ?? []);
        setWarehouses(warehousesRes.data ?? []);
      } catch {
        toast.error('Failed to load items or warehouses');
      }
    })();
  }, [movementOpen]);

  return (
    <div className="space-y-4">
      {canPost && externalMovement && onRequestMovement && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => onRequestMovement('RECEIPT')} className="flex items-center gap-2">
            <Plus className="h-4 w-4" /> Receipt
          </Button>
          <Button variant="outline" onClick={() => onRequestMovement('ISSUE')} className="flex items-center gap-2">
            <PackageSearch className="h-4 w-4" /> Issue
          </Button>
          <Button variant="outline" onClick={() => onRequestMovement('CONSUMPTION')} className="flex items-center gap-2">
            <DollarSign className="h-4 w-4" /> Consumption
          </Button>
          <Button variant="outline" onClick={() => onRequestMovement('TRANSFER')} className="flex items-center gap-2">
            <ArrowLeftRight className="h-4 w-4" /> Transfer
          </Button>
          {canAdjust && (
            <Button variant="outline" onClick={requestAdjustmentDialog}>
              <ClipboardCheck className="h-4 w-4" /> Request adjustment
            </Button>
          )}
        </div>
      )}
      {canPost && !externalMovement && (
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => { setDefaultKind('RECEIPT'); setMovementOpen(true); }}
            className="flex items-center gap-2"
          >
            <Plus className="h-4 w-4" /> Receipt
          </Button>
          <Button
            variant="outline"
            onClick={() => { setDefaultKind('ISSUE'); setMovementOpen(true); }}
            className="flex items-center gap-2"
          >
            <PackageSearch className="h-4 w-4" /> Issue
          </Button>
          <Button
            variant="outline"
            onClick={() => { setDefaultKind('CONSUMPTION'); setMovementOpen(true); }}
            className="flex items-center gap-2"
          >
            <DollarSign className="h-4 w-4" /> Consumption
          </Button>
          <Button
            variant="outline"
            onClick={() => { setDefaultKind('TRANSFER'); setMovementOpen(true); }}
            className="flex items-center gap-2"
          >
            <ArrowLeftRight className="h-4 w-4" /> Transfer
          </Button>
          {canAdjust && (
            <Button variant="outline" onClick={requestAdjustmentDialog}>
              <ClipboardCheck className="h-4 w-4" /> Request adjustment
            </Button>
          )}
        </div>
      )}

      <Tabs value={subTab} onValueChange={setSubTab}>
        <TabsList>
          <TabsTrigger value="balances">Stock Balance</TabsTrigger>
          <TabsTrigger value="ledger">Ledger</TabsTrigger>
          {canViewCanonical && <TabsTrigger value="canonical">Canonical ledger</TabsTrigger>}
          <TabsTrigger value="adjustments">Adjustments</TabsTrigger>
          <TabsTrigger value="card">Stock Card</TabsTrigger>
        </TabsList>
        <TabsContent value="balances" className="mt-4">
          <BalancesPanel warehouses={warehouses} canApprove={canApprove} onOpenItem={onOpenItem} />
        </TabsContent>
        <TabsContent value="ledger" className="mt-4">
          <LedgerPanel canApprove={canApprove} onOpenItem={onOpenItem} />
        </TabsContent>
        {canViewCanonical && (
          <TabsContent value="canonical" className="mt-4">
            <CanonicalStockMovementsPanel canReverse={canReverseStock && canAdjust} />
          </TabsContent>
        )}
        <TabsContent value="adjustments" className="mt-4">
          <AdjustmentsPanel
            canAdjust={canAdjust}
            canApprove={canApprove}
            items={items}
            warehouses={warehouses}
            requestSignal={requestSignal}
          />
        </TabsContent>
        <TabsContent value="card" className="mt-4">
          <StockCardPanel items={items} onOpenItem={onOpenItem} />
        </TabsContent>
      </Tabs>

      {!externalMovement && (
        <MovementFormDialog
          open={movementOpen}
          onClose={() => setMovementOpen(false)}
          items={items}
          warehouses={warehouses}
          defaultKind={defaultKind}
          onPosted={() => {
            emitRefresh();
          }}
        />
      )}
    </div>
  );
}

// ── Balances ─────────────────────────────────────────────────────────────────

function BalancesPanel({
  warehouses,
  canApprove,
  onOpenItem,
}: {
  warehouses: Warehouse[];
  canApprove: boolean;
  onOpenItem?: (itemId: string) => void;
}) {
  const [balances, setBalances] = useState<InventoryBalance[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState<string>(NONE);
  const [loading, setLoading] = useState(true);
  const [reconciling, setReconciling] = useState(false);
  const [tick, setTick] = useState(0);
  const [reconcileConfirm, setReconcileConfirm] = useState(false);

  useEffect(() => {
    const onChange = () => setTick((t) => t + 1);
    return subscribeRefresh(onChange);
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const res = await stockApi.getBalances(
          warehouseFilter === NONE ? undefined : { warehouseId: warehouseFilter }
        );
        setBalances(res.data ?? []);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Failed to load balances');
      } finally {
        setLoading(false);
      }
    })();
  }, [warehouseFilter, tick]);

  const reconcile = async () => {
    setReconciling(true);
    try {
      const res = await stockApi.reconcile();
      toast.success(res.message ?? 'Balances reconciled');
      setTick((t) => t + 1);
      emitRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Reconcile failed');
    } finally {
      setReconciling(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
        <Select value={warehouseFilter} onValueChange={setWarehouseFilter}>
          <SelectTrigger className="w-[220px]"><SelectValue placeholder="Warehouse" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>All warehouses</SelectItem>
            {warehouses.map((w) => (
              <SelectItem key={w.id} value={w.id}>{w.code} — {w.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {canApprove && (
          <Button variant="outline" onClick={() => setReconcileConfirm(true)} disabled={reconciling} className="flex items-center gap-2">
            {reconciling ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardCheck className="h-4 w-4" />}
            Reconcile from ledger
          </Button>
        )}
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead>Warehouse</TableHead>
                <TableHead className="text-right">Quantity</TableHead>
                <TableHead>Unit</TableHead>
                <TableHead className="text-right">Avg unit cost</TableHead>
                <TableHead className="text-right">Stock value (AFN)</TableHead>
                <TableHead>Last movement</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-24 text-center">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                  </TableCell>
                </TableRow>
              ) : balances.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-24 text-center text-muted-foreground">
                    No stock recorded yet — post a receipt first
                  </TableCell>
                </TableRow>
              ) : (
                balances.map((b) => (
                  <TableRow
                    key={b.id}
                    className={onOpenItem ? 'cursor-pointer' : undefined}
                    {...(onOpenItem ? { onClick: () => onOpenItem(b.itemId) } : {})}
                  >
                    <TableCell>
                      <span className="font-mono text-xs mr-2">{b.item.itemCode}</span>
                      <span className="font-medium">{b.item.name}</span>
                    </TableCell>
                    <TableCell>{b.warehouse.code} — {b.warehouse.name}</TableCell>
                    <TableCell className={`text-right font-semibold tabular-nums ${b.quantity <= 0 ? 'text-muted-foreground' : ''}`}>
                      {formatQty(b.quantity)}
                    </TableCell>
                    <TableCell className="text-xs">{b.item.baseUom?.code ?? '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">{b.avgUnitCostMinor > 0 ? formatMinor(b.avgUnitCostMinor) : '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatMinor(Math.round(b.avgUnitCostMinor * b.quantity))}</TableCell>
                    <TableCell className="text-xs">
                      {b.lastMovementAt ? new Date(b.lastMovementAt).toLocaleDateString() : '—'}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={reconcileConfirm}
        onOpenChange={setReconcileConfirm}
        title="Reconcile all balances"
        description="This recomputes every stock balance from the transaction ledger and fixes any drift in derived stock. The ledger itself is never modified."
        confirmText="Reconcile"
        variant="destructive"
        onConfirm={() => { setReconcileConfirm(false); void reconcile(); }}
      />
    </div>
  );
}

// ── Ledger ───────────────────────────────────────────────────────────────────

function LedgerPanel({ canApprove, onOpenItem }: { canApprove: boolean; onOpenItem?: (itemId: string) => void }) {
  const [rows, setRows] = useState<StockTransaction[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [searchRaw, setSearchRaw] = useState('');
  const search = useDebounce(searchRaw, 200);
  const [typeFilter, setTypeFilter] = useState<string>(NONE);
  const [statusFilter, setStatusFilter] = useState<string>(NONE);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [reversing, setReversing] = useState<string | null>(null);
  const [reverseTarget, setReverseTarget] = useState<StockTransaction | null>(null);
  const pageSize = 25;

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await stockApi.getTransactions({
        search: search || undefined,
        type: typeFilter === NONE ? undefined : (typeFilter as StockTransactionTypeValue),
        status: statusFilter === NONE ? undefined : (statusFilter as 'DRAFT' | 'POSTED' | 'REVERSED'),
        from: fromDate || undefined,
        to: toDate || undefined,
        page,
        pageSize,
      });
      setRows(res.data?.data ?? []);
      setTotal(res.data?.total ?? 0);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load ledger');
    } finally {
      setLoading(false);
    }
  }, [search, typeFilter, statusFilter, fromDate, toDate, page]);

  useEffect(() => {
    fetchRows();
  }, [fetchRows]);

  useEffect(() => {
    const onChange = () => {
      setPage(1);
      fetchRows();
    };
    return subscribeRefresh(onChange);
  }, [fetchRows]);

  const reverse = async (txn: StockTransaction, reason?: string) => {
    if (!reason) return;
    setReverseTarget(null);
    setReversing(txn.id);
    try {
      await stockApi.reverse(txn.id, reason);
      toast.success(`${txn.txnNumber} reversed`);
      fetchRows();
      emitRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Reversal failed');
    } finally {
      setReversing(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
        <div className="flex-1 min-w-[180px]">
          <Input
            placeholder="Search # / remarks / reference…"
            aria-label="Search ledger"
            value={searchRaw}
            onChange={(e) => { setSearchRaw(e.target.value); setPage(1); }}
          />
        </div>
        <Select value={typeFilter} onValueChange={(v) => { setTypeFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[170px]" aria-label="Filter by type"><SelectValue placeholder="Type" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>All types</SelectItem>
            {STOCK_TRANSACTION_TYPES.map((t) => (
              <SelectItem key={t} value={t}>{TRANSACTION_TYPE_LABELS[t]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(1); }}>
          <SelectTrigger className="w-[140px]" aria-label="Filter by status"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Any status</SelectItem>
            <SelectItem value="POSTED">Posted</SelectItem>
            <SelectItem value="REVERSED">Reversed</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex items-end gap-2">
          <Input
            type="date"
            aria-label="From date"
            className="w-[150px]"
            value={fromDate}
            max={toDate || undefined}
            onChange={(e) => { setFromDate(e.target.value); setPage(1); }}
          />
          <span className="pb-2.5 text-xs text-muted-foreground">→</span>
          <Input
            type="date"
            aria-label="To date"
            className="w-[150px]"
            value={toDate}
            min={fromDate || undefined}
            onChange={(e) => { setToDate(e.target.value); setPage(1); }}
          />
        </div>
        <Button variant="outline" onClick={fetchRows} className="flex items-center gap-2">
          <History className="h-4 w-4" /> Refresh
        </Button>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Item</TableHead>
                <TableHead>Warehouse</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="text-right">Total cost</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={9} className="h-24 text-center">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={9} className="h-24 text-center text-muted-foreground">
                    No transactions found
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-mono text-xs">{r.txnNumber}</TableCell>
                    <TableCell className="text-xs whitespace-nowrap">
                      {new Date(r.postedAt).toLocaleDateString()}
                    </TableCell>
                    <TableCell>
                      <TxnTypePill type={r.type} size="sm" />
                    </TableCell>
                    <TableCell>
                      <button
                        type="button"
                        onClick={() => onOpenItem?.(r.itemId)}
                        className={onOpenItem ? 'text-left hover:underline' : undefined}
                      >
                        <span className="font-mono text-xs mr-2">{r.item.itemCode}</span>
                        <span className="font-medium">{r.item.name}</span>
                      </button>
                    </TableCell>
                    <TableCell className="text-xs">{r.warehouse.code}</TableCell>
                    <TableCell className="text-right">
                      <SignedQty quantity={r.quantity} direction={r.direction} uom={r.item.baseUom?.code} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.totalCostMinor == null ? '—' : formatMinor(r.totalCostMinor)}
                    </TableCell>
                    <TableCell>
                      <Badge variant={r.status === 'POSTED' ? 'secondary' : 'outline'}>
                        {r.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {canApprove && r.status === 'POSTED' && r.type !== 'REVERSAL' && (
                        <Button
                          variant="ghost"
                          size="icon"
                          title="Reverse"
                          disabled={reversing === r.id}
                          onClick={() => setReverseTarget(r)}
                        >
                          {reversing === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>{total} transaction{total === 1 ? '' : 's'}</span>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span>Page {page} / {totalPages}</span>
          <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      </div>

      {reverseTarget && (
        <ConfirmDialog
          open
          onOpenChange={(v) => { if (!v) setReverseTarget(null); }}
          title={`Reverse ${reverseTarget.txnNumber}`}
          description={`${reverseTarget.item.name} — ${reverseTarget.direction === 1 ? '+' : '−'}${reverseTarget.quantity} at ${reverseTarget.warehouse.code}. A reversal posts an offsetting movement; the original row is never edited.`}
          confirmText="Post reversal"
          variant="destructive"
          requireReason={{ placeholder: 'Why is this movement being reversed? (required for audit)' }}
          onConfirm={(reason) => void reverse(reverseTarget, reason)}
        />
      )}
    </div>
  );
}

// ── Adjustments ──────────────────────────────────────────────────────────────

function AdjustmentsPanel({
  canAdjust,
  canApprove,
  items,
  warehouses,
  requestSignal,
}: {
  canAdjust: boolean;
  canApprove: boolean;
  items: InventoryItem[];
  warehouses: Warehouse[];
  requestSignal: number;
}) {
  const [rows, setRows] = useState<StockTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [requestOpen, setRequestOpen] = useState(false);
  const [reqItemId, setReqItemId] = useState('');
  const [reqWarehouseId, setReqWarehouseId] = useState('');
  const [reqDirection, setReqDirection] = useState<'1' | '-1'>('-1');
  const [reqQuantity, setReqQuantity] = useState('');
  const [reqRemarks, setReqRemarks] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [approveTarget, setApproveTarget] = useState<StockTransaction | null>(null);
  const [rejectTarget, setRejectTarget] = useState<StockTransaction | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await stockApi.getAdjustments(false);
      setRows(res.data ?? []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load adjustments');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRows();
    return subscribeRefresh(fetchRows);
  }, [fetchRows]);

  // Top-bar "Request adjustment" button raises the signal → open the dialog.
  useEffect(() => {
    if (requestSignal > 0) setRequestOpen(true);
  }, [requestSignal]);

  const request = async () => {
    const qty = Number(reqQuantity);
    if (!reqItemId) return void toast.error('Select an item');
    if (!reqWarehouseId) return void toast.error('Select a warehouse');
    if (!Number.isFinite(qty) || qty <= 0) return void toast.error('Enter a quantity greater than zero');
    setSubmitting(true);
    try {
      await stockApi.requestAdjustment({
        itemId: reqItemId,
        warehouseId: reqWarehouseId,
        quantity: qty,
        direction: reqDirection === '1' ? 1 : -1,
        remarks: reqRemarks || null,
      });
      toast.success('Adjustment requested — pending approval');
      setRequestOpen(false);
      setReqItemId('');
      setReqWarehouseId('');
      setReqQuantity('');
      setReqRemarks('');
      fetchRows();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to request adjustment');
    } finally {
      setSubmitting(false);
    }
  };

  const approve = async (txn: StockTransaction) => {
    setApproveTarget(null);
    try {
      await stockApi.approveAdjustment(txn.id);
      toast.success(`${txn.txnNumber} approved and applied`);
      fetchRows();
      emitRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Approval failed');
    }
  };

  const reject = async () => {
    if (!rejectTarget) return;
    const reason = rejectReason.trim();
    if (!reason) return void toast.error('A rejection reason is required');
    setSubmitting(true);
    try {
      await stockApi.rejectAdjustment(rejectTarget.id, reason);
      toast.success(`${rejectTarget.txnNumber} rejected`);
      setRejectTarget(null);
      setRejectReason('');
      fetchRows();
      emitRefresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Rejection failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {canAdjust && (
        <div className="flex justify-end">
          <Button onClick={() => setRequestOpen(true)} className="flex items-center gap-2">
            <Plus className="h-4 w-4" /> Request Adjustment
          </Button>
        </div>
      )}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Stock adjustments</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Item</TableHead>
                <TableHead>Warehouse</TableHead>
                <TableHead className="text-right">Change</TableHead>
                <TableHead>Remarks</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={8} className="h-24 text-center">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                    No adjustments requested
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-mono text-xs">{r.txnNumber}</TableCell>
                    <TableCell className="text-xs">{new Date(r.postedAt).toLocaleDateString()}</TableCell>
                    <TableCell>
                      <span className="font-mono text-xs mr-2">{r.item.itemCode}</span>
                      {r.item.name}
                    </TableCell>
                    <TableCell className="text-xs">{r.warehouse.code}</TableCell>
                    <TableCell className="text-right">
                      <SignedQty quantity={r.quantity} direction={r.direction} />
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.remarks ?? '—'}</TableCell>
                    <TableCell>
                      <Badge
                        variant={r.status === 'DRAFT' ? 'outline' : r.status === 'APPROVED' || r.status === 'POSTED' ? 'secondary' : 'destructive'}
                      >
                        {r.status === 'DRAFT' ? 'Pending approval' : r.status === 'APPROVED' ? 'Approved' : r.status === 'REJECTED' ? 'Rejected' : r.status}
                      </Badge>
                      {r.rejectionReason && (
                        <p className="text-xs text-muted-foreground">Reason: {r.rejectionReason}</p>
                      )}
                      {r.approvedPosting && (
                        <p className="text-xs text-muted-foreground">Posted: {r.approvedPosting.txnNumber}</p>
                      )}
                    </TableCell>
                    <TableCell>
                      {canApprove && r.status === 'DRAFT' && (
                        <div className="flex items-center">
                          <Button variant="ghost" size="icon" title="Approve" onClick={() => setApproveTarget(r)}>
                            <CheckCircle2 className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" title="Reject" onClick={() => { setRejectTarget(r); setRejectReason(''); }}>
                            <XCircle className="h-4 w-4" />
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {approveTarget && (
        <ConfirmDialog
          open
          onOpenChange={(v) => { if (!v) setApproveTarget(null); }}
          title={`Apply adjustment ${approveTarget.txnNumber}`}
          description={`${approveTarget.item.name} — ${approveTarget.direction === 1 ? '+' : '−'}${approveTarget.quantity} at ${approveTarget.warehouse.code}. This changes stock immediately.`}
          confirmText="Approve & apply"
          onConfirm={() => void approve(approveTarget)}
        />
      )}

      <Dialog open={Boolean(rejectTarget)} onOpenChange={(v) => { if (!v && !submitting) setRejectTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reject adjustment {rejectTarget?.txnNumber}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="adjustment-rejection-reason">Rejection reason *</Label>
            <Textarea
              id="adjustment-rejection-reason"
              rows={3}
              maxLength={500}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why this stock adjustment is not approved."
            />
            <p className="text-xs text-muted-foreground">The reason and your decision will be retained in the audit history. Rejection does not change stock.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectTarget(null)} disabled={submitting}>Cancel</Button>
            <Button variant="destructive" onClick={() => void reject()} disabled={submitting || !rejectReason.trim()}>
              {submitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Reject request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={requestOpen} onOpenChange={(v) => (!v ? setRequestOpen(false) : undefined)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Request Stock Adjustment</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Item *</Label>
              <Select value={reqItemId} onValueChange={setReqItemId}>
                <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
                <SelectContent className="max-h-64">
                  {items.map((i) => (
                    <SelectItem key={i.id} value={i.id}>{i.itemCode} — {i.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Warehouse *</Label>
              <Select value={reqWarehouseId} onValueChange={setReqWarehouseId}>
                <SelectTrigger><SelectValue placeholder="Select warehouse" /></SelectTrigger>
                <SelectContent>
                  {warehouses.map((w) => (
                    <SelectItem key={w.id} value={w.id}>{w.code} — {w.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Direction *</Label>
                <Select value={reqDirection} onValueChange={(v) => setReqDirection(v as '1' | '-1')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">Add stock (+)</SelectItem>
                    <SelectItem value="-1">Remove stock (−)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Quantity *</Label>
                <Input
                  type="number"
                  step="any"
                  min="0"
                  value={reqQuantity}
                  onChange={(e) => setReqQuantity(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Reason</Label>
              <Textarea
                rows={2}
                placeholder="Cycle count difference, damage, expiry…"
                value={reqRemarks}
                onChange={(e) => setReqRemarks(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRequestOpen(false)}>Cancel</Button>
            <Button onClick={request} disabled={submitting}>
              {submitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Submit for approval
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
