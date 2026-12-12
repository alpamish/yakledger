import { NextRequest, NextResponse } from "next/server";
import path from "path";
import { readFile } from "fs/promises";
import { getAuthenticatedUser } from "@/lib/auth-middleware";
import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { checkUserPermission } from "@/lib/permissions";

// GET /uploads/[...path] - Serve files uploaded at runtime.
//
// The Next.js standalone production server snapshots the public/ directory
// once at startup and only serves files present in that snapshot. Files
// uploaded after boot (machinery driver IDs, contractor/employee/asset IDs,
// expense attachments, ...) are written to process.cwd()/public/uploads but
// are not in the snapshot, so they 404. This route catches those requests and
// serves the files straight from disk.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path: segments } = await params;

    const user = await getAuthenticatedUser(request);
    if (!user) return new NextResponse("Unauthorized", { status: 401 });

    if (!segments || segments.length === 0) {
      return new NextResponse("Not Found", { status: 404 });
    }

    const [area, recordId] = segments;
    if (area === "employees") {
      if (recordId === "temp") {
        if (!(await checkUserPermission(user.id, user.role, "employees:create"))) {
          return new NextResponse("Not Found", { status: 404 });
        }
      } else {
        const scope = await buildAccessScope(user, "employee");
        const record = await db.employee.findFirst({
          where: withScope({ id: recordId }, scope),
          select: { id: true },
        });
        if (!record) return new NextResponse("Not Found", { status: 404 });
      }
    } else if (area === "machinery") {
      if (recordId === "temp") {
        if (!(await checkUserPermission(user.id, user.role, "machinery:create"))) {
          return new NextResponse("Not Found", { status: 404 });
        }
      } else {
        const scope = await buildAccessScope(user, "machinery");
        const record = await db.machinery.findFirst({
          where: withScope({ id: recordId }, scope),
          select: { id: true },
        });
        if (!record) return new NextResponse("Not Found", { status: 404 });
      }
    } else if (area === "contractors") {
      if (recordId === "temp") {
        if (!(await checkUserPermission(user.id, user.role, "contractors:create"))) {
          return new NextResponse("Not Found", { status: 404 });
        }
      } else {
        const scope = await buildAccessScope(user, "contractor");
        const record = await db.contractor.findFirst({
          where: withScope({ id: recordId }, scope),
          select: { id: true },
        });
        if (!record) return new NextResponse("Not Found", { status: 404 });
      }
    } else if (area === "expenses") {
      // Before an expense is saved, its uploader may preview their own file.
      // Once linked to an expense, any actor with scoped expense access may view it.
      const ownerId = recordId;
      const isOwner = ownerId === user.id;
      if (!isOwner) {
        const scope = await buildAccessScope(user, "expense");
        const expensePath = "/uploads/" + segments.join("/");
        const expense = await db.expense.findFirst({
          where: withScope({ attachment: expensePath }, scope),
          select: { id: true },
        });
        if (!expense) return new NextResponse("Not Found", { status: 404 });
      }
    } else if (area === "assets") {
      const fileUrl = "/uploads/" + segments.join("/");
      if (recordId === user.id) {
        const canUploadOrView = await checkUserPermission(user.id, user.role, "assets:create")
          || await checkUserPermission(user.id, user.role, "assets:view");
        if (!canUploadOrView) return new NextResponse("Not Found", { status: 404 });
      } else {
        const scope = await buildAccessScope(user, "asset");
        const asset = await db.asset.findFirst({
          where: withScope({ images: { contains: fileUrl } }, scope),
          select: { id: true },
        });
        if (!asset) return new NextResponse("Not Found", { status: 404 });
      }
    } else if (segments.length === 1) {
      // Legacy expense attachments were stored directly under /uploads.
      const scope = await buildAccessScope(user, "expense");
      const legacyPath = "/uploads/" + segments[0];
      const expense = await db.expense.findFirst({
        where: withScope({ attachment: legacyPath }, scope),
        select: { id: true },
      });
      if (!expense) return new NextResponse("Not Found", { status: 404 });
    } else {
      return new NextResponse("Not Found", { status: 404 });
    }

    const uploadsRoot = path.join(process.cwd(), "public", "uploads");
    const relativePath = segments.join(path.sep);
    const filePath = path.resolve(uploadsRoot, relativePath);

    // Guard against path traversal: the resolved path must stay inside the
    // uploads root directory.
    if (filePath !== uploadsRoot && !filePath.startsWith(uploadsRoot + path.sep)) {
      return new NextResponse("Not Found", { status: 404 });
    }

    const buffer = await readFile(filePath);

    const ext = path.extname(filePath).toLowerCase();
    const contentType =
      ext === ".png"
        ? "image/png"
        : ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".gif"
            ? "image/gif"
            : ext === ".webp"
              ? "image/webp"
              : ext === ".pdf"
                ? "application/pdf"
                : "application/octet-stream";

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return new NextResponse("Not Found", { status: 404 });
  }
}