'use client';

/**
 * Item Profile — everything about one item in one place (redesign Phase 3).
 *
 * Replaces the old pattern where an item's balance, ledger history, stock
 * card and billing lived on four different tabs keyed by different IDs.
 * Navigation mirrors contractor-profile-view: breadcrumb + browser-back close
 * it, never leave the module.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Boxes,
  CalendarClock,
  ClipboardCheck,
  Coins,
  DollarSign,
  History,
  Loader2,
  PackagePlus,
  ScrollText,
  Tag,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { toast } from 'sonner';
import {
  inventoryItemsApi,
  stockApi,
  type InventoryItem,
  type InventoryBalance,
  type MachineryCompatibility,
  type StockCardEntry,
  type StockTransaction,
} from '@/services/inventory-api';
import { subscribeRefresh } from '@/lib/live-refresh';
import { ACCOUNTING_TREATMENT_LABELS, TRACKING_METHOD_LABELS } from '@/lib/inventory-constants';
import {
  Dash,
  DetailRow,
  NaturePill,
  Panel,
  SectionEmpty,
  SignedQty,
  StatTile,
  TxnTypePill,
  UseAreaPill,
  WarehouseTypePill,
  formatDate,
  formatMinor,
  formatQty,
  formatRelative,
} from './inventory-ui';

interface Props {
  itemId: string;
  canPost: boolean;
  canAdjust: boolean;
  onBack: () => void;
  /** Open MovementFormDialog pre-seeded with this item and kind. */
  onPost: (kind: 'RECEIPT' | 'ISSUE' | 'TRANSFER' | 'CONSUMPTION') => void;
  onRequestAdjustment: () => void;
}

export function ItemProfile({ itemId, canPost, canAdjust, onBack, onPost, onRequestAdjustment }: Props) {
  const [item, setItem] = useState<(InventoryItem & { compatibilities?: MachineryCompatibility[] }) | null>(null);
  const [balances, setBalances] = useState<InventoryBalance[]>([]);
  const [card, setCard] = useState<StockCardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [itemRes, balRes, cardRes] = await Promise.all([
        inventoryItemsApi.getById(itemId),
        stockApi.getBalances({ itemId }),
        stockApi.getStockCard(itemId),
      ]);
      if (!itemRes.data) setNotFound(true);
      else {
        setItem(itemRes.data);
        setBalances(balRes.data ?? []);
        setCard(cardRes.data?.card ?? []);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load item');
      setNotFound(true);
    } finally {
      setLoading(false);
    }
  }, [itemId]);

  useEffect(() => {
    load();
    return subscribeRefresh(load);
  }, [load]);

  const totals = useMemo(() => {
    const qty = balances.reduce((s, b) => s + b.quantity, 0);
    const value = balances.reduce((s, b) => s + Math.round(b.quantity * b.avgUnitCostMinor), 0);
    const lastMoved = card.length > 0 ? card[card.length - 1]?.postedAt : null;
    return { qty, value, lastMoved };
  }, [balances, card]);

  if (notFound && !loading) {
    return (
      <Panel title="Item not found" icon={Boxes}>
        <p className="text-sm text-muted-foreground">This item may have been removed.</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={onBack}>Back to items</Button>
      </Panel>
    );
  }

  if (loading && !item) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full rounded-xl" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[104px] rounded-xl" />)}
        </div>
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    );
  }

  const i = item!;
  const catPath = i.category?.parentId ? `${i.category.parent?.name ?? ''} / ${i.category.name}` : i.category?.name;

  return (
    <div className="space-y-4">
      {/* Header card */}
      <div className="rounded-xl border bg-card p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" /> Items
            </button>
            <h2 className="truncate text-xl font-bold tracking-tight">{i.name}</h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className="font-mono">{i.itemCode}</span>
              <span aria-hidden>·</span>
              <span>{catPath ?? '—'}</span>
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <NaturePill nature={i.nature} />
              <Badge variant="outline" className="text-[11px] font-medium">{TRACKING_METHOD_LABELS[i.trackingMethod]}</Badge>
              <Badge variant="outline" className="text-[11px] font-medium">{ACCOUNTING_TREATMENT_LABELS[i.accountingTreatment]}</Badge>
              <UseAreaPill area={i.useArea} />
              {!i.isActive && <Badge variant="outline" className="text-[11px] text-muted-foreground">Inactive</Badge>}
            </div>
          </div>
          {canPost && i.isActive && (
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button size="sm" className="gap-1.5" onClick={() => onPost('RECEIPT')}>
                <PackagePlus className="h-4 w-4" /> Receive
              </Button>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onPost('ISSUE')}>
                <Boxes className="h-4 w-4" /> Issue
              </Button>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onPost('TRANSFER')}>
                <ArrowLeftRight className="h-4 w-4" /> Transfer
              </Button>
              {canAdjust && (
                <Button size="sm" variant="ghost" className="gap-1.5" onClick={onRequestAdjustment}>
                  <ClipboardCheck className="h-4 w-4" /> Adjust
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Tiles */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label={`On hand (${i.baseUom?.code ?? 'units'})`}
          value={formatQty(totals.qty)}
          hint={`${balances.length} warehouse${balances.length === 1 ? '' : 's'}`}
          icon={Boxes}
          tone="emerald"
        />
        <StatTile
          label="Value at avg cost (AFN)"
          value={formatMinor(totals.value)}
          hint={i.reorderLevel != null ? `Reorder level: ${formatQty(i.reorderLevel)} ${i.baseUom?.code ?? ''}` : 'No reorder level set'}
          icon={Coins}
          tone={i.reorderLevel != null && totals.qty <= i.reorderLevel ? 'amber' : 'slate'}
        />
        <StatTile
          label="Billing"
          value={i.salePriceMinor != null ? `AFN ${formatMinor(i.salePriceMinor)}` : 'Company cost'}
          hint={i.salePriceMinor != null && i.purchasePriceMinor != null
            ? `Cost ${formatMinor(i.purchasePriceMinor)} · margin ${formatMinor(i.salePriceMinor - i.purchasePriceMinor)}`
            : i.isBillable ? 'Billable — no sale price yet' : 'Not chargeable'}
          icon={Tag}
          tone={i.salePriceMinor != null ? 'sky' : 'slate'}
        />
        <StatTile
          label="Last movement"
          value={<span className="text-base">{formatRelative(totals.lastMoved)}</span>}
          hint={totals.lastMoved ? formatDate(totals.lastMoved) : 'Never moved'}
          icon={CalendarClock}
          tone="violet"
        />
      </div>

      <Tabs defaultValue="stock">
        <TabsList>
          <TabsTrigger value="stock">Stock</TabsTrigger>
          <TabsTrigger value="movements">Movements</TabsTrigger>
          {(i.compatibilities?.length ?? 0) > 0 && <TabsTrigger value="compat">Compatibility</TabsTrigger>}
          <TabsTrigger value="details">Details</TabsTrigger>
        </TabsList>

        <TabsContent value="stock" className="mt-4">
          <Panel title="Balance by warehouse" icon={WarehouseIconFallback} bodyClassName="p-0">
            {balances.length === 0 ? (
              <div className="p-4">
                <SectionEmpty
                  icon={PackagePlus}
                  title="No stock recorded for this item"
                  description="Post a receipt to bring it into a warehouse."
                  action={canPost && i.isActive ? <Button size="sm" onClick={() => onPost('RECEIPT')}>Receive now</Button> : undefined}
                />
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Warehouse</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">On hand</TableHead>
                    <TableHead className="text-right">Avg unit cost (AFN)</TableHead>
                    <TableHead className="text-right">Value (AFN)</TableHead>
                    <TableHead className="text-right">Last movement</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {balances.map((b) => {
                    const low = i.reorderLevel != null && b.quantity <= i.reorderLevel;
                    return (
                      <TableRow key={b.id} className={low ? 'bg-amber-50/60 dark:bg-amber-950/20' : undefined}>
                        <TableCell className="font-medium">
                          <span className="mr-2 font-mono text-xs text-muted-foreground">{b.warehouse.code}</span>
                          {b.warehouse.name}
                          {low && <Badge className="ml-2 border-0 bg-amber-100 text-[10px] text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">Below reorder</Badge>}
                        </TableCell>
                        <TableCell><WarehouseTypePill type={b.warehouse.warehouseType} size="sm" /></TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {formatQty(b.quantity)} <span className="text-[10px] font-normal text-muted-foreground">{i.baseUom?.code}</span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{b.avgUnitCostMinor > 0 ? formatMinor(b.avgUnitCostMinor) : <Dash />}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatMinor(Math.round(b.quantity * b.avgUnitCostMinor))}</TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground">{formatRelative(b.lastMovementAt)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="movements" className="mt-4">
          <Panel title="Movement history & running balance" icon={ScrollText} description="Chronological stock card for this item" bodyClassName="p-0">
            {card.length === 0 ? (
              <div className="p-4"><SectionEmpty icon={History} title="No movements recorded" description="Every posted transaction will appear here with its running balance." /></div>
            ) : (
              <div className="max-h-[480px] overflow-y-auto">
                <Table>
                  <TableHeader className="sticky top-0 z-10 bg-card">
                    <TableRow>
                      <TableHead>#</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>WH</TableHead>
                      <TableHead className="text-right">In</TableHead>
                      <TableHead className="text-right">Out</TableHead>
                      <TableHead className="text-right">Running</TableHead>
                      <TableHead className="text-right">Total (AFN)</TableHead>
                      <TableHead>Ref</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[...card].reverse().map((e) => (
                      <TableRow key={`${e.txnNumber}-${e.runningQuantity}`} className={e.status === 'REVERSED' ? 'opacity-50' : undefined}>
                        <TableCell className="font-mono text-xs">{e.txnNumber}</TableCell>
                        <TableCell className="whitespace-nowrap text-xs">{formatDate(e.postedAt)}</TableCell>
                        <TableCell><TxnTypePill type={e.type} size="sm" /></TableCell>
                        <TableCell className="text-xs">{e.warehouseCode}</TableCell>
                        <TableCell className="text-right tabular-nums text-emerald-600 dark:text-emerald-400">{e.inQuantity ? formatQty(e.inQuantity) : ''}</TableCell>
                        <TableCell className="text-right tabular-nums text-rose-600 dark:text-rose-400">{e.outQuantity ? formatQty(e.outQuantity) : ''}</TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">{formatQty(e.runningQuantity)}</TableCell>
                        <TableCell className="text-right tabular-nums">{e.totalCostMinor == null ? <Dash /> : formatMinor(e.totalCostMinor)}</TableCell>
                        <TableCell className="max-w-[140px] truncate text-xs text-muted-foreground">{e.referenceDoc ?? <Dash />}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </Panel>
        </TabsContent>

        {(i.compatibilities?.length ?? 0) > 0 && (
          <TabsContent value="compat" className="mt-4">
            <Panel title="Fits these machines" icon={Wrench} description="Machinery compatibility records from the equipment module" bodyClassName="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Machinery</TableHead>
                    <TableHead>Type / model</TableHead>
                    <TableHead>Effective</TableHead>
                    <TableHead>Notes</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {i.compatibilities!.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-medium">{c.machinery?.machineryName ?? <Dash />}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {c.machinery?.machineryType ?? c.machineryModel ?? <Dash />}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {c.effectiveFrom || c.effectiveTo
                          ? `${formatDate(c.effectiveFrom)} → ${c.effectiveTo ? formatDate(c.effectiveTo) : 'open'}`
                          : <Dash />}
                      </TableCell>
                      <TableCell className="max-w-[220px] truncate text-xs text-muted-foreground">{c.notes ?? <Dash />}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Panel>
          </TabsContent>
        )}

        <TabsContent value="details" className="mt-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel title="Classification & units" icon={Tag}>
              <div className="divide-y">
                <DetailRow label="Item code" value={i.itemCode} mono />
                <DetailRow label="Category" value={catPath ?? '—'} />
                <DetailRow label="Nature" value={<NaturePill nature={i.nature} />} />
                <DetailRow label="Tracking method" value={TRACKING_METHOD_LABELS[i.trackingMethod]} />
                <DetailRow label="Accounting treatment" value={ACCOUNTING_TREATMENT_LABELS[i.accountingTreatment]} />
                <DetailRow label="Base unit" value={`${i.baseUom?.code ?? '—'} — ${i.baseUom?.name ?? ''}`} />
                <DetailRow label="Use area" value={<UseAreaPill area={i.useArea} />} />
                <DetailRow label="Reorder level" value={i.reorderLevel != null ? `${formatQty(i.reorderLevel)} ${i.baseUom?.code ?? ''}` : 'Not set'} />
              </div>
            </Panel>
            <Panel title="Billing & references" icon={DollarSign}>
              <div className="divide-y">
                <DetailRow label="Description" value={i.description || '—'} />
                <DetailRow label="Brand" value={i.brand || '—'} />
                <DetailRow label="Part number" value={i.partNumber || '—'} mono />
                <DetailRow label="Oil spec" value={i.oilSpec || '—'} />
                <DetailRow label="Purchase price (ref.)" value={i.purchasePriceMinor != null ? `AFN ${formatMinor(i.purchasePriceMinor)}` : '—'} />
                <DetailRow label="Sale price" value={i.salePriceMinor != null ? `AFN ${formatMinor(i.salePriceMinor)}` : '—'} />
                <DetailRow label="Settlement default" value={i.defaultSettlementMethod === 'DEDUCT_FROM_CONTRACTOR' ? 'Deduct from contractor' : 'Free / company supplied'} />
                <DetailRow label="Created" value={`${formatDate(i.createdAt)} · by ${i.createdBy}`} />
              </div>
            </Panel>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** Warehouse icon under a stable local name (lucide exports it as `Warehouse`). */
function WarehouseIconFallback({ className }: { className?: string }) {
  return <Boxes className={className} />;
}
