import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth-middleware";
import { db } from "@/lib/db";
import { withScope } from "@/lib/access-control";
import {
  buildAttendanceEmployeeScope,
  lockAttendanceEmployee,
} from "@/lib/attendance-access";
import {
  checkUserPermission,
  resolveActiveActor,
} from "@/lib/permissions";

class AttendanceGrantError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function canManageAttendanceAccess(
  userId: string,
  role: string,
  client: typeof db | Parameters<typeof resolveActiveActor>[0]
): Promise<boolean> {
  return checkUserPermission(
    userId,
    role,
    "employees:attendance:access:manage",
    client
  );
}

async function requireScopedEmployee(
  actor: NonNullable<Awaited<ReturnType<typeof getAuthenticatedUser>>>,
  employeeId: string,
  tx: Parameters<typeof resolveActiveActor>[0]
) {
  const { scope } = await buildAttendanceEmployeeScope(actor, "manage", tx);
  const employee = await tx.employee.findFirst({
    where: withScope({ id: employeeId }, scope),
    select: { id: true },
  });
  if (!employee) throw new AttendanceGrantError("Employee not found", 404);
  return employee;
}

export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

    const employeeId = request.nextUrl.searchParams.get("employeeId");
    if (!employeeId) {
      return NextResponse.json({ success: false, error: "employeeId is required" }, { status: 400 });
    }
    if (!(await canManageAttendanceAccess(user.id, user.role, db))) {
      return NextResponse.json({ success: false, error: "Attendance grant-management permission is required" }, { status: 403 });
    }

    const { scope } = await buildAttendanceEmployeeScope(user, "manage");
    const employee = await db.employee.findFirst({
      where: withScope({ id: employeeId }, scope),
      select: { id: true },
    });
    if (!employee) return NextResponse.json({ success: false, error: "Employee not found" }, { status: 404 });

    const grants = await db.recordAccess.findMany({
      where: { entity: "attendance_employee", entityId: employeeId },
      include: { user: { select: { id: true, name: true, email: true, role: true } } },
      orderBy: { createdAt: "asc" },
    });
    return NextResponse.json({
      success: true,
      data: grants.map((grant) => ({
        id: grant.id,
        user: grant.user,
        accessLevel: grant.accessType === "edit" ? "MANAGE" : "READ",
        grantedBy: grant.grantedBy,
        createdAt: grant.createdAt,
      })),
    });
  } catch (error) {
    console.error("List attendance grants error:", error);
    return NextResponse.json({ success: false, error: "Failed to list attendance grants" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

    const body = await request.json();
    const employeeId = typeof body.employeeId === "string" ? body.employeeId : "";
    const userId = typeof body.userId === "string" ? body.userId : "";
    const accessLevel = body.accessLevel;
    if (!employeeId || !userId || !["READ", "MANAGE"].includes(accessLevel)) {
      return NextResponse.json({ success: false, error: "employeeId, userId, and READ or MANAGE accessLevel are required" }, { status: 400 });
    }

    const grant = await db.$transaction(async (tx) => {
      await lockAttendanceEmployee(tx, employeeId);
      const actor = await resolveActiveActor(tx, user);
      if (!actor) throw new AttendanceGrantError("Session is no longer active", 401);
      if (!(await canManageAttendanceAccess(actor.id, actor.role, tx))) {
        throw new AttendanceGrantError("Attendance grant-management permission is required", 403);
      }
      await requireScopedEmployee(actor, employeeId, tx);

      const grantee = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, status: true },
      });
      if (!grantee || grantee.status !== "ACTIVE") {
        throw new AttendanceGrantError("Active grantee not found", 404);
      }

      const unique = {
        entity_entityId_userId: {
          entity: "attendance_employee",
          entityId: employeeId,
          userId,
        },
      };
      const previous = await tx.recordAccess.findUnique({ where: unique });
      const saved = await tx.recordAccess.upsert({
        where: unique,
        create: {
          entity: "attendance_employee",
          entityId: employeeId,
          userId,
          accessType: accessLevel === "MANAGE" ? "edit" : "view",
          grantedBy: actor.id,
        },
        update: {
          accessType: accessLevel === "MANAGE" ? "edit" : "view",
          grantedBy: actor.id,
        },
        include: { user: { select: { id: true, name: true, email: true, role: true } } },
      });
      await tx.auditLog.create({
        data: {
          action: previous ? "UPDATE" : "CREATE",
          entity: "ATTENDANCE_EMPLOYEE_ACCESS",
          entityId: saved.id,
          userId: actor.id,
          details: JSON.stringify({
            employeeId,
            targetUserId: userId,
            previousAccessType: previous?.accessType ?? null,
            accessType: saved.accessType,
          }),
        },
      });
      return saved;
    });

    return NextResponse.json({
      success: true,
      data: {
        id: grant.id,
        user: grant.user,
        accessLevel: grant.accessType === "edit" ? "MANAGE" : "READ",
        grantedBy: grant.grantedBy,
        createdAt: grant.createdAt,
      },
    });
  } catch (error) {
    if (error instanceof AttendanceGrantError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Create attendance grant error:", error);
    return NextResponse.json({ success: false, error: "Failed to create attendance grant" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });

    const body = await request.json();
    const employeeId = typeof body.employeeId === "string" ? body.employeeId : "";
    const userId = typeof body.userId === "string" ? body.userId : "";
    if (!employeeId || !userId) {
      return NextResponse.json({ success: false, error: "employeeId and userId are required" }, { status: 400 });
    }

    await db.$transaction(async (tx) => {
      await lockAttendanceEmployee(tx, employeeId);
      const actor = await resolveActiveActor(tx, user);
      if (!actor) throw new AttendanceGrantError("Session is no longer active", 401);
      if (!(await canManageAttendanceAccess(actor.id, actor.role, tx))) {
        throw new AttendanceGrantError("Attendance grant-management permission is required", 403);
      }
      await requireScopedEmployee(actor, employeeId, tx);

      const unique = {
        entity_entityId_userId: {
          entity: "attendance_employee",
          entityId: employeeId,
          userId,
        },
      };
      const existing = await tx.recordAccess.findUnique({ where: unique });
      if (!existing) throw new AttendanceGrantError("Attendance grant not found", 404);
      await tx.recordAccess.delete({ where: { id: existing.id } });
      await tx.auditLog.create({
        data: {
          action: "DELETE",
          entity: "ATTENDANCE_EMPLOYEE_ACCESS",
          entityId: existing.id,
          userId: actor.id,
          details: JSON.stringify({
            employeeId,
            targetUserId: userId,
            accessType: existing.accessType,
          }),
        },
      });
    });

    return NextResponse.json({ success: true, message: "Attendance grant revoked" });
  } catch (error) {
    if (error instanceof AttendanceGrantError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Revoke attendance grant error:", error);
    return NextResponse.json({ success: false, error: "Failed to revoke attendance grant" }, { status: 500 });
  }
}
