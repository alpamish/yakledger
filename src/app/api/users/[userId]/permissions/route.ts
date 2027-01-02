import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { hasActivePermission } from "@/lib/permissions";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ userId: string }> }
) {
  const { userId } = await context.params;
  const permissionResult = await requirePermission(request, "users:permissions:manage");
  if (!("user" in permissionResult)) return permissionResult;
  const user = permissionResult.user;

  const body: unknown = await request.json();
  if (
    !body ||
    typeof body !== "object" ||
    typeof (body as { permissionCode?: unknown }).permissionCode !== "string" ||
    !(body as { permissionCode: string }).permissionCode.trim() ||
    typeof (body as { granted?: unknown }).granted !== "boolean"
  ) {
    return NextResponse.json(
      { error: "permissionCode and granted are required" },
      { status: 400 }
    );
  }
  const permissionCode = (body as { permissionCode: string }).permissionCode.trim();
  const granted = (body as { granted: boolean }).granted;

  const result = await db.$transaction(async (tx) => {
    if (!(await hasActivePermission(tx, user, "users:permissions:manage"))) {
      return { kind: "forbidden" as const };
    }

    // Serialize grant/revoke with permission checks that hold FOR SHARE on the
    // same user row. This closes the check-then-write race for missing and
    // existing UserPermission override rows alike.
    const targetUsers = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM "User"
      WHERE id = ${userId}
      FOR UPDATE
    `;
    if (targetUsers.length === 0) {
      return { kind: "user-not-found" as const };
    }

    const permission = await tx.permission.findFirst({
      where: { name: permissionCode },
    });
    if (!permission) {
      return { kind: "permission-not-found" as const };
    }

    const updated = await tx.userPermission.upsert({
      where: {
        userId_permissionId: {
          userId,
          permissionId: permission.id,
        },
      },
      update: { granted },
      create: {
        userId,
        permissionId: permission.id,
        granted,
      },
    });
    return { kind: "ok" as const, updated };
  });

  if (result.kind === "forbidden") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (result.kind === "user-not-found") {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (result.kind === "permission-not-found") {
    return NextResponse.json({ error: "Permission not found" }, { status: 404 });
  }
  return NextResponse.json({ success: true, data: result.updated });
}
