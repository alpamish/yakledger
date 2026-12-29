import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { db } from "@/lib/db";
import { deletePayroll, updatePayrollLine } from "@/services/hr.service";
import {
  AttendanceScopeError,
  resolveAttendanceAccess,
  employeeInAttendanceScope,
} from "@/lib/attendance-access";
import { payrollLineUpdateSchema } from "@/lib/validations/hr";
import { toMinor } from "@/lib/money";
import { findScopedPayroll } from "@/lib/payroll-access";
import { companyWalletService } from "@/services/company-wallet.service";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:payroll:manage");
  if ("status" in result) return result;

  try {
    const body = await request.json();
    const parsed = payrollLineUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message || "Invalid input" },
        { status: 400 }
      );
    }

    const d = parsed.data;

    // Enforcing attendance scope: updating overtimeHours/extraDaysPayMinor is
    // attendance data and requires attendance manage access to the employee.
    const attendanceAccess = await resolveAttendanceAccess(result.user, db);
    const companyManage = attendanceAccess.companyManage;

    const line = await db.payrollLine.findFirst({
      where: { id: d.lineId, payrollId: id },
      select: { payroll: { select: { employeeId: true } } },
    });
    if (!line) {
      return NextResponse.json(
        { success: false, error: "Payroll line not found for this payroll" },
        { status: 404 }
      );
    }

    // Employee identity is taken from the persisted payroll line, never from
    // request input.
    const employeeId = line.payroll.employeeId;

    if ((d.overtimeHours !== undefined && d.overtimeHours !== null) || d.extraDaysPayMinor !== undefined) {
      if (!attendanceAccess.canManage || (!companyManage && !(await employeeInAttendanceScope(db, employeeId, attendanceAccess.employeeManageScope)))) {
        return NextResponse.json({ success: false, error: "Forbidden: attendance access required" }, { status: 403 });
      }
    }

    const scope = await buildAccessScope(result.user, "employee");
    const employee = await db.employee.findFirst({
      where: withScope({ id: line.payroll.employeeId }, scope),
      select: { id: true },
    });
    if (!employee) {
      return NextResponse.json(
        { success: false, error: "Payroll not found or not accessible" },
        { status: 404 }
      );
    }

    if (d.walletId) {
      const wallet = await db.wallet.findFirst({
        where: {
          id: d.walletId,
          isActive: true,
          OR: [
            { employees: { none: {} } },
            { employees: { some: { employeeId: line.payroll.employeeId } } },
          ],
        },
        select: { id: true },
      });
      const hasUserAccess = await companyWalletService.hasUserAccess(
        d.walletId,
        result.user.id,
        result.user.role
      );
      if (!wallet || !hasUserAccess) {
        return NextResponse.json(
          { success: false, error: "Wallet not found or not accessible" },
          { status: 404 }
        );
      }
    }

    const updated = await updatePayrollLine(d.lineId, {
      ...(d.overtimeHours !== undefined && { overtimeHours: d.overtimeHours }),
      ...(d.allowancesMinor !== undefined && { allowancesMinor: toMinor(d.allowancesMinor) }),
      ...(d.bonusesMinor !== undefined && { bonusesMinor: toMinor(d.bonusesMinor) }),
      ...(d.deductionsMinor !== undefined && { deductionsMinor: toMinor(d.deductionsMinor) }),
      ...(d.extraDaysPayMinor !== undefined && { extraDaysPayMinor: toMinor(d.extraDaysPayMinor) }),
      ...(d.loanDeductionMinor !== undefined && { loanDeductionMinor: toMinor(d.loanDeductionMinor) }),
      ...(d.netPayableMinor !== undefined && { netPayableMinor: toMinor(d.netPayableMinor) }),
      ...(d.remainingEmployeeDebtMinor !== undefined && { remainingEmployeeDebtMinor: toMinor(d.remainingEmployeeDebtMinor) }),
      ...(d.deductExpenses !== undefined && { deductExpenses: d.deductExpenses }),
      ...(d.walletId !== undefined && { walletId: d.walletId }),
    }, result.user.id, { actor: result.user });

    return NextResponse.json({ success: true, data: updated });
  } catch (e: any) {
    if (e instanceof AttendanceScopeError) {
      return NextResponse.json(
        { success: false, error: e.message },
        { status: 403 }
      );
    }
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to update payroll line" },
      { status: 400 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:payroll:manage");
  if ("status" in result) return result;
  const user = result.user;

  try {
    const payroll = await findScopedPayroll(user, id);
    if (!payroll) {
      return NextResponse.json({ success: false, error: "Payroll not found" }, { status: 404 });
    }
    await deletePayroll(id, user.id, user.role);
    return NextResponse.json({
      success: true,
      message: "Payroll record deleted",
    });
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to delete payroll" },
      { status: 400 }
    );
  }
}
