import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { ACCESS_COOKIE, rustApiUrl } from "@/lib/bff-auth";

const createUserSchema = z.object({
  email: z.string().email().max(320),
  full_name: z.string().trim().min(2).max(128),
  password: z.string().min(12).max(1024),
  role_code: z.string().trim().min(1).max(64),
  project_ids: z.array(z.string().uuid()).max(100).optional(),
  project_role: z.enum(["MANAGER", "ENGINEER", "FINANCE", "VIEWER"]).optional(),
});

async function rustAuthHeaders(json = false): Promise<Record<string, string>> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const headers: Record<string, string> = {};
  if (accessToken) headers.cookie = `${ACCESS_COOKIE}=${accessToken}`;
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

export async function GET() {
  const response = await fetch(rustApiUrl("/api/v1/admin/users"), {
    headers: await rustAuthHeaders(),
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  return NextResponse.json(body, { status: response.status });
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== request.nextUrl.origin) {
    return NextResponse.json(
      { success: false, error: "Invalid request origin" },
      { status: 403 }
    );
  }

  const parsed = createUserSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Invalid user provisioning request" },
      { status: 400 }
    );
  }

  const response = await fetch(rustApiUrl("/api/v1/admin/users"), {
    method: "POST",
    headers: await rustAuthHeaders(true),
    body: JSON.stringify(parsed.data),
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  return NextResponse.json(body, { status: response.status });
}
