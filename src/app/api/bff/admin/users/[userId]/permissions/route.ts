import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { ACCESS_COOKIE, rustApiUrl } from "@/lib/bff-auth";

const setSchema = z.object({
  permission_code: z.string().trim().min(1).max(128),
  granted: z.boolean(),
});

const clearSchema = z.object({
  permission_code: z.string().trim().min(1).max(128),
});

async function upstreamHeaders(json = false): Promise<Record<string, string>> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const headers: Record<string, string> = {};
  if (accessToken) headers.cookie = `${ACCESS_COOKIE}=${accessToken}`;
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

async function proxy(
  userId: string,
  method: "GET" | "PUT" | "DELETE",
  body?: unknown,
) {
  const response = await fetch(
    rustApiUrl(`/api/v1/admin/users/${encodeURIComponent(userId)}/permissions`),
    {
      method,
      headers: await upstreamHeaders(method !== "GET"),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: "no-store",
    },
  );
  if (response.status === 204) return new NextResponse(null, { status: 204 });
  const result = await response.json().catch(() => ({}));
  return NextResponse.json(result, { status: response.status });
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const { userId } = await params;
  if (!z.string().uuid().safeParse(userId).success) {
    return NextResponse.json({ error: "Invalid user ID" }, { status: 400 });
  }
  return proxy(userId, "GET");
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }
  const { userId } = await params;
  if (!z.string().uuid().safeParse(userId).success) {
    return NextResponse.json({ error: "Invalid user ID" }, { status: 400 });
  }
  const parsed = setSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid permission override" }, { status: 400 });
  }
  return proxy(userId, "PUT", parsed.data);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  if (request.headers.get("origin") !== request.nextUrl.origin) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }
  const { userId } = await params;
  if (!z.string().uuid().safeParse(userId).success) {
    return NextResponse.json({ error: "Invalid user ID" }, { status: 400 });
  }
  const parsed = clearSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid permission override" }, { status: 400 });
  }
  return proxy(userId, "DELETE", parsed.data);
}
