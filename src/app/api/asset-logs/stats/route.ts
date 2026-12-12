import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { buildAggregateScope, withScope } from "@/lib/access-control";

export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "assets:view");
  if ("status" in result) return result;
  const user = result.user;
  try {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfYear = new Date(now.getFullYear(), 0, 1);

    const scope = await buildAggregateScope(user, "assetLog");
    const yearWhere = withScope({ date: { gte: startOfYear } }, scope);
    const assetScope = await buildAggregateScope(user, "asset");
    const monthRanges = Array.from({ length: 12 }, (_, month) => {
      const from = new Date(now.getFullYear(), month, 1);
      const to = new Date(now.getFullYear(), month + 1, 1);
      return { month: from.toISOString().slice(0, 7), from, to };
    });

    // Fail closed on query errors; returning zero-valued financial/operational
    // summaries would disguise a database or authorization failure.
    const [totalLogs, monthLogs, yearTotals, assetSummaries, monthlyAggregates] = await Promise.all([
      db.assetLog.count({ where: scope }),
      db.assetLog.count({ where: withScope({ date: { gte: startOfMonth } }, scope) }),
      db.assetLog.aggregate({
        where: yearWhere,
        _sum: { distanceTraveled: true, fuelConsumed: true, engineHoursUsed: true },
      }),
      db.assetLog.groupBy({
        by: ["assetId"],
        _count: true,
        _sum: { distanceTraveled: true, fuelConsumed: true, engineHoursUsed: true },
        where: yearWhere,
      }),
      Promise.all(monthRanges.map(async (range) => ({
        month: range.month,
        distance: (await db.assetLog.aggregate({
          where: withScope({ date: { gte: range.from, lt: range.to } }, scope),
          _sum: { distanceTraveled: true },
        }))._sum.distanceTraveled ?? 0,
      }))),
    ]);

    const totalDistance = yearTotals._sum.distanceTraveled ?? 0;
    const totalFuel = yearTotals._sum.fuelConsumed ?? 0;
    const totalEngineHours = yearTotals._sum.engineHoursUsed ?? 0;
    const avgFuelEfficiency = totalFuel > 0 ? totalDistance / totalFuel : 0;
    const monthlyDistance = monthlyAggregates;

    // Asset names are independently scoped; inaccessible parent names are not returned.
    const assetIds = assetSummaries.map((a) => a.assetId);
    const assets = assetIds.length
      ? await db.asset.findMany({
          where: withScope({ id: { in: assetIds } }, assetScope),
          select: { id: true, name: true },
        })
      : [];
    const assetNameMap = Object.fromEntries(assets.map((a) => [a.id, a.name]));
    const assetSummary = assetSummaries.map((a) => ({
      assetId: a.assetId,
      assetName: assetNameMap[a.assetId] || "Unknown",
      totalDistance: a._sum?.distanceTraveled ?? 0,
      totalFuel: a._sum?.fuelConsumed ?? 0,
      totalHours: a._sum?.engineHoursUsed ?? 0,
      logCount: a._count,
    }));

    return NextResponse.json({
      success: true,
      data: {
        totalLogs,
        monthLogs,
        totalDistance,
        totalFuelConsumed: totalFuel,
        totalEngineHours,
        avgFuelEfficiency,
        monthlyDistance,
        assetSummary,
      },
    });
  } catch (error) {
    console.error("Asset log stats error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch stats" }, { status: 500 });
  }
}
