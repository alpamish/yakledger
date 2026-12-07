import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { resolveRolePermissions } from "@/lib/permission-catalog";
import { z } from "zod";
import { cookies } from "next/headers";
import { ACCESS_COOKIE, rustApiUrl } from "@/lib/bff-auth";

const setPermissionSchema = z.object({
  permissionName: z.string().min(1),
  granted: z.boolean(),
});

type RustOverrideSyncResult = {
  mapped: boolean;
  error?: NextResponse;
};

async function syncRustOverride(
  legacyUserId: string,
  permissionName: string,
  granted: boolean | null
): Promise<RustOverrideSyncResult> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  if (!accessToken) {
    return {
      mapped: false,
      error: NextResponse.json(
        { success: false, error: "Canonical Rust session is required to manage permissions" },
        { status: 401 }
      ),
    };
  }

  const response = await fetch(
    rustApiUrl(`/api/v1/admin/legacy-users/${encodeURIComponent(legacyUserId)}/permissions`),
    {
      method: granted === null ? "DELETE" : "PUT",
      headers: {
        cookie: `${ACCESS_COOKIE}=${accessToken}`,
        "Content-Type": "application/json",
      },
      ...(granted === null
        ? { body: JSON.stringify({ permission_code: permissionName }) }
        : { body: JSON.stringify({ permission_code: permissionName, granted }) }),
      cache: "no-store",
    }
  );

  // An unmapped target remains legacy-only. Its overrides will be copied
  // atomically when an administrator creates the identity mapping.
  if (response.status === 404) return { mapped: false };
  if (!response.ok) {
    const body = await response.json().catch(() => ({
      success: false,
      error: "Canonical permission update failed",
    }));
    return { mapped: false, error: NextResponse.json(body, { status: response.status }) };
  }
  return { mapped: true };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const auth = await requirePermission(request, "users:managePermissions");
    if ("status" in auth) return auth;
    const { userId } = await params;

    const permissions = await db.permission.findMany({ orderBy: { module: "asc" } });

    const userOverrides = await db.userPermission.findMany({
      where: { userId },
      select: { permissionId: true, granted: true },
    });

    const userOverrideMap = new Map(
      userOverrides.map((o) => [o.permissionId, o.granted])
    );

    const targetUser = await db.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    const rolePerms = targetUser
      ? new Set(resolveRolePermissions(targetUser.role))
      : null;

    const result = permissions.map((p) => ({
      ...p,
      granted: userOverrideMap.get(p.id) ?? null,
      roleGranted: rolePerms?.has(p.name) ?? false,
    }));

    return NextResponse.json({ success: true, data: result });
  } catch (error) {
    console.error("Get user permissions error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch user permissions" },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const auth = await requirePermission(request, "users:managePermissions");
    if ("status" in auth) return auth;
    const { userId } = await params;

    const body = await request.json();
    const parsed = setPermissionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0]?.message ?? "Invalid data" },
        { status: 400 }
      );
    }

    const perm = await db.permission.findUnique({
      where: { name: parsed.data.permissionName },
    });
    if (!perm) {
      return NextResponse.json(
        { success: false, error: "Permission not found" },
        { status: 404 }
      );
    }

    const previous = await db.userPermission.findUnique({
      where: { userId_permissionId: { userId, permissionId: perm.id } },
      select: { granted: true },
    });
    const rustSync = await syncRustOverride(userId, perm.name, parsed.data.granted);
    if (rustSync.error) return rustSync.error;

    try {
      await db.userPermission.upsert({
        where: {
          userId_permissionId: { userId, permissionId: perm.id },
        },
        update: { granted: parsed.data.granted },
        create: {
          userId,
          permissionId: perm.id,
          granted: parsed.data.granted,
        },
      });
    } catch (error) {
      if (rustSync.mapped) {
        const rollback = await syncRustOverride(
          userId,
          perm.name,
          previous ? previous.granted : null
        );
        if (rollback.error) {
          console.error("Failed to compensate Rust permission override after Prisma failure", rollback.error);
        }
      }
      throw error;
    }

    return NextResponse.json({
      success: true,
      message: parsed.data.granted
        ? "Permission granted"
        : "Permission revoked",
    });
  } catch (error) {
    console.error("Set user permission error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to set permission" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const auth = await requirePermission(request, "users:managePermissions");
    if ("status" in auth) return auth;
    const { userId } = await params;

    const body = await request.json();
    const perm = await db.permission.findUnique({
      where: { name: body.permissionName },
    });
    if (!perm) {
      return NextResponse.json(
        { success: false, error: "Permission not found" },
        { status: 404 }
      );
    }

    const previous = await db.userPermission.findUnique({
      where: { userId_permissionId: { userId, permissionId: perm.id } },
      select: { granted: true },
    });
    const rustSync = await syncRustOverride(userId, perm.name, null);
    if (rustSync.error) return rustSync.error;

    try {
      await db.userPermission.deleteMany({
        where: { userId, permissionId: perm.id },
      });
    } catch (error) {
      if (rustSync.mapped && previous) {
        const rollback = await syncRustOverride(userId, perm.name, previous.granted);
        if (rollback.error) {
          console.error("Failed to restore Rust permission override after Prisma failure", rollback.error);
        }
      }
      throw error;
    }

    return NextResponse.json({
      success: true,
      message: "Permission override removed (now inherits role default)",
    });
  } catch (error) {
    console.error("Remove user permission error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to remove permission" },
      { status: 500 }
    );
  }
}
