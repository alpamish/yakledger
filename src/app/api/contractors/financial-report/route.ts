import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, buildListScope, withScope } from "@/lib/access-control";
import { format } from "date-fns";
import {
  computeTimesheetRevenue,
  resolveHourlyRate,
  resolveTimesheetHourlyRate,
} from "@/lib/contractor-rate";
import { round2 } from "@/lib/money";
import { adjustContractorReceivable } from "@/lib/contractor-financials";

export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "contractors:view");
    if ("status" in result) return result;
    const user = result.user;

    const [machineryScope, timesheetScope, expenseScope, machineryRateScope] =
      await Promise.all([
        buildAccessScope(user, "machinery"),
        buildListScope(user, "timesheet"),
        buildListScope(user, "expense"),
        buildAccessScope(user, "machineryRate"),
      ]);

    const { dateFrom, dateTo } = await request.json();

    // Fetch all machinery with contractor info
    const machineryList = await db.machinery.findMany({
      where: machineryScope,
      include: {
        assignedContractor: {
          select: {
            id: true,
            contractorName: true,
          },
        },
      },
      orderBy: [
        { assignedContractor: { contractorName: "asc" } },
        { machineryName: "asc" },
      ],
    });

    if (machineryList.length === 0) {
      return NextResponse.json({ success: true, data: [] });
    }

    const machineryIds = machineryList.map((m) => m.id);
    const contractorIds = [
      ...new Set(machineryList.map((m) => m.assignedContractorId).filter((id): id is string => id !== null)),
    ];

    // Build date filter for timesheets and expenses
    const dateFilter: { gte?: Date; lte?: Date } = {};
    if (dateFrom) dateFilter.gte = new Date(dateFrom + "T00:00:00");
    if (dateTo) dateFilter.lte = new Date(dateTo + "T23:59:59");

    // Fetch all timesheets for all machinery
    const timesheetWhere: Record<string, unknown> = {
      machineryId: { in: machineryIds },
    };
    if (Object.keys(dateFilter).length > 0) {
      timesheetWhere.date = dateFilter;
    }

    const timesheets = await db.timesheet.findMany({
      where: withScope(timesheetWhere, timesheetScope),
      select: {
        id: true,
        machineryId: true,
        machineryRateId: true,
        date: true,
        totalHours: true,
      },
    });

    // Fetch all expenses paid to these contractors
    const expenseWhere: Record<string, unknown> = {
      paidToContractorId: { in: contractorIds },
    };
    if (Object.keys(dateFilter).length > 0) {
      expenseWhere.expenseDate = dateFilter;
    }

    const expenses = await db.expense.findMany({
      where: withScope(expenseWhere, expenseScope),
      select: {
        id: true,
        paidToContractorId: true,
        paidBy: true,
        paidTo: true,
        notes: true,
        amount: true,
        expenseDate: true,
      },
      orderBy: { expenseDate: "desc" },
    });

    // Fetch ALL MachineryRate tiers for the machinery list (not just the
    // default): each timesheet bills at its linked tier, falling back to the
    // machine's default tier.
    const allRates = await db.machineryRate.findMany({
      where: withScope({ machineryId: { in: machineryIds } }, machineryRateScope),
      select: {
        id: true,
        machineryId: true,
        isDefault: true,
        rateName: true,
        hourlyRate: true,
        dailyRate: true,
        monthlyRate: true,
        contractDaysPerMonth: true,
        workHoursPerDay: true,
      },
    });
    const ratesByMachinery = new Map<string, (typeof allRates)[number][]>();
    for (const r of allRates) {
      const list = ratesByMachinery.get(r.machineryId) ?? [];
      list.push(r);
      ratesByMachinery.set(r.machineryId, list);
    }

    // Map machineryId -> its timesheets
    const timesheetsByMachinery = new Map<string, typeof timesheets>();
    for (const ts of timesheets) {
      if (!ts.machineryId) continue;
      const existing = timesheetsByMachinery.get(ts.machineryId) ?? [];
      existing.push(ts);
      timesheetsByMachinery.set(ts.machineryId, existing);
    }

    // Pre-compute monthlyWork and totalMoney per machinery (first pass).
    // Every timesheet is priced individually at its linked rate tier with the
    // canonical resolution (linked tier -> default tier -> machinery rates),
    // so this report, the contractor profile, and the work-hours summary all
    // report the same cost for the same work. Rounding is per-timesheet
    // (round2) to match the work-hours summary's totalCost exactly.
    const machineryMoneyMap = new Map<string, { monthlyWork: { monthLabel: string; totalHours: number; totalWorkDays: number | null; pricePerHour: number; totalPrice: number }[]; totalHours: number; totalMoney: number; effectiveHourlyRate: number }>();
    for (const m of machineryList) {
      const machineryTimesheets = timesheetsByMachinery.get(m.id) ?? [];
      const machineRates = ratesByMachinery.get(m.id) ?? [];
      const defaultTier = machineRates.find((r) => r.isDefault) ?? null;

      const monthMap = new Map<string, { hours: number; money: number }>();
      for (const ts of machineryTimesheets) {
        const key = format(ts.date, "yyyy-MM");
        const entry = monthMap.get(key) ?? { hours: 0, money: 0 };
        entry.hours += ts.totalHours;
        entry.money += computeTimesheetRevenue(
          ts.totalHours,
          resolveTimesheetHourlyRate(ts, machineRates, m)
        );
        monthMap.set(key, entry);
      }

      const monthlyWork = Array.from(monthMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, agg]) => {
          const [year, monthIdx] = key.split("-").map(Number);
          const date = new Date(year, monthIdx - 1, 1);
          const monthLabel = format(date, "MMMM yyyy");
          // Weighted rate for the month — equals a single tier's rate unless
          // the machine's rate changed mid-month.
          const pricePerHour = agg.hours > 0 ? agg.money / agg.hours : 0;
          return {
            monthLabel,
            totalHours: round2(agg.hours),
            totalWorkDays: m.contractDaysPerMonth,
            pricePerHour: round2(pricePerHour),
            totalPrice: round2(agg.money),
          };
        });

      const totalHours = monthlyWork.reduce((s, r) => s + r.totalHours, 0);
      const totalMoney = monthlyWork.reduce((s, r) => s + r.totalPrice, 0);
      // Rate actually used: totalMoney ÷ totalHours (rows verify by hand).
      const effectiveHourlyRate = totalHours > 0
        ? round2(totalMoney / totalHours)
        : resolveHourlyRate({ rateTier: defaultTier, machinery: m });
      machineryMoneyMap.set(m.id, { monthlyWork, totalHours, totalMoney, effectiveHourlyRate });
    }

    // Group expenses by contractor and distribute proportionally across machinery
    const contractorExpensesMap = new Map<string, typeof expenses>();
    for (const e of expenses) {
      const ctrId = e.paidToContractorId;
      if (!ctrId) continue;
      const existing = contractorExpensesMap.get(ctrId) ?? [];
      existing.push(e);
      contractorExpensesMap.set(ctrId, existing);
    }

    const machineryDistributedExpenses = new Map<string, number>();
    for (const [ctrId, ctrExpenses] of contractorExpensesMap) {
      const ctrMachines = machineryList.filter((m) => m.assignedContractorId === ctrId);
      const ctrTotalMoney = ctrMachines.reduce((s, m) => s + (machineryMoneyMap.get(m.id)?.totalMoney ?? 0), 0);
      const ctrTotalExpense = ctrExpenses.reduce((s, e) => s + e.amount, 0);

      if (ctrTotalMoney <= 0 || ctrMachines.length === 0) {
        // No earnings: assign full expense to first machine
        if (ctrMachines.length > 0) {
          machineryDistributedExpenses.set(ctrMachines[0].id, ctrTotalExpense);
        }
        continue;
      }

      let runningTotal = 0;
      for (let i = 0; i < ctrMachines.length; i++) {
        const m = ctrMachines[i];
        if (i === ctrMachines.length - 1) {
          // Last machine gets the remainder to avoid rounding errors
          machineryDistributedExpenses.set(m.id, ctrTotalExpense - runningTotal);
        } else {
          const share = (machineryMoneyMap.get(m.id)?.totalMoney ?? 0) / ctrTotalMoney;
          const distributed = round2(ctrTotalExpense * share);
          machineryDistributedExpenses.set(m.id, distributed);
          runningTotal += distributed;
        }
      }
    }

    // Build report data
    const reportData = machineryList.map((m) => {
      const agg = machineryMoneyMap.get(m.id) ?? { monthlyWork: [], totalHours: 0, totalMoney: 0, effectiveHourlyRate: 0 };
      const totalWithdrawals = machineryDistributedExpenses.get(m.id) ?? 0;
      const rawTotalReceivable = round2(agg.totalMoney - totalWithdrawals);
      const totalReceivable = adjustContractorReceivable(rawTotalReceivable);

      const machineryPayments = expenses.filter(
        (e) => e.paidToContractorId === m.assignedContractorId
      );
      const payments = machineryPayments.map((e) => ({
        date: format(e.expenseDate, "yyyy/MM/dd"),
        giver: e.paidBy,
        receiver: e.paidTo,
        description: e.notes ?? "",
        amount: e.amount,
      }));

      return {
        machineryId: m.id,
        machineryName: m.machineryName,
        plateNumber: m.plateNumber,
        driverName: m.driverName,
        hourlyRate: round2(agg.effectiveHourlyRate),
        dailyRate: m.dailyRate,
        contractorId: m.assignedContractorId,
        contractorName: m.assignedContractor?.contractorName ?? "",
        workHoursPerDay: m.workHoursPerDay,
        contractDaysPerMonth: m.contractDaysPerMonth,
        monthlyWork: agg.monthlyWork,
        summary: {
          totalHours: round2(agg.totalHours),
          totalMoney: round2(agg.totalMoney),
          totalWithdrawals: round2(totalWithdrawals),
          totalReceivable: round2(totalReceivable),
        },
        payments,
      };
    });

    return NextResponse.json({ success: true, data: reportData });
  } catch (error) {
    console.error("Financial report error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch financial report" },
      { status: 500 }
    );
  }
}
