import { NextRequest, NextResponse } from "next/server";
import path from "path";
import { getAuthenticatedUser } from "@/lib/auth-middleware";
import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { checkUserPermission } from "@/lib/permissions";
import { readPrivateUpload } from "@/lib/uploads";

// GET /uploads/[...path] - Serve files uploaded at runtime.
//
// All protected uploads are stored outside public/ and served only after
// authentication plus record-level authorization. Never add a public/ fallback.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path: segments } = await params;

    // Preserve legacy company-logo URLs while the old files are migrated to
    // the intentionally public company-logos directory.
    if (
      segments?.length === 1 &&
      /^logo-[A-Za-z0-9._-]+\.(?:png|jpe?g|gif|webp|svg)$/i.test(segments[0])
    ) {
      const safeLogoName = segments[0].replace(/\.(?:png|jpe?g|gif|webp|svg)$/i, ".png");
      return NextResponse.redirect(new URL(`/company-logos/${encodeURIComponent(safeLogoName)}`, request.url), 308);
    }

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

    const buffer = await readPrivateUpload(segments);
    // NextResponse's BodyInit requires an ArrayBuffer-backed view, so copy the
    // Node Buffer into a fresh Uint8Array before responding.
    const body = Uint8Array.from(buffer);

    const ext = path.extname(segments[segments.length - 1]).toLowerCase();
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

    return new NextResponse(body, {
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