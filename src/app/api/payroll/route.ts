import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import type { Prisma } from "@prisma/client";
import { withScope } from "@/lib/access-control";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { db } from "@/lib/db";
import { EmployeeStatus } from "@prisma/client";
import { toMinor } from "@/lib/money";
import {
  parsePayrollQuery,
  buildPayrollWhere,
  buildPayrollOrderBy,
} from "@/lib/payroll-filters";
import {
  generatePayroll,
  approvePayroll,
} from "@/services/hr.service";
import { payrollGenerateSchema } from "@/lib/validations/hr";

class PayrollGenerationAccessError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "employees:payroll:view");
  if ("status" in result) return result;
  const user = result.user;
  const canReadAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance view permission is required for payroll records" },
      { status: 403 }
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    const q = parsePayrollQuery(searchParams);
    const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
    const pageSize = Math.min(
      100,
      Math.max(1, parseInt(searchParams.get("pageSize") || "10"))
    );

    const { scope } = await buildAttendanceEmployeeScope(user, "read");
    const employeeIds =
      Object.keys(scope).length > 0
        ? await db.employee
            .findMany({ where: scope, select: { id: true } })
            .then((rows) => rows.map((r) => r.id))
        : undefined;

    const where = buildPayrollWhere(q, { employeeIds });

    const [rows, total, lineAgg, paidLines, totalLines, totalPaidAgg, settlementRows, lineSums] =
      await Promise.all([
        db.payroll.findMany({
          where,
          include: {
            employee: { select: { id: true, fullName: true, employeeNumber: true } },
            lines: true,
            wallet: { select: { id: true, name: true, currency: true } },
            createdBy: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
          },
          orderBy: buildPayrollOrderBy(q),
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        db.payroll.count({ where }),
        // Totals cover the whole filtered set, not just the current page.
        db.payrollLine.aggregate({
          _sum: {
            grossPayMinor: true,
            expensesPaidMinor: true,
            amountAlreadyReceivedMinor: true,
            previousDebtMinor: true,
            netPayableMinor: true,
            netPayMinor: true,
            remainingEmployeeDebtMinor: true,
          },
          where: { payroll: where },
        }),
        db.payrollLine.count({ where: { payroll: where, paymentStatus: "PAID" } }),
        db.payrollLine.count({ where: { payroll: where } }),
        // Paid amount for the whole filtered set, aggregated server-side.
        db.payroll.aggregate({
          where,
          _sum: { totalPaidMinor: true },
        }),
        // Minimal scalar projection (no full line rows are loaded). The
        // per-payroll net-pay sums come from the grouped line aggregate below,
        // so the previously unbounded findMany-with-lines is gone.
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

    // Payrolls that have been approved (fully or partially paid) can still owe
    // salary; drafts are not yet a liability.
    const outstandingStatuses = new Set(["APPROVED", "PARTIALLY_PAID"]);
    const totalPaidMinor = totalPaidAgg._sum.totalPaidMinor ?? 0;
    const netPayByPayroll = new Map<string, number>(
      (lineSums as Array<{ payrollId: string; _sum: { netPayMinor: number | null } }>).map(
        (l): [string, number] => [l.payrollId, l._sum.netPayMinor ?? 0]
      )
    );
    const totalOutstandingMinor = settlementRows.reduce((sum: number, p: { id: string; status: string; totalPaidMinor: number | null }) => {
      if (!outstandingStatuses.has(p.status)) return sum;
      const netPay = netPayByPayroll.get(p.id) ?? 0;
      return sum + Math.max(netPay - (p.totalPaidMinor ?? 0), 0);
    }, 0);

    const summary = {
      totalGrossMinor: lineAgg._sum.grossPayMinor ?? 0,
      totalAlreadyReceivedMinor: lineAgg._sum.amountAlreadyReceivedMinor ?? 0,
      totalPreviousDebtMinor: lineAgg._sum.previousDebtMinor ?? 0,
      totalNetPayableMinor: lineAgg._sum.netPayableMinor ?? 0,
      // Amount actually payable to employees (floored per payroll at 0).
      totalPayableMinor: lineAgg._sum.netPayMinor ?? 0,
      // Everything the company has paid against the filtered set.
      totalPaidMinor,
      // Unpaid salary on approved / partially paid payrolls.
      totalOutstandingMinor,
      totalRemainingDebtMinor: lineAgg._sum.remainingEmployeeDebtMinor ?? 0,
      totalExpensesMinor: lineAgg._sum.expensesPaidMinor ?? 0,
      paidLines,
      // UNPAID and PARTIALLY_PAID both still owe.
      unpaidLines: Math.max(totalLines - paidLines, 0),
    };

    return NextResponse.json({
      success: true,
      data: {
        data: rows,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
        summary,
      },
    });
  } catch (e) {
    return NextResponse.json(
      { success: false, error: "Failed to fetch payroll" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const result = await requirePermission(request, "employees:payroll:manage");
  if ("status" in result) return result;
  const user = result.user;
  const canReadAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance view permission is required for payroll generation" },
      { status: 403 }
    );
  }

  try {
    const body = await request.json();
    const parsed = payrollGenerateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }
    const d = parsed.data;

    // Resolve every target employee under the caller's access scope before
    // starting any payroll generation. Explicit IDs must not bypass the
    // same record-level boundary used by the implicit "all accessible" path.
    const { scope } = await buildAttendanceEmployeeScope(user, "read");
    let employeeIds: string[] = [...new Set(d.employeeIds ?? [])];
    if (employeeIds.length === 0) {
      const all = await db.employee.findMany({
        where: withScope({ status: { not: EmployeeStatus.TERMINATED } }, scope),
        select: { id: true },
      });
      employeeIds = all.map((e) => e.id);
    } else {
      const accessible = await db.employee.findMany({
        where: withScope({ id: { in: employeeIds } }, scope),
        select: { id: true },
      });
      if (accessible.length !== employeeIds.length) {
        return NextResponse.json(
          {
            success: false,
            error: "One or more selected employees were not found or are not accessible",
          },
          { status: 404 }
        );
      }
    }

    const created: any[] = [];
    const skipped: string[] = [];
    const errors: string[] = [];

    // Parallelise independent employee generations for better throughput.
    const settled = await Promise.allSettled(
      employeeIds.map((empId) =>
        generatePayroll(
          {
            employeeId: empId,
            periodStart: d.periodStart,
            periodEnd: d.periodEnd,
            createdById: user.id,
            allowancesMinor: d.allowancesMinor ? toMinor(d.allowancesMinor) : 0,
            bonusesMinor: d.bonusesMinor ? toMinor(d.bonusesMinor) : 0,
            deductionsMinor: d.deductionsMinor ? toMinor(d.deductionsMinor) : 0,
            walletId: d.walletId,
            deductExpenses: d.deductExpenses,
            daysPerMonth: d.daysPerMonth,
            type: d.type,
          },
          db,
          async (tx: Prisma.TransactionClient) => {
            const actor = await resolveActiveActor(tx, user);
            if (!actor) {
              throw new PayrollGenerationAccessError("Session is no longer active", 401);
            }
            const canManagePayroll = await checkUserPermission(
              actor.id,
              actor.role,
              "employees:payroll:manage",
              tx
            );
            if (!canManagePayroll) {
              throw new PayrollGenerationAccessError("Payroll manage permission is required", 403);
            }
            const canReadAttendance =
              (await checkUserPermission(actor.id, actor.role, "employees:attendance:view", tx)) ||
              (await checkUserPermission(actor.id, actor.role, "employees:attendance:view_all", tx));
            if (!canReadAttendance) {
              throw new PayrollGenerationAccessError("Attendance read permission is required", 403);
            }
            const { scope: lockedScope } = await buildAttendanceEmployeeScope(actor, "read", tx);
            const accessible = await tx.employee.findFirst({
              where: withScope({ id: empId }, lockedScope),
              select: { id: true },
            });
            if (!accessible) {
              throw new PayrollGenerationAccessError("Employee not found", 404);
            }
          }
        )
      )
    );

    for (let i = 0; i < settled.length; i++) {
      const r = settled[i];
      if (r.status === "fulfilled") {
        const result = r.value;
        if (result.created) {
          created.push(result.payroll);
        } else {
          skipped.push(employeeIds[i]);
        }
      } else {
        errors.push(`${employeeIds[i]}: ${r.reason?.message || "error"}`);
      }
    }

    const allDenied =
      settled.length > 0 &&
      settled.every(
        (entry) =>
          entry.status === "rejected" &&
          entry.reason instanceof PayrollGenerationAccessError
      );
    if (allDenied) {
      const error = (settled[0] as PromiseRejectedResult).reason as PayrollGenerationAccessError;
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.status }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        generated: created.length,
        skipped: skipped.length,
        errors,
      },
      message: `Generated ${created.length} payroll record(s)${
        skipped.length > 0 ? `, ${skipped.length} skipped (already exist)` : ""
      }`,
    });
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to generate payroll" },
      { status: 400 }
    );
  }
}
