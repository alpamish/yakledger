import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission, requireAnyPermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { buildAttendanceEmployeeScope, lockAttendanceEmployee } from "@/lib/attendance-access";
import { APPROVED, REJECTED, APPROVAL_ENTITIES, buildAccessScope, withScope } from "@/lib/access-control";
import { ENTITY_CONFIG, applyWalletEffect } from "@/lib/approvals";
import { approveAndPostClaim, rejectClaim, ClaimError } from "@/services/contractor-claim.service";
import { recalculatePayrollsForAttendance } from "@/services/hr.service";
import { buildLoanScopeWhere } from "@/lib/loan-access";
import {
  buildCashTransactionApprovalWhere,
  buildTransferApprovalWhere,
  lockApprovalEmployees,
} from "@/lib/approval-scope";

class AttendanceApprovalError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const actionSchema = z.object({
  action: z.enum(["approve", "reject"]),
  note: z.string().optional().nullable(),
});

// POST /api/approvals/[entity]/[id] - Approve or reject a pending record
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ entity: string; id: string }> }
) {
  try {
    const { entity, id } = await params;

    if (!APPROVAL_ENTITIES.has(entity) || !ENTITY_CONFIG[entity]) {
      return NextResponse.json({ success: false, error: "Unknown entity" }, { status: 400 });
    }

    const cfg = ENTITY_CONFIG[entity];
    const result = entity === "attendance"
      ? await requireAnyPermission(request, [
          "employees:attendance:manage",
          "employees:attendance:manage_all",
        ])
      : await requirePermission(request, cfg.permission);
    if ("status" in result) return result;
    const user = result.user;
    let attendanceScope = entity === "attendance"
      ? (await buildAttendanceEmployeeScope(user, "manage")).scope
      : null;

    const body = await request.json();
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    const { action, note } = parsed.data;

    // Claims need their full posting flow (ledger + advance recovery), not the
    // generic approvalStatus update. Route through the claim service instead.
    if (entity === "contractorClaim") {
      try {
        const updated =
          action === "approve"
            ? await approveAndPostClaim(id, user.id, note ?? undefined)
            : await rejectClaim(id, user.id, note ?? undefined);
        return NextResponse.json({
          success: true,
          data: updated,
          message: action === "approve" ? "Claim approved and posted" : "Claim rejected",
        });
      } catch (err) {
        if (err instanceof ClaimError) {
          return NextResponse.json({ success: false, error: err.message }, { status: err.status });
        }
        throw err;
      }
    }

    const model = db[cfg.model as keyof typeof db] as unknown as {
      findUnique: (args: { where: { id: string } }) => Promise<Record<string, unknown> | null>;
      update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<Record<string, unknown>>;
    };

    const cashTransactionScope =
      entity === "cashTransaction"
        ? await buildCashTransactionApprovalWhere(user, db)
        : null;
    const transferScope =
      entity === "transfer" ? await buildTransferApprovalWhere(user, db) : null;
    const loanScopeWhere =
      entity === "loan" ? await buildLoanScopeWhere(user, db) : null;
    const record =
      entity === "cashTransaction"
        ? await db.cashTransaction.findFirst({
            where: withScope({ id }, cashTransactionScope ?? {}),
          }) as unknown as Record<string, unknown> | null
        : entity === "transfer"
          ? await db.transfer.findFirst({
              where: withScope({ id }, transferScope ?? {}),
            }) as unknown as Record<string, unknown> | null
          : entity === "loan"
            ? await db.loan.findFirst({
                where: withScope({ id }, loanScopeWhere ?? {}),
              }) as unknown as Record<string, unknown> | null
            : entity === "attendance"
              ? await db.attendance.findFirst({
                  where: withScope({ id }, {
                    employee: { is: attendanceScope ?? { id: { in: [] } } },
                  }),
                }) as unknown as Record<string, unknown> | null
              : await model.findUnique({ where: { id } });
    if (!record) {
      return NextResponse.json({ success: false, error: "Record not found" }, { status: 404 });
    }

    if (record.approvalStatus === APPROVED) {
      return NextResponse.json({ success: false, error: "Record is already approved" }, { status: 400 });
    }

    const newStatus = action === "approve" ? APPROVED : REJECTED;

    const updated = await db.$transaction(async (tx) => {
      const txModel = tx[cfg.model as keyof typeof tx] as unknown as {
        updateMany: (args: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => Promise<{ count: number }>;
        findUnique: (args: { where: { id: string } }) => Promise<Record<string, unknown> | null>;
      };

      let currentRecord = record;
      if (entity === "attendance") {
        const employeeId = record.employeeId as string;
        await lockAttendanceEmployee(tx, employeeId);
        const actor = await resolveActiveActor(tx, user);
        if (!actor) throw new AttendanceApprovalError("Session is no longer active", 401);
        const canManageAttendance =
          (await checkUserPermission(actor.id, actor.role, "employees:attendance:manage", tx)) ||
          (await checkUserPermission(actor.id, actor.role, "employees:attendance:manage_all", tx));
        if (!canManageAttendance) {
          throw new AttendanceApprovalError("Attendance manage permission is required", 403);
        }
        const lockedScope = await buildAttendanceEmployeeScope(actor, "manage", tx);
        const current = await tx.attendance.findFirst({
          where: withScope({ id }, { employee: { is: lockedScope.scope } }),
        });
        if (!current) throw new Error("Record not found");
        if (current.approvalStatus !== record.approvalStatus || current.approvalStatus === APPROVED) {
          throw new Error("attendance changed during approval; retry the action");
        }
        attendanceScope = lockedScope.scope;
        currentRecord = current as unknown as Record<string, unknown>;
      } else if (
        entity === "cashTransaction" ||
        entity === "transfer" ||
        entity === "loan"
      ) {
        const linkedEmployeeIds =
          entity === "transfer"
            ? [record.fromEmployeeId, record.toEmployeeId].filter(
                (value): value is string => typeof value === "string"
              )
            : typeof record.employeeId === "string"
              ? [record.employeeId]
              : [];
        if (linkedEmployeeIds.length === 0) throw new Error("Record not found");
        await lockApprovalEmployees(tx, linkedEmployeeIds);

        const current =
          entity === "cashTransaction"
            ? await tx.cashTransaction.findFirst({
                where: withScope(
                  { id },
                  await buildCashTransactionApprovalWhere(user, tx)
                ),
              })
            : entity === "transfer"
              ? await tx.transfer.findFirst({
                  where: withScope(
                    { id },
                    await buildTransferApprovalWhere(user, tx)
                  ),
                })
              : await tx.loan.findFirst({
                  where: withScope({ id }, await buildLoanScopeWhere(user, tx)),
                });
        if (!current) throw new Error("Record not found");
        const currentFields = current as unknown as Record<string, unknown>;
        if (
          entity === "cashTransaction" &&
          currentFields.employeeId !== record.employeeId
        ) {
          throw new Error("cashTransaction changed during approval; retry the action");
        }
        if (
          entity === "transfer" &&
          (currentFields.fromEmployeeId !== record.fromEmployeeId ||
            currentFields.toEmployeeId !== record.toEmployeeId)
        ) {
          throw new Error("transfer changed during approval; retry the action");
        }
        if (entity === "loan" && currentFields.employeeId !== record.employeeId) {
          throw new Error("loan changed during approval; retry the action");
        }
        if (
          current.approvalStatus !== record.approvalStatus ||
          current.approvalStatus === APPROVED
        ) {
          throw new Error(`${entity} changed during approval; retry the action`);
        }
        if (entity === "loan" && currentFields.status !== "PENDING") {
          throw new Error("Loan changed during approval; retry the action");
        }
        currentRecord = current as unknown as Record<string, unknown>;
      }

      // Conditional status update is the concurrency guard: only the first
      // concurrent approval/rejection can transition from the observed status,
      // so wallet effects below run exactly once.
      const expectedStatus = currentRecord.approvalStatus;
      const conditionalWhere: Record<string, unknown> = {
        id,
        ...(typeof expectedStatus === "string" ? { approvalStatus: expectedStatus } : {}),
      };
      if (entity === "attendance") {
        conditionalWhere.employee = {
          is: attendanceScope ?? { id: { in: [] } },
        };
      } else if (entity === "cashTransaction") {
        conditionalWhere = withScope(
          conditionalWhere,
          await buildCashTransactionApprovalWhere(user, tx)
        );
      } else if (entity === "transfer") {
        conditionalWhere = withScope(
          conditionalWhere,
          await buildTransferApprovalWhere(user, tx)
        );
      } else if (entity === "loan") {
        conditionalWhere = withScope(
          conditionalWhere,
          await buildLoanScopeWhere(user, tx)
        );
      }
      const conditional = await txModel.updateMany({
        where: conditionalWhere,
        data: {
          approvalStatus: newStatus,
          approvedById: user.id,
          approvedAt: new Date(),
          approvalNote: note ?? null,
        },
      });
      if (conditional.count !== 1) {
        throw new Error(`${entity} changed during approval; retry the action`);
      }
      const result = await txModel.findUnique({ where: { id } });
      if (!result) throw new Error("Record not found");

      await tx.auditLog.create({
        data: {
          action: action === "approve" ? "APPROVE" : "REJECT",
          entity: cfg.auditEntity,
          entityId: id,
          details: `${action === "approve" ? "Approved" : "Rejected"} ${entity} ${id}${note ? ` - ${note}` : ""}`,
          userId: user.id,
        },
      });

      if (action === "approve") {
        await applyWalletEffect(entity, result, user.id, tx);
      }

      return result;
    });

    // Approving attendance through the queue has the same effect as editing
    // an approved record: the affected payrolls are brought up to date
    // (Plan-payroll.pdf §1 "Attendance & Hiring/Termination"). A failure here
    // must never fail the approval itself.
    if (entity === "attendance" && action === "approve") {
      const attendance = record as unknown as {
        employeeId?: string;
        date?: Date | string | null;
      };
      if (attendance.employeeId && attendance.date) {
        try {
          await recalculatePayrollsForAttendance({
            employeeId: attendance.employeeId,
            dates: [attendance.date],
            userId: user.id,
          });
        } catch (error) {
          console.error("Attendance payroll recalculation error:", error);
        }
      }
    }

    return NextResponse.json({
      success: true,
      data: updated,
      message: action === "approve" ? "Record approved successfully" : "Record rejected",
    });
  } catch (error) {
    if (error instanceof AttendanceApprovalError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.status }
      );
    }
    console.error("Approval action error:", error);
    const message = error instanceof Error ? error.message : "Failed to process approval";
    const status = /record not found|wallet not found or not accessible|selected wallet not found/i.test(message)
      ? 404
      : /changed during approval|retry the action|exceeds the current outstanding loan balance|loan is no longer active|loan repayment must reference a loan|loan repayment amount must be positive and finite|database is locked|SQLITE_BUSY|P2034|P1008|insufficient balance|wallet .* inactive/i.test(message)
        ? 409
        : 500;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}
