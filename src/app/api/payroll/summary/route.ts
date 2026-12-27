import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { db } from "@/lib/db";

// Dashboard headline figure: outstanding unpaid salary liability
// (Plan-payroll.pdf §1 "Dashboard shows outstanding unpaid salary liability").
// A payroll contributes while it is approved but not yet fully paid:
// remaining = line net pay − payments already recorded.
export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "employees:payroll:view");
  if ("status" in result) return result;
  const user = result.user;
  const canReadAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance read permission is required for payroll summary" },
      { status: 403 }
    );
  }

  try {
    const { scope } = await buildAttendanceEmployeeScope(user, "read");
    const where: any = { status: { in: ["APPROVED", "PARTIALLY_PAID"] } };
    if (Object.keys(scope).length > 0) {
      const scopedEmployeeIds = await db.employee
        .findMany({ where: scope, select: { id: true } })
        .then((rows) => rows.map((r) => r.id));
      where.employeeId = { in: scopedEmployeeIds };
    }

    // Lightweight scalar projection + one grouped line aggregate, instead of
    // loading every matching payroll with its full line rows.
    const [rows, lineSums] = await Promise.all([
      db.payroll.findMany({
        where,
        select: {
          id: true,
          status: true,
          totalPaidMinor: true,
        },
      }),
      db.payrollLine.groupBy({
        by: ["payrollId"],
        where: { payroll: where },
        _sum: { netPayMinor: true },
      }),
    ]);

    const netPayByPayroll = new Map<string, number>(
      (lineSums as Array<{ payrollId: string; _sum: { netPayMinor: number | null } }>).map(
        (l): [string, number] => [l.payrollId, l._sum.netPayMinor ?? 0]
      )
    );

    let outstandingSalaryMinor = 0;
    let unpaidPayrolls = 0;
    for (const p of rows as Array<{ id: string; status: string; totalPaidMinor: number }>) {
      const remaining = Math.max(
        (netPayByPayroll.get(p.id) ?? 0) - p.totalPaidMinor,
        0
      );
      if (remaining > 0) {
        outstandingSalaryMinor += remaining;
        unpaidPayrolls += 1;
      }
    }

    return NextResponse.json({
      success: true,
      data: { outstandingSalaryMinor, unpaidPayrolls },
    });
  } catch (e: any) {
    return NextResponse.json(
      {
        success: false,
        error: e?.message || "Failed to load payroll summary",
      },
      { status: 400 }
    );
  }
}
