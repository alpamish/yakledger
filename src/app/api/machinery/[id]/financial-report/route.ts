// GET /api/machinery/[id]/financial-report - Financial report for one machine:
// monthly work rows (hours x effective rate = revenue), timesheet detail rows,
// fuel rows, and totals. All money math happens here (server-aggregated only);
// the PDF document renders this payload as-is.
//
// Rate resolution uses the canonical helpers in src/lib/contractor-rate.ts
// (linked rate tier -> machine default tier -> machine's own rates), so these
// totals reconcile with /api/machinery/work-hours-summary and
// /api/contractors/financial-report for the same work.
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import {
  buildAccessScope,
  buildAggregateScope,
  buildListScope,
  withScope,
} from "@/lib/access-control";
import {
  computeTimesheetRevenue,
  resolveHourlyRate,
  resolveTimesheetHourlyRate,
} from "@/lib/contractor-rate";
import { round2 } from "@/lib/money";
import { format } from "date-fns";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "machinery:view");
    if ("status" in result) return result;
    const user = result.user;

    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const dateFrom = searchParams.get("dateFrom") || undefined;
    const dateTo = searchParams.get("dateTo") || undefined;

    const [machineryScope, timesheetScope, fuelScope] = await Promise.all([
      buildAccessScope(user, "machinery"),
      buildListScope(user, "timesheet"),
      buildAggregateScope(user, "fuelUsage"),
    ]);

    const machinery = await db.machinery.findFirst({
      where: withScope({ id }, machineryScope),
      include: {
        assignedContractor: {
          select: { id: true, contractorName: true, contractorType: true },
        },
      },
    });

    if (!machinery) {
      return NextResponse.json(
        { success: false, error: "Machinery not found" },
        { status: 404 }
      );
    }

    const dateFilter: { gte?: Date; lte?: Date } = {};
    if (dateFrom) dateFilter.gte = new Date(`${dateFrom}T00:00:00`);
    if (dateTo) dateFilter.lte = new Date(`${dateTo}T23:59:59`);
    const hasDateFilter = Object.keys(dateFilter).length > 0;

    // ALL rate tiers for this machine: a timesheet bills at its linked tier,
    // falling back to the machine's default tier and then the machine's own
    // rates — loading only linked tiers would price unlinked work at 0.
    const [timesheets, fuelUsages, allRates] = await Promise.all([
      db.timesheet.findMany({
        where: withScope(
          {
            machineryId: id,
            ...(hasDateFilter ? { date: dateFilter } : {}),
          },
          timesheetScope
        ),
        select: {
          id: true,
          date: true,
          operatorName: true,
          workSite: true,
          totalHours: true,
          overtimeHours: true,
          approvalStatus: true,
          machineryRateId: true,
          rateLabel: true,
          approver: { select: { name: true } },
        },
        orderBy: { date: "asc" },
      }),
      db.fuelUsage.findMany({
        where: withScope(
          {
            machineryId: id,
            ...(hasDateFilter ? { date: dateFilter } : {}),
          },
          fuelScope
        ),
        select: {
          id: true,
          date: true,
          fuelType: true,
          quantity: true,
          unitPrice: true,
          totalCost: true,
          fuelStation: true,
        },
        orderBy: { date: "asc" },
      }),
      db.machineryRate.findMany({
        where: { machineryId: id },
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
      }),
    ]);

    // Price every timesheet individually at its resolved tier so mid-month
    // rate changes are reflected per row; rounding is per-timesheet (round2)
    // to match the work-hours summary's totalCost exactly. The tier lookup is
    // done on the concrete `allRates` type (findRateTier would widen it to
    // RateTierLike, which has no rateName), then priced with the canonical
    // resolver.
    const defaultTierForFallback = allRates.find((r) => r.isDefault) ?? null;
    const pricedTimesheets = timesheets.map((ts) => {
      const tier =
        (ts.machineryRateId
          ? allRates.find((r) => r.id === ts.machineryRateId)
          : undefined) ?? defaultTierForFallback;
      return {
        ...ts,
        revenue: computeTimesheetRevenue(
          ts.totalHours,
          resolveTimesheetHourlyRate(ts, allRates, machinery)
        ),
        rateName: tier?.rateName ?? null,
      };
    });

    const monthMap = new Map<string, { hours: number; money: number }>();
    for (const ts of pricedTimesheets) {
      const key = format(ts.date, "yyyy-MM");
      const entry = monthMap.get(key) ?? { hours: 0, money: 0 };
      entry.hours += ts.totalHours;
      entry.money += ts.revenue;
      monthMap.set(key, entry);
    }

    const monthlyRows = Array.from(monthMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, agg]) => {
        const [year, monthIdx] = key.split("-").map(Number);
        const monthLabel = format(new Date(year, monthIdx - 1, 1), "MMMM yyyy");
        // Weighted rate for the month — equals a single tier's rate unless the
        // machine's rate changed mid-month (rows verify by hand).
        const pricePerHour = agg.hours > 0 ? round2(agg.money / agg.hours) : 0;
        return {
          monthKey: key,
          monthLabel,
          totalHours: round2(agg.hours),
          pricePerHour,
          totalPrice: round2(agg.money),
        };
      });

    const totalHours = round2(
      pricedTimesheets.reduce((s, ts) => s + ts.totalHours, 0)
    );
    const totalRevenue = round2(
      pricedTimesheets.reduce((s, ts) => s + ts.revenue, 0)
    );
    const totalFuelQuantity = round2(
      fuelUsages.reduce((s, f) => s + f.quantity, 0)
    );
    const totalFuelCost = round2(fuelUsages.reduce((s, f) => s + f.totalCost, 0));

    const defaultTier = allRates.find((r) => r.isDefault) ?? null;
    const effectiveHourlyRate =
      totalHours > 0
        ? round2(totalRevenue / totalHours)
        : resolveHourlyRate({ rateTier: defaultTier, machinery });

    return NextResponse.json({
      success: true,
      data: {
        machinery: {
          id: machinery.id,
          machineryName: machinery.machineryName,
          machineryType: machinery.machineryType,
          plateNumber: machinery.plateNumber,
          driverName: machinery.driverName,
          status: machinery.status,
          ownershipType: machinery.ownershipType,
          hourlyRate: round2(machinery.hourlyRate),
          dailyRate: round2(machinery.dailyRate),
          monthlyRate: round2(machinery.monthlyRate),
          workHoursPerDay: machinery.workHoursPerDay,
          contractDaysPerMonth: machinery.contractDaysPerMonth,
          contractStartDate: machinery.contractStartDate,
          contractEndDate: machinery.contractEndDate,
        },
        contractor: machinery.assignedContractor
          ? {
              id: machinery.assignedContractor.id,
              contractorName: machinery.assignedContractor.contractorName,
              contractorType: machinery.assignedContractor.contractorType,
            }
          : null,
        period: { dateFrom, dateTo },
        rates: allRates.map((r) => ({
          rateName: r.rateName,
          hourlyRate: round2(r.hourlyRate),
          dailyRate: round2(r.dailyRate),
          monthlyRate: round2(r.monthlyRate),
          isDefault: r.isDefault,
        })),
        monthlyRows,
        timesheetRows: pricedTimesheets.map((ts) => ({
          id: ts.id,
          date: ts.date,
          operatorName: ts.operatorName,
          workSite: ts.workSite,
          totalHours: ts.totalHours,
          overtimeHours: ts.overtimeHours,
          rateName: ts.rateName,
          revenue: ts.revenue,
          approvalStatus: ts.approvalStatus,
          approverName: ts.approver?.name ?? null,
        })),
        fuelRows: fuelUsages.map((f) => ({
          id: f.id,
          date: f.date,
          fuelType: f.fuelType,
          quantity: f.quantity,
          unitPrice: f.unitPrice,
          totalCost: f.totalCost,
          fuelStation: f.fuelStation,
        })),
        totals: {
          timesheetCount: pricedTimesheets.length,
          totalHours,
          totalRevenue,
          totalFuelQuantity,
          totalFuelCost,
          net: round2(totalRevenue - totalFuelCost),
          effectiveHourlyRate,
        },
      },
    });
  } catch (error) {
    console.error("Machinery financial report error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch financial report" },
      { status: 500 }
    );
  }
}
