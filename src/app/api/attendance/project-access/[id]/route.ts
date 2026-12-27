import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requirePermission(request, "employees:attendance:access:manage");
  if ("status" in result) return result;

  try {
    const { id } = await params;
    const revoked = await db.$transaction(async (tx) => {
      const existing = await tx.userProjectAccess.findUnique({ where: { id } });
      if (!existing) return null;
      await tx.userProjectAccess.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          action: "DELETE",
          entity: "USER_PROJECT_ACCESS",
          entityId: id,
          userId: result.user.id,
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
    console.error("DELETE /api/attendance/project-access/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to revoke attendance project access" },
      { status: 500 }
    );
  }
}
