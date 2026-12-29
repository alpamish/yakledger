import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getAuthenticatedUser } from "@/lib/auth-middleware";
import { checkUserPermission, type AuthUser, type PermissionClient } from "@/lib/permissions";
import { RECORD_ENTITIES } from "@/lib/access-control";
import { findScopedRecord, canShareOrRevokeRecord } from "@/lib/record-access";
import { resolveActiveActor } from "@/lib/access-actor";
import { lockEmployeeAccess } from "@/lib/attendance-access";

const createAccessSchema = z.object({
  entity: z.string().min(1, "Entity is required"),
  entityId: z.string().min(1, "Record id is required"),
  userId: z.string().min(1, "User is required"),
  accessType: z.enum(["view", "edit"]).default("view"),
});

async function canManageGrants(
  user: Pick<AuthUser, "id" | "role">,
  entity: string,
  client: PermissionClient = db
): Promise<boolean> {
  const viaExpenses = await checkUserPermission(user.id, user.role, "expenses:edit", client);
  if (viaExpenses) return true;
  // Employee access grants may also be managed by users allowed to edit
  // employees, without granting them attendance access themselves.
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

// GET /api/access?entity=expense&entityId=xxx - List grants for a record
export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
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

    const hasPermission =
      (await checkUserPermission(user.id, user.role, "expenses:view")) ||
      (entity === "employee" &&
        (await checkUserPermission(user.id, user.role, "employees:view")));
    if (!hasPermission) {
      return NextResponse.json(
        { success: false, error: "Forbidden: insufficient permissions" },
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
    const authUser = await getAuthenticatedUser(request);
    if (!authUser) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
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
    const allowed = await canManageGrants(authUser, data.entity);
    if (!allowed) {
      return NextResponse.json(
        { success: false, error: "Forbidden: insufficient permissions" },
        { status: 403 }
      );
    }
    if (data.userId === authUser.id) {
      return NextResponse.json(
        { success: false, error: "You already have access to your own records" },
        { status: 400 }
      );
    }

    const [record, targetUser] = await Promise.all([
      findScopedRecord(data.entity, data.entityId, authUser),
      db.user.findUnique({ where: { id: data.userId }, select: { id: true, status: true } }),
    ]);
    if (!record) {
      return NextResponse.json({ success: false, error: "Record not found" }, { status: 404 });
    }
    if (!canShareOrRevokeRecord(authUser, record)) {
      return NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 });
    }
    if (!targetUser || targetUser.status !== "ACTIVE") {
      return NextResponse.json({ success: false, error: "Active recipient user not found" }, { status: 404 });
    }

    const grant = await db.$transaction(async (tx) => {
      let actor = authUser;
      if (data.entity === "employee") {
        // Serialize with attendance writes and other grant mutations for this
        // employee, then re-verify authority inside the transaction.
        await lockEmployeeAccess(tx, data.entityId);
        const activeActor = await resolveActiveActor(tx, authUser);
        if (!activeActor) throw new AccessRouteError("Session no longer active", 401);
        actor = activeActor;
        if (!(await canManageGrants(actor, data.entity, tx))) {
          throw new AccessRouteError("Forbidden: insufficient permissions", 403);
        }
        const live = await tx.employee.findFirst({
          where: { id: data.entityId },
          select: { id: true, createdBy: true },
        });
        if (!live) throw new AccessRouteError("Record not found", 404);
        if (!canShareOrRevokeRecord(actor, live)) {
          throw new AccessRouteError("Forbidden", 403);
        }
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
      return saved;
    });

    return NextResponse.json(
      { success: true, data: grant, message: "Access granted successfully" },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof AccessRouteError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error("Create access grant error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to grant access" },
      { status: 500 }
    );
  }
}
