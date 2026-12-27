import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { RECORD_ENTITIES } from "@/lib/access-control";
import { canManageAccessForRecord } from "@/lib/record-access";
import { lockAttendanceEmployee } from "@/lib/attendance-access";

// DELETE /api/access/[id] - Revoke an access grant
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const result = await requirePermission(request, "expenses:edit");
    if ("status" in result) return result;
    const user = result.user;
    const { id } = await params;

    const grant = await db.recordAccess.findUnique({ where: { id } });
    if (!grant) {
      return NextResponse.json({ success: false, error: "Grant not found" }, { status: 404 });
    }
    if (!RECORD_ENTITIES.includes(grant.entity as (typeof RECORD_ENTITIES)[number])) {
      return NextResponse.json({ success: false, error: "Grant not found" }, { status: 404 });
    }
    if (
      grant.entity === "employee" &&
      !(await checkUserPermission(user.id, user.role, "employees:attendance:access:manage"))
    ) {
      return NextResponse.json(
        { success: false, error: "Attendance access-grant permission is required" },
        { status: 403 }
      );
    }

    // A grant can be revoked only by the record owner or an administrator.
    const canRevoke = await canManageAccessForRecord(grant.entity, grant.entityId, user);
    if (!canRevoke) {
      return NextResponse.json({ success: false, error: "Record not found or forbidden" }, { status: 404 });
    }

    const revoked = await db.$transaction(async (tx) => {
      if (grant.entity === "employee") {
        await lockAttendanceEmployee(tx, grant.entityId);
      }
      const deleted = await tx.recordAccess.deleteMany({
        where: {
          id,
          entity: grant.entity,
          entityId: grant.entityId,
          userId: grant.userId,
        },
      });
      if (deleted.count !== 1) return false;
      await tx.auditLog.create({
        data: {
          action: "REVOKE",
          entity: "RecordAccess",
          entityId: grant.entityId,
          details: `Revoked ${grant.accessType} access on ${grant.entity} ${grant.entityId} from user ${grant.userId}`,
          userId: user.id,
        },
      });
      return true;
    });

    if (!revoked) {
      return NextResponse.json({ success: false, error: "Grant not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true, message: "Access revoked successfully" });
  } catch (error) {
    console.error("Delete access grant error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to revoke access" },
      { status: 500 }
    );
  }
}
