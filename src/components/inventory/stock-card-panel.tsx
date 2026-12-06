'use client';

/** Stock card — chronological movements and running balance for one item. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, ScrollText, Search } from 'lucide-react';
import { toast } from 'sonner';
import {
  stockApi,
  type InventoryItem,
  type StockCardEntry,
} from '@/services/inventory-api';
import { TxnTypePill, formatMinor, formatQty } from './inventory-ui';

interface Props {
  items: InventoryItem[];
  canClose?: boolean;
  onOpenItem?: (itemId: string) => void;
}

export function StockCardPanel({ items, onOpenItem }: Props) {
  const [itemId, setItemId] = useState<string>('');
  const [card, setCard] = useState<StockCardEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');

  const load = useCallback(
    async (id: string) => {
      if (!id) {
        setCard([]);
        return;
      }
      setLoading(true);
      try {
        const res = await stockApi.getStockCard(id);
        setCard(res.data?.card ?? []);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Failed to load stock card');
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void load(itemId);
  }, [itemId, load]);

  const selected = itemId ? items.find((i) => i.id === itemId) : undefined;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? items.filter(
          (i) => i.name.toLowerCase().includes(q) || i.itemCode.toLowerCase().includes(q)
        )
      : items;
    return list.slice(0, 50);
  }, [items, search]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-1.5">
          <label htmlFor="stock-card-item-search" className="text-sm font-medium">Item</label>
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              id="stock-card-item-search"
              placeholder="Search items by name or code…"
              className="pl-8"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoComplete="off"
            />
          </div>
          {(search || !selected) && (
            <div className="max-h-56 overflow-y-auto rounded-lg border bg-card shadow-sm" role="listbox" aria-label="Items">
              {filtered.length === 0 ? (
                <p className="px-3 py-2 text-xs text-muted-foreground">No matching items.</p>
              ) : (
                filtered.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    role="option"
                    aria-selected={i.id === itemId}
                    onClick={() => { setItemId(i.id); setSearch(''); }}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm transition-colors hover:bg-muted focus-visible:bg-muted ${
                      i.id === itemId ? 'bg-muted font-medium' : ''
                    }`}
                  >
                    <span className="truncate">{i.name}</span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">{i.itemCode}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
        {selected && (
          <div className="flex items-center gap-2">
            {onOpenItem && (
              <Button variant="ghost" size="sm" onClick={() => onOpenItem(selected.id)}>
                Open profile
              </Button>
            )}
            <Button variant="outline" onClick={() => void load(itemId)} disabled={loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Refresh'}
            </Button>
          </div>
        )}
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <ScrollText className="h-4 w-4" /> Stock card
            {selected && (
              <span className="ml-1 text-sm font-normal text-muted-foreground">
                — {selected.name} <span className="font-mono text-xs">({selected.itemCode})</span>
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>#</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Warehouse</TableHead>
                <TableHead className="text-right">In</TableHead>
                <TableHead className="text-right">Out</TableHead>
                <TableHead className="text-right">Running</TableHead>
                <TableHead className="text-right">Unit cost</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead>Ref</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={10} className="h-24 text-center">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto" />
                  </TableCell>
                </TableRow>
              ) : !itemId ? (
                <TableRow>
                  <TableCell colSpan={10} className="h-24 text-center text-muted-foreground">
                    Choose an item above to see its movements
                  </TableCell>
                </TableRow>
              ) : card.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={10} className="h-24 text-center text-muted-foreground">
                    No movements recorded for this item yet
                  </TableCell>
                </TableRow>
              ) : (
                [...card].reverse().map((entry) => (
                  <TableRow key={`${entry.txnNumber}-${entry.runningQuantity}`} className={entry.status === 'REVERSED' ? 'opacity-50' : ''}>
                    <TableCell className="font-mono text-xs">{entry.txnNumber}</TableCell>
                    <TableCell className="text-xs whitespace-nowrap">
                      {new Date(entry.postedAt).toLocaleDateString()}
                    </TableCell>
                    <TableCell><TxnTypePill type={entry.type} size="sm" /></TableCell>
                    <TableCell className="text-xs">{entry.warehouseCode}</TableCell>
                    <TableCell className="text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                      {entry.inQuantity ? formatQty(entry.inQuantity) : ''}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-rose-600 dark:text-rose-400">
                      {entry.outQuantity ? formatQty(entry.outQuantity) : ''}
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{formatQty(entry.runningQuantity)}</TableCell>
                    <TableCell className="text-right tabular-nums">{entry.unitCostMinor == null ? '—' : formatMinor(entry.unitCostMinor)}</TableCell>
                    <TableCell className="text-right tabular-nums">{entry.totalCostMinor == null ? '—' : formatMinor(entry.totalCostMinor)}</TableCell>
                    <TableCell className="max-w-[140px] truncate text-xs text-muted-foreground">{entry.referenceDoc ?? '—'}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
