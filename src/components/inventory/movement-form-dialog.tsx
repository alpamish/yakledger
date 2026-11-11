'use client';

/**
 * Stock movement posting form (Phase 2). One dialog handles all movement
 * kinds: receipt (with unit cost), issue, return, consumption, and transfer.
 * Quantities are major-unit floats; the unit cost is entered in major AFN and
 * converted to integer minor units before posting.
 */
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  stockApi,
  type InventoryItem,
  type Warehouse,
  type StockMovementKind,
} from '@/services/inventory-api';
import { fromMinor, toMinor } from '@/lib/money';

const KIND_OPTIONS: { value: StockMovementKind; label: string; hint: string; inbound: boolean }[] = [
  { value: 'RECEIPT', label: 'Receipt (GRN)', hint: 'Goods received into a warehouse', inbound: true },
  { value: 'ISSUE', label: 'Issue', hint: 'Issue stock out of a warehouse', inbound: false },
  { value: 'RETURN', label: 'Return to store', hint: 'Goods returned back into stock', inbound: true },
  { value: 'CONSUMPTION', label: 'Consumption', hint: 'Stock consumed (kitchen, fuel, site use)', inbound: false },
  { value: 'TRANSFER', label: 'Transfer', hint: 'Move stock between two warehouses', inbound: false },
];

const NONE = '__none__';

interface Props {
  open: boolean;
  onClose: () => void;
  items: InventoryItem[];
  warehouses: Warehouse[];
  defaultKind: StockMovementKind;
  defaultItemId?: string | null;
  onPosted: () => void;
}

export function MovementFormDialog({
  open,
  onClose,
  items,
  warehouses,
  defaultKind,
  defaultItemId,
  onPosted,
}: Props) {
  const [kind, setKind] = useState<StockMovementKind>(defaultKind);
  const [itemId, setItemId] = useState<string>(defaultItemId ?? NONE);
  const [warehouseId, setWarehouseId] = useState<string>(NONE);
  const [fromWarehouseId, setFromWarehouseId] = useState<string>(NONE);
  const [toWarehouseId, setToWarehouseId] = useState<string>(NONE);
  const [quantity, setQuantity] = useState<string>('');
  const [unitCost, setUnitCost] = useState<string>('');
  const [remarks, setRemarks] = useState('');
  const [referenceDoc, setReferenceDoc] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setKind(defaultKind);
    setItemId(defaultItemId ?? NONE);
    setWarehouseId(NONE);
    setFromWarehouseId(NONE);
    setToWarehouseId(NONE);
    setQuantity('');
    setUnitCost('');
    setRemarks('');
    setReferenceDoc('');
  }, [open, defaultKind, defaultItemId]);

  const kindMeta = KIND_OPTIONS.find((k) => k.value === kind)!;
  const selectedItem = items.find((i) => i.id === itemId);
  const unit = selectedItem?.baseUom?.code ?? '';

  const submit = async () => {
    const qty = Number(quantity);
    if (!itemId || itemId === NONE) return void toast.error('Select an item');
    if (!Number.isFinite(qty) || qty <= 0) return void toast.error('Enter a quantity greater than zero');

    setSubmitting(true);
    try {
      if (kind === 'TRANSFER') {
        if (fromWarehouseId === NONE || toWarehouseId === NONE) {
          toast.error('Choose source and destination warehouses');
          return;
        }
        if (fromWarehouseId === toWarehouseId) {
          toast.error('Source and destination must differ');
          return;
        }
        await stockApi.post('TRANSFER', {
          itemId,
          fromWarehouseId,
          toWarehouseId,
          quantity: qty,
          remarks: remarks || null,
          referenceDoc: referenceDoc || null,
          idempotencyKey: null,
        });
      } else if (kind === 'RECEIPT') {
        const costMinor = unitCost.trim() === '' ? undefined : toMinor(Number(unitCost));
        if (unitCost.trim() !== '' && (!Number.isFinite(Number(unitCost)) || costMinor! < 0)) {
          toast.error('Invalid unit cost');
          return;
        }
        if (warehouseId === NONE) {
          toast.error('Select a warehouse');
          return;
        }
        await stockApi.post('RECEIPT', {
          itemId,
          warehouseId,
          quantity: qty,
          unitCostMinor: costMinor,
          remarks: remarks || null,
          referenceDoc: referenceDoc || null,
          idempotencyKey: null,
        });
      } else {
        if (warehouseId === NONE) {
          toast.error('Select a warehouse');
          return;
        }
        await stockApi.post(kind, {
          itemId,
          warehouseId,
          quantity: qty,
          remarks: remarks || null,
          referenceDoc: referenceDoc || null,
          idempotencyKey: null,
        });
      }
      toast.success('Stock movement posted');
      onPosted();
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to post movement');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Post Stock Movement</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Movement type</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as StockMovementKind)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {KIND_OPTIONS.map((k) => (
                    <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{kindMeta.hint}</p>
            </div>
            <div className="space-y-1.5">
              <Label>Item *</Label>
              <Select value={itemId === NONE ? '' : itemId} onValueChange={setItemId}>
                <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
                <SelectContent className="max-h-64">
                  {items.map((i) => (
                    <SelectItem key={i.id} value={i.id}>
                      {i.itemCode} — {i.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {unit && <p className="text-xs text-muted-foreground">Measured in {unit}</p>}
            </div>
          </div>

          {kind === 'TRANSFER' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>From warehouse *</Label>
                <Select value={fromWarehouseId === NONE ? '' : fromWarehouseId} onValueChange={setFromWarehouseId}>
                  <SelectTrigger><SelectValue placeholder="Source" /></SelectTrigger>
                  <SelectContent>
                    {warehouses.map((w) => (
                      <SelectItem key={w.id} value={w.id}>{w.code} — {w.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>To warehouse *</Label>
                <Select value={toWarehouseId === NONE ? '' : toWarehouseId} onValueChange={setToWarehouseId}>
                  <SelectTrigger><SelectValue placeholder="Destination" /></SelectTrigger>
                  <SelectContent>
                    {warehouses.map((w) => (
                      <SelectItem key={w.id} value={w.id}>{w.code} — {w.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label>Warehouse *</Label>
              <Select value={warehouseId === NONE ? '' : warehouseId} onValueChange={setWarehouseId}>
                <SelectTrigger><SelectValue placeholder="Select warehouse" /></SelectTrigger>
                <SelectContent>
                  {warehouses.map((w) => (
                    <SelectItem key={w.id} value={w.id}>{w.code} — {w.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Quantity *</Label>
              <Input
                type="number"
                step="any"
                min="0"
                placeholder="0"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </div>
            {kind === 'RECEIPT' && (
              <div className="space-y-1.5">
                <Label>Unit cost (AFN)</Label>
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder="Leave empty to keep average"
                  value={unitCost}
                  onChange={(e) => setUnitCost(e.target.value)}
                />
                {unitCost.trim() !== '' && Number.isFinite(Number(unitCost)) && (
                  <p className="text-xs text-muted-foreground">
                    = {fromMinor(toMinor(Number(unitCost))).toFixed(2)} AFN × qty → re-averages stock value
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label>Reference doc</Label>
            <Input
              placeholder="PO / GRN / project reference (optional)"
              value={referenceDoc}
              onChange={(e) => setReferenceDoc(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Remarks</Label>
            <Textarea rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={submitting}>
            {submitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Post movement
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
