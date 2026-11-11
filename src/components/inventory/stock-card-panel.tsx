'use client';

/** Stock card — chronological movements and running balance for one item. */
import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, ScrollText } from 'lucide-react';
import { toast } from 'sonner';
import {
  stockApi,
  type InventoryItem,
  type StockCardEntry,
} from '@/services/inventory-api';
import { TRANSACTION_TYPE_LABELS, type StockTransactionTypeValue } from '@/lib/inventory-constants';
import { fromMinor } from '@/lib/money';

interface Props {
  items: InventoryItem[];
  canClose?: boolean;
}

const NONE = '__none__';

export function StockCardPanel({ items }: Props) {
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

  const filteredItems = search
    ? items.filter(
        (i) =>
          i.name.toLowerCase().includes(search.toLowerCase()) ||
          i.itemCode.toLowerCase().includes(search.toLowerCase())
      )
    : items;

  const formatMoney = (minor: number | null | undefined) =>
    minor == null ? '—' : fromMinor(minor).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
        <div className="flex-1 min-w-[200px] space-y-1.5">
          <Label>Item</Label>
          <Input
            placeholder="Filter items…"
            className="mb-2"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select value={itemId || NONE} onValueChange={(v) => setItemId(v === NONE ? '' : v)}>
            <SelectTrigger><SelectValue placeholder="Select an item to show its card" /></SelectTrigger>
            <SelectContent className="max-h-64">
              <SelectItem value={NONE}>(none)</SelectItem>
              {filteredItems.map((i) => (
                <SelectItem key={i.id} value={i.id}>{i.itemCode} — {i.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {itemId && (
          <Button variant="outline" onClick={() => void load(itemId)} disabled={loading}>
            Refresh
          </Button>
        )}
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <ScrollText className="h-4 w-4" /> Stock card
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
                card.map((entry) => (
                  <TableRow key={entry.txnNumber} className={entry.status === 'REVERSED' ? 'opacity-50' : ''}>
                    <TableCell className="font-mono text-xs">{entry.txnNumber}</TableCell>
                    <TableCell className="text-xs whitespace-nowrap">
                      {new Date(entry.postedAt).toLocaleDateString()}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={entry.type === 'RECEIPT' || entry.type === 'RETURN' || entry.type === 'TRANSFER_IN' ? 'secondary' : 'outline'}
                      >
                        {TRANSACTION_TYPE_LABELS[entry.type as StockTransactionTypeValue] ?? entry.type}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">{entry.warehouseCode}</TableCell>
                    <TableCell className="text-right text-emerald-600 dark:text-emerald-400">
                      {entry.inQuantity ? entry.inQuantity : ''}
                    </TableCell>
                    <TableCell className="text-right text-red-600 dark:text-red-400">
                      {entry.outQuantity ? entry.outQuantity : ''}
                    </TableCell>
                    <TableCell className="text-right font-medium">{entry.runningQuantity}</TableCell>
                    <TableCell className="text-right">{formatMoney(entry.unitCostMinor)}</TableCell>
                    <TableCell className="text-right">{formatMoney(entry.totalCostMinor)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{entry.referenceDoc ?? '—'}</TableCell>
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
