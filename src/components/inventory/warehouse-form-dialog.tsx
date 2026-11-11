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
import { warehousesApi, type Warehouse } from '@/services/inventory-api';
import {
  WAREHOUSE_TYPES,
  WAREHOUSE_TYPE_LABELS,
  type WarehouseTypeValue,
} from '@/lib/inventory-constants';

const warehouseFormSchema = z.object({
  name: z.string().min(1, 'Name is required').max(120),
  warehouseType: z.enum(WAREHOUSE_TYPES),
  location: z.string().max(200).nullable(),
  projectName: z.string().max(120).nullable(),
  isActive: z.boolean(),
});

type WarehouseFormValues = z.infer<typeof warehouseFormSchema>;

interface Props {
  open: boolean;
  onClose: () => void;
  editing: Warehouse | null;
  onSaved: () => void;
}

export function WarehouseFormDialog({ open, onClose, editing, onSaved }: Props) {
  const isEditing = !!editing;

  const form = useForm<WarehouseFormValues>({
    resolver: zodResolver(warehouseFormSchema),
    defaultValues: {
      name: '',
      warehouseType: 'MAIN',
      location: null,
      projectName: null,
      isActive: true,
    },
  });

  useEffect(() => {
    if (!open) return;
    if (editing) {
      form.reset({
        name: editing.name,
        warehouseType: editing.warehouseType as WarehouseTypeValue,
        location: editing.location ?? null,
        projectName: editing.projectName ?? null,
        isActive: editing.isActive,
      });
    } else {
      form.reset({ name: '', warehouseType: 'MAIN', location: null, projectName: null, isActive: true });
    }
  }, [open, editing, form]);

  const onSubmit = async (values: WarehouseFormValues) => {
    try {
      if (isEditing && editing) {
        await warehousesApi.update(editing.id, values);
        toast.success('Warehouse updated');
      } else {
        await warehousesApi.create(values);
        toast.success('Warehouse created');
      }
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to save warehouse');
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isEditing ? `Edit ${editing.code}` : 'New Warehouse'}</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField control={form.control} name="name" render={({ field }) => (
              <FormItem>
                <FormLabel>Name *</FormLabel>
                <FormControl><Input placeholder="Main Store" {...field} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />

            <FormField control={form.control} name="warehouseType" render={({ field }) => (
              <FormItem>
                <FormLabel>Type *</FormLabel>
                <Select
                  value={field.value}
                  onValueChange={field.onChange}
                  disabled={isEditing}
                >
                  <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                  <SelectContent>
                    {WAREHOUSE_TYPES.map((t) => (
                      <SelectItem key={t} value={t}>{WAREHOUSE_TYPE_LABELS[t]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {isEditing && (
                  <p className="text-xs text-muted-foreground">Type cannot be changed after creation</p>
                )}
                <FormMessage />
              </FormItem>
            )} />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormField control={form.control} name="location" render={({ field }) => (
                <FormItem>
                  <FormLabel>Location</FormLabel>
                  <FormControl>
                    <Input value={field.value ?? ''} onChange={field.onChange} placeholder="(optional)" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="projectName" render={({ field }) => (
                <FormItem>
                  <FormLabel>Project</FormLabel>
                  <FormControl>
                    <Input value={field.value ?? ''} onChange={field.onChange} placeholder="(optional)" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )} />
            </div>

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
                {isEditing ? 'Save changes' : 'Create warehouse'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
