import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { EmployeeStatus } from "@prisma/client";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";

const bulkActionSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, "At least one ID is required").max(100)
    .refine((ids) => new Set(ids).size === ids.length, "Duplicate employee IDs are not allowed"),
  action: z.enum(["delete", "activate", "deactivate"]),
});

class EmployeeScopeError extends Error {}

export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "employees:edit");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = bulkActionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((issue) => issue.message).join(", ") },
        { status: 400 }
      );
    }

    const { ids, action } = parsed.data;
    const employeeScope = await buildAccessScope(user, "employee");
    const where = withScope({ id: { in: ids } }, employeeScope);

    const affected = await db.$transaction(async (tx) => {
      // Fail the entire batch if even one requested employee is missing or
      // outside the caller's scope. Never partially mutate a mixed-ID batch.
      const visibleCount = await tx.employee.count({ where });
      if (visibleCount !== ids.length) throw new EmployeeScopeError("One or more employees were not found");

      let count = 0;
      if (action === "delete") {
        const deleted = await tx.employee.deleteMany({ where });
        count = deleted.count;
      } else if (action === "activate") {
        const updated = await tx.employee.updateMany({
          where,
          data: { status: EmployeeStatus.ACTIVE, quitingDate: null },
        });
        count = updated.count;
      } else {
        const updated = await tx.employee.updateMany({
          where,
          data: { status: EmployeeStatus.INACTIVE },
        });
        await tx.employee.updateMany({
          where: withScope({ id: { in: ids }, quitingDate: null }, employeeScope),
          data: { quitingDate: new Date() },
        });
        count = updated.count;
      }

      await tx.auditLog.create({
        data: {
          action: action === "delete" ? "BULK_DELETE" : action === "activate" ? "BULK_ACTIVATE" : "BULK_DEACTIVATE",
          entity: "Employee",
          details: `Bulk ${action} affected ${count} employee(s); IDs: ${ids.join(",")}`,
          userId: user.id,
        },
      });
      return count;
    });

    return NextResponse.json({
      success: true,
      data: { affected },
      message: `Successfully ${action}d ${affected} employee(s)`,
    });
  } catch (error) {
    if (error instanceof EmployeeScopeError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    }
    console.error("Bulk action error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to perform bulk action" },
      { status: 500 }
    );
  }
}
