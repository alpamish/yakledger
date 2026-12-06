'use client';

/**
 * Stock movement posting form (Phase 2). One dialog handles all movement
 * kinds: receipt (with unit cost), issue, return, consumption, and transfer.
 * Quantities are major-unit floats; the unit cost is entered in major AFN and
 * converted to integer minor units before posting.
 *
 * Phase 3 integration: when the user may issue supplies, an ISSUE can target a
 * machine or a contractor. That path posts through the machinery-supplies
 * service so the stock issue, supply record and (for billable items) the
 * pending contractor deduction are created atomically.
 */
import { useEffect, useMemo, useState } from 'react';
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
  machinerySuppliesApi,
  type InventoryItem,
  type Warehouse,
  type StockMovementKind,
  type MachinerySupplyIssuePayload,
} from '@/services/inventory-api';
import { fromMinor, toMinor } from '@/lib/money';

const KIND_OPTIONS: { value: StockMovementKind; label: string; hint: string; inbound: boolean }[] = [
  { value: 'RECEIPT', label: 'Receipt (GRN)', hint: 'Goods received into a warehouse', inbound: true },
  { value: 'ISSUE', label: 'Issue', hint: 'Issue stock out of a warehouse', inbound: false },
  { value: 'RETURN', label: 'Return to store', hint: 'Goods returned back into stock', inbound: true },
  { value: 'CONSUMPTION', label: 'Consumption', hint: 'Stock consumed (kitchen, fuel, site use)', inbound: false },
  { value: 'TRANSFER', label: 'Transfer', hint: 'Move stock between two warehouses', inbound: false },
];

const SUPPLY_TYPES: { value: MachinerySupplyIssuePayload['supplyType']; label: string }[] = [
  { value: 'OIL', label: 'Oil / lubricant' },
  { value: 'FILTER', label: 'Filter' },
  { value: 'SPARE_PART', label: 'Spare part' },
  { value: 'OTHER', label: 'Other' },
];

const SUPPLY_PURPOSES: { value: MachinerySupplyIssuePayload['purpose']; label: string }[] = [
  { value: 'TOPUP', label: 'Top-up' },
  { value: 'SCHEDULED_REPLACEMENT', label: 'Scheduled replacement' },
  { value: 'REPAIR', label: 'Repair' },
  { value: 'OTHER', label: 'Other' },
];

type RecipientType = 'NONE' | 'MACHINERY' | 'CONTRACTOR';
type SettlementMethod = 'FREE_COMPANY_SUPPLIED' | 'DEDUCT_FROM_CONTRACTOR';

const NONE = '__none__';

export interface SupplyMachineryOption {
  id: string;
  machineryName: string;
  ownershipType?: string | null;
  assignedContractorId?: string | null;
  status?: string;
}

export interface SupplyContractorOption {
  id: string;
  contractorName: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  items: InventoryItem[];
  warehouses: Warehouse[];
  defaultKind: StockMovementKind;
  defaultItemId?: string | null;
  onPosted: () => void;
  /** Machinery/contractor pickers + permission for the issue-to-recipient path. */
  canIssueSupply?: boolean;
  machineryOptions?: SupplyMachineryOption[];
  contractorOptions?: SupplyContractorOption[];
}

/** Best-effort supply type from the item's own attributes. */
function guessSupplyType(item: InventoryItem | undefined): MachinerySupplyIssuePayload['supplyType'] {
  if (!item) return 'OTHER';
  if (item.oilSpec) return 'OIL';
  if (item.filterType) return 'FILTER';
  if (item.partNumber || item.nature === 'SPARE_PART') return 'SPARE_PART';
  return 'OTHER';
}

/** Random idempotency key so a network retry cannot double-issue stock. */
function makeIdempotencyKey(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `inv-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function MovementFormDialog({
  open,
  onClose,
  items,
  warehouses,
  defaultKind,
  defaultItemId,
  onPosted,
  canIssueSupply = false,
  machineryOptions = [],
  contractorOptions = [],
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

  // Supply-issue (recipient) fields — only used when kind === 'ISSUE'.
  const [recipientType, setRecipientType] = useState<RecipientType>('NONE');
  const [machineryId, setMachineryId] = useState<string>(NONE);
  const [contractorId, setContractorId] = useState<string>(NONE);
  const [supplyType, setSupplyType] = useState<MachinerySupplyIssuePayload['supplyType']>('OTHER');
  const [purpose, setPurpose] = useState<MachinerySupplyIssuePayload['purpose']>('TOPUP');
  const [settlementMethod, setSettlementMethod] = useState<SettlementMethod>('FREE_COMPANY_SUPPLIED');
  const [issueDate, setIssueDate] = useState('');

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
    setRecipientType('NONE');
    setMachineryId(NONE);
    setContractorId(NONE);
    setSupplyType('OTHER');
    setPurpose('TOPUP');
    setSettlementMethod('FREE_COMPANY_SUPPLIED');
    setIssueDate('');
  }, [open, defaultKind, defaultItemId]);

  // Recipient only applies to ISSUE; clear it when the kind changes.
  useEffect(() => {
    if (kind !== 'ISSUE') {
      setRecipientType('NONE');
      setMachineryId(NONE);
      setContractorId(NONE);
      setSettlementMethod('FREE_COMPANY_SUPPLIED');
    }
  }, [kind]);

  const kindMeta = KIND_OPTIONS.find((k) => k.value === kind)!;
  const selectedItem = items.find((i) => i.id === itemId);
  const unit = selectedItem?.baseUom?.code ?? '';

  const selectedMachine = useMemo(
    () => machineryOptions.find((m) => m.id === machineryId) ?? null,
    [machineryOptions, machineryId]
  );
  const isCompanyOwned = recipientType === 'MACHINERY' && selectedMachine?.ownershipType === 'COMPANY';
  const isDirectSale = recipientType === 'CONTRACTOR';
  const canDeduct = Boolean(selectedItem?.isBillable) &&
    (isDirectSale || (recipientType === 'MACHINERY' && Boolean(selectedMachine) && !isCompanyOwned));
  const qtyNumber = Number(quantity);
  const previewUnitMinor = selectedItem?.salePriceMinor ?? selectedItem?.purchasePriceMinor ?? null;
  const previewChargeMinor =
    canDeduct && settlementMethod === 'DEDUCT_FROM_CONTRACTOR' && previewUnitMinor != null && qtyNumber > 0
      ? Math.round(previewUnitMinor * qtyNumber)
      : null;

  const applyItemDefaults = (nextItemId: string) => {
    const item = items.find((i) => i.id === nextItemId);
    setItemId(nextItemId);
    setSupplyType(guessSupplyType(item));
    setSettlementMethod(
      item?.isBillable
        ? ((item.defaultSettlementMethod as SettlementMethod | undefined) ?? 'FREE_COMPANY_SUPPLIED')
        : 'FREE_COMPANY_SUPPLIED'
    );
  };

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
        toast.success('Stock movement posted');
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
        toast.success('Stock movement posted');
      } else if (kind === 'ISSUE' && canIssueSupply && recipientType !== 'NONE') {
        if (warehouseId === NONE) {
          toast.error('Select a warehouse');
          return;
        }
        if (recipientType === 'MACHINERY' && machineryId === NONE) {
          toast.error('Select machinery');
          return;
        }
        if (recipientType === 'CONTRACTOR' && contractorId === NONE) {
          toast.error('Select a contractor');
          return;
        }
        await machinerySuppliesApi.issue({
          itemId,
          warehouseId,
          machineryId: recipientType === 'MACHINERY' ? machineryId : null,
          contractorId: recipientType === 'CONTRACTOR' ? contractorId : null,
          quantity: qty,
          supplyType,
          purpose,
          settlementMethod: canDeduct ? settlementMethod : 'FREE_COMPANY_SUPPLIED',
          issueDate: issueDate || null,
          projectId: null,
          workOrderRef: referenceDoc || null,
          notes: remarks || null,
          idempotencyKey: makeIdempotencyKey(),
        });
        toast.success(
          canDeduct && settlementMethod === 'DEDUCT_FROM_CONTRACTOR'
            ? 'Supply issued — stock deducted and charge queued for the contractor'
            : 'Supply issued — stock deducted'
        );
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
        toast.success('Stock movement posted');
      }
      onPosted();
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to post movement');
    } finally {
      setSubmitting(false);
    }
  };

  const showRecipient = kind === 'ISSUE' && canIssueSupply;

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
              <Select value={itemId === NONE ? '' : itemId} onValueChange={applyItemDefaults}>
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

          {showRecipient && (
            <div className="rounded-lg border bg-muted/30 p-3 space-y-3">
              <div className="space-y-1.5">
                <Label>Issue to</Label>
                <Select
                  value={recipientType}
                  onValueChange={(v) => {
                    const next = v as RecipientType;
                    setRecipientType(next);
                    setMachineryId(NONE);
                    setContractorId(NONE);
                    setSettlementMethod('FREE_COMPANY_SUPPLIED');
                  }}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">Stock only (no recipient)</SelectItem>
                    <SelectItem value="MACHINERY">Machinery</SelectItem>
                    <SelectItem value="CONTRACTOR">Contractor (direct sale / issue)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {recipientType === 'MACHINERY' && (
                <div className="space-y-1.5">
                  <Label>Machinery *</Label>
                  <Select value={machineryId} onValueChange={setMachineryId}>
                    <SelectTrigger><SelectValue placeholder="Select machinery" /></SelectTrigger>
                    <SelectContent className="max-h-64">
                      {machineryOptions
                        .filter((m) => m.status !== 'ARCHIVED')
                        .map((m) => (
                          <SelectItem key={m.id} value={m.id}>
                            {m.machineryName}
                            {m.ownershipType === 'COMPANY' ? ' · company-owned' : ''}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  {selectedMachine && !selectedMachine.assignedContractorId && selectedMachine.ownershipType !== 'COMPANY' && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      This machine has no assigned contractor — the issue can only be recorded as a free company supply.
                    </p>
                  )}
                </div>
              )}

              {recipientType === 'CONTRACTOR' && (
                <div className="space-y-1.5">
                  <Label>Contractor *</Label>
                  <Select value={contractorId} onValueChange={setContractorId}>
                    <SelectTrigger><SelectValue placeholder="Select contractor" /></SelectTrigger>
                    <SelectContent className="max-h-64">
                      {contractorOptions.map((c) => (
                        <SelectItem key={c.id} value={c.id}>{c.contractorName}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {recipientType !== 'NONE' && (
                <>
                  <div className="space-y-1.5">
                    <Label>Settlement treatment</Label>
                    <Select
                      value={settlementMethod}
                      onValueChange={(v) => setSettlementMethod(v as SettlementMethod)}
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
                      <p className="text-xs text-muted-foreground">
                        {!selectedItem
                          ? 'Select an item first.'
                          : !selectedItem.isBillable
                            ? 'This item is not billable — the issue is a free company cost.'
                            : isCompanyOwned
                              ? 'Company-owned machinery cannot be charged to a contractor.'
                              : 'Choose a machine or contractor to charge this issue.'}
                      </p>
                    )}
                    {previewChargeMinor != null && (
                      <p className="text-xs font-medium">
                        Charge to contractor: AFN {fromMinor(previewChargeMinor).toFixed(2)}
                        {previewUnitMinor != null && qtyNumber > 0 && (
                          <span className="font-normal text-muted-foreground">
                            {' '}({qtyNumber} × {fromMinor(previewUnitMinor).toFixed(2)})
                          </span>
                        )}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label>Supply type</Label>
                      <Select
                        value={supplyType}
                        onValueChange={(v) => setSupplyType(v as MachinerySupplyIssuePayload['supplyType'])}
                      >
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {SUPPLY_TYPES.map((t) => (
                            <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label>Purpose</Label>
                      <Select
                        value={purpose}
                        onValueChange={(v) => setPurpose(v as MachinerySupplyIssuePayload['purpose'])}
                      >
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {SUPPLY_PURPOSES.map((p) => (
                            <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label>Issue date</Label>
                    <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
                  </div>
                </>
              )}
            </div>
          )}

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
            <Label>{showRecipient && recipientType !== 'NONE' ? 'Work order ref' : 'Reference doc'}</Label>
            <Input
              placeholder="PO / GRN / work order / project reference (optional)"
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
