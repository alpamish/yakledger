import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { lockAttendanceEmployees, lockAttendanceProject } from "@/lib/attendance-access";

const grantSchema = z.object({
  userId: z.string().min(1),
  project: z.string().trim().min(1).max(200),
  accessLevel: z.enum(["READ", "MANAGE"]),
});

export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "employees:attendance:access:manage");
  if ("status" in result) return result;

  try {
    const grants = await db.userProjectAccess.findMany({
      include: {
        user: { select: { id: true, name: true, email: true, role: true } },
        grantedBy: { select: { id: true, name: true, email: true } },
      },
      orderBy: [{ project: "asc" }, { userId: "asc" }],
    });
    return NextResponse.json({ success: true, data: grants });
  } catch (error) {
    console.error("GET /api/attendance/project-access error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load attendance project access" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const result = await requirePermission(request, "employees:attendance:access:manage");
  if ("status" in result) return result;

  try {
    const parsed = grantSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid project access grant" },
        { status: 400 }
      );
    }
    const { userId, project, accessLevel } = parsed.data;
    const target = await db.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!target) {
      return NextResponse.json({ success: false, error: "Target user not found" }, { status: 404 });
    }

    const grant = await db.$transaction(async (tx) => {
      await lockAttendanceProject(tx, project);
      const assignments = await tx.employeeProjectAssignment.findMany({
        where: { project },
        select: { employeeId: true },
      });
      await lockAttendanceEmployees(tx, assignments.map((assignment) => assignment.employeeId));
      const previous = await tx.userProjectAccess.findUnique({
        where: { userId_project: { userId, project } },
      });
      const saved = await tx.userProjectAccess.upsert({
        where: { userId_project: { userId, project } },
        create: { userId, project, accessLevel, grantedById: result.user.id },
        update: { accessLevel, grantedById: result.user.id },
        include: {
          user: { select: { id: true, name: true, email: true, role: true } },
          grantedBy: { select: { id: true, name: true, email: true } },
        },
      });
      await tx.auditLog.create({
        data: {
          action: previous ? "UPDATE" : "CREATE",
          entity: "USER_PROJECT_ACCESS",
          entityId: saved.id,
          userId: result.user.id,
          details: JSON.stringify({
            project,
            targetUserId: userId,
            previousAccessLevel: previous?.accessLevel ?? null,
            accessLevel,
          }),
        },
      });
      return saved;
    });
    return NextResponse.json({ success: true, data: grant }, { status: 201 });
  } catch (error) {
    console.error("POST /api/attendance/project-access error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to save attendance project access" },
      { status: 500 }
    );
  }
}
