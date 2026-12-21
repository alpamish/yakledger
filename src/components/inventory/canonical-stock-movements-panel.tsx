'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { emitRefresh, subscribeRefresh } from '@/lib/live-refresh';
import {
  canonicalInventoryApi,
  type CanonicalInventoryItem,
  type CanonicalStockMove,
  type CanonicalWarehouse,
} from '@/services/inventory-api';

interface Props {
  canReverse: boolean;
}

const REVERSIBLE_SOURCES = new Set(['STOCK_ISSUE', 'STOCK_ADJUSTMENT', 'STOCK_OPENING']);

function localDateValue(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatQuantity(value: string): string {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toLocaleString(undefined, { maximumFractionDigits: 4 }) : value;
}

function formatAfnMinor(value: number): string {
  return (value / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function CanonicalStockMovementsPanel({ canReverse }: Props) {
  const [moves, setMoves] = useState<CanonicalStockMove[]>([]);
  const [items, setItems] = useState<CanonicalInventoryItem[]>([]);
  const [warehouses, setWarehouses] = useState<CanonicalWarehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState<CanonicalStockMove | null>(null);
  const [reversalDate, setReversalDate] = useState(localDateValue);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const [moveRows, itemRows, warehouseRows] = await Promise.all([
        canonicalInventoryApi.getMoves(500),
        canonicalInventoryApi.getItems(),
        canonicalInventoryApi.getWarehouses(),
      ]);
      setMoves(moveRows);
      setItems(itemRows);
      setWarehouses(warehouseRows);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to load canonical stock movements');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, tick]);

  useEffect(() => subscribeRefresh(() => setTick((value) => value + 1)), []);

  const itemNames = useMemo(() => new Map(items.map((item) => [item.id, `${item.code} — ${item.name}`])), [items]);
  const warehouseNames = useMemo(() => new Map(warehouses.map((warehouse) => [warehouse.id, `${warehouse.code} — ${warehouse.name}`])), [warehouses]);
  const reversedIds = useMemo(
    () => new Set(moves.filter((move) => move.source_type === 'STOCK_MOVE_REVERSAL').map((move) => move.source_id)),
    [moves]
  );

  const beginReverse = (move: CanonicalStockMove) => {
    setSelected(move);
    setReversalDate(localDateValue());
    setReason('');
  };

  const reverse = async () => {
    if (!selected || !reason.trim() || !reversalDate || submitting) return;
    setSubmitting(true);
    try {
      const reversal = await canonicalInventoryApi.reverseMovement(selected.id, reversalDate, reason.trim());
      toast.success(`Stock movement reversed. New movement: ${reversal.move_no}`);
      setSelected(null);
      setReason('');
      emitRefresh();
      setTick((value) => value + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Stock movement reversal failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>Canonical stock ledger</CardTitle>
          <CardDescription>
            Rust-backed stock movements and source-aware reversals. This ledger is separate from the legacy transaction list.
          </CardDescription>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => setTick((value) => value + 1)} disabled={refreshing}>
          {refreshing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          Refresh
        </Button>
      </CardHeader>
      <CardContent>
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="outline">Latest 500</Badge>
          <span>Only stock issues, adjustments and opening balances can be reversed here.</span>
          {!canReverse && <span>Reversal requires both inventory adjustment and accounting reversal permissions.</span>}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="px-3 py-2 font-medium">Movement</th>
                <th className="px-3 py-2 font-medium">Date</th>
                <th className="px-3 py-2 font-medium">Item / warehouse</th>
                <th className="px-3 py-2 text-right font-medium">Quantity</th>
                <th className="px-3 py-2 text-right font-medium">Value (AFN)</th>
                <th className="px-3 py-2 font-medium">Source</th>
                <th className="px-3 py-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="px-3 py-10 text-center text-muted-foreground"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></td></tr>
              ) : moves.length === 0 ? (
                <tr><td colSpan={7} className="px-3 py-10 text-center text-muted-foreground">No canonical stock movements found.</td></tr>
              ) : moves.map((move) => {
                const eligible = REVERSIBLE_SOURCES.has(move.source_type) && Boolean(move.journal_id);
                const alreadyReversed = reversedIds.has(move.id);
                const isReversal = move.source_type === 'STOCK_MOVE_REVERSAL';
                return (
                  <tr key={move.id} className="border-b last:border-0">
                    <td className="whitespace-nowrap px-3 py-3">
                      <div className="font-mono text-xs font-medium">{move.move_no}</div>
                      <div className="text-xs text-muted-foreground">{move.movement_type}</div>
                      {alreadyReversed && <Badge variant="secondary" className="mt-1">Reversed</Badge>}
                      {isReversal && <Badge variant="outline" className="mt-1">Reversal</Badge>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3">{new Date(`${move.move_date}T00:00:00`).toLocaleDateString()}</td>
                    <td className="min-w-[220px] px-3 py-3">
                      <div className="font-medium">{itemNames.get(move.item_id) ?? move.item_id}</div>
                      <div className="text-xs text-muted-foreground">{warehouseNames.get(move.warehouse_id) ?? move.warehouse_id}</div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{formatQuantity(move.quantity)}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{formatAfnMinor(move.value_minor)}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-xs">{move.source_type}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-right">
                      {canReverse && eligible && !alreadyReversed && !isReversal ? (
                        <Button type="button" size="sm" variant="outline" onClick={() => beginReverse(move)}>
                          <Undo2 className="mr-1.5 h-3.5 w-3.5" /> Reverse
                        </Button>
                      ) : alreadyReversed ? (
                        <span className="text-xs text-muted-foreground">Already reversed</span>
                      ) : eligible && !isReversal ? (
                        <span className="text-xs text-muted-foreground">No permission</span>
                      ) : (
                        <span className="text-xs text-muted-foreground">Source workflow</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>

      <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !submitting) setSelected(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reverse stock movement</DialogTitle>
            <DialogDescription>
              This posts a reversing journal and a compensating stock movement atomically. Goods receipts must be reversed from their receipt workflow.
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <div className="space-y-4">
              <div className="rounded-md bg-muted p-3 text-sm">
                <div className="font-medium">{selected.move_no}</div>
                <div className="text-muted-foreground">{itemNames.get(selected.item_id) ?? selected.item_id}</div>
                <div className="text-muted-foreground">{formatQuantity(selected.quantity)} · {formatAfnMinor(selected.value_minor)} AFN</div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="canonical-stock-reversal-date">Reversal date</Label>
                <Input id="canonical-stock-reversal-date" type="date" value={reversalDate} onChange={(event) => setReversalDate(event.target.value)} required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="canonical-stock-reversal-reason">Reason</Label>
                <Textarea id="canonical-stock-reversal-reason" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Explain why this movement is being reversed" rows={3} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSelected(null)} disabled={submitting}>Cancel</Button>
            <Button type="button" variant="destructive" onClick={() => void reverse()} disabled={!reason.trim() || !reversalDate || submitting}>
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Confirm reversal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
