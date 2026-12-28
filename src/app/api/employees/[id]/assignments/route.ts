import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { withScope } from "@/lib/access-control";
import { db } from "@/lib/db";
import { assignmentSchema } from "@/lib/validations/hr";
import {
  buildAttendanceEmployeeScope,
  lockAttendanceEmployee,
  lockAttendanceProject,
} from "@/lib/attendance-access";

class EmployeeAssignmentScopeError extends Error {
  constructor(message: string, readonly status: number = 403) {
    super(message);
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:view");
  if ("status" in result) return result;
  const canViewAttendance =
    (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:view")) ||
    (await checkUserPermission(result.user.id, result.user.role, "employees:attendance:view_all"));
  if (!canViewAttendance) {
    return NextResponse.json({ success: false, error: "Attendance read permission is required" }, { status: 403 });
  }

  try {
    const { scope } = await buildAttendanceEmployeeScope(result.user, "read");
    const employee = await db.employee.findFirst({
      where: withScope({ id }, scope),
      select: { id: true },
    });
    if (!employee)
      return NextResponse.json(
        { success: false, error: "Employee not found" },
        { status: 404 }
      );

    const canViewAll = await checkUserPermission(
      result.user.id,
      result.user.role,
      "employees:attendance:view_all"
    );
    const accessibleProjects = canViewAll
      ? null
      : await db.userProjectAccess.findMany({
          where: { userId: result.user.id },
          select: { project: true },
        });
    const assignments = await db.employeeProjectAssignment.findMany({
      where: {
        employeeId: id,
        ...(accessibleProjects ? { project: { in: accessibleProjects.map((entry) => entry.project) } } : {}),
      },
      orderBy: { startDate: "desc" },
      include: { createdBy: { select: { id: true, name: true } } },
    });
    return NextResponse.json({ success: true, data: assignments });
  } catch {
    return NextResponse.json(
      { success: false, error: "Failed to fetch assignments" },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:edit");
  if ("status" in result) return result;
  const user = result.user;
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
    const body = await request.json();
    const parsed = assignmentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }
    const d = parsed.data;
    const created = await db.$transaction(async (tx) => {
      await lockAttendanceProject(tx, d.project);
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
      const { scope: employeeScope } = await buildAttendanceEmployeeScope(actor, "manage", tx);
      const employee = await tx.employee.findFirst({
        where: withScope({ id }, employeeScope),
        select: { id: true },
      });
      if (!employee) throw new EmployeeAssignmentScopeError("Employee not found", 404);
      if (!canManageAllInTransaction) {
        const projectAccess = await tx.userProjectAccess.findUnique({
          where: { userId_project: { userId: actor.id, project: d.project } },
          select: { accessLevel: true },
        });
        if (projectAccess?.accessLevel !== "MANAGE") {
          throw new EmployeeAssignmentScopeError("Project manage access is required to change employee assignments", 404);
        }
      }
      return tx.employeeProjectAssignment.create({
        data: {
          employeeId: id,
          project: d.project,
          position: d.position,
          startDate: new Date(d.startDate),
          endDate: d.endDate ? new Date(d.endDate) : null,
          notes: d.notes,
          createdById: actor.id,
        },
      });
    });
    return NextResponse.json(
      { success: true, data: created, message: "Assignment created" },
      { status: 201 }
    );
  } catch (e: any) {
    if (e instanceof EmployeeAssignmentScopeError) {
      return NextResponse.json({ success: false, error: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to create assignment" },
      { status: 400 }
    );
  }
}
