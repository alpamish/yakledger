import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { buildListScope, withScope } from "@/lib/access-control";
import { resolveHourlyRate } from "@/lib/contractor-rate";
import { round2 } from "@/lib/money";

// GET /api/timesheets/monthly-summary?month=YYYY-MM[&machineryId=...]
//
// Server-side aggregation for the "Daily Hours" and "Financial" tabs of the
// timesheet page. Those tabs used to page through the raw `/api/timesheets`
// list (up to hundreds of joined rows) and redo the hours/revenue math in the
// browser — including on every keystroke in the search box. One small request
// per month/filter is both cheaper and keeps money math on the server.
//
// Rate resolution intentionally mirrors what the page displayed before: the
// machinery's own hourly/daily/monthly rate (the list response never included
// per-machinery rate tiers), so existing totals do not shift.
// The row scope matches the list endpoint, so both views agree.

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

const MONTH_LABELS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

interface DailyRow {
  day: number;
  date: string;
  dateLabel: string;
  totalHours: number;
  overtimeHours: number;
  entries: number;
  contractors: string;
}

interface ContractorRevenueRow {
  name: string;
  hours: number;
  revenue: number;
}

interface MachineryRevenueRow {
  name: string;
  plateNumber: string;
  contractor: string;
  hours: number;
  hourlyRate: number;
  revenue: number;
}

export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "timesheets:view");
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);
    const month = searchParams.get("month") || "";
    const machineryId = searchParams.get("machineryId") || undefined;

    if (!MONTH_PATTERN.test(month)) {
      return NextResponse.json(
        { success: false, error: "month must be in YYYY-MM format" },
        { status: 400 }
      );
    }

    const [yearStr, monthStr] = month.split("-");
    const year = parseInt(yearStr, 10);
    const monthNumber = parseInt(monthStr, 10);
    // Dates are stored at UTC midnight (YYYY-MM-DD). Use a half-open range so
    // the last day of the month is always included.
    const rangeStart = new Date(Date.UTC(year, monthNumber - 1, 1));
    const rangeEnd = new Date(Date.UTC(year, monthNumber, 1));

    const where: Prisma.TimesheetWhereInput = {
      date: { gte: rangeStart, lt: rangeEnd },
    };
    if (machineryId) where.machineryId = machineryId;

    const scopedWhere = withScope(where, await buildListScope(user, "timesheet"));

    const timesheets = await db.timesheet.findMany({
      where: scopedWhere,
      select: {
        date: true,
        totalHours: true,
        overtimeHours: true,
        machineryId: true,
        contractor: { select: { contractorName: true } },
        machinery: {
          select: {
            id: true,
            machineryName: true,
            plateNumber: true,
            hourlyRate: true,
            dailyRate: true,
            monthlyRate: true,
            workHoursPerDay: true,
            contractDaysPerMonth: true,
          },
        },
      },
      orderBy: { date: "asc" },
    });

    const dayMap = new Map<
      number,
      { totalHours: number; overtimeHours: number; entries: number; contractors: Set<string> }
    >();
    const contractorMap = new Map<string, { hours: number; revenue: number }>();
    const machineryMap = new Map<string, MachineryRevenueRow>();
    let totalHours = 0;
    let totalRevenue = 0;

    for (const ts of timesheets) {
      const day = ts.date.getUTCDate();
      const contractorName = ts.contractor?.contractorName ?? "Unknown";

      // Same resolver the client used, with an empty rate-tier list so the
      // machinery's own rates win (see the note at the top of this file).
      const rate =
        ts.machineryId && ts.machinery
          ? resolveHourlyRate({ machinery: ts.machinery })
          : 0;
      const revenue = ts.totalHours * rate;

      totalHours += ts.totalHours;
      totalRevenue += revenue;

      const dayEntry = dayMap.get(day);
      if (dayEntry) {
        dayEntry.totalHours += ts.totalHours;
        dayEntry.overtimeHours += ts.overtimeHours;
        dayEntry.entries += 1;
        if (ts.contractor?.contractorName) dayEntry.contractors.add(contractorName);
      } else {
        dayMap.set(day, {
          totalHours: ts.totalHours,
          overtimeHours: ts.overtimeHours,
          entries: 1,
          contractors: new Set(ts.contractor?.contractorName ? [contractorName] : []),
        });
      }

      const contractorEntry = contractorMap.get(contractorName);
      if (contractorEntry) {
        contractorEntry.hours += ts.totalHours;
        contractorEntry.revenue += revenue;
      } else {
        contractorMap.set(contractorName, { hours: ts.totalHours, revenue });
      }

      if (ts.machineryId) {
        const existing = machineryMap.get(ts.machineryId);
        if (existing) {
          existing.hours += ts.totalHours;
          existing.revenue += revenue;
        } else {
          machineryMap.set(ts.machineryId, {
            name: ts.machinery?.machineryName ?? "Unknown",
            plateNumber: ts.machinery?.plateNumber ?? "",
            contractor: contractorName,
            hours: ts.totalHours,
            hourlyRate: rate,
            revenue,
          });
        }
      }
    }

    const dailyRows: DailyRow[] = Array.from(dayMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([day, entry]) => ({
        day,
        date: `${year}-${String(monthNumber).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
        dateLabel: `${MONTH_LABELS[monthNumber - 1]} ${String(day).padStart(2, "0")}, ${year}`,
        totalHours: round2(entry.totalHours),
        overtimeHours: round2(entry.overtimeHours),
        entries: entry.entries,
        contractors: Array.from(entry.contractors).join(", ") || "\u2014",
      }));

    const byContractor: ContractorRevenueRow[] = Array.from(contractorMap.entries())
      .map(([name, data]) => ({
        name,
        hours: round2(data.hours),
        revenue: round2(data.revenue),
      }))
      .sort((a, b) => b.revenue - a.revenue);

    const byMachinery: MachineryRevenueRow[] = Array.from(machineryMap.values())
      .map((row) => ({
        ...row,
        hours: round2(row.hours),
        revenue: round2(row.revenue),
      }))
      .sort((a, b) => b.revenue - a.revenue);

    const roundedTotalHours = round2(totalHours);

    return NextResponse.json({
      success: true,
      data: {
        month,
        machineryId: machineryId ?? null,
        dailyRows,
        totals: {
          totalHours: roundedTotalHours,
          overtimeHours: round2(Array.from(dayMap.values()).reduce((s, d) => s + d.overtimeHours, 0)),
          workingDays: dailyRows.length,
          entries: Array.from(dayMap.values()).reduce((s, d) => s + d.entries, 0),
        },
        byContractor,
        byMachinery,
        totalRevenue: round2(totalRevenue),
        avgHourlyRate: totalHours > 0 ? round2(totalRevenue / totalHours) : 0,
      },
    });
  } catch (error) {
    console.error("Get timesheet monthly summary error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch timesheet monthly summary" },
      { status: 500 }
    );
  }
}
