"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import type { Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { payrollApi } from "@/services/payroll-api";
import { walletApi } from "@/services/wallet-api";
import { PAYROLL_TYPE_LABELS } from "@/lib/payroll-status";
import { formatMajor, formatMinor } from "@/lib/money";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

interface Wallet {
  id: string;
  name: string;
  balance: number;
  currency?: string;
}

const generateFormSchema = z.object({
  periodStart: z.string().min(1, "Period start is required"),
  periodEnd: z.string().min(1, "Period end is required"),
  allowances: z.number().min(0, "Must be non-negative"),
  bonuses: z.number().min(0, "Must be non-negative"),
  deductions: z.number().min(0, "Must be non-negative"),
  deductExpenses: z.boolean(),
  walletId: z.string(),
  workDays: z.number().int().min(1).max(31).optional(),
  // Month base for salary proration; worked days beyond it are paid as
  // extra-day pay (auto-suggested, editable before approval).
  daysPerMonth: z.union([z.literal(28), z.literal(30)]),
  type: z.enum(["STANDARD", "FINAL_SETTLEMENT"]),
});

type GenerateFormValues = z.infer<typeof generateFormSchema>;

function currentMonthRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { periodStart: iso(start), periodEnd: iso(end) };
}

export function PayrollGenerateDialog({
  open,
  onOpenChange,
  employeeIds,
  scopeLabel,
  onGenerated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Omit to generate for all active employees. */
  employeeIds?: string[];
  scopeLabel?: string;
  onGenerated: () => void;
}) {
  const defaults = currentMonthRange();
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [saving, setSaving] = useState(false);

  const form = useForm<GenerateFormValues>({
    resolver: zodResolver(generateFormSchema) as Resolver<GenerateFormValues>,
    defaultValues: {
      periodStart: defaults.periodStart,
      periodEnd: defaults.periodEnd,
      allowances: 0,
      bonuses: 0,
      deductions: 0,
      deductExpenses: false,
      walletId: "",
      workDays: undefined,
      daysPerMonth: 30,
      type: "STANDARD",
    },
  });

  useEffect(() => {
    if (open) {
      const d = currentMonthRange();
      form.reset({
        periodStart: d.periodStart,
        periodEnd: d.periodEnd,
        allowances: 0,
        bonuses: 0,
        deductions: 0,
        deductExpenses: false,
        walletId: "",
        workDays: undefined,
        daysPerMonth: 30,
        type: "STANDARD",
      });
      walletApi
        .list()
        .then((res) => setWallets(res.data ?? []))
        .catch(() => setWallets([]));
    }
  }, [open, form]);

  // Work Days defaults to the number of days in the chosen period (capped at
  // the selected month base, matching the server's own auto-calc, since
  // salary pro-rates over that base). It stays editable; a manual value is
  // kept until the period changes again.
  const periodStart = form.watch("periodStart");
  const periodEnd = form.watch("periodEnd");
  const daysPerMonth = form.watch("daysPerMonth");
  useEffect(() => {
    if (!periodStart || !periodEnd) return;
    const start = new Date(periodStart);
    const end = new Date(periodEnd);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
    if (end < start) return;
    const days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    form.setValue("workDays", Math.min(daysPerMonth, Math.max(1, days)));
  }, [periodStart, periodEnd, daysPerMonth, form]);

  // For a single-employee scope, show what the employee paid out of pocket
  // during the period so the user knows what the toggle would deduct.
  const singleEmployeeId = employeeIds?.length === 1 ? employeeIds[0] : undefined;
  const [periodExpenses, setPeriodExpenses] = useState<{
    totalMinor: number;
    count: number;
  } | null>(null);
  useEffect(() => {
    if (!open || !singleEmployeeId || !periodStart || !periodEnd) {
      setPeriodExpenses(null);
      return;
    }
    let cancelled = false;
    payrollApi
      .periodExpenses(singleEmployeeId, periodStart, periodEnd)
      .then((res) => {
        if (!cancelled) setPeriodExpenses(res.data ?? null);
      })
      .catch(() => {
        if (!cancelled) setPeriodExpenses(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, singleEmployeeId, periodStart, periodEnd]);

  async function submit(values: GenerateFormValues) {
    if (values.periodEnd < values.periodStart) {
      form.setError("periodEnd", { message: "Period end must be on or after period start" });
      return;
    }
    setSaving(true);
    try {
      const res = await payrollApi.generate({
        periodStart: values.periodStart,
        periodEnd: values.periodEnd,
        ...(employeeIds ? { employeeIds } : {}),
        ...(values.allowances ? { allowancesMinor: values.allowances } : {}),
        ...(values.bonuses ? { bonusesMinor: values.bonuses } : {}),
        ...(values.deductions ? { deductionsMinor: values.deductions } : {}),
        deductExpenses: values.deductExpenses,
        ...(values.walletId ? { walletId: values.walletId } : {}),
        ...(values.workDays ? { workDays: values.workDays } : {}),
        daysPerMonth: values.daysPerMonth,
        type: values.type,
      });
      const errors: string[] = res.data?.errors ?? [];
      const skipped: number = res.data?.skipped ?? 0;
      if (errors.length > 0) {
        toast.warning(
          `Generated ${res.data?.generated ?? 0} record(s). ${skipped > 0 ? `${skipped} skipped. ` : ""}Errors: ${errors.join("; ")}`
        );
      } else if (skipped > 0) {
        toast.success(
          res.message || `Generated ${res.data?.generated ?? 0} record(s), ${skipped} already existed`
        );
      } else {
        toast.success(
          res.message || `Generated ${res.data?.generated ?? 0} payroll record(s)`
        );
      }
      onOpenChange(false);
      onGenerated();
    } catch (e: any) {
      toast.error(e?.message || "Generate failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Generate Payroll</DialogTitle>
          <DialogDescription>
            {scopeLabel
              ? `Generate a draft payroll for ${scopeLabel}.`
              : "Generate a draft payroll for all active employees."}{" "}
            Drafts are only paid out once approved.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(submit)} className="grid gap-4">
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="periodStart"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Period Start</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="periodEnd"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Period End</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="grid grid-cols-3 gap-4">
              <FormField
                control={form.control}
                name="allowances"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Allowances (AFN)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={0}
                        {...field}
                        onChange={(e) => field.onChange(parseFloat(e.target.value) || 0)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="bonuses"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Bonuses (AFN)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={0}
                        {...field}
                        onChange={(e) => field.onChange(parseFloat(e.target.value) || 0)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="deductions"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Deductions (AFN)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={0}
                        {...field}
                        onChange={(e) => field.onChange(parseFloat(e.target.value) || 0)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <FormField
              control={form.control}
              name="deductExpenses"
              render={({ field }) => (
                <div className="flex items-start gap-2 rounded-md border p-3">
                  <Checkbox
                    id="deduct-expenses"
                    checked={field.value}
                    onCheckedChange={(v) => field.onChange(v === true)}
                    className="mt-0.5"
                  />
                  <div className="grid gap-1">
                    <Label htmlFor="deduct-expenses" className="cursor-pointer leading-snug">
                      Include employee-paid expenses for this period
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      {singleEmployeeId
                        ? periodExpenses && periodExpenses.count > 0
                          ? `This employee paid ${formatMinor(periodExpenses.totalMinor)} across ${periodExpenses.count} approved expense(s) during this period. When included, it is netted against their outstanding balance (capped at what they owe).`
                          : "No outstanding employee-paid expenses for this period."
                        : "For each employee, approved expenses paid during this period are netted against their outstanding balance (capped at what they owe). Totals vary per employee."}{" "}
                      {!field.value &&
                        "Leave unchecked to reimburse expenses outside payroll."}
                    </p>
                  </div>
                </div>
              )}
            />
            <FormField
              control={form.control}
              name="type"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Payroll Type</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Select payroll type" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="STANDARD">
                        {PAYROLL_TYPE_LABELS.STANDARD}
                      </SelectItem>
                      <SelectItem value="FINAL_SETTLEMENT">
                        {PAYROLL_TYPE_LABELS.FINAL_SETTLEMENT} — salary runs
                        from the hire date to the termination date
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="daysPerMonth"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Days per Month</FormLabel>
                    <Select
                      value={String(field.value)}
                      onValueChange={(v) => field.onChange(parseInt(v, 10))}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="30">30 days</SelectItem>
                        <SelectItem value="28">28 days</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="workDays"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Work Days (optional)</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={1}
                        max={31}
                        placeholder="Auto-calculate from hire date"
                        {...field}
                        value={field.value ?? ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          field.onChange(val === "" ? undefined : parseInt(val, 10));
                        }}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <p className="text-xs text-muted-foreground -mt-2">
              Salary is pro-rated over {daysPerMonth} days. Worked days beyond that base
              (from approved attendance) are suggested as extra-day pay at the daily rate —
              the amount stays editable before approval. Work Days defaults to the period
              length (capped at {daysPerMonth}); clear it to auto-calculate from the hire date.
            </p>
            <FormField
              control={form.control}
              name="walletId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Pay from Wallet</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Cash / no wallet" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {wallets.length === 0 ? (
                        <SelectItem value="__none" disabled>
                          No wallets configured
                        </SelectItem>
                      ) : (
                        wallets.map((w) => (
                          <SelectItem key={w.id} value={w.id}>
                            {w.name} — {formatMajor(w.balance, w.currency)}
                          </SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                disabled={saving}
              >
                {saving ? "Generating..." : "Generate Draft"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
