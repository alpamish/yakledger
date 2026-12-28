import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { withScope } from "@/lib/access-control";
import { buildAttendanceEmployeeScope, lockAttendanceEmployee } from "@/lib/attendance-access";
import { db } from "@/lib/db";
import { approvePayroll } from "@/services/hr.service";

/**
 * POST /api/payroll/bulk-approve
 *
 * Approves several DRAFT payrolls in one action. Each id is approved through
 * the same `approvePayroll` service the single-row flow uses — so attendance /
 * adjustment / loan figures are refreshed and frozen per payroll exactly as a
 * manual approval would. Payments are never created here (approval only).
 *
 * Body: { ids: string[] }  (max 50)
 * Returns: { approved, skipped, failed: [{ id, error }] }
 *
 * A payroll that is not found or not in DRAFT is counted as `skipped`; an
 * approval that throws (e.g. no line items) is recorded under `failed` without
 * aborting the rest of the batch.
 */
const MAX_BATCH = 50;

export async function POST(request: NextRequest) {
  const result = await requirePermission(request, "employees:payroll:manage");
  if ("status" in result) return result;
  const user = result.user;
  const canReadAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance read permission is required for payroll approval" },
      { status: 403 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const rawIds = Array.isArray((body as { ids?: unknown }).ids)
      ? (body as { ids: unknown[] }).ids
      : [];
    const ids = Array.from(
      new Set(rawIds.filter((id): id is string => typeof id === "string" && id.length > 0))
    );

    if (ids.length === 0) {
      return NextResponse.json(
        { success: false, error: "No payroll ids provided" },
        { status: 400 }
      );
    }
    if (ids.length > MAX_BATCH) {
      return NextResponse.json(
        { success: false, error: `Too many payrolls (max ${MAX_BATCH} per request)` },
        { status: 400 }
      );
    }

    // Resolve the employee scope for every existing requested payroll
    // before approving any row. Missing IDs retain the historical skipped
    // behavior, but a foreign payroll rejects the entire batch atomically.
    const requestedPayrolls = await db.payroll.findMany({
      where: { id: { in: ids } },
      select: { id: true, employeeId: true, status: true },
    });
    const { scope: employeeScope } = await buildAttendanceEmployeeScope(user, "read");
    const requestedEmployeeIds = [
      ...new Set(requestedPayrolls.map((payroll) => payroll.employeeId)),
    ];
    const accessibleEmployees = requestedEmployeeIds.length
      ? await db.employee.findMany({
          where: withScope({ id: { in: requestedEmployeeIds } }, employeeScope),
          select: { id: true },
        })
      : [];
    if (accessibleEmployees.length !== requestedEmployeeIds.length) {
      return NextResponse.json(
        { success: false, error: "One or more payrolls were not found or are not accessible" },
        { status: 404 }
      );
    }

    // Only DRAFT rows are approvable here; anything else is reported skipped
    // rather than attempted (avoids re-running the heavy approval recompute on
    // already-settled records).
    const drafts = requestedPayrolls.filter((payroll) => payroll.status === "DRAFT");
    const draftIdSet = new Set<string>(drafts.map((d) => d.id));
    const skipped = ids.length - draftIdSet.size;

    let approved = 0;
    const failed: { id: string; error: string }[] = [];
    for (const id of draftIdSet) {
      try {
        await db.$transaction(async (tx) => {
          const current = await tx.payroll.findUnique({
            where: { id },
            select: { employeeId: true, status: true },
          });
          if (!current || current.status !== "DRAFT") {
            throw new Error("Payroll is no longer a draft");
          }

          await lockAttendanceEmployee(tx, current.employeeId);
          const actor = await resolveActiveActor(tx, user);
          if (!actor) throw new Error("Session is no longer active");
          const canManagePayroll = await checkUserPermission(
            actor.id,
            actor.role,
            "employees:payroll:manage",
            tx
          );
          if (!canManagePayroll) {
            throw new Error("Payroll manage permission is required");
          }
          const canReadInTransaction =
            (await checkUserPermission(actor.id, actor.role, "employees:attendance:view", tx)) ||
            (await checkUserPermission(actor.id, actor.role, "employees:attendance:view_all", tx));
          if (!canReadInTransaction) {
            throw new Error("Attendance read permission is required for payroll approval");
          }
          const { scope: lockedScope } = await buildAttendanceEmployeeScope(actor, "read", tx);
          const accessible = await tx.employee.findFirst({
            where: withScope({ id: current.employeeId }, lockedScope),
            select: { id: true },
          });
          if (!accessible) throw new Error("Employee not found");

          await approvePayroll(id, user.id, tx);
        });
        approved++;
      } catch (e: any) {
        failed.push({ id, error: e?.message || "Failed to approve payroll" });
      }
    }

    return NextResponse.json({ success: true, data: { approved, skipped, failed } });
  } catch (error) {
    console.error("Payroll bulk approve error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to bulk approve payrolls" },
      { status: 500 }
    );
  }
}
