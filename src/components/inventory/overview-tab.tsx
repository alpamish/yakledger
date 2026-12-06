'use client';

/**
 * Inventory Overview — the landing screen of the redesigned module.
 *
 * Answers four questions at a glance: what is the stock worth, what needs
 * ordering, what is stuck in approval, what moved recently. Every figure comes
 * from /api/inventory/alerts or /api/inventory/valuation pre-aggregated in
 * minor units (DESIGN.md: no money math in components).
 */
import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CalendarClock,
  ClipboardCheck,
  Coins,
  History,
  PackageX,
  RefreshCw,
  TimerOff,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from 'sonner';
import {
  inventoryAlertsApi,
  inventoryValuationApi,
  stockApi,
  type StockAlerts,
  type StockTransaction,
} from '@/services/inventory-api';
import {
  Panel,
  SignedQty,
  StatTile,
  SectionEmpty,
  TxnTypePill,
  formatMinor,
  formatQty,
  formatRelative,
} from './inventory-ui';
import { emitRefresh, subscribeRefresh } from '@/lib/live-refresh';

interface Props {
  canApprove: boolean;
  /** Navigate into another tab of the page (e.g. low-stock → balances). */
  onNavigate: (tab: string) => void;
  /** Open the Item Profile for one item. */
  onOpenItem: (itemId: string) => void;
}

export function OverviewTab({ canApprove, onNavigate, onOpenItem }: Props) {
  const [alerts, setAlerts] = useState<StockAlerts | null>(null);
  const [recent, setRecent] = useState<StockTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [a, t] = await Promise.all([
        inventoryAlertsApi.get(),
        stockApi.getTransactions({ pageSize: 8, status: 'POSTED' }),
      ]);
      setAlerts(a.data ?? null);
      setRecent(t.data?.data ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load stock overview');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    return subscribeRefresh(load);
  }, [load]);

  if (error && !alerts) {
    return (
      <Panel title="Could not load the overview" icon={AlertTriangle}>
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{error}</p>
          <Button variant="outline" size="sm" onClick={() => { setLoading(true); load(); }}>
            <RefreshCw className="mr-2 h-4 w-4" /> Retry
          </Button>
        </div>
      </Panel>
    );
  }

  const s = alerts?.summary;

  return (
    <div className="space-y-4">
      {/* KPI row */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {loading && !s ? (
          Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[104px] rounded-xl" />)
        ) : (
          <>
            <StatTile
              label="Stock value (cost)"
              value={`AFN ${formatMinor(s?.stockValueMinor ?? 0)}`}
              hint={`${s?.totalItems ?? 0} active items across warehouses`}
              icon={Coins}
              tone="emerald"
              onClick={() => onNavigate('valuation')}
            />
            <StatTile
              label="Below reorder level"
              value={s?.itemsBelowReorder ?? 0}
              hint={s?.itemsBelowReorder ? 'Review and receive — sorted by urgency' : 'Nothing below its reorder point'}
              icon={PackageX}
              tone={(s?.itemsBelowReorder ?? 0) > 0 ? 'amber' : 'slate'}
              progress={s && s.totalItems > 0 ? Math.min(1, s.itemsBelowReorder / s.totalItems) : undefined}
              onClick={() => onNavigate('movements')}
            />
            <StatTile
              label="Pending adjustments"
              value={s?.pendingAdjustments ?? 0}
              hint={canApprove ? 'Awaiting your approval' : 'Awaiting approval by a manager'}
              icon={ClipboardCheck}
              tone={(s?.pendingAdjustments ?? 0) > 0 ? 'violet' : 'slate'}
              onClick={() => onNavigate(canApprove ? 'adjustments' : 'movements')}
            />
            <StatTile
              label="Movements this month"
              value={s?.movementsThisMonth ?? 0}
              hint={s?.deadStockValueMinor ? `AFN ${formatMinor(s.deadStockValueMinor)} idle >90 days` : 'No dead stock detected'}
              icon={CalendarClock}
              tone="sky"
              onClick={() => onNavigate('movements')}
            />
          </>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        {/* Low-stock queue — the most actionable panel, gets the wide column */}
        <Panel
          className="xl:col-span-3"
          title="Low-stock queue"
          icon={PackageX}
          description="On-hand at or below the item's reorder level, most urgent first"
          action={
            <Button variant="ghost" size="sm" onClick={() => onNavigate('movements')} className="gap-1 text-xs">
              All balances <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          }
          bodyClassName="p-0"
        >
          {loading && !alerts ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12 rounded-lg" />)}
            </div>
          ) : (alerts?.lowStock.length ?? 0) === 0 ? (
            <div className="p-4">
              <SectionEmpty
                icon={Boxes}
                title="Everything above its reorder point"
                description="Set reorder levels on item forms so this queue reflects real minimum stock."
              />
            </div>
          ) : (
            <ul className="divide-y">
              {alerts!.lowStock.slice(0, 8).map((r) => {
                const out = r.quantity <= 0;
                return (
                  <li key={`${r.itemId}-${r.warehouseId}`}>
                    <button
                      type="button"
                      onClick={() => onOpenItem(r.itemId)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
                    >
                      <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                        style={{ backgroundColor: out ? '#e11d481a' : '#d977061a', color: out ? '#e11d48' : '#d97706' }}
                      >
                        <AlertTriangle className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          {r.itemName}
                          <span className="ml-2 font-mono text-xs text-muted-foreground">{r.itemCode}</span>
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {out ? 'Out of stock' : `Short by ${formatQty(r.shortfall)} ${r.uomCode ?? ''}`} · {r.warehouseCode}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-sm font-semibold tabular-nums" style={{ color: out ? '#e11d48' : '#d97706' }}>
                          {formatQty(r.quantity)} <span className="text-[10px] font-normal opacity-70">{r.uomCode}</span>
                        </span>
                        <span className="block text-[11px] text-muted-foreground tabular-nums">min {formatQty(r.reorderLevel)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
              {alerts!.lowStock.length > 8 && (
                <li className="px-4 py-2 text-center">
                  <Button variant="ghost" size="sm" className="text-xs" onClick={() => onNavigate('movements')}>
                    +{alerts!.lowStock.length - 8} more
                  </Button>
                </li>
              )}
            </ul>
          )}
        </Panel>

        {/* Recent activity */}
        <Panel
          className="xl:col-span-2"
          title="Recent movements"
          icon={History}
          description="Latest posted stock transactions"
          action={
            <Button variant="ghost" size="sm" onClick={() => onNavigate('movements')} className="gap-1 text-xs">
              Ledger <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          }
          bodyClassName="p-0"
        >
          {loading && !alerts ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10 rounded-lg" />)}
            </div>
          ) : recent.length === 0 ? (
            <div className="p-4">
              <SectionEmpty
                icon={History}
                title="No movements yet"
                description="Post a receipt to bring stock into a warehouse."
              />
            </div>
          ) : (
            <ul className="divide-y">
              {recent.map((t) => (
                <li key={t.id} className="flex items-center gap-3 px-4 py-2">
                  <span className="w-20 shrink-0 font-mono text-[11px] text-muted-foreground">{t.txnNumber}</span>
                  <span className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => onOpenItem(t.itemId)}
                      className="block max-w-full truncate text-left text-sm hover:underline focus-visible:underline"
                    >
                      {t.item.name}
                    </button>
                    <span className="block text-[11px] text-muted-foreground">
                      {t.warehouse.code} · {formatRelative(t.postedAt)}
                    </span>
                  </span>
                  <TxnTypePill type={t.type} size="sm" />
                  <SignedQty quantity={t.quantity} direction={t.direction} className="w-20 text-right text-sm" />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* Dead stock strip */}
      {(alerts?.deadStock.length ?? 0) > 0 && (
        <Panel
          title="Dead stock — untouched for over 90 days"
          icon={TimerOff}
          description="Capital sitting on shelves; consider transfers, sales, or write-down adjustments"
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {alerts!.deadStock.slice(0, 6).map((d) => (
              <button
                key={`${d.itemId}-${d.warehouseId}`}
                type="button"
                onClick={() => onOpenItem(d.itemId)}
                className="flex items-center justify-between gap-3 rounded-lg border bg-background/50 px-3 py-2 text-left transition-colors hover:border-amber-400/60 hover:bg-amber-50/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:hover:bg-amber-950/20"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{d.itemName}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {d.warehouseCode} · {d.daysIdle}d idle · {formatQty(d.quantity)} {d.uomCode}
                  </span>
                </span>
                <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-600 dark:text-slate-300">
                  {formatMinor(d.valueMinor)}
                </span>
              </button>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
