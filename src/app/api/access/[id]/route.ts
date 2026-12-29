import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthenticatedUser } from "@/lib/auth-middleware";
import { checkUserPermission, type AuthUser, type PermissionClient } from "@/lib/permissions";
import { RECORD_ENTITIES } from "@/lib/access-control";
import {
  canManageAccessForRecord,
  canShareOrRevokeRecord,
} from "@/lib/record-access";
import { resolveActiveActor } from "@/lib/access-actor";
import { lockEmployeeAccess } from "@/lib/attendance-access";

async function canManageGrants(
  user: Pick<AuthUser, "id" | "role">,
  entity: string,
  client: PermissionClient = db
): Promise<boolean> {
  const viaExpenses = await checkUserPermission(user.id, user.role, "expenses:edit", client);
  if (viaExpenses) return true;
  if (entity === "employee") {
    return checkUserPermission(user.id, user.role, "employees:edit", client);
  }
  return false;
}

class AccessRouteError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// DELETE /api/access/[id] - Revoke an access grant
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;

    const grant = await db.recordAccess.findUnique({ where: { id } });
    if (!grant) {
      const allowed = await canManageGrants(user, "expense");
      if (!allowed) {
        return NextResponse.json(
          { success: false, error: "Forbidden: insufficient permissions" },
          { status: 403 }
        );
      }
      return NextResponse.json({ success: false, error: "Grant not found" }, { status: 404 });
    }
    if (!RECORD_ENTITIES.includes(grant.entity as (typeof RECORD_ENTITIES)[number])) {
      return NextResponse.json({ success: false, error: "Grant not found" }, { status: 404 });
    }
    if (!(await canManageGrants(user, grant.entity))) {
      return NextResponse.json(
        { success: false, error: "Forbidden: insufficient permissions" },
        { status: 403 }
      );
    }
    if (grant.entity !== "employee") {
      // A grant can be revoked only by the record owner or an administrator.
      // Employee grants re-verify ownership inside the locked transaction below.
      const canRevoke = await canManageAccessForRecord(
        grant.entity,
        grant.entityId,
        user
      );
      if (!canRevoke) {
        return NextResponse.json(
          { success: false, error: "Record not found or forbidden" },
          { status: 404 }
        );
      }
    }

    const revoked = await db.$transaction(async (tx) => {
      let actor = user;
      if (grant.entity === "employee") {
        // Serialize with attendance writes and concurrent grant changes, then
        // re-verify permission and ownership inside the transaction.
        await lockEmployeeAccess(tx, grant.entityId);
        const activeActor = await resolveActiveActor(tx, user);
        if (!activeActor) throw new AccessRouteError("Session no longer active", 401);
        actor = activeActor;
        if (!(await canManageGrants(actor, grant.entity, tx))) {
          throw new AccessRouteError("Forbidden: insufficient permissions", 403);
        }
        const live = await tx.employee.findFirst({
          where: { id: grant.entityId },
          select: { id: true, createdBy: true },
        });
        if (!live || !canShareOrRevokeRecord(actor, live)) {
          throw new AccessRouteError("Record not found or forbidden", 404);
        }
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
          userId: actor.id,
        },
      });
      return true;
    });

    if (!revoked) {
      return NextResponse.json({ success: false, error: "Grant not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true, message: "Access revoked successfully" });
  } catch (error) {
    if (error instanceof AccessRouteError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Delete access grant error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to revoke access" },
      { status: 500 }
    );
  }
}
