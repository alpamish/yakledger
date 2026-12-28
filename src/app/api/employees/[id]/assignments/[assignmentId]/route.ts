import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { withScope } from "@/lib/access-control";
import { db } from "@/lib/db";

class EmployeeAssignmentScopeError extends Error {
  constructor(message: string, readonly status: number = 403) {
    super(message);
  }
}
import {
  buildAttendanceEmployeeScope,
  lockAttendanceEmployee,
  lockAttendanceProject,
} from "@/lib/attendance-access";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; assignmentId: string }> }
) {
  const result = await requirePermission(request, "employees:edit");
  if ("status" in result) return result;
  const user = result.user;
  const { id, assignmentId } = await params;
  const canManageAll = await checkUserPermission(
    user.id,
    user.role,
    "employees:attendance:manage_all"
  );
  const canManageAttendance =
    canManageAll ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:manage"));
  if (!canManageAttendance) {
    return NextResponse.json({ success: false, error: "Attendance manage permission is required" }, { status: 403 });
  }

  try {
    const { scope: employeeScope } = await buildAttendanceEmployeeScope(user, "manage");
    const existing = await db.employeeProjectAssignment.findFirst({
      where: withScope(
        { id: assignmentId, employeeId: id },
        { employee: { is: employeeScope } }
      ),
      select: { id: true, employeeId: true, project: true, startDate: true, endDate: true },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Employee project assignment not found" },
        { status: 404 }
      );
    }

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);

    const revoked = await db.$transaction(async (tx) => {
      // Match the same project-then-employee lock order used when assignments
      // and project access are granted.
      await lockAttendanceProject(tx, existing.project);
      await lockAttendanceEmployee(tx, id);
      const actor = await resolveActiveActor(tx, user);
      if (!actor) throw new EmployeeAssignmentScopeError("Session is no longer active", 401);
      if (!(await checkUserPermission(actor.id, actor.role, "employees:edit", tx))) {
        throw new EmployeeAssignmentScopeError("Employee edit permission is required", 403);
      }
      const canManageAllInTransaction = await checkUserPermission(
        actor.id,
        actor.role,
        "employees:attendance:manage_all",
        tx
      );
      const canManageInTransaction =
        canManageAllInTransaction ||
        (await checkUserPermission(actor.id, actor.role, "employees:attendance:manage", tx));
      if (!canManageInTransaction) {
        throw new EmployeeAssignmentScopeError("Attendance manage permission is required");
      }
      const { scope: lockedEmployeeScope } = await buildAttendanceEmployeeScope(actor, "manage", tx);
      const current = await tx.employeeProjectAssignment.findFirst({
        where: withScope(
          { id: assignmentId, employeeId: id },
          { employee: { is: lockedEmployeeScope } }
        ),
        select: { id: true, startDate: true, endDate: true },
      });
      if (!current) return false;
      if (!canManageAllInTransaction) {
        const projectAccess = await tx.userProjectAccess.findUnique({
          where: { userId_project: { userId: actor.id, project: existing.project } },
          select: { accessLevel: true },
        });
        if (projectAccess?.accessLevel !== "MANAGE") {
          throw new EmployeeAssignmentScopeError("Project manage access is required to revoke employee assignments", 404);
        }
      }

      if (current.endDate && current.endDate.getTime() < today.getTime()) {
        return true; // already inactive; make revocation idempotent
      }

      if (current.startDate.getTime() >= today.getTime()) {
        await tx.employeeProjectAssignment.delete({ where: { id: assignmentId } });
      } else {
        await tx.employeeProjectAssignment.update({
          where: { id: assignmentId },
          data: { endDate: yesterday },
        });
      }

      await tx.auditLog.create({
        data: {
          action: "REVOKE",
          entity: "EMPLOYEE_PROJECT_ASSIGNMENT",
          entityId: assignmentId,
          userId: actor.id,
          details: JSON.stringify({
            employeeId: id,
            project: existing.project,
            previousEndDate: current.endDate?.toISOString() ?? null,
            revokedAt: new Date().toISOString(),
          }),
        },
      });
      return true;
    });

    if (!revoked) {
      return NextResponse.json(
        { success: false, error: "Employee project assignment not found" },
        { status: 404 }
      );
    }
    return NextResponse.json({ success: true, data: { revoked: true, assignmentId } });
  } catch (error) {
    if (error instanceof EmployeeAssignmentScopeError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("DELETE employee project assignment error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to revoke employee project assignment" },
      { status: 500 }
    );
  }
}
