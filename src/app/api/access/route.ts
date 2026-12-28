import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { RECORD_ENTITIES } from "@/lib/access-control";
import { findScopedRecord, canShareOrRevokeRecord } from "@/lib/record-access";
import { lockAttendanceEmployee } from "@/lib/attendance-access";

const createAccessSchema = z.object({
  entity: z.string().min(1, "Entity is required"),
  entityId: z.string().min(1, "Record id is required"),
  userId: z.string().min(1, "User is required"),
  accessType: z.enum(["view", "edit"]).default("view"),
});

// GET /api/access?entity=expense&entityId=xxx - List grants for a record
export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "expenses:view");
    if ("status" in result) return result;
    const user = result.user;
    const { searchParams } = new URL(request.url);
    const entity = searchParams.get("entity");
    const entityId = searchParams.get("entityId");

    if (!entity || !entityId) {
      return NextResponse.json(
        { success: false, error: "entity and entityId query params are required" },
        { status: 400 }
      );
    }
    if (!RECORD_ENTITIES.includes(entity as (typeof RECORD_ENTITIES)[number])) {
      return NextResponse.json({ success: false, error: "Unknown entity" }, { status: 400 });
    }
    if (
      entity === "employee" &&
      !(await checkUserPermission(user.id, user.role, "employees:attendance:access:manage"))
    ) {
      return NextResponse.json(
        { success: false, error: "Attendance access-grant permission is required" },
        { status: 403 }
      );
    }

    const record = await findScopedRecord(entity, entityId, user);
    if (!record || !canShareOrRevokeRecord(user, record)) {
      return NextResponse.json({ success: false, error: "Record not found" }, { status: 404 });
    }

    const grants = await db.recordAccess.findMany({
      where: { entity, entityId },
      include: {
        user: { select: { id: true, name: true, email: true, role: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    return NextResponse.json({ success: true, data: grants });
  } catch (error) {
    console.error("List access grants error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch access grants" },
      { status: 500 }
    );
  }
}

// POST /api/access - Grant a user access to a record (record owner or admin only)
export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "expenses:edit");
    if ("status" in result) return result;
    const user = result.user;
    const body = await request.json();
    const parsed = createAccessSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    const data = parsed.data;
    if (!RECORD_ENTITIES.includes(data.entity as (typeof RECORD_ENTITIES)[number])) {
      return NextResponse.json({ success: false, error: "Unknown entity" }, { status: 400 });
    }
    if (
      data.entity === "employee" &&
      !(await checkUserPermission(user.id, user.role, "employees:attendance:access:manage"))
    ) {
      return NextResponse.json(
        { success: false, error: "Attendance access-grant permission is required" },
        { status: 403 }
      );
    }
    if (data.userId === user.id) {
      return NextResponse.json(
        { success: false, error: "You already have access to your own records" },
        { status: 400 }
      );
    }

    const [record, targetUser] = await Promise.all([
      findScopedRecord(data.entity, data.entityId, user),
      db.user.findUnique({ where: { id: data.userId }, select: { id: true, status: true } }),
    ]);
    if (!record) {
      return NextResponse.json({ success: false, error: "Record not found" }, { status: 404 });
    }
    if (!canShareOrRevokeRecord(user, record)) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }
    if (!targetUser || targetUser.status !== "ACTIVE") {
      return NextResponse.json({ success: false, error: "Active recipient user not found" }, { status: 404 });
    }

    const outcome = await db.$transaction(async (tx) => {
      // Lock order is employee first, then actor row, matching attendance writes.
      if (data.entity === "employee") {
        await lockAttendanceEmployee(tx, data.entityId);
      }
      const actor = await resolveActiveActor(tx, user);
      if (!actor) return { error: "Session is no longer active", status: 401 as const };
      if (!(await checkUserPermission(actor.id, actor.role, "expenses:edit", tx))) {
        return { error: "Forbidden", status: 403 as const };
      }
      if (
        data.entity === "employee" &&
        !(await checkUserPermission(actor.id, actor.role, "employees:attendance:access:manage", tx))
      ) {
        return { error: "Attendance access-grant permission is required", status: 403 as const };
      }

      // Revalidate both sides after acquiring the same employee lock used by
      // attendance writes. The preflight checks above are only for fast errors;
      // they are not authorization for the transaction that creates the grant.
      const currentRecord = await findScopedRecord(data.entity, data.entityId, actor, tx);
      if (!currentRecord) return { error: "Record not found", status: 404 as const };
      if (!canShareOrRevokeRecord(actor, currentRecord)) {
        return { error: "Forbidden", status: 403 as const };
      }
      const currentTarget = await tx.user.findFirst({
        where: { id: data.userId, status: "ACTIVE" },
        select: { id: true },
      });
      if (!currentTarget) {
        return { error: "Active recipient user not found", status: 404 as const };
      }

      const saved = await tx.recordAccess.upsert({
        where: {
          entity_entityId_userId: {
            entity: data.entity,
            entityId: data.entityId,
            userId: data.userId,
          },
        },
        create: {
          entity: data.entity,
          entityId: data.entityId,
          userId: data.userId,
          accessType: data.accessType,
          grantedBy: actor.id,
        },
        update: {
          accessType: data.accessType,
          grantedBy: actor.id,
        },
      });
      await tx.auditLog.create({
        data: {
          action: "GRANT",
          entity: "RecordAccess",
          entityId: data.entityId,
          details: `Granted ${data.accessType} access on ${data.entity} ${data.entityId} to user ${data.userId}`,
          userId: actor.id,
        },
      });
      return { grant: saved };
    });

    if ("error" in outcome) {
      return NextResponse.json(
        { success: false, error: outcome.error },
        { status: outcome.status }
      );
    }
    return NextResponse.json(
      { success: true, data: outcome.grant, message: "Access granted successfully" },
      { status: 201 }
    );
  } catch (error) {
    console.error("Create access grant error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to grant access" },
      { status: 500 }
    );
  }
}
