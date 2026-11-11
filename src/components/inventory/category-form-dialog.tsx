'use client';

import { useEffect } from 'react';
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
  inventoryCategoriesApi,
  type InventoryCategory,
} from '@/services/inventory-api';
import {
  INVENTORY_NATURES,
  INVENTORY_NATURE_LABELS,
  INVENTORY_TRACKING_METHODS,
  TRACKING_METHOD_LABELS,
  ACCOUNTING_TREATMENTS,
  ACCOUNTING_TREATMENT_LABELS,
  type InventoryNature,
  type InventoryTrackingMethod,
  type InventoryAccountingTreatment,
} from '@/lib/inventory-constants';

const categoryFormSchema = z.object({
  name: z.string().min(1, 'Name is required').max(120),
  parentId: z.string().nullable(),
  defaultNature: z.string().nullable(),
  defaultTrackingMethod: z.string().nullable(),
  defaultAccountingTreatment: z.string().nullable(),
  sortOrder: z.number().int().min(0),
  isActive: z.boolean(),
});

type CategoryFormValues = z.infer<typeof categoryFormSchema>;

interface Props {
  open: boolean;
  onClose: () => void;
  editing: InventoryCategory | null;
  categories: InventoryCategory[];
  onSaved: () => void;
}

const NONE = '__none__';

export function CategoryFormDialog({ open, onClose, editing, categories, onSaved }: Props) {
  const isEditing = !!editing;

  const form = useForm<CategoryFormValues>({
    resolver: zodResolver(categoryFormSchema),
    defaultValues: {
      name: '',
      parentId: null,
      defaultNature: null,
      defaultTrackingMethod: null,
      defaultAccountingTreatment: null,
      sortOrder: 0,
      isActive: true,
    },
  });

  useEffect(() => {
    if (!open) return;
    if (editing) {
      form.reset({
        name: editing.name,
        parentId: editing.parentId ?? null,
        defaultNature: editing.defaultNature ?? null,
        defaultTrackingMethod: editing.defaultTrackingMethod ?? null,
        defaultAccountingTreatment: editing.defaultAccountingTreatment ?? null,
        sortOrder: editing.sortOrder,
        isActive: editing.isActive,
      });
    } else {
      form.reset({
        name: '',
        parentId: null,
        defaultNature: null,
        defaultTrackingMethod: null,
        defaultAccountingTreatment: null,
        sortOrder: 0,
        isActive: true,
      });
    }
  }, [open, editing, form]);

  const onSubmit = async (values: CategoryFormValues) => {
    try {
      const payload = {
        name: values.name,
        parentId: values.parentId,
        defaultNature: (values.defaultNature ?? null) as InventoryNature | null,
        defaultTrackingMethod: (values.defaultTrackingMethod ?? null) as InventoryTrackingMethod | null,
        defaultAccountingTreatment: (values.defaultAccountingTreatment ?? null) as InventoryAccountingTreatment | null,
        sortOrder: values.sortOrder,
        isActive: values.isActive,
      };
      if (isEditing && editing) {
        await inventoryCategoriesApi.update(editing.id, payload);
        toast.success('Category updated');
      } else {
        await inventoryCategoriesApi.create(payload);
        toast.success('Category created');
      }
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to save category');
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isEditing ? `Edit ${editing.code}` : 'New Category'}</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField control={form.control} name="name" render={({ field }) => (
              <FormItem>
                <FormLabel>Name *</FormLabel>
                <FormControl><Input placeholder="Oils & Lubricants" {...field} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />

            <FormField control={form.control} name="parentId" render={({ field }) => (
              <FormItem>
                <FormLabel>Parent category</FormLabel>
                <Select
                  value={field.value ?? NONE}
                  onValueChange={(v) => field.onChange(v === NONE ? null : v)}
                >
                  <FormControl><SelectTrigger><SelectValue placeholder="(top level)" /></SelectTrigger></FormControl>
                  <SelectContent>
                    <SelectItem value={NONE}>(top level)</SelectItem>
                    {categories
                      .filter((c) => !editing?.id || c.id !== editing.id)
                      .filter((c) => !editing?.id || c.parentId !== editing.id)
                      .map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.parent ? `${c.parent.name} › ${c.name}` : c.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )} />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <FormField control={form.control} name="defaultNature" render={({ field }) => (
                <FormItem>
                  <FormLabel>Default nature</FormLabel>
                  <Select value={field.value ?? NONE} onValueChange={(v) => field.onChange(v === NONE ? null : v)}>
                    <FormControl><SelectTrigger><SelectValue placeholder="(none)" /></SelectTrigger></FormControl>
                    <SelectContent>
                      <SelectItem value={NONE}>(none)</SelectItem>
                      {INVENTORY_NATURES.map((n) => (
                        <SelectItem key={n} value={n}>{INVENTORY_NATURE_LABELS[n]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="defaultTrackingMethod" render={({ field }) => (
                <FormItem>
                  <FormLabel>Default tracking</FormLabel>
                  <Select value={field.value ?? NONE} onValueChange={(v) => field.onChange(v === NONE ? null : v)}>
                    <FormControl><SelectTrigger><SelectValue placeholder="(none)" /></SelectTrigger></FormControl>
                    <SelectContent>
                      <SelectItem value={NONE}>(none)</SelectItem>
                      {INVENTORY_TRACKING_METHODS.map((t) => (
                        <SelectItem key={t} value={t}>{TRACKING_METHOD_LABELS[t]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="defaultAccountingTreatment" render={({ field }) => (
                <FormItem>
                  <FormLabel>Default accounting</FormLabel>
                  <Select value={field.value ?? NONE} onValueChange={(v) => field.onChange(v === NONE ? null : v)}>
                    <FormControl><SelectTrigger><SelectValue placeholder="(none)" /></SelectTrigger></FormControl>
                    <SelectContent>
                      <SelectItem value={NONE}>(none)</SelectItem>
                      {ACCOUNTING_TREATMENTS.map((t) => (
                        <SelectItem key={t} value={t}>{ACCOUNTING_TREATMENT_LABELS[t]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
            </div>

            <div className="flex items-center gap-4">
              <FormField control={form.control} name="sortOrder" render={({ field }) => (
                <FormItem className="w-32">
                  <FormLabel>Sort order</FormLabel>
                  <FormControl>
                    <Input type="number" min={0} value={field.value}
                      onChange={(e) => field.onChange(Number(e.target.value))} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="isActive" render={({ field }) => (
                <FormItem className="flex-1 flex items-center justify-between rounded-lg border p-3">
                  <FormLabel>Active</FormLabel>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )} />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {isEditing ? 'Save changes' : 'Create category'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
