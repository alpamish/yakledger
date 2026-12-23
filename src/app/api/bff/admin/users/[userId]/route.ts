import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { ACCESS_COOKIE, rustApiUrl } from "@/lib/bff-auth";

const updateSchema = z.object({
  full_name: z.string().trim().min(2).max(128).optional(),
  role_code: z.string().trim().min(1).max(64).optional(),
  status: z.enum(["ACTIVE", "DISABLED"]).optional(),
}).strict().refine(
  (value) => Object.values(value).some((entry) => entry !== undefined),
  { message: "At least one user field must be provided" },
);

async function authHeaders(json = false): Promise<Record<string, string>> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const headers: Record<string, string> = {};
  if (accessToken) headers.cookie = `${ACCESS_COOKIE}=${accessToken}`;
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

async function rollbackLegacyUser(
  legacyUserId: string,
  previous: { name: string; role: string; status: string; authVersion: number },
): Promise<boolean> {
  try {
    await db.user.update({
      where: { id: legacyUserId },
      data: {
        name: previous.name,
        role: previous.role,
        status: previous.status,
        authVersion: previous.authVersion,
      },
    });
    return true;
  } catch (error) {
    console.error("Failed to compensate legacy user profile after Rust update failure", error);
    return false;
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return NextResponse.json(
      { success: false, error: "Invalid request origin" },
      { status: 403 },
    );
  }

  const { userId } = await params;
  if (!z.string().uuid().safeParse(userId).success) {
    return NextResponse.json(
      { success: false, error: "Invalid user ID" },
      { status: 400 },
    );
  }

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message ?? "Invalid user update" },
      { status: 400 },
    );
  }

  const headers = await authHeaders();
  // Read the canonical company-scoped user row before mutating the legacy
  // compatibility record. Rust remains authoritative and enforces users:view.
  const usersResponse = await fetch(rustApiUrl("/api/v1/admin/users"), {
    headers,
    cache: "no-store",
  });
  const usersBody = await usersResponse.json().catch(() => ({}));
  if (!usersResponse.ok) {
    return NextResponse.json(usersBody, { status: usersResponse.status });
  }
  const target = Array.isArray(usersBody)
    ? usersBody.find((entry: { id: string }) => entry.id === userId)
    : null;
  if (!target) {
    return NextResponse.json(
      { success: false, error: "Company user was not found" },
      { status: 404 },
    );
  }

  if (
    target.legacy_user_id &&
    parsed.data.role_code !== undefined &&
    !Object.values(Role).includes(parsed.data.role_code as Role)
  ) {
    return NextResponse.json(
      { success: false, error: "This role cannot be represented in the legacy compatibility account" },
      { status: 409 },
    );
  }

  let legacyPrevious: {
    name: string;
    role: string;
    status: string;
    authVersion: number;
  } | null = null;
  if (
    target.legacy_user_id &&
    (parsed.data.full_name !== undefined ||
      parsed.data.role_code !== undefined ||
      parsed.data.status !== undefined)
  ) {
    const legacyUser = await db.user.findUnique({
      where: { id: target.legacy_user_id },
      select: { id: true, name: true, role: true, email: true, status: true, authVersion: true },
    });
    if (!legacyUser) {
      return NextResponse.json(
        { success: false, error: "Mapped legacy account is missing; repair the identity link before editing" },
        { status: 409 },
      );
    }

    const canonicalRole = target.is_super_admin ? "ADMIN" : target.role_code;
    const roleMismatch = legacyUser.role !== canonicalRole;
    const statusMismatch = legacyUser.status !== target.status;
    if (
      legacyUser.email.toLowerCase() !== String(target.email).toLowerCase() ||
      (roleMismatch && parsed.data.role_code === undefined) ||
      (statusMismatch && parsed.data.status === undefined)
    ) {
      return NextResponse.json(
        { success: false, error: "Legacy and canonical account details have diverged; repair the identity link before editing" },
        { status: 409 },
      );
    }

    legacyPrevious = {
      name: legacyUser.name,
      role: legacyUser.role,
      status: legacyUser.status,
      authVersion: legacyUser.authVersion,
    };
    try {
      await db.user.update({
        where: { id: legacyUser.id },
        data: {
          ...(parsed.data.full_name !== undefined ? { name: parsed.data.full_name } : {}),
          ...(parsed.data.role_code !== undefined && Object.values(Role).includes(parsed.data.role_code as Role) ? { role: parsed.data.role_code as Role } : {}),
          ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
          ...((
            roleMismatch ||
            statusMismatch ||
            (parsed.data.role_code !== undefined && parsed.data.role_code !== legacyUser.role) ||
            (parsed.data.status !== undefined && parsed.data.status !== legacyUser.status)
          ) ? { authVersion: { increment: 1 } } : {}),
        },
      });
    } catch (error) {
      console.error("Failed to update legacy compatibility profile", error);
      return NextResponse.json(
        { success: false, error: "Failed to update the legacy compatibility profile" },
        { status: 500 },
      );
    }
  }

  let response: Response;
  try {
    response = await fetch(
      rustApiUrl(`/api/v1/admin/users/${encodeURIComponent(userId)}`),
      {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
        cache: "no-store",
      },
    );
  } catch (error) {
    if (target.legacy_user_id && legacyPrevious) {
      await rollbackLegacyUser(target.legacy_user_id, legacyPrevious);
    }
    console.error("Canonical Rust user update failed", error);
    return NextResponse.json(
      { success: false, error: "Canonical user service is unavailable" },
      { status: 502 },
    );
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok && target.legacy_user_id && legacyPrevious) {
    const restored = await rollbackLegacyUser(target.legacy_user_id, legacyPrevious);
    if (!restored) {
      return NextResponse.json(
        { success: false, error: "Rust rejected the update and legacy compensation failed; administrator reconciliation is required" },
        { status: 500 },
      );
    }
  }
  return NextResponse.json(body, { status: response.status });
}
