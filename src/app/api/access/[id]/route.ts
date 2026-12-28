import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { RECORD_ENTITIES } from "@/lib/access-control";
import {
  canManageAccessForRecord,
  findScopedRecord,
  canShareOrRevokeRecord,
} from "@/lib/record-access";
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

    const outcome = await db.$transaction(async (tx) => {
      // Lock order is employee first, then actor row, matching attendance writes.
      if (grant.entity === "employee") {
        await lockAttendanceEmployee(tx, grant.entityId);
      }
      const actor = await resolveActiveActor(tx, user);
      if (!actor) return { error: "Session is no longer active", status: 401 as const };
      if (!(await checkUserPermission(actor.id, actor.role, "expenses:edit", tx))) {
        return { error: "Forbidden", status: 403 as const };
      }
      if (
        grant.entity === "employee" &&
        !(await checkUserPermission(actor.id, actor.role, "employees:attendance:access:manage", tx))
      ) {
        return { error: "Attendance access-grant permission is required", status: 403 as const };
      }

      // Re-read the grant and record owner after acquiring the attendance lock.
      // A concurrent owner/permission change must not authorize a stale revoke.
      const currentGrant = await tx.recordAccess.findUnique({ where: { id } });
      if (
        !currentGrant ||
        currentGrant.entity !== grant.entity ||
        currentGrant.entityId !== grant.entityId ||
        currentGrant.userId !== grant.userId
      ) {
        return { error: "Grant not found", status: 404 as const };
      }
      const currentRecord = await findScopedRecord(
        currentGrant.entity,
        currentGrant.entityId,
        actor,
        tx
      );
      if (!currentRecord || !canShareOrRevokeRecord(actor, currentRecord)) {
        return { error: "Record not found or forbidden", status: 404 as const };
      }

      const deleted = await tx.recordAccess.deleteMany({
        where: {
          id,
          entity: currentGrant.entity,
          entityId: currentGrant.entityId,
          userId: currentGrant.userId,
        },
      });
      if (deleted.count !== 1) return { error: "Grant not found", status: 404 as const };
      await tx.auditLog.create({
        data: {
          action: "REVOKE",
          entity: "RecordAccess",
          entityId: currentGrant.entityId,
          details: `Revoked ${currentGrant.accessType} access on ${currentGrant.entity} ${currentGrant.entityId} from user ${currentGrant.userId}`,
          userId: actor.id,
        },
      });
      return { revoked: true };
    });

    if ("error" in outcome) {
      return NextResponse.json(
        { success: false, error: outcome.error },
        { status: outcome.status }
      );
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
