import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission, requireAnyPermission, checkUserPermission, resolveActiveActor } from "@/lib/permissions";
import { buildAttendanceEmployeeScope, lockAttendanceEmployee } from "@/lib/attendance-access";
import { APPROVED, APPROVAL_ENTITIES, withScope } from "@/lib/access-control";
import { ENTITY_CONFIG, applyWalletEffect } from "@/lib/approvals";
import { approveAndPostClaim } from "@/services/contractor-claim.service";
import { recalculatePayrollsForAttendance } from "@/services/hr.service";
import { buildLoanScopeWhere } from "@/lib/loan-access";
import {
  buildCashTransactionApprovalWhere,
  buildTransferApprovalWhere,
  lockApprovalEmployees,
} from "@/lib/approval-scope";

const bulkApproveSchema = z.object({
  items: z
    .array(
      z.object({
        entity: z.string().min(1),
        id: z.string().min(1),
      })
    )
    .min(1, "At least one item is required"),
});

type ApprovalModel = {
  findUnique: (args: { where: { id: string } }) => Promise<Record<string, unknown> | null>;
  updateMany: (args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }) => Promise<{ count: number }>;
};

// POST /api/approvals/bulk - Approve multiple pending records at once
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const parsed = bulkApproveSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    const { items } = parsed.data;

    let approved = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const { entity, id } of items) {
      try {
        if (!APPROVAL_ENTITIES.has(entity) || !ENTITY_CONFIG[entity]) {
          skipped++;
          errors.push(`${entity}:${id} - unknown entity`);
          continue;
        }

        const cfg = ENTITY_CONFIG[entity];
        const result = entity === "attendance"
          ? await requireAnyPermission(request, [
              "employees:attendance:manage",
              "employees:attendance:manage_all",
            ])
          : await requirePermission(request, cfg.permission);
        if ("status" in result) {
          skipped++;
          errors.push(`${entity}:${id} - insufficient permissions`);
          continue;
        }
        const user = result.user;
        let attendanceScope = entity === "attendance"
          ? (await buildAttendanceEmployeeScope(user, "manage")).scope
          : null;

        // Claims go through their posting flow, not the generic status update.
        if (entity === "contractorClaim") {
          await approveAndPostClaim(id, user.id);
          approved++;
          continue;
        }

        const model = db[cfg.model as keyof typeof db] as unknown as ApprovalModel;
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
            ? (await db.cashTransaction.findFirst({
                where: withScope({ id }, cashTransactionScope ?? {}),
              })) as unknown as Record<string, unknown> | null
            : entity === "transfer"
              ? (await db.transfer.findFirst({
                  where: withScope({ id }, transferScope ?? {}),
                })) as unknown as Record<string, unknown> | null
              : entity === "loan"
                ? (await db.loan.findFirst({
                    where: withScope({ id }, loanScopeWhere ?? {}),
                  })) as unknown as Record<string, unknown> | null
                : entity === "attendance"
                  ? (await db.attendance.findFirst({
                      where: withScope({ id }, {
                        employee: { is: attendanceScope ?? { id: { in: [] } } },
                      }),
                    })) as unknown as Record<string, unknown> | null
                  : await model.findUnique({ where: { id } });
        if (!record) {
          skipped++;
          errors.push(`${entity}:${id} - not found`);
          continue;
        }

        if (record.approvalStatus === APPROVED) {
          skipped++;
          continue;
        }

        await db.$transaction(async (tx) => {
          const txModel = tx[cfg.model as keyof typeof tx] as unknown as ApprovalModel;

          let currentRecord = record;
          let actorId = user.id;
          if (entity === "attendance") {
            const employeeId = record.employeeId as string;
            await lockAttendanceEmployee(tx, employeeId);
            const actor = await resolveActiveActor(tx, user);
            if (!actor) throw new Error("Session is no longer active");
            const canManageAttendance =
              (await checkUserPermission(actor.id, actor.role, "employees:attendance:manage", tx)) ||
              (await checkUserPermission(actor.id, actor.role, "employees:attendance:manage_all", tx));
            if (!canManageAttendance) {
              throw new Error("Attendance manage permission is required");
            }
            actorId = actor.id;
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
                      where: withScope({ id }, await buildTransferApprovalWhere(user, tx)),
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
              throw new Error("loan changed during approval; retry the action");
            }
            currentRecord = current as unknown as Record<string, unknown>;
          }

          // Conditional transition is the concurrency guard: only one racing
          // approval can move the record out of the observed status, so wallet
          // effects below run exactly once.
          const expectedStatus = currentRecord.approvalStatus;
          let conditionalWhere: Record<string, unknown> = {
            id,
            ...(typeof expectedStatus === "string"
              ? { approvalStatus: expectedStatus }
              : {}),
          };
          if (entity === "attendance") {
            conditionalWhere.employee = {
              is: attendanceScope ?? { id: { in: [] } },
            };
          } else if (entity === "cashTransaction") {
            Object.assign(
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
              approvalStatus: APPROVED,
              approvedById: actorId,
              approvedAt: new Date(),
            },
          });
          if (conditional.count !== 1) {
            throw new Error(`${entity} changed during approval; retry the action`);
          }
          const result = await txModel.findUnique({ where: { id } });
          if (!result) throw new Error("Record not found");

          await tx.auditLog.create({
            data: {
              action: "APPROVE",
              entity: cfg.auditEntity,
              entityId: id,
              details: `Approved ${entity} ${id} (bulk)`,
              userId: actorId,
            },
          });

          await applyWalletEffect(entity, result, actorId, tx);
        });
        if (entity === "attendance") {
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
              console.error("Bulk attendance payroll recalculation error:", error);
            }
          }
        }
        approved++;
      } catch (err) {
        console.error(`Bulk approval failed for ${entity}:${id}:`, err);
        skipped++;
        const message = err instanceof Error ? err.message : "error";
        errors.push(`${entity}:${id} - ${/^Record not found$/i.test(message) ? "not found" : message}`);
      }
    }

    return NextResponse.json({
      success: true,
      data: { approved, skipped, errors },
      message: `${approved} approved, ${skipped} skipped`,
    });
  } catch (error) {
    console.error("Bulk approval error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to process bulk approval" },
      { status: 500 }
    );
  }
}
