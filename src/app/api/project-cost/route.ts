import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { buildAccessScope, withScope, approvedOnly } from "@/lib/access-control";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { computeTimesheetRevenue, resolveTimesheetHourlyRate } from "@/lib/contractor-rate";
import { CATEGORY_LABELS, CATEGORY_COLORS } from "@/types/expense";
import { PROJECT_COST_COLORS, FUEL_TYPE_LABELS } from "@/types/project-cost";
import type {
  ProjectCostData,
  ProjectCostChartData,
  ProjectCostDetail,
  CostMonthlyTrend,
} from "@/types/project-cost";

function dateParam(dateStr: string | null): Date | undefined {
  if (!dateStr) return undefined;
  return new Date(dateStr);
}

function buildDateFilter(dateFrom: string | null, dateTo: string | null, field: string): Record<string, unknown> {
  const from = dateParam(dateFrom);
  const to = dateParam(dateTo);
  if (!from && !to) return {};
  const filter: Record<string, unknown> = {};
  if (from || to) {
    filter[field] = {};
    if (from) (filter[field] as Record<string, unknown>).gte = from;
    if (to) {
      const endOfDay = new Date(to);
      endOfDay.setHours(23, 59, 59, 999);
      (filter[field] as Record<string, unknown>).lte = endOfDay;
    }
  }
  return filter;
}

function getMonthKey(date: Date): string {
  return date.toLocaleDateString("en-US", { year: "numeric", month: "short" });
}

function groupByMonth<T>(
  items: T[],
  dateAccessor: (item: T) => Date,
  valueAccessor: (item: T) => number
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const item of items) {
    const key = getMonthKey(dateAccessor(item));
    map[key] = (map[key] ?? 0) + valueAccessor(item);
  }
  return map;
}

function getMonthRange(monthsBack: number): Date[] {
  const now = new Date();
  const months: Date[] = [];
  for (let i = monthsBack - 1; i >= 0; i--) {
    months.push(new Date(now.getFullYear(), now.getMonth() - i, 1));
  }
  return months;
}

export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "projectCost:view");
  if ("status" in result) return result;
  const user = result.user;

  const canViewSalary = await checkUserPermission(
    user.id,
    user.role,
    "employees:salary:view"
  );
  if (!canViewSalary) {
    return NextResponse.json(
      { success: false, error: "Forbidden: salary permission required" },
      { status: 403 }
    );
  }
  const canViewAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canViewAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance read permission is required for attendance-based salary costs" },
      { status: 403 }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const dateFrom = searchParams.get("dateFrom");
    const dateTo = searchParams.get("dateTo");

    const [expenseScope, fuelScope, timesheetScope, cashScope, assetScope, employeeScope, contractorScope, attendanceAccess, machineryScope, machineryRateScope] =
      await Promise.all([
        buildAccessScope(user, "expense"),
        buildAccessScope(user, "fuelTransaction"),
        buildAccessScope(user, "timesheet"),
        buildAccessScope(user, "cashTransaction"),
        buildAccessScope(user, "asset"),
        buildAccessScope(user, "employee"),
        buildAccessScope(user, "contractor"),
        buildAttendanceEmployeeScope(user, "read"),
        buildAccessScope(user, "machinery"),
        buildAccessScope(user, "machineryRate"),
      ]);
    const attendanceScope = attendanceAccess.scope;
    const employeeAttendanceScope = withScope(employeeScope, attendanceScope);

    const dateFilter = buildDateFilter(dateFrom, dateTo, "expenseDate");
    const fuelDateFilter = buildDateFilter(dateFrom, dateTo, "date");
    const timesheetDateFilter = buildDateFilter(dateFrom, dateTo, "date");
    const cashDateFilter = buildDateFilter(dateFrom, dateTo, "createdAt");

    const scopedExpenses = (extra: Record<string, unknown> = {}) =>
      withScope({ ...approvedOnly(), ...dateFilter, ...extra }, expenseScope);
    const scopedFuel = (extra: Record<string, unknown> = {}) =>
      withScope({ ...fuelDateFilter, ...extra }, fuelScope);
    const scopedCash = (extra: Record<string, unknown> = {}) =>
      withScope({ ...approvedOnly(), ...cashDateFilter, ...extra }, cashScope);

    const [visibleEmployees, visibleContractors] = await Promise.all([
      db.employee.findMany({
        where: withScope({}, employeeScope) as never,
        select: { id: true },
      }),
      db.contractor.findMany({
        where: withScope({}, contractorScope) as never,
        select: { id: true },
      }),
    ]);
    const visibleEmployeeIds = new Set(visibleEmployees.map((employee) => employee.id));
    const visibleContractorIds = new Set(visibleContractors.map((contractor) => contractor.id));

    // Machinery first — its contractor ids and rate fields are needed to
    // de-duplicate the contractor section and to price timesheets below.
    const machineryList = await db.machinery.findMany({
      where: withScope({}, machineryScope) as never,
      select: {
        id: true,
        assignedContractorId: true,
        hourlyRate: true,
        dailyRate: true,
        monthlyRate: true,
        workHoursPerDay: true,
        contractDaysPerMonth: true,
      },
    });
    const machineryContractorIds = [
      ...new Set(
        machineryList
          .map((m) => m.assignedContractorId)
          .filter((id): id is string => Boolean(id))
      ),
    ];

    const [
      totalExpAgg,
      salaryAgg,
      contractorAgg,
      fuelPurchaseAgg,
      fuelByTypeAgg,
      assetAgg,
      advanceAgg,
      returnAgg,
      transferAgg,
      allTimesheets,
      activeEmps,
      attendanceRecs,
      rawExpenses,
      rawFuelPurchases,
    ] = await Promise.all([
      db.expense.aggregate({ where: scopedExpenses() as never, _sum: { amount: true } }),

      db.expense.aggregate({
        where: scopedExpenses({ category: "SALARY" }) as never,
        _sum: { amount: true },
      }),

      // Non-machinery contractors only — machinery contractors are already
      // counted in the Machinery Cost section (their payments used to be
      // double-counted across both sections).
      db.expense.aggregate({
        where: scopedExpenses({
          paidToContractorId: { not: null, notIn: machineryContractorIds },
        }) as never,
        _sum: { amount: true },
      }),

      db.fuelTransaction.aggregate({
        where: scopedFuel({ type: "PURCHASE" }) as never,
        _sum: { totalCost: true },
      }),

      db.fuelTransaction.groupBy({
        by: ["fuelType"],
        where: scopedFuel({ type: "PURCHASE" }) as never,
        _sum: { totalCost: true },
      }),

      db.asset.aggregate({ where: withScope({}, assetScope) as never, _sum: { purchasePrice: true } }),

      db.cashTransaction.aggregate({
        where: scopedCash({ type: "ADVANCE" }) as never,
        _sum: { amount: true },
      }),

      db.cashTransaction.aggregate({
        where: scopedCash({ type: "RETURN" }) as never,
        _sum: { amount: true },
      }),

      db.transfer.aggregate({
        where: withScope({ ...approvedOnly(), ...cashDateFilter }, await buildAccessScope(user, "transfer")) as never,
        _sum: { amount: true },
      }),

      db.timesheet.findMany({
        where: withScope({ ...approvedOnly(), ...timesheetDateFilter }, timesheetScope) as never,
        select: {
          totalHours: true,
          date: true,
          machineryId: true,
          machineryRateId: true,
          contractorId: true,
        },
      }),

      db.employee.findMany({
        where: withScope({ status: "ACTIVE" }, employeeAttendanceScope) as never,
        select: { id: true, fullName: true, salary: true },
      }),

      db.attendance.findMany({
        where: withScope(
          {
            ...approvedOnly(),
            employee: { is: withScope({ status: "ACTIVE" }, employeeAttendanceScope) },
            ...timesheetDateFilter,
            status: { in: ["PRESENT", "HALF_DAY"] },
          },
          {}
        ) as never,
        select: { employeeId: true, status: true, date: true },
      }),

      db.expense.findMany({
        where: scopedExpenses() as never,
        select: {
          paidToId: true,
          amount: true,
          expenseDate: true,
          category: true,
          paidToContractorId: true,
          paidById: true,
          paidToContractor: { select: { id: true, contractorName: true } },
        },
      }),

      db.fuelTransaction.findMany({
        where: scopedFuel({ type: "PURCHASE" }) as never,
        select: { totalCost: true, date: true, fuelType: true },
      }),
    ]);

    const safeRawExpenses = rawExpenses.map((expense) => ({
      ...expense,
      paidToContractor:
        expense.paidToContractor && visibleContractorIds.has(expense.paidToContractor.id)
          ? expense.paidToContractor
          : null,
    }));

    // ── 1. Expenses ──────────────────────────────────────────────
    const totalExpensesAmount = totalExpAgg._sum?.amount ?? 0;

    // ── 2. Machinery Cost ────────────────────────────────────────
    let machineryPaid = 0;
    if (machineryContractorIds.length > 0) {
      const paidResult = await db.expense.aggregate({
        where: scopedExpenses({ paidToContractorId: { in: machineryContractorIds } }) as never,
        _sum: { amount: true },
      });
      machineryPaid = paidResult._sum?.amount ?? 0;
    }

    // Canonical linked-tier pricing (same as Work Hours / Machinery Summary /
    // Cost Summary): load ALL rate tiers for the machines involved and price
    // every timesheet individually — linked tier, else the machine's default
    // tier, else the machine's own rates. Per-sheet round2 so every report
    // ties out to the afghani.
    const allMachineryIds = [
      ...new Set(
        allTimesheets
          .map((ts) => ts.machineryId)
          .filter((id): id is string => Boolean(id))
      ),
    ];
    const allRates = allMachineryIds.length > 0
      ? await db.machineryRate.findMany({
          where: withScope({ machineryId: { in: allMachineryIds } }, machineryRateScope) as never,
          select: {
            id: true,
            machineryId: true,
            isDefault: true,
            rateName: true,
            hourlyRate: true,
            dailyRate: true,
            monthlyRate: true,
            workHoursPerDay: true,
            contractDaysPerMonth: true,
          },
        })
      : [];
    const ratesByMachinery = new Map<string, typeof allRates>();
    for (const r of allRates) {
      const list = ratesByMachinery.get(r.machineryId) ?? [];
      list.push(r);
      ratesByMachinery.set(r.machineryId, list);
    }
    const machineryById = new Map<string, (typeof machineryList)[number]>(
      machineryList.map((m) => [m.id, m])
    );
    const pricedTimesheets = allTimesheets.map((ts) => ({
      ...ts,
      cost: ts.machineryId
        ? computeTimesheetRevenue(
            ts.totalHours,
            resolveTimesheetHourlyRate(
              ts,
              ratesByMachinery.get(ts.machineryId) ?? [],
              machineryById.get(ts.machineryId) ?? null
            )
          )
        : 0,
    }));
    const machineryComputedCost = pricedTimesheets
      .filter((ts) => ts.machineryId)
      .reduce((sum, ts) => sum + ts.cost, 0);
    const machineryUnpaid = Math.max(0, machineryComputedCost - machineryPaid);
    const machineryTotal = machineryPaid + machineryUnpaid;

    // ── 3. Employee Salaries ─────────────────────────────────────
    const salaryPaid = salaryAgg._sum?.amount ?? 0;
    const attendanceCount: Record<string, { present: number; halfDay: number }> = {};
    for (const rec of attendanceRecs) {
      if (!attendanceCount[rec.employeeId]) {
        attendanceCount[rec.employeeId] = { present: 0, halfDay: 0 };
      }
      if (rec.status === "PRESENT") attendanceCount[rec.employeeId].present++;
      if (rec.status === "HALF_DAY") attendanceCount[rec.employeeId].halfDay++;
    }
    let totalEarnedSalary = 0;
    const perEmployeeEarned: Record<string, number> = {};
    for (const emp of activeEmps) {
      const att = attendanceCount[emp.id];
      if (att) {
        const dailySalary = emp.salary / 30;
        const days = att.present + att.halfDay * 0.5;
        const earned = dailySalary * days;
        perEmployeeEarned[emp.id] = earned;
        totalEarnedSalary += earned;
      }
    }
    const salaryUnpaid = Math.max(0, totalEarnedSalary - salaryPaid);
    const salaryTotal = salaryPaid + salaryUnpaid;

    // ── 4. Contractor Payments (non-machinery only) ──────────────
    // Machinery contractors' payments/earnings are counted in section 2 —
    // including them here used to double-count them in the pie chart.
    const contractorPaid = contractorAgg._sum?.amount ?? 0;
    const contractorComputedCost = pricedTimesheets
      .filter((ts) => !ts.machineryId)
      .reduce((sum, ts) => sum + ts.cost, 0);
    const contractorRemaining = Math.max(0, contractorComputedCost - contractorPaid);
    const contractorTotal = contractorPaid + contractorRemaining;

    // ── 5. Fuel Cost ─────────────────────────────────────────────
    const fuelTotal = fuelPurchaseAgg._sum?.totalCost ?? 0;
    const fuelByTypeList = fuelByTypeAgg.map((f) => ({
      fuelType: f.fuelType,
      total: f._sum?.totalCost ?? 0,
    }));

    // ── Expense Breakdown ──────────────────────────────────────────
    const expenseCategoryMap: Record<string, { amount: number; count: number }> = {};
    for (const e of safeRawExpenses) {
      const cat = e.category;
      if (!expenseCategoryMap[cat]) expenseCategoryMap[cat] = { amount: 0, count: 0 };
      expenseCategoryMap[cat].amount += e.amount;
      expenseCategoryMap[cat].count++;
    }
    const expenseBreakdown = Object.entries(expenseCategoryMap)
      .map(([category, data]) => ({
        category,
        amount: data.amount,
        color: CATEGORY_COLORS[category as keyof typeof CATEGORY_COLORS] ?? "#78716c",
        count: data.count,
      }))
      .sort((a, b) => b.amount - a.amount);

    // ── 6. Asset Purchases ───────────────────────────────────────
    const assetPurchaseTotal = assetAgg._sum?.purchasePrice ?? 0;

    // ── 7. Cash Advances ─────────────────────────────────────────
    const advanceTotal = advanceAgg._sum?.amount ?? 0;
    const returnTotal = returnAgg._sum?.amount ?? 0;
    const advanceRemaining = Math.max(0, advanceTotal - returnTotal);

    // ── 8. Wallet Transfers ──────────────────────────────────────
    const transferTotal = transferAgg._sum?.amount ?? 0;

    // ── Per-Entity Details ───────────────────────────────────────
    const employeeSalaryDetails: ProjectCostDetail[] = activeEmps
      .map((emp) => {
        const earned = perEmployeeEarned[emp.id] ?? 0;
        const paid = safeRawExpenses
          .filter((e) => e.category === "SALARY" && e.paidToId === emp.id)
          .reduce((s, e) => s + e.amount, 0);
        return {
          name: emp.fullName,
          paid,
          unpaid: Math.max(0, earned - paid),
          total: earned,
        };
      })
      .filter((d) => d.total > 0);

    const machineryDetailMap: Record<string, ProjectCostDetail> = {};
    for (const ts of pricedTimesheets) {
      if (!ts.machineryId) continue;
      const cId = ts.contractorId;
      if (!cId) continue;
      if (!machineryDetailMap[cId]) {
        const contractor = safeRawExpenses.find((e) => e.paidToContractorId === cId)
          ?.paidToContractor?.contractorName;
        machineryDetailMap[cId] = {
          name: contractor ?? `Contractor ${cId.slice(0, 8)}`,
          paid: 0,
          unpaid: 0,
          total: 0,
        };
      }
      machineryDetailMap[cId].total += ts.cost;
    }
    for (const exp of safeRawExpenses) {
      if (!exp.paidToContractorId) continue;
      if (!machineryContractorIds.includes(exp.paidToContractorId)) continue;
      if (!machineryDetailMap[exp.paidToContractorId]) {
        machineryDetailMap[exp.paidToContractorId] = {
          name: exp.paidToContractor?.contractorName ?? `Contractor ${exp.paidToContractorId.slice(0, 8)}`,
          paid: 0,
          unpaid: 0,
          total: 0,
        };
      }
      // Payments reduce what is unpaid — they are NOT added to the total
      // (they used to be, inflating total by paid for every contractor).
      machineryDetailMap[exp.paidToContractorId].paid += exp.amount;
    }
    for (const key of Object.keys(machineryDetailMap)) {
      const d = machineryDetailMap[key];
      // Floor the total at paid so detail rows still sum to the top-level
      // paid + max(0, earned − paid) figure.
      d.total = Math.max(d.total, d.paid);
      d.unpaid = Math.max(0, d.total - d.paid);
    }
    const machineryDetails = Object.values(machineryDetailMap).filter((d) => d.total > 0);

    const contractorDetailMap: Record<string, ProjectCostDetail> = {};
    for (const exp of safeRawExpenses) {
      if (!exp.paidToContractorId) continue;
      if (machineryContractorIds.includes(exp.paidToContractorId)) continue;
      if (!contractorDetailMap[exp.paidToContractorId]) {
        contractorDetailMap[exp.paidToContractorId] = {
          name: exp.paidToContractor?.contractorName ?? `Contractor ${exp.paidToContractorId.slice(0, 8)}`,
          paid: 0,
          unpaid: 0,
          total: 0,
        };
      }
      contractorDetailMap[exp.paidToContractorId].paid += exp.amount;
    }
    for (const ts of pricedTimesheets) {
      if (ts.machineryId) continue;
      const cId = ts.contractorId;
      if (!cId) continue;
      if (!contractorDetailMap[cId]) {
        contractorDetailMap[cId] = {
          name: `Contractor ${cId.slice(0, 8)}`,
          paid: 0,
          unpaid: 0,
          total: 0,
        };
      }
      contractorDetailMap[cId].total += ts.cost;
    }
    for (const key of Object.keys(contractorDetailMap)) {
      const d = contractorDetailMap[key];
      d.total = Math.max(d.total, d.paid);
      d.unpaid = Math.max(0, d.total - d.paid);
    }
    const contractorDetails = Object.values(contractorDetailMap).filter((d) => d.total > 0);

    const advanceDetailMap: Record<string, ProjectCostDetail> = {};
    const allAdvances = await db.cashTransaction.findMany({
      where: scopedCash({ type: { in: ["ADVANCE", "RETURN"] } }) as never,
      select: { amount: true, type: true, employee: { select: { id: true, fullName: true } } },
    });
    for (const txn of allAdvances) {
      const empId = txn.employee?.id;
      if (!empId) continue;
      if (!advanceDetailMap[empId]) {
        const employeeName = visibleEmployeeIds.has(empId)
          ? txn.employee?.fullName
          : null;
        advanceDetailMap[empId] = {
          name: employeeName ?? `Employee ${empId.slice(0, 8)}`,
          paid: 0,
          unpaid: 0,
          total: 0,
        };
      }
      if (txn.type === "ADVANCE") {
        advanceDetailMap[empId].paid += txn.amount;
        advanceDetailMap[empId].total += txn.amount;
      } else {
        advanceDetailMap[empId].unpaid += txn.amount;
      }
    }
    for (const key of Object.keys(advanceDetailMap)) {
      const d = advanceDetailMap[key];
      const origTotal = d.paid;
      d.unpaid = Math.max(0, origTotal - d.unpaid);
      d.total = d.paid;
      d.paid = Math.max(0, origTotal - (origTotal - d.unpaid));
    }
    const advanceDetails = Object.values(advanceDetailMap).filter((d) => d.total > 0);

    const fuelDetails: ProjectCostDetail[] = fuelByTypeList.map((f) => ({
      name: FUEL_TYPE_LABELS[f.fuelType] ?? f.fuelType,
      paid: 0,
      unpaid: 0,
      total: f.total,
    }));

    // ── Monthly Trend ────────────────────────────────────────────
    const expenseMonthMap = groupByMonth(
      safeRawExpenses as { expenseDate: Date; amount: number }[],
      (e) => new Date(e.expenseDate),
      (e) => e.amount
    );
    const fuelMonthMap = groupByMonth(
      (rawFuelPurchases as { date: Date; totalCost: number }[]).filter((f) => f.totalCost != null),
      (f) => new Date(f.date),
      (f) => f.totalCost!
    );
    const machineryMonthMap = groupByMonth<{ date: Date; cost: number }>(
      pricedTimesheets.filter((ts) => ts.machineryId),
      (ts) => new Date(ts.date),
      (ts) => ts.cost
    );
    const contractorMonthMap = groupByMonth<{ date: Date; cost: number }>(
      pricedTimesheets.filter((ts) => !ts.machineryId),
      (ts) => new Date(ts.date),
      (ts) => ts.cost
    );

    const months = getMonthRange(6);
    const monthlyTrend: CostMonthlyTrend[] = months.map((m) => {
      const key = getMonthKey(m);
      return {
        month: key,
        expenses: expenseMonthMap[key] ?? 0,
        fuelCost: fuelMonthMap[key] ?? 0,
        machineryCost: machineryMonthMap[key] ?? 0,
        contractorCost: contractorMonthMap[key] ?? 0,
      };
    });

    // ── Chart Data ───────────────────────────────────────────────
    const sections: { key: string; label: string; value: number }[] = [
      { key: "expenses", label: "Expenses", value: totalExpensesAmount },
      { key: "machinery", label: "Machinery Cost", value: machineryTotal },
      { key: "employeeSalaries", label: "Employee Salaries", value: salaryTotal },
      { key: "contractorPayments", label: "Contractor Payments", value: contractorTotal },
      { key: "fuelCost", label: "Fuel Cost", value: fuelTotal },
      { key: "assetPurchases", label: "Asset Purchases", value: assetPurchaseTotal },
      { key: "cashAdvances", label: "Cash Advances", value: advanceTotal },
    ];

    const byCategory: ProjectCostChartData[] = sections
      .filter((s) => s.value > 0)
      .map((s) => ({
        name: s.label,
        value: s.value,
        color: PROJECT_COST_COLORS[s.key] ?? "#78716c",
      }));

    const data: ProjectCostData = {
      expenses: { total: totalExpensesAmount },
      machinery: { paid: machineryPaid, unpaid: machineryUnpaid, total: machineryTotal },
      employeeSalaries: { paid: salaryPaid, unpaid: salaryUnpaid, total: salaryTotal },
      contractorPayments: { paid: contractorPaid, remaining: contractorRemaining, total: contractorTotal },
      fuelCost: { total: fuelTotal, byFuelType: fuelByTypeList },
      assetPurchases: { total: assetPurchaseTotal },
      cashAdvances: { total: advanceTotal, remaining: advanceRemaining },
      walletTransfers: { total: transferTotal },
      details: {
        employeeSalaries: employeeSalaryDetails,
        machinery: machineryDetails,
        contractorPayments: contractorDetails,
        cashAdvances: advanceDetails,
        fuelCost: fuelDetails,
      },
      monthlyTrend,
      byCategory,
      expenseBreakdown,
      lastUpdated: new Date().toISOString(),
    };

    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("Project cost error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch project cost data" },
      { status: 500 }
    );
  }
}
