'use client';

/**
 * Inventory valuation tab.
 *
 * Shows the cost-based value of stock on hand (moving average), split by
 * warehouse, category and item, together with the recoverable (chargeable)
 * side driven by machinery charge settlements.
 *
 * All money arrives from the server in integer minor units (1 AFN = 100) and
 * is only formatted here — no money math in the component. Fuel is excluded:
 * it has its own reports.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Coins,
  Loader2,
  PiggyBank,
  RefreshCw,
  Wallet,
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
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { fromMinor } from '@/lib/money';
import {
  inventoryValuationApi,
  warehousesApi,
  inventoryCategoriesApi,
  type InventoryValuation,
  type InventoryValuationItem,
  type Warehouse,
  type InventoryCategory,
} from '@/services/inventory-api';
import { INVENTORY_USE_AREAS, USE_AREA_LABELS, type InventoryUseArea } from '@/lib/inventory-constants';

const NONE = '__none__';
const ALL = '__all__';

const fmtQty = (n: number) =>
  new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(n);

/** Minor units → grouped major units (currency is stated in the headers). */
const fmtMinor = (minor: number | null | undefined) =>
  fromMinor(minor ?? 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export function ValuationTab() {
  const [data, setData] = useState<InventoryValuation | null>(null);
  const [loading, setLoading] = useState(true);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [categories, setCategories] = useState<InventoryCategory[]>([]);

  const [warehouseId, setWarehouseId] = useState<string>(ALL);
  const [categoryId, setCategoryId] = useState<string>(ALL);
  const [useArea, setUseArea] = useState<string>(ALL);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const loadOptions = useCallback(async () => {
    try {
      const [whRes, catRes] = await Promise.all([
        warehousesApi.getAll({ includeInactive: true }),
        inventoryCategoriesApi.getAll({ includeInactive: true }),
      ]);
      setWarehouses(whRes.data ?? []);
      setCategories(catRes.data ?? []);
    } catch {
      // Filters are optional; the table still renders with the full dataset.
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await inventoryValuationApi.get({
        warehouseId: warehouseId === ALL ? undefined : warehouseId,
        categoryId: categoryId === ALL ? undefined : categoryId,
        useArea: useArea === ALL ? undefined : useArea,
        from: from || undefined,
        to: to || undefined,
      });
      setData(res.data ?? null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load valuation');
    } finally {
      setLoading(false);
    }
  }, [warehouseId, categoryId, useArea, from, to]);

  useEffect(() => {
    loadOptions();
  }, [loadOptions]);

  useEffect(() => {
    load();
  }, [load]);

  const totals = data?.totals;
  const items: InventoryValuationItem[] = data?.items ?? [];

  return (
    <div className="space-y-4">
      {/* KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Coins className="h-4 w-4 text-emerald-600" /> Stock value (cost)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {fmtMinor(totals?.stockValueMinor ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {totals?.itemCount ?? 0} item rows at moving-average cost
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <Wallet className="h-4 w-4 text-amber-600" /> Recoverable from contractors
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {fmtMinor(totals?.recoverableMinor ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {fmtMinor(totals?.recoveredMinor ?? 0)} already charged
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <PiggyBank className="h-4 w-4 text-slate-600" /> Company-borne (free issues)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {fmtMinor(totals?.companyBorneMinor ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Absorbed cost, not recoverable
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-2">
              <RefreshCw className="h-4 w-4 text-blue-600" /> Billed vs cost
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{fmtMinor(totals?.billedMinor ?? 0)}</div>
            <p className="text-xs text-muted-foreground mt-1">
              Charged at sale price · cost {fmtMinor(totals?.billedCostMinor ?? 0)} · margin{' '}
              {fmtMinor(totals?.marginMinor ?? 0)}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="pt-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-52">
              <Label className="text-xs">Warehouse</Label>
              <Select value={warehouseId} onValueChange={setWarehouseId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All warehouses</SelectItem>
                  {warehouses.map((w) => (
                    <SelectItem key={w.id} value={w.id}>{w.code} — {w.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-52">
              <Label className="text-xs">Category</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All categories</SelectItem>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-44">
              <Label className="text-xs">Use area</Label>
              <Select value={useArea} onValueChange={setUseArea}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All use areas</SelectItem>
                  {INVENTORY_USE_AREAS.map((a) => (
                    <SelectItem key={a} value={a}>{USE_AREA_LABELS[a as InventoryUseArea]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">From</Label>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" />
            </div>
            <div>
              <Label className="text-xs">To</Label>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" />
            </div>
            <Button variant="outline" onClick={load} disabled={loading}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Refresh'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* By warehouse / category */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">By warehouse</CardTitle>
          </CardHeader>
          <CardContent>
            {(data?.byWarehouse ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No stock on hand.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Warehouse</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Value (AFN)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data!.byWarehouse.map((w) => (
                    <TableRow key={w.warehouseId}>
                      <TableCell className="font-medium">
                        {w.warehouseCode} — {w.warehouseName}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{w.warehouseType}</TableCell>
                      <TableCell className="text-right">{fmtMinor(w.valueMinor)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">By category</CardTitle>
          </CardHeader>
          <CardContent>
            {(data?.byCategory ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No stock on hand.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Value (AFN)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data!.byCategory.map((c) => (
                    <TableRow key={c.categoryId}>
                      <TableCell className="font-medium">{c.categoryName || c.categoryCode}</TableCell>
                      <TableCell className="text-right">{fmtMinor(c.valueMinor)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Item detail */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Items</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No stock on hand.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead>Warehouse</TableHead>
                  <TableHead>Use area</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead className="text-right">Avg cost</TableHead>
                  <TableHead className="text-right">Value (AFN)</TableHead>
                  <TableHead className="text-right">Sale price</TableHead>
                  <TableHead>Billing</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((i) => (
                  <TableRow key={`${i.itemId}-${i.warehouseId}`}>
                    <TableCell className="font-medium">
                      {i.itemCode} — {i.itemName}
                    </TableCell>
                    <TableCell className="text-xs">
                      {i.warehouseCode} — {i.warehouseName}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{i.useArea ?? '—'}</TableCell>
                    <TableCell className="text-right">{fmtQty(i.quantity)}</TableCell>
                    <TableCell className="text-right">{fmtMinor(i.avgUnitCostMinor)}</TableCell>
                    <TableCell className="text-right font-medium">{fmtMinor(i.valueMinor)}</TableCell>
                    <TableCell className="text-right">
                      {i.salePriceMinor != null ? fmtMinor(i.salePriceMinor) : '—'}
                    </TableCell>
                    <TableCell>
                      {i.salePriceMinor != null ? (
                        <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                          Billable
                        </Badge>
                      ) : (
                        <Badge variant="outline">Company cost</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
