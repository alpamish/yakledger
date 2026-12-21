'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
import {
  canonicalInventoryApi,
  type CanonicalInventoryItem,
  type CanonicalWarehouse,
} from '@/services/inventory-api';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}

function localDateValue(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function OpeningStockDialog({ open, onClose, onCreated }: Props) {
  const [items, setItems] = useState<CanonicalInventoryItem[]>([]);
  const [warehouses, setWarehouses] = useState<CanonicalWarehouse[]>([]);
  const [itemId, setItemId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [openingDate, setOpeningDate] = useState(localDateValue);
  const [quantity, setQuantity] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    Promise.all([canonicalInventoryApi.getItems(), canonicalInventoryApi.getWarehouses()])
      .then(([nextItems, nextWarehouses]) => {
        if (!active) return;
        setItems(nextItems.filter((item) => item.is_active));
        setWarehouses(nextWarehouses.filter((warehouse) => warehouse.is_active));
      })
      .catch((error) => {
        if (active) toast.error(error instanceof Error ? error.message : 'Failed to load canonical inventory selectors');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setItemId('');
    setWarehouseId('');
    setOpeningDate(localDateValue());
    setQuantity('');
    setUnitCost('');
    setDescription('');
  }, [open]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const qty = Number(quantity);
    const cost = Number(unitCost);
    if (!itemId || !warehouseId) {
      toast.error('Select an item and warehouse');
      return;
    }
    if (!openingDate || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(cost) || cost <= 0) {
      toast.error('Enter a valid date, positive quantity, and positive unit cost');
      return;
    }

    setSaving(true);
    try {
      const created = await canonicalInventoryApi.createOpeningStock({
        opening_date: openingDate,
        item_id: itemId,
        warehouse_id: warehouseId,
        quantity: quantity.trim(),
        unit_cost: unitCost.trim(),
        description: description.trim() || 'Opening stock balance',
      });
      toast.success(`Opening stock ${created.move_no} posted`);
      onCreated();
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to post opening stock');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => (!value ? onClose() : undefined)}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Record opening stock</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading canonical items and warehouses…
            </div>
          ) : (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="opening-stock-item">Inventory item *</Label>
                  <Select value={itemId} onValueChange={setItemId}>
                    <SelectTrigger id="opening-stock-item"><SelectValue placeholder="Select item" /></SelectTrigger>
                    <SelectContent>
                      {items.map((item) => (
                        <SelectItem key={item.id} value={item.id}>{item.code} — {item.name} ({item.unit})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="opening-stock-warehouse">Warehouse *</Label>
                  <Select value={warehouseId} onValueChange={setWarehouseId}>
                    <SelectTrigger id="opening-stock-warehouse"><SelectValue placeholder="Select warehouse" /></SelectTrigger>
                    <SelectContent>
                      {warehouses.map((warehouse) => (
                        <SelectItem key={warehouse.id} value={warehouse.id}>{warehouse.code} — {warehouse.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {items.length === 0 || warehouses.length === 0 ? (
                <p className="text-sm text-amber-600">
                  {items.length === 0 ? 'No active Rust inventory items are available. ' : ''}
                  {warehouses.length === 0 ? 'No active Rust warehouses are available.' : ''}
                  Create the required records in the canonical inventory backend first.
                </p>
              ) : null}
              <div className="grid gap-2 sm:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="opening-stock-date">Opening date *</Label>
                  <Input id="opening-stock-date" type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} required />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="opening-stock-quantity">Quantity *</Label>
                  <Input id="opening-stock-quantity" type="number" min="0.000001" step="any" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="opening-stock-unit-cost">Unit cost (AFN) *</Label>
                  <Input id="opening-stock-unit-cost" type="number" min="0.000001" step="any" inputMode="decimal" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} required />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="opening-stock-description">Description</Label>
                <Input id="opening-stock-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder="Opening balance from physical stock count" />
              </div>
              <p className="text-xs text-muted-foreground">
                This posts both the opening inventory journal and stock-ledger movement atomically. Each item/warehouse pair can have only one opening entry.
              </p>
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={loading || saving || items.length === 0 || warehouses.length === 0}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Post opening stock
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
