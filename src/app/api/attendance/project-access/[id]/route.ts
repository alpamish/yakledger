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
    const deleted = await db.userProjectAccess.deleteMany({ where: { id } });
    if (deleted.count === 0) {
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
