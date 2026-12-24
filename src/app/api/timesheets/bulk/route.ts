import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { resolveApprovalStatusOnCreate, APPROVED } from "@/lib/access-control";
import { calculateHoursWithOvertime } from "@/lib/timesheet-hours";
import { DEFAULT_WORK_HOURS_PER_DAY } from "@/lib/contractor-rate";
import { resolveRateForWork } from "@/services/contract-rate.service";
import {
  buildTimesheetReferenceScopes,
  createTimesheetReferenceResolver,
  TimesheetReferenceError,
} from "@/lib/timesheet-references";

const bulkRecordSchema = z.object({
  contractorId: z.string().min(1, "Contractor is required"),
  machineryId: z.string().optional().nullable(),
  machineryRateId: z.string().optional().nullable(),
  // Contract billing (Phase 2): omitted = auto-discover the contractor's
  // active contract for the date; null = explicitly bill without a contract.
  contractId: z.string().optional().nullable(),
  rateLabel: z.string().optional().nullable(),
  operatorName: z.string().optional().nullable(),
  workSite: z.string().optional().nullable(),
  date: z.string().min(1, "Date is required"),
  startTime: z.string().optional().nullable(),
  lunchStart: z.string().optional().nullable(),
  lunchEnd: z.string().optional().nullable(),
  endTime: z.string().optional().nullable(),
  totalHours: z.number().min(0).default(0),
  overtimeHours: z.number().min(0).default(0),
  notes: z.string().optional().nullable(),
});

const bulkCreateSchema = z.object({
  records: z.array(bulkRecordSchema).min(1, "At least one record is required"),
});

export async function POST(request: NextRequest) {
  try {
    const result = await requirePermission(request, "timesheets:create");
    if ("status" in result) return result;
    const user = result.user;

    const body = await request.json();
    const parsed = bulkCreateSchema.safeParse(body);

    if (!parsed.success) {
      const errors = parsed.error.issues.map((issue) => issue.message);
      return NextResponse.json(
        { success: false, error: errors.join(", ") },
        { status: 400 }
      );
    }

    const { records } = parsed.data;
    const referenceScopes = await buildTimesheetReferenceScopes(user);

    const includes = {
      contractor: {
        select: { id: true, contractorName: true, contractorType: true },
      },
      machinery: {
        select: { id: true, machineryName: true, machineryType: true, plateNumber: true, driverName: true },
      },
    } as const;

    const created = await db.$transaction(async (tx) => {
      const resolver = createTimesheetReferenceResolver(tx, referenceScopes);

      // Validate every row's scoped parent/child references and compute the
      // rate snapshot before writing any timesheet in this batch.
      const prepared: Array<{
        record: (typeof records)[number];
        workDate: Date;
        contractId: string | null;
        totalHours: number;
        overtimeHours: number;
        rate: Awaited<ReturnType<typeof resolveRateForWork>>;
      }> = [];

      for (const record of records) {
        const workDate = new Date(record.date);
        const references = await resolver.validate({
          contractorId: record.contractorId,
          machineryId: record.machineryId ?? null,
          contractId: record.contractId ?? null,
          machineryRateId: record.machineryRateId ?? null,
        });

        const contractId =
          record.contractId === undefined
            ? (await resolver.findActiveContract(record.contractorId, workDate))?.id ?? null
            : record.contractId;

        const workHoursPerDay =
          references.machinery?.workHoursPerDay ?? DEFAULT_WORK_HOURS_PER_DAY;
        const hours =
          record.totalHours != null && record.totalHours > 0
            ? { totalHours: record.totalHours, overtimeHours: record.overtimeHours ?? 0 }
            : calculateHoursWithOvertime(
                record.startTime,
                record.lunchStart,
                record.lunchEnd,
                record.endTime,
                workHoursPerDay
              );

        const rate = await resolveRateForWork({
          client: tx,
          contractId,
          machineryId: record.machineryId,
          label: record.rateLabel ?? null,
          at: workDate,
          machinery: references.machinery,
        });

        prepared.push({
          record,
          workDate,
          contractId,
          totalHours: hours.totalHours,
          overtimeHours: hours.overtimeHours,
          rate,
        });
      }

      const results: Array<{ id: string }> = [];
      const approvalStatus = resolveApprovalStatusOnCreate(user);
      const approvedById = approvalStatus === APPROVED ? user.id : null;
      const approvedAt = approvalStatus === APPROVED ? new Date() : null;
      for (const item of prepared) {
        const timesheet = await tx.timesheet.create({
          data: {
            contractorId: item.record.contractorId,
            machineryId: item.record.machineryId ?? null,
            machineryRateId: item.record.machineryRateId ?? null,
            contractId: item.contractId,
            contractRateId: item.rate.contractRateId,
            rateLabel: item.rate.label,
            rateAmount: item.rate.hourlyRate > 0 ? item.rate.hourlyRate : null,
            operatorName: item.record.operatorName ?? null,
            workSite: item.record.workSite ?? null,
            date: item.workDate,
            startTime: item.record.startTime ?? null,
            lunchStart: item.record.lunchStart ?? null,
            lunchEnd: item.record.lunchEnd ?? null,
            endTime: item.record.endTime ?? null,
            totalHours: item.totalHours,
            overtimeHours: item.overtimeHours,
            notes: item.record.notes ?? null,
            createdBy: user.id,
            approvalStatus,
            approvedById,
            approvedAt,
          },
          include: includes,
        });
        results.push(timesheet);
      }

      await tx.auditLog.create({
        data: {
          action: "CREATE",
          entity: "Timesheet",
          entityId: `bulk-${results[0]?.id ?? "unknown"}`,
          details: `Bulk created ${results.length} timesheet records`,
          userId: user.id,
        },
      });

      return results;
    });

    return NextResponse.json(
      {
        success: true,
        data: { created: created.length, records: created },
        message: `${created.length} timesheet records created successfully`,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof TimesheetReferenceError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.status }
      );
    }
    console.error("Bulk create timesheet error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create timesheet records" },
      { status: 500 }
    );
  }
}
