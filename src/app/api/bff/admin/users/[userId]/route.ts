import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { ACCESS_COOKIE, rustApiUrl } from "@/lib/bff-auth";

const updateSchema = z.object({
  full_name: z.string().trim().min(2).max(128).optional(),
  role_code: z.string().trim().min(1).max(64).optional(),
  status: z.enum(["ACTIVE", "DISABLED"]).optional(),
}).strict().refine(
  (value) => Object.values(value).some((entry) => entry !== undefined),
  { message: "At least one user field must be provided" },
);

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

  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (accessToken) headers.cookie = `${ACCESS_COOKIE}=${accessToken}`;

  const response = await fetch(
    rustApiUrl(`/api/v1/admin/users/${encodeURIComponent(userId)}`),
    {
      method: "PATCH",
      headers,
      body: JSON.stringify(parsed.data),
      cache: "no-store",
    },
  );
  const body = await response.json().catch(() => ({}));
  return NextResponse.json(body, { status: response.status });
}
