import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { withScope } from "@/lib/access-control";
import { db } from "@/lib/db";
import { deletePayroll, updatePayrollLine } from "@/services/hr.service";
import { payrollLineUpdateSchema } from "@/lib/validations/hr";
import { toMinor } from "@/lib/money";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { companyWalletService } from "@/services/company-wallet.service";

class PayrollAttendanceAccessError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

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

    const changesAttendance =
      d.overtimeHours !== undefined || d.extraDaysPayMinor !== undefined;
    if (changesAttendance) {
      const canManageAttendance =
        (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:manage")) ||
        (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:manage_all"));
      if (!canManageAttendance) {
        return NextResponse.json(
          { success: false, error: "Attendance manage permission is required to change attendance-derived payroll fields" },
          { status: 403 }
        );
      }
    } else {
      const canReadAttendance =
        (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:view")) ||
        (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:view_all"));
      if (!canReadAttendance) {
        return NextResponse.json(
          { success: false, error: "Attendance read permission is required for payroll edits" },
          { status: 403 }
        );
      }
    }
    const scope = (
      await buildAttendanceEmployeeScope(
        result.user,
        changesAttendance ? "manage" : "read"
      )
    ).scope;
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

    let canReadUpdatedLine = !changesAttendance;
    const authorizePayrollEdit = async (tx: Prisma.TransactionClient) => {
      const actor = await resolveActiveActor(tx, result.user);
      if (!actor) throw new PayrollAttendanceAccessError("Session is no longer active", 401);
      const canManagePayroll = await checkUserPermission(
        actor.id,
        actor.role,
        "employees:payroll:manage",
        tx
      );
      if (!canManagePayroll) {
        throw new PayrollAttendanceAccessError("Payroll manage permission is required", 403);
      }

      let lockedScope: Awaited<ReturnType<typeof buildAttendanceEmployeeScope>>["scope"];
      if (changesAttendance) {
        const canManageAttendance =
          (await checkUserPermission(actor.id, actor.role, "employees:attendance:manage", tx)) ||
          (await checkUserPermission(actor.id, actor.role, "employees:attendance:manage_all", tx));
        if (!canManageAttendance) {
          throw new PayrollAttendanceAccessError("Attendance manage permission is required", 403);
        }
        const [manageAccess, readAccess] = await Promise.all([
          buildAttendanceEmployeeScope(actor, "manage", tx),
          checkUserPermission(actor.id, actor.role, "employees:attendance:view", tx).then(async (base) =>
            base || checkUserPermission(actor.id, actor.role, "employees:attendance:view_all", tx)
          ),
        ]);
        lockedScope = manageAccess.scope;
        canReadUpdatedLine = readAccess;
      } else {
        const canReadAttendance =
          (await checkUserPermission(actor.id, actor.role, "employees:attendance:view", tx)) ||
          (await checkUserPermission(actor.id, actor.role, "employees:attendance:view_all", tx));
        if (!canReadAttendance) {
          throw new PayrollAttendanceAccessError("Attendance read permission is required", 403);
        }
        lockedScope = (await buildAttendanceEmployeeScope(actor, "read", tx)).scope;
      }

      const accessible = await tx.employee.findFirst({
        where: withScope({ id: line.payroll.employeeId }, lockedScope),
        select: { id: true },
      });
      if (!accessible) throw new PayrollAttendanceAccessError("Employee not found", 404);
    };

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
    }, result.user.id, authorizePayrollEdit, { actor: result.user });

    return NextResponse.json(
      canReadUpdatedLine ? { success: true, data: updated } : { success: true }
    );
  } catch (e: any) {
    if (e instanceof PayrollAttendanceAccessError) {
      return NextResponse.json(
        { success: false, error: e.message },
        { status: e.status }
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
  const canReadAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance read permission is required for payroll deletion" },
      { status: 403 }
    );
  }

  try {
    const { scope } = await buildAttendanceEmployeeScope(user, "read");
    const payroll = await db.payroll.findFirst({
      where: { id, employee: { is: withScope({}, scope) } },
      select: { id: true, employeeId: true, status: true, walletId: true },
    });
    if (!payroll) {
      return NextResponse.json({ success: false, error: "Payroll not found" }, { status: 404 });
    }
    const authorizeAttendanceRead = async (tx: Prisma.TransactionClient) => {
      const actor = await resolveActiveActor(tx, user);
      if (!actor) throw new PayrollAttendanceAccessError("Session is no longer active", 401);
      const canReadAttendance =
        (await checkUserPermission(actor.id, actor.role, "employees:attendance:view", tx)) ||
        (await checkUserPermission(actor.id, actor.role, "employees:attendance:view_all", tx));
      if (!canReadAttendance) {
        throw new PayrollAttendanceAccessError("Attendance read permission is required for payroll deletion", 403);
      }
      const { scope: lockedScope } = await buildAttendanceEmployeeScope(actor, "read", tx);
      const accessible = await tx.employee.findFirst({
        where: withScope({ id: payroll.employeeId }, lockedScope),
        select: { id: true },
      });
      if (!accessible) throw new PayrollAttendanceAccessError("Employee not found", 404);
      return actor.role;
    };
    await deletePayroll(id, user.id, user.role, authorizeAttendanceRead);
    return NextResponse.json({
      success: true,
      message: "Payroll record deleted",
    });
  } catch (e: any) {
    if (e instanceof PayrollAttendanceAccessError) {
      return NextResponse.json(
        { success: false, error: e.message },
        { status: e.status }
      );
    }
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to delete payroll" },
      { status: 400 }
    );
  }
}
