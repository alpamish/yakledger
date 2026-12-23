import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth-middleware";
import { isAdminUser } from "@/lib/permissions";

// PostgreSQL backups are managed by the hardened backend/operations scripts.
// This route remains temporarily to return an explicit response to old clients.
async function requireAdmin(request: NextRequest): Promise<NextResponse | true> {
  const user = await getAuthenticatedUser(request);
  if (!user) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  if (!isAdminUser(user)) {
    return NextResponse.json({ success: false, error: "Forbidden: admin role required" }, { status: 403 });
  }
  return true;
}

function retiredResponse(): NextResponse {
  return NextResponse.json({
    success: false,
    error: "In-app database backup and restore are retired. PostgreSQL backups and scratch-database restore drills are managed by backend/scripts/db-backup.sh and backend/scripts/db-restore-drill.sh.",
  }, { status: 410 });
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;
  return retiredResponse();
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth instanceof NextResponse) return auth;
  return retiredResponse();
}
