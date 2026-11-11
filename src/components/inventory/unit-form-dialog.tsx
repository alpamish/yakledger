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
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { unitsApi, type UnitOfMeasure } from '@/services/inventory-api';

const unitFormSchema = z.object({
  code: z
    .string()
    .max(20)
    .regex(/^[A-Z0-9_-]*$/, 'Uppercase letters, digits, - or _ only')
    .optional()
    .or(z.literal('')),
  name: z.string().min(1, 'Name is required').max(80),
  precision: z.number().int().min(0).max(6),
  isActive: z.boolean(),
});

type UnitFormValues = z.infer<typeof unitFormSchema>;

interface Props {
  open: boolean;
  onClose: () => void;
  editing: UnitOfMeasure | null;
  onSaved: () => void;
}

export function UnitFormDialog({ open, onClose, editing, onSaved }: Props) {
  const isEditing = !!editing;

  const form = useForm<UnitFormValues>({
    resolver: zodResolver(unitFormSchema),
    defaultValues: { code: '', name: '', precision: 3, isActive: true },
  });

  useEffect(() => {
    if (!open) return;
    if (editing) {
      form.reset({
        code: editing.code,
        name: editing.name,
        precision: editing.precision,
        isActive: editing.isActive,
      });
    } else {
      form.reset({ code: '', name: '', precision: 3, isActive: true });
    }
  }, [open, editing, form]);

  const onSubmit = async (values: UnitFormValues) => {
    try {
      if (isEditing && editing) {
        await unitsApi.update(editing.id, {
          name: values.name,
          precision: values.precision,
          isActive: values.isActive,
        });
        toast.success('Unit updated');
      } else {
        await unitsApi.create({
          code: values.code || undefined,
          name: values.name,
          precision: values.precision,
          isActive: values.isActive,
        });
        toast.success('Unit created');
      }
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to save unit');
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (!v ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{isEditing ? `Edit ${editing.code}` : 'New Unit of Measure'}</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField control={form.control} name="code" render={({ field }) => (
              <FormItem>
                <FormLabel>Code</FormLabel>
                <FormControl>
                  <Input
                    placeholder="Leave empty to auto-generate (UOM-#####)"
                    disabled={isEditing}
                    value={field.value ?? ''}
                    onChange={field.onChange}
                  />
                </FormControl>
                {isEditing && (
                  <p className="text-xs text-muted-foreground">Code cannot be changed after creation</p>
                )}
                <FormMessage />
              </FormItem>
            )} />

            <FormField control={form.control} name="name" render={({ field }) => (
              <FormItem>
                <FormLabel>Name *</FormLabel>
                <FormControl><Input placeholder="Litre" {...field} /></FormControl>
                <FormMessage />
              </FormItem>
            )} />

            <FormField control={form.control} name="precision" render={({ field }) => (
              <FormItem>
                <FormLabel>Decimal precision (0–6)</FormLabel>
                <FormControl>
                  <Input type="number" min={0} max={6} value={field.value}
                    onChange={(e) => field.onChange(Number(e.target.value))} />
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
                {isEditing ? 'Save changes' : 'Create unit'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
