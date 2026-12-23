import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, buildAggregateScope, withScope } from "@/lib/access-control";
import {
  computeTimesheetRevenue,
  findRateTier,
  resolveHourlyRate,
  resolveTimesheetHourlyRate,
} from "@/lib/contractor-rate";
import { round2 } from "@/lib/money";

export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "machinery:view");
  if ("status" in result) return result;
  const user = result.user;
  try {
    const { searchParams } = new URL(request.url);
    const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
    const pageSize = Math.min(1000, Math.max(1, parseInt(searchParams.get("pageSize") || "10")));
    const search = searchParams.get("search") || undefined;

    const where: Prisma.MachineryWhereInput = {
      timesheets: { some: {} },
    };

    if (search) {
      const contractorIds = await db.contractor
        .findMany({
          where: { contractorName: { contains: search } },
          select: { id: true },
        })
        .then((r) => r.map((c) => c.id));

      const orConditions: Prisma.MachineryWhereInput[] = [
        { machineryName: { contains: search } },
        { driverName: { contains: search } },
      ];

      if (contractorIds.length > 0) {
        orConditions.push({ assignedContractorId: { in: contractorIds } });
      }

      where.OR = orConditions;
    }

    const scopedWhere = withScope(where, await buildAccessScope(user, "machinery"));

    const [machinery, total] = await Promise.all([
      db.machinery.findMany({
        where: scopedWhere,
        select: {
          id: true,
          machineryName: true,
          driverName: true,
          assignedContractorId: true,
          hourlyRate: true,
          dailyRate: true,
          monthlyRate: true,
          workHoursPerDay: true,
          contractDaysPerMonth: true,
          assignedContractor: {
            select: { id: true, contractorName: true },
          },
        },
        orderBy: { machineryName: "asc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.machinery.count({ where: scopedWhere }),
    ]);

    const machineryIds = machinery.map((m) => m.id);

    // Fetch all timesheets with their machineryRateId for these machinery
    const timesheets = await db.timesheet.findMany({
      where: withScope(
        { machineryId: { in: machineryIds } },
        await buildAggregateScope(user, "timesheet")
      ),
      select: {
        machineryId: true,
        totalHours: true,
        machineryRateId: true,
      },
    });

    // Batch-load ALL rate tiers for these machinery so cost resolution can
    // fall back from a timesheet's linked tier to the machine's default tier
    // and then to the machine's own rates (the canonical resolution in
    // src/lib/contractor-rate.ts). Loading only linked tiers previously left
    // unlinked timesheets priced at 0.
    const rates = machineryIds.length > 0
      ? await db.machineryRate.findMany({
          where: { machineryId: { in: machineryIds } },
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
    const ratesByMachinery = new Map<string, (typeof rates)[number][]>();
    for (const r of rates) {
      const list = ratesByMachinery.get(r.machineryId) ?? [];
      list.push(r);
      ratesByMachinery.set(r.machineryId, list);
    }

    const machineryById = new Map<string, (typeof machinery)[number]>(
      machinery.map((m) => [m.id, m])
    );

    // Build per-machinery aggregates: totalHours, totalCost, rateName.
    // Each timesheet bills at its linked rate tier (snapshot), else the
    // machine's default tier, else the machine's own rates — never 0 just
    // because no tier is linked. Rounding is per-timesheet (round2) so this
    // total matches the financial report's totalMoney for the same work.
    const costMap = new Map<string, { totalHours: number; totalCost: number; rateNames: Set<string> }>();
    for (const ts of timesheets) {
      if (!ts.machineryId) continue;
      const entry = costMap.get(ts.machineryId) ?? { totalHours: 0, totalCost: 0, rateNames: new Set<string>() };
      const machineRates = ratesByMachinery.get(ts.machineryId) ?? [];
      const machine = machineryById.get(ts.machineryId);

      entry.totalHours += ts.totalHours;
      entry.totalCost += computeTimesheetRevenue(
        ts.totalHours,
        resolveTimesheetHourlyRate(ts, machineRates, machine)
      );
      const usedTier = findRateTier(ts, machineRates);
      if (usedTier?.rateName) entry.rateNames.add(usedTier.rateName);
      costMap.set(ts.machineryId, entry);
    }

    const data = machinery.map((m) => {
      const agg = costMap.get(m.id) ?? { totalHours: 0, totalCost: 0, rateNames: new Set<string>() };
      const totalHours = round2(agg.totalHours);
      const totalCost = round2(agg.totalCost);
      const defaultTier = (ratesByMachinery.get(m.id) ?? []).find((r) => r.isDefault) ?? null;
      // The rate actually used for cost, so Total Hours × Hourly Rate = Total Cost.
      const effectiveHourlyRate = totalHours > 0
        ? round2(totalCost / totalHours)
        : resolveHourlyRate({ rateTier: defaultTier, machinery: m });
      return {
        machineryId: m.id,
        machineryName: m.machineryName,
        driverName: m.driverName ?? null,
        contractorName: m.assignedContractor?.contractorName ?? null,
        totalHours,
        hourlyRate: m.hourlyRate,
        effectiveHourlyRate,
        dailyRate: m.dailyRate,
        monthlyRate: m.monthlyRate,
        workHoursPerDay: m.workHoursPerDay,
        contractDaysPerMonth: m.contractDaysPerMonth,
        efficiency: m.workHoursPerDay > 0 ? totalHours / m.workHoursPerDay : 0,
        totalCost,
        rateName: agg.rateNames.size > 0 ? [...agg.rateNames].join(", ") : undefined,
      };
    });

    const totalPages = Math.ceil(total / pageSize);

    return NextResponse.json({
      success: true,
      data: { data, total, page, pageSize, totalPages },
    });
  } catch (error) {
    console.error("Machinery work hours summary error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch machinery work hours summary" },
      { status: 500 }
    );
  }
}
