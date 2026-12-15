import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { saveEmployeeUpload } from "@/lib/uploads";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:contract:manage");
  if ("status" in result) return result;
  const scope = await buildAccessScope(result.user, "employee");
  const employee = await db.employee.findFirst({ where: withScope({ id }, scope), select: { id: true } });
  if (!employee) return NextResponse.json({ success: false, error: "Employee not found" }, { status: 404 });

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json(
        { success: false, error: "No file provided" },
        { status: 400 }
      );
    }

    const fileUrl = await saveEmployeeUpload(id, file, "contract");
    return NextResponse.json({
      success: true,
      data: { fileUrl },
      message: "Contract file uploaded",
    });
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: e?.message || "Failed to upload contract" },
      { status: 400 }
    );
  }
}
