'use client';

import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import {
  inventoryItemsApi,
  unitsApi,
  type InventoryItem,
  type InventoryCategory,
} from '@/services/inventory-api';
import {
  INVENTORY_NATURES,
  INVENTORY_NATURE_LABELS,
  INVENTORY_TRACKING_METHODS,
  TRACKING_METHOD_LABELS,
  ACCOUNTING_TREATMENTS,
  ACCOUNTING_TREATMENT_LABELS,
  INVENTORY_USE_AREAS,
  USE_AREA_LABELS,
  FILTER_TYPES,
  FILTER_TYPE_LABELS,
  SETTLEMENT_METHODS,
  SETTLEMENT_METHOD_LABELS,
  type InventoryNature,
  type InventoryTrackingMethod,
  type InventoryAccountingTreatment,
  type InventoryUseArea,
  type FilterType,
  type SettlementMethodValue,
} from '@/lib/inventory-constants';
import { fromMinor, toMinor } from '@/lib/money';

// Client-side mirror of the server's inventoryItemSchema. reorderLevel uses a
// plain z.number() because z.coerce's input typing breaks the react-hook-form
// Resolver; number inputs convert on change and the server re-validates.
const itemFormSchema = z.object({
  name: z.string().min(1, 'Name is required').max(200),
  description: z.string().max(2000).nullable(),
  categoryId: z.string().min(1, 'Category is required'),
  nature: z.enum(INVENTORY_NATURES),
  trackingMethod: z.enum(INVENTORY_TRACKING_METHODS),
  accountingTreatment: z.enum(ACCOUNTING_TREATMENTS),
  baseUomId: z.string().min(1, 'Unit of measure is required'),
  useArea: z.enum(INVENTORY_USE_AREAS).nullable(),
  brand: z.string().max(80).nullable(),
  partNumber: z.string().max(80).nullable(),
  oilSpec: z.string().max(80).nullable(),
  filterType: z.string().max(40).nullable(),
  reorderLevel: z.number().min(0).nullable(),
  isActive: z.boolean(),
  // Billing: prices are entered in major units (AFN) and stored as minor.
  isBillable: z.boolean(),
  purchasePrice: z.number().min(0).nullable(),
  salePrice: z.number().min(0).nullable(),
  defaultSettlementMethod: z.enum(SETTLEMENT_METHODS),
}).superRefine((v, ctx) => {
  if (!v.isBillable) return;
  if (v.purchasePrice == null || v.purchasePrice <= 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['purchasePrice'], message: 'Required for billable items' });
  }
  if (v.salePrice == null || v.salePrice <= 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['salePrice'], message: 'Required for billable items' });
  }
});

type ItemFormValues = z.infer<typeof itemFormSchema>;

interface Props {
  open: boolean;
  onClose: () => void;
  editing: InventoryItem | null;
  categories: InventoryCategory[];
  onSaved: () => void;
}

export function ItemFormDialog({ open, onClose, editing, categories, onSaved }: Props) {
  const [units, setUnits] = useState<{ id: string; code: string; name: string }[]>([]);
  const isEditing = !!editing;

  const form = useForm<ItemFormValues>({
    resolver: zodResolver(itemFormSchema),
    defaultValues: {
      name: '',
      description: null,
      categoryId: '',
      nature: 'CONSUMABLE',
      trackingMethod: 'QUANTITY',
      accountingTreatment: 'INVENTORY',
      baseUomId: '',
      useArea: null,
      brand: null,
      partNumber: null,
      oilSpec: null,
      filterType: null,
      reorderLevel: null,
      isActive: true,
      isBillable: false,
      purchasePrice: null,
      salePrice: null,
      defaultSettlementMethod: 'FREE_COMPANY_SUPPLIED',
    },
  });

  useEffect(() => {
    (async () => {
      try {
        const res = await unitsApi.getAll();
        setUnits(res.data ?? []);
      } catch {
        // Select input still validates that a unit is chosen.
      }
    })();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      form.reset({
        name: editing.name,
        description: editing.description ?? null,
        categoryId: editing.categoryId,
        nature: editing.nature as InventoryNature,
        trackingMethod: editing.trackingMethod as InventoryTrackingMethod,
        accountingTreatment: editing.accountingTreatment as InventoryAccountingTreatment,
        baseUomId: editing.baseUomId,
        useArea: (editing.useArea ?? null) as InventoryUseArea | null,
        brand: editing.brand ?? null,
        partNumber: editing.partNumber ?? null,
        oilSpec: editing.oilSpec ?? null,
        filterType: editing.filterType ?? null,
        reorderLevel: editing.reorderLevel ?? null,
        isActive: editing.isActive,
        isBillable: editing.isBillable ?? false,
        purchasePrice: editing.purchasePriceMinor != null ? fromMinor(editing.purchasePriceMinor) : null,
        salePrice: editing.salePriceMinor != null ? fromMinor(editing.salePriceMinor) : null,
        defaultSettlementMethod: (editing.defaultSettlementMethod as SettlementMethodValue) ?? 'FREE_COMPANY_SUPPLIED',
      });
    } else {
      form.reset({
        name: '',
        description: null,
        categoryId: '',
        nature: 'CONSUMABLE',
        trackingMethod: 'QUANTITY',
        accountingTreatment: 'INVENTORY',
        baseUomId: '',
        useArea: null,
        brand: null,
        partNumber: null,
        oilSpec: null,
        filterType: null,
        reorderLevel: null,
        isActive: true,
        isBillable: false,
        purchasePrice: null,
        salePrice: null,
        defaultSettlementMethod: 'FREE_COMPANY_SUPPLIED',
      });
    }
  }, [open, editing, form]);

  const categoryId = form.watch('categoryId');
  const nature = form.watch('nature');
  const isBillable = form.watch('isBillable');

  // A newly chosen category fills empty classification fields with its defaults.
  useEffect(() => {
    if (!categoryId || editing) return;
    const category = categories.find((c) => c.id === categoryId);
    if (!category) return;
    if (category.defaultNature) form.setValue('nature', category.defaultNature);
    if (category.defaultTrackingMethod) form.setValue('trackingMethod', category.defaultTrackingMethod);
    if (category.defaultAccountingTreatment) form.setValue('accountingTreatment', category.defaultAccountingTreatment);
  }, [categoryId, editing, categories, form]);

  const onSubmit = async (values: ItemFormValues) => {
    // Only billable items carry prices; a non-billable item sends just the
    // flag (any previously stored prices are kept for a later re-enable).
    const payload = {
      name: values.name,
      description: values.description,
      categoryId: values.categoryId,
      nature: values.nature,
      trackingMethod: values.trackingMethod,
      accountingTreatment: values.accountingTreatment,
      baseUomId: values.baseUomId,
      useArea: values.useArea,
      brand: values.brand,
      partNumber: values.partNumber,
      oilSpec: values.oilSpec,
      filterType: values.filterType,
      reorderLevel: values.reorderLevel,
      isActive: values.isActive,
      ...(values.isBillable
        ? {
            isBillable: true,
            purchasePriceMinor: values.purchasePrice != null ? toMinor(values.purchasePrice) : null,
            salePriceMinor: values.salePrice != null ? toMinor(values.salePrice) : null,
            defaultSettlementMethod: values.defaultSettlementMethod,
          }
        : { isBillable: false }),
    };

    try {
      if (isEditing && editing) {
        await inventoryItemsApi.update(editing.id, payload);
        toast.success('Item updated');
      } else {
        await inventoryItemsApi.create(payload);
        toast.success('Item created');
      }
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to save item');
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEditing ? `Edit ${editing.itemCode}` : 'New Inventory Item'}</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormField control={form.control} name="name" render={({ field }) => (
                <FormItem>
                  <FormLabel>Name *</FormLabel>
                  <FormControl><Input placeholder="15W-40 Engine Oil" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="categoryId" render={({ field }) => (
                <FormItem>
                  <FormLabel>Category *</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl><SelectTrigger><SelectValue placeholder="Select category" /></SelectTrigger></FormControl>
                    <SelectContent>
                      {categories.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.parent ? `${c.parent.name} › ${c.name}` : c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <FormField control={form.control} name="nature" render={({ field }) => (
                <FormItem>
                  <FormLabel>Item nature *</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                    <SelectContent>
                      {INVENTORY_NATURES.map((n) => (
                        <SelectItem key={n} value={n}>{INVENTORY_NATURE_LABELS[n]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="trackingMethod" render={({ field }) => (
                <FormItem>
                  <FormLabel>Tracking *</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                    <SelectContent>
                      {INVENTORY_TRACKING_METHODS.map((t) => (
                        <SelectItem key={t} value={t}>{TRACKING_METHOD_LABELS[t]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="accountingTreatment" render={({ field }) => (
                <FormItem>
                  <FormLabel>Accounting *</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                    <SelectContent>
                      {ACCOUNTING_TREATMENTS.map((t) => (
                        <SelectItem key={t} value={t}>{ACCOUNTING_TREATMENT_LABELS[t]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <FormField control={form.control} name="baseUomId" render={({ field }) => (
                <FormItem>
                  <FormLabel>Base unit *</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl><SelectTrigger><SelectValue placeholder="Select unit" /></SelectTrigger></FormControl>
                    <SelectContent>
                      {units.map((u) => (
                        <SelectItem key={u.id} value={u.id}>{u.code} — {u.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="useArea" render={({ field }) => (
                <FormItem>
                  <FormLabel>Use area</FormLabel>
                  <Select value={field.value ?? NONE} onValueChange={(v) => field.onChange(v === NONE ? null : v)}>
                    <FormControl><SelectTrigger><SelectValue placeholder="(none)" /></SelectTrigger></FormControl>
                    <SelectContent>
                      <SelectItem value={NONE}>(none)</SelectItem>
                      {INVENTORY_USE_AREAS.map((a) => (
                        <SelectItem key={a} value={a}>{USE_AREA_LABELS[a]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="reorderLevel" render={({ field }) => (
                <FormItem>
                  <FormLabel>Reorder level</FormLabel>
                  <FormControl>
                    <Input type="number" step="any" min={0} placeholder="(optional)"
                      value={field.value ?? ''}
                      onChange={(e) => field.onChange(e.target.value === '' ? null : Number(e.target.value))} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <FormField control={form.control} name="brand" render={({ field }) => (
                <FormItem>
                  <FormLabel>Brand</FormLabel>
                  <FormControl><Input value={field.value ?? ''} onChange={field.onChange} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="partNumber" render={({ field }) => (
                <FormItem>
                  <FormLabel>Part number</FormLabel>
                  <FormControl><Input value={field.value ?? ''} onChange={field.onChange} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              {nature === 'CONSUMABLE' ? (
                <FormField control={form.control} name="oilSpec" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Oil spec / grade</FormLabel>
                    <FormControl><Input placeholder="e.g. 15W-40" value={field.value ?? ''} onChange={field.onChange} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
              ) : (
                <FormField control={form.control} name="filterType" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Filter type</FormLabel>
                    <Select value={(field.value as FilterType) || ''} onValueChange={field.onChange}>
                      <FormControl><SelectTrigger><SelectValue placeholder="(not a filter)" /></SelectTrigger></FormControl>
                      <SelectContent>
                        {FILTER_TYPES.map((t) => (
                          <SelectItem key={t} value={t}>{FILTER_TYPE_LABELS[t]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )} />
              )}
            </div>

            {/* Billing / sale pricing — only meaningful for chargeable items. */}
            <div className="rounded-lg border p-3 space-y-4">
              <FormField control={form.control} name="isBillable" render={({ field }) => (
                <FormItem className="flex items-center justify-between">
                  <div>
                    <FormLabel>Billable to contractor</FormLabel>
                    <p className="text-xs text-muted-foreground">
                      Charge issues of this item to the contractor at the sale price.
                    </p>
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )} />
              {isBillable && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <FormField control={form.control} name="purchasePrice" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Purchase price (AFN) *</FormLabel>
                      <FormControl>
                        <Input type="number" step="0.01" min={0} placeholder="0.00"
                          value={field.value ?? ''}
                          onChange={(e) => field.onChange(e.target.value === '' ? null : Number(e.target.value))} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="salePrice" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Sale price (AFN) *</FormLabel>
                      <FormControl>
                        <Input type="number" step="0.01" min={0} placeholder="0.00"
                          value={field.value ?? ''}
                          onChange={(e) => field.onChange(e.target.value === '' ? null : Number(e.target.value))} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="defaultSettlementMethod" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Default settlement *</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                        <SelectContent>
                          {SETTLEMENT_METHODS.map((m) => (
                            <SelectItem key={m} value={m}>{SETTLEMENT_METHOD_LABELS[m]}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>
              )}
            </div>

            <FormField control={form.control} name="description" render={({ field }) => (
              <FormItem>
                <FormLabel>Description</FormLabel>
                <FormControl>
                  <Textarea rows={3} value={field.value ?? ''} onChange={field.onChange} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )} />

            <FormField control={form.control} name="isActive" render={({ field }) => (
              <FormItem className="flex items-center justify-between rounded-lg border p-3">
                <FormLabel>Active</FormLabel>
                <FormControl>
                  <Switch checked={field.value} onCheckedChange={field.onChange} />
                </FormControl>
              </FormItem>
            )} />

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {isEditing ? 'Save changes' : 'Create item'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

const NONE = '__none__';
