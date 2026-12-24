import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { buildAccessScope, withScope, approvedOnly } from "@/lib/access-control";
import { computeTimesheetRevenue, resolveTimesheetHourlyRate } from "@/lib/contractor-rate";
import { round2, toMinor, fromMinor } from "@/lib/money";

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

  try {
    const [expenseScope, fuelScope, machineryScope, machineryRateScope, timesheetScope, employeeScope, contractorScope] =
      await Promise.all([
        buildAccessScope(user, "expense"),
        buildAccessScope(user, "fuelTransaction"),
        buildAccessScope(user, "machinery"),
        buildAccessScope(user, "machineryRate"),
        buildAccessScope(user, "timesheet"),
        buildAccessScope(user, "employee"),
        buildAccessScope(user, "contractor"),
      ]);

    const scopedExpenses = (extra: Record<string, unknown> = {}) =>
      withScope({ ...approvedOnly(), ...extra }, expenseScope);
    const scopedFuel = (extra: Record<string, unknown> = {}) =>
      withScope({ ...extra }, fuelScope);

    // ── 1. Fuel Purchased ────────────────────────────────────────
    const [fuelPurchaseAgg, fuelByTypeAgg] = await Promise.all([
      db.fuelTransaction.aggregate({
        where: scopedFuel({ type: "PURCHASE" }) as never,
        _sum: { totalCost: true },
      }),
      db.fuelTransaction.groupBy({
        by: ["fuelType"],
        where: scopedFuel({ type: "PURCHASE" }) as never,
        _sum: { totalCost: true },
      }),
    ]);
    const totalFuel = fuelPurchaseAgg._sum.totalCost ?? 0;
    const fuelBreakdown = fuelByTypeAgg.map((f) => ({
      fuelType: f.fuelType,
      total: f._sum.totalCost ?? 0,
    }));

    // ── 2. Machinery Cost (approved timesheets only) ─────────────
    // Same canonical model as the Work Hours / Machinery Summary reports:
    // each timesheet bills at its linked rate tier, falling back to the
    // machine's default tier and then the machine's own rates — cost is
    // never 0 just because no tier is linked. Pending timesheets are not
    // financially valid, so they are excluded here too (matching the
    // Project Cost page), and every figure is access-scoped.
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
    const assignedContractorIds = [
      ...new Set(machineryList.map((m) => m.assignedContractorId).filter((id): id is string => Boolean(id))),
    ];
    const visibleContractors = assignedContractorIds.length > 0
      ? await db.contractor.findMany({
          where: withScope({ id: { in: assignedContractorIds } }, contractorScope) as never,
          select: { id: true },
        })
      : [];
    const machineryContractorIds = visibleContractors.map((contractor) => contractor.id);
    const machineryById = new Map<string, (typeof machineryList)[number]>(
      machineryList.map((m) => [m.id, m])
    );

    const machineryRates =
      machineryList.length > 0
        ? await db.machineryRate.findMany({
            where: withScope(
              { machineryId: { in: machineryList.map((m) => m.id) } },
              machineryRateScope
            ) as never,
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
    const ratesByMachinery = new Map<string, typeof machineryRates>();
    for (const r of machineryRates) {
      const list = ratesByMachinery.get(r.machineryId) ?? [];
      list.push(r);
      ratesByMachinery.set(r.machineryId, list);
    }

    const machineryTimesheets = await db.timesheet.findMany({
      where: withScope(
        { ...approvedOnly(), machineryId: { not: null }, contractor: { is: withScope({}, contractorScope) } },
        timesheetScope
      ) as never,
      select: {
        totalHours: true,
        machineryId: true,
        machineryRateId: true,
        contractorId: true,
        contractor: { select: { contractorName: true } },
      },
    });

    const machineryDetailMap: Record<
      string,
      { name: string; totalHours: number; hourlyRate: number; total: number; paid: number }
    > = {};
    for (const ts of machineryTimesheets) {
      const cId = ts.contractorId;
      const mId = ts.machineryId;
      if (!cId || !mId) continue;
      if (!machineryDetailMap[cId]) {
        machineryDetailMap[cId] = {
          name: ts.contractor?.contractorName ?? `Contractor ${cId.slice(0, 8)}`,
          totalHours: 0,
          hourlyRate: 0,
          total: 0,
          paid: 0,
        };
      }
      const cost = computeTimesheetRevenue(
        ts.totalHours,
        resolveTimesheetHourlyRate(ts, ratesByMachinery.get(mId) ?? [], machineryById.get(mId) ?? null)
      );
      machineryDetailMap[cId].totalHours += ts.totalHours;
      machineryDetailMap[cId].total += cost;
    }
    // Effective rate (cost ÷ hours) so every row verifies by hand — a
    // contractor's first timesheet's tier means nothing once tiers mix.
    for (const d of Object.values(machineryDetailMap)) {
      d.hourlyRate = d.totalHours > 0 ? round2(d.total / d.totalHours) : 0;
    }

    // Add paid amounts from expenses
    if (machineryContractorIds.length > 0) {
      const paidExpenses = await db.expense.findMany({
        where: scopedExpenses({
          paidToContractorId: { in: machineryContractorIds },
        }) as never,
        select: { paidToContractorId: true, amount: true },
      });
      for (const exp of paidExpenses) {
        const cId = exp.paidToContractorId;
        if (!cId || !machineryDetailMap[cId]) continue;
        machineryDetailMap[cId].paid += exp.amount;
      }
    }

    const machineryDetails = Object.values(machineryDetailMap)
      .map((d) => ({
        ...d,
        totalHours: round2(d.totalHours),
        total: round2(d.total),
        unpaid: Math.max(0, round2(d.total - d.paid)),
      }))
      .filter((d) => d.total > 0);

    const totalMachinery = round2(machineryDetails.reduce((s, d) => s + d.total, 0));
    const machineryPaid = round2(machineryDetails.reduce((s, d) => s + d.paid, 0));
    const machineryRemaining = Math.max(0, round2(totalMachinery - machineryPaid));

    // ── 3. Employee Salaries ─────────────────────────────────────
    const allEmployees = await db.employee.findMany({
      where: withScope({}, employeeScope),
      select: { id: true, fullName: true, salary: true, status: true, hireDate: true },
    });
    const activeEmployees = allEmployees.filter((e) => e.status === "ACTIVE");
    const inactiveEmployees = allEmployees.filter((e) => e.status !== "ACTIVE");

    // Active employees: salary/30 * days since hireDate, computed in integer
    // minor units (1 AFN = 100) so the daily accrual doesn't drift with
    // floating-point math.
    const now = new Date();
    let totalActiveEarnedMinor = 0;
    const activeDetails: { id: string; name: string; status: string; total: number; paid: number; unpaid: number }[] = [];
    for (const emp of activeEmployees) {
      const hireDate = new Date(emp.hireDate);
      const daysSinceHire = Math.max(0, Math.floor((now.getTime() - hireDate.getTime()) / (1000 * 60 * 60 * 24)));
      const earnedMinor = Math.round((toMinor(emp.salary) / 30) * daysSinceHire);
      totalActiveEarnedMinor += earnedMinor;
      const earned = fromMinor(earnedMinor);
      activeDetails.push({
        id: emp.id,
        name: emp.fullName,
        status: "ACTIVE",
        total: earned,
        paid: 0,
        unpaid: earned,
      });
    }

    // Inactive employees: sum of paid salary expenses
    const inactiveIds = inactiveEmployees.map((e) => e.id);
    let totalInactivePaid = 0;
    const inactiveDetails: { id: string; name: string; status: string; total: number; paid: number; unpaid: number }[] = [];

    // Paid salary per employee in ONE grouped query covering both groups,
    // instead of two full findMany scans reduced in JS.
    const activeIds = activeEmployees.map((e) => e.id);
    const allSalaryIds = [...inactiveIds, ...activeIds];
    const paidByEmployee: Record<string, number> = {};
    if (allSalaryIds.length > 0) {
      const paidRows = await db.expense.groupBy({
        by: ["paidToId"],
        where: scopedExpenses({
          category: "SALARY",
          paidToId: { in: allSalaryIds },
        }) as never,
        _sum: { amount: true },
      });
      for (const row of paidRows) {
        if (row.paidToId) paidByEmployee[row.paidToId] = row._sum.amount ?? 0;
      }
    }

    for (const emp of inactiveEmployees) {
      const paid = paidByEmployee[emp.id] ?? 0;
      totalInactivePaid += paid;
      inactiveDetails.push({
        id: emp.id,
        name: emp.fullName,
        status: emp.status,
        total: paid,
        paid,
        unpaid: 0,
      });
    }

    // Paid amounts for active employees — O(1) map lookups instead of a
    // nested find() over the detail list.
    for (const detail of activeDetails) {
      const paid = paidByEmployee[detail.id] ?? 0;
      detail.paid = paid;
      detail.unpaid = Math.max(0, detail.total - paid);
    }

    const salaryDetails = [...activeDetails, ...inactiveDetails]
      .map(({ id: _, ...rest }) => rest)
      .filter((d) => d.total > 0);
    const totalSalary = fromMinor(totalActiveEarnedMinor) + totalInactivePaid;
    const salaryPaid = salaryDetails.reduce((s, d) => s + d.paid, 0);
    const salaryRemaining = Math.max(0, totalSalary - salaryPaid);

    // ── 4. Total Expenses (all approved − machineryPaid − salaryPaid) ──
    const allExpensesAgg = await db.expense.aggregate({
      where: withScope({ ...approvedOnly() } as never, expenseScope),
      _sum: { amount: true },
    });
    const allExpensesTotal = allExpensesAgg._sum.amount ?? 0;

    const totalExpenses = allExpensesTotal - machineryPaid - salaryPaid;

    // Category breakdown: all expenses minus machinery contractor + employee paid
    const rawExpenses = await db.expense.findMany({
      where: withScope({ ...approvedOnly() } as never, expenseScope) as never,
      select: { amount: true, category: true, paidToContractorId: true, paidToId: true },
    });
    const expenseCatMap: Record<string, number> = {};
    for (const e of rawExpenses) {
      if (machineryContractorIds.includes(e.paidToContractorId ?? "") || e.paidToId != null)
        continue;
      expenseCatMap[e.category] = (expenseCatMap[e.category] ?? 0) + e.amount;
    }
    const expenseBreakdown = Object.entries(expenseCatMap)
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount);

    const grandTotal = totalFuel + totalMachinery + totalSalary + totalExpenses;

    return NextResponse.json({
      success: true,
      data: {
        totalFuel,
        totalMachinery,
        machineryPaid,
        machineryRemaining,
        totalSalary,
        salaryPaid,
        salaryRemaining,
        totalExpenses,
        grandTotal,
        fuelBreakdown,
        machineryDetails,
        salaryDetails,
        expenseBreakdown,
        lastUpdated: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Project cost summary error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch project cost summary" },
      { status: 500 }
    );
  }
}
