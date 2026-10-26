// Machinery Summary (Excel) report math.
//
// Pure functions that turn the /api/contractors/financial-report payload into
// per-month and per-machinery rows for the workbook built in
// src/components/reports/machinery-reports-tab.tsx.
//
// Payment attribution rule: a payment reduces ONLY the month it was paid in
// (matched by the payment date) — it is never consumed FIFO against earlier
// months. Payments are made to a contractor, so within a month they are split
// across that contractor's machines pro-rata by that month's earnings
// (mirrors the total-level distribution in
// src/app/api/contractors/financial-report/route.ts).

import { format, isValid, parse } from "date-fns";
import { round2 } from "@/lib/money";

export interface ReportPayment {
  /** "yyyy/MM/dd" as formatted by the financial-report route. */
  date: string;
  amount: number;
}

export interface ReportMonthlyWork {
  /** "MMMM yyyy" as formatted by the financial-report route. */
  monthLabel: string;
  totalHours: number;
  totalWorkDays: number | null;
  pricePerHour: number;
  totalPrice: number;
}

export interface ReportItem {
  machineryId: string;
  machineryName: string;
  driverName: string | null;
  plateNumber: string | null;
  hourlyRate: number;
  contractorId: string | null;
  contractorName: string;
  summary?: {
    totalHours: number;
    totalMoney: number;
    totalWithdrawals: number;
    totalReceivable: number;
  };
  monthlyWork: ReportMonthlyWork[];
  /** All payments made to this machinery's contractor (identical across machines of one contractor). */
  payments?: ReportPayment[];
}

export interface MachineryMonthRow {
  monthKey: string;
  monthLabel: string;
  machineryId: string;
  machineryName: string;
  plateNumber: string;
  contractorName: string;
  hours: number;
  workDays: number | null;
  pricePerHour: number;
  totalPrice: number;
  paid: number;
  /** totalPrice - paid; negative when the month was overpaid. */
  net: number;
}

export interface MachinerySummaryRow {
  machineryId: string;
  machineryName: string;
  driverName: string;
  plateNumber: string;
  hourlyRate: number;
  contractorName: string;
  totalHours: number;
  totalMoney: number;
  totalPaid: number;
  totalReceivable: number;
}

export interface MachinerySummaryExcelData {
  /** Chronological union of months that have work and/or payments. */
  months: Array<{ monthKey: string; monthLabel: string }>;
  monthlyRows: MachineryMonthRow[];
  summaryRows: MachinerySummaryRow[];
}

const PAYMENT_DATE_RE = /^(\d{4})\/(\d{2})\/(\d{2})/;

/** "2025/06/14" -> "2025-06"; null when the date is unparseable. */
export function paymentMonthKey(date: string): string | null {
  const match = PAYMENT_DATE_RE.exec((date ?? "").trim());
  if (!match) return null;
  return `${match[1]}-${match[2]}`;
}

/** "2025-06" -> "June 2025" (safe as an Excel sheet name). */
export function monthKeyToLabel(key: string): string {
  const [year, month] = key.split("-").map(Number);
  if (!year || !month) return key;
  return format(new Date(year, month - 1, 1), "MMMM yyyy");
}

/** "June 2025" -> "2025-06"; null when the label is unparseable. */
export function monthLabelToKey(label: string): string | null {
  const trimmed = (label ?? "").trim();
  if (!trimmed) return null;
  const parsed = parse(trimmed, "MMMM yyyy", new Date());
  return isValid(parsed) ? format(parsed, "yyyy-MM") : null;
}

function allocateContractorMonthPayments(
  group: ReportItem[],
  paymentsByMonth: Map<string, number>,
  earningsByMachine: Map<string, Map<string, ReportMonthlyWork>>,
  paidByMachine: Map<string, Map<string, number>>,
): void {
  const addPaid = (machineryId: string, monthKey: string, amount: number) => {
    const perMonth = paidByMachine.get(machineryId) ?? new Map<string, number>();
    perMonth.set(monthKey, round2((perMonth.get(monthKey) ?? 0) + amount));
    paidByMachine.set(machineryId, perMonth);
  };

  // Union of months the group earned in and months the group was paid in.
  const monthKeys = new Set<string>(paymentsByMonth.keys());
  for (const item of group) {
    for (const key of (earningsByMachine.get(item.machineryId) ?? new Map()).keys()) {
      monthKeys.add(key);
    }
  }

  for (const monthKey of monthKeys) {
    const payment = round2(paymentsByMonth.get(monthKey) ?? 0);
    if (payment === 0) continue;

    // Split the month's payment across machines that earned that month,
    // pro-rata by that month's earnings (last machine absorbs the rounding
    // remainder so the split sums to the payment exactly).
    const earningMachines = group.filter(
      (item) => (earningsByMachine.get(item.machineryId)?.get(monthKey)?.totalPrice ?? 0) > 0,
    );

    if (earningMachines.length === 0) {
      // Paid a month with no recorded work: first machine absorbs it.
      addPaid(group[0].machineryId, monthKey, payment);
      continue;
    }

    const groupEarnings = earningMachines.reduce(
      (s, item) => s + (earningsByMachine.get(item.machineryId)?.get(monthKey)?.totalPrice ?? 0),
      0,
    );

    let running = 0;
    for (let i = 0; i < earningMachines.length; i++) {
      const item = earningMachines[i];
      const earnings = earningsByMachine.get(item.machineryId)?.get(monthKey)?.totalPrice ?? 0;
      let amount: number;
      if (i === earningMachines.length - 1) {
        amount = round2(payment - running);
      } else {
        amount = round2((earnings / groupEarnings) * payment);
        running = round2(running + amount);
      }
      if (amount !== 0) addPaid(item.machineryId, monthKey, amount);
    }
  }
}

export function buildMachinerySummaryExcelData(items: ReportItem[]): MachinerySummaryExcelData {
  // Per-machine month -> earnings, keyed off the timesheet month label.
  const earningsByMachine = new Map<string, Map<string, ReportMonthlyWork>>();
  for (const item of items) {
    const byMonth = new Map<string, ReportMonthlyWork>();
    for (const work of item.monthlyWork ?? []) {
      const key = monthLabelToKey(work.monthLabel);
      if (!key) continue;
      byMonth.set(key, work);
    }
    earningsByMachine.set(item.machineryId, byMonth);
  }

  // Group machines by contractor (machines without a contractor stand alone).
  const groups = new Map<string, ReportItem[]>();
  for (const item of items) {
    const key = item.contractorId ?? `machine:${item.machineryId}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }

  const paidByMachine = new Map<string, Map<string, number>>();

  for (const group of groups.values()) {
    // The route returns the contractor's full payment list on EVERY machine of
    // that contractor — read only the first machine's copy so multi-machine
    // contractors are not double-counted.
    const paymentsByMonth = new Map<string, number>();
    for (const payment of group[0].payments ?? []) {
      const key = paymentMonthKey(payment.date);
      if (!key || !Number.isFinite(payment.amount)) continue;
      paymentsByMonth.set(key, round2((paymentsByMonth.get(key) ?? 0) + payment.amount));
    }

    allocateContractorMonthPayments(group, paymentsByMonth, earningsByMachine, paidByMachine);
  }

  const monthlyRows: MachineryMonthRow[] = [];
  for (const item of items) {
    const byMonth = earningsByMachine.get(item.machineryId) ?? new Map<string, ReportMonthlyWork>();
    const paidMap = paidByMachine.get(item.machineryId) ?? new Map<string, number>();
    const monthKeys = new Set<string>([...byMonth.keys(), ...paidMap.keys()]);

    for (const monthKey of monthKeys) {
      const work = byMonth.get(monthKey);
      const paid = round2(paidMap.get(monthKey) ?? 0);
      const totalPrice = round2(work?.totalPrice ?? 0);
      monthlyRows.push({
        monthKey,
        monthLabel: monthKeyToLabel(monthKey),
        machineryId: item.machineryId,
        machineryName: item.machineryName,
        plateNumber: item.plateNumber ?? "—",
        contractorName: item.contractorName || "—",
        hours: round2(work?.totalHours ?? 0),
        workDays: work?.totalWorkDays ?? null,
        pricePerHour: round2(work?.pricePerHour ?? item.hourlyRate),
        totalPrice,
        paid,
        net: round2(totalPrice - paid),
      });
    }
  }

  const summaryRows: MachinerySummaryRow[] = items.map((item) => {
    const rows = monthlyRows.filter((r) => r.machineryId === item.machineryId);
    const totalHours = round2(rows.reduce((s, r) => s + r.hours, 0));
    const totalMoney = round2(rows.reduce((s, r) => s + r.totalPrice, 0));
    const totalPaid = round2(rows.reduce((s, r) => s + r.paid, 0));
    return {
      machineryId: item.machineryId,
      machineryName: item.machineryName,
      driverName: item.driverName ?? "—",
      plateNumber: item.plateNumber ?? "—",
      hourlyRate: round2(item.hourlyRate),
      contractorName: item.contractorName || "—",
      totalHours,
      totalMoney,
      totalPaid,
      totalReceivable: round2(totalMoney - totalPaid),
    };
  });

  const monthKeys = [...new Set(monthlyRows.map((r) => r.monthKey))].sort();
  const months = monthKeys.map((monthKey) => ({
    monthKey,
    monthLabel: monthKeyToLabel(monthKey),
  }));

  return { months, monthlyRows, summaryRows };
}
