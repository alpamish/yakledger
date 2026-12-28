import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { lockAttendanceEmployees, lockAttendanceProject } from "@/lib/attendance-access";

class AttendanceProjectAccessError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requirePermission(request, "employees:attendance:access:manage");
  if ("status" in result) return result;

  try {
    const { id } = await params;
    const existingGrant = await db.userProjectAccess.findUnique({ where: { id } });
    if (!existingGrant) {
      return NextResponse.json(
        { success: false, error: "Attendance project access grant not found" },
        { status: 404 }
      );
    }
    const revoked = await db.$transaction(async (tx) => {
      // Lock project and affected employees before locking the actor row.
      await lockAttendanceProject(tx, existingGrant.project);
      const assignments = await tx.employeeProjectAssignment.findMany({
        where: { project: existingGrant.project },
        select: { employeeId: true },
      });
      await lockAttendanceEmployees(tx, assignments.map((assignment) => assignment.employeeId));
      const actor = await resolveActiveActor(tx, result.user);
      if (!actor) throw new AttendanceProjectAccessError("Session is no longer active", 401);
      if (!(await checkUserPermission(actor.id, actor.role, "employees:attendance:access:manage", tx))) {
        throw new AttendanceProjectAccessError("Attendance access-grant permission is required", 403);
      }
      const existing = await tx.userProjectAccess.findUnique({ where: { id } });
      if (!existing) return null;
      await tx.userProjectAccess.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          action: "DELETE",
          entity: "USER_PROJECT_ACCESS",
          entityId: id,
          userId: actor.id,
          details: JSON.stringify({
            project: existing.project,
            targetUserId: existing.userId,
            accessLevel: existing.accessLevel,
          }),
        },
      });
      return existing;
    });
    if (!revoked) {
      return NextResponse.json(
        { success: false, error: "Attendance project access grant not found" },
        { status: 404 }
      );
    }
    return NextResponse.json({ success: true, data: { revoked: true, id } });
  } catch (error) {
    if (error instanceof AttendanceProjectAccessError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.status }
      );
    }
    console.error("DELETE /api/attendance/project-access/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to revoke attendance project access" },
      { status: 500 }
    );
  }
}
