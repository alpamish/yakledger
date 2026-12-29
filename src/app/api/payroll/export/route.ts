import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/permissions";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { db } from "@/lib/db";
import { parsePayrollQuery, buildPayrollWhere, buildPayrollOrderBy } from "@/lib/payroll-filters";
import {
  resolveAttendanceAccess,
  attendanceReadableEmployeeIds,
  redactPayrollLineAttendance,
} from "@/lib/attendance-access";

const PAGE_SIZE = 500;

const header = [
  "Employee No", "Employee", "Department", "Period Start", "Period End", "Status",
  "Days/Month Base", "Attendance Days", "Extra Days", "Extra Day Pay (AFN)",
  "Overtime Hours", "Overtime Pay (AFN)", "Gross (AFN)", "Employee Expenses (AFN)",
  "Already Received (AFN)", "Previous Debt (AFN)", "Net Payable (AFN)",
  "Payment Status", "Remaining Debt (AFN)",
];

function escapeCsv(value: unknown): string {
  const raw = String(value ?? "");
  // Excel/LibreOffice treat cells beginning with these characters as formulas.
  const safe = typeof value === "string" && /^[\s]*[=+\-@]/.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function payrollCsvRows(payroll: any): string[] {
  return (payroll.lines ?? []).map((line: any) => [
    payroll.employee.employeeNumber ?? "",
    payroll.employee.fullName,
    payroll.employee.department ?? "",
    payroll.periodStart.toISOString().slice(0, 10),
    payroll.periodEnd.toISOString().slice(0, 10),
    payroll.status,
    payroll.daysPerMonth ?? 30,
    line.attendanceDays ?? 0,
    line.extraDays ?? 0,
    (line.extraDaysPayMinor ?? 0) / 100,
    line.overtimeHours ?? 0,
    (line.overtimePayMinor ?? 0) / 100,
    (line.grossPayMinor ?? 0) / 100,
    (line.expensesPaidMinor ?? 0) / 100,
    (line.amountAlreadyReceivedMinor ?? 0) / 100,
    (line.previousDebtMinor ?? 0) / 100,
    (line.netPayableMinor ?? 0) / 100,
    line.paymentStatus ?? "",
    (line.remainingEmployeeDebtMinor ?? 0) / 100,
  ].map(escapeCsv).join(","));
}

export async function GET(request: NextRequest) {
  const result = await requirePermission(request, "employees:payroll:view");
  if ("status" in result) return result;
  const user = result.user;
  const { searchParams } = new URL(request.url);
  const q = parsePayrollQuery(searchParams);
  const format = searchParams.get("format") || "csv";

  try {
    const employeeScope = await buildAccessScope(user, "employee");
    const where = withScope(buildPayrollWhere(q), {
      employee: { is: withScope({}, employeeScope) },
    });
    const orderBy = [buildPayrollOrderBy(q), { id: "asc" }];
    const encoder = new TextEncoder();

    // Payroll view alone must not expose attendance-derived figures (attendance
    // days, overtime hours/pay) for employees whose attendance the caller cannot
    // read. Resolve the attendance read scope once for the whole request.
    const attendanceAccess = await resolveAttendanceAccess(user, db);

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const json = format === "json";
          if (json) controller.enqueue(encoder.encode('{"success":true,"data":['));
          else controller.enqueue(encoder.encode(header.map(escapeCsv).join(",") + "\n"));

          let cursor: { id: string } | undefined;
          let firstJsonRow = true;
          while (true) {
            const batch = await db.payroll.findMany({
              where,
              include: {
                employee: { select: { id: true, fullName: true, employeeNumber: true, department: true, jobTitle: true } },
                lines: true,
                wallet: { select: { id: true, name: true, currency: true } },
                approvedBy: { select: { id: true, name: true } },
                createdBy: { select: { id: true, name: true } },
              },
              orderBy,
              take: PAGE_SIZE,
              ...(cursor ? { cursor, skip: 1 } : {}),
            });
            if (batch.length === 0) break;

            const employeeIds = batch
              .map((p: { employee?: { id?: string } }) => p.employee?.id)
              .filter(Boolean) as string[];
            const readableEmployeeIds = employeeIds.length > 0
              ? await attendanceReadableEmployeeIds(attendanceAccess, employeeIds)
              : new Set<string>();

            const redactPayload = (payroll: {
              employee?: { id?: string };
              lines?: unknown[];
            }) => {
              const employeeId = payroll.employee?.id;
              if (employeeId && readableEmployeeIds.has(employeeId)) {
                return payroll;
              }
              return {
                ...payroll,
                lines: (payroll.lines ?? []).map((line) =>
                  redactPayrollLineAttendance(line as Record<string, unknown>)
                ),
              };
            };

            if (json) {
              for (const payroll of batch) {
                const redacted = redactPayload(payroll as { employee?: { id?: string }; lines?: unknown[] });
                if (!firstJsonRow) controller.enqueue(encoder.encode(","));
                controller.enqueue(encoder.encode(JSON.stringify(redacted)));
                firstJsonRow = false;
              }
            } else {
              // Redact attendance-derived fields for employees outside the
              // caller's attendance read scope before emitting CSV rows.
              const redactedBatch = batch.map((payroll) =>
                redactPayload(payroll as { employee?: { id?: string }; lines?: unknown[] })
              );
              const lines = redactedBatch.flatMap(payrollCsvRows);
              if (lines.length) controller.enqueue(encoder.encode(lines.join("\n") + "\n"));
            }

            cursor = { id: batch[batch.length - 1].id };
            if (batch.length < PAGE_SIZE) break;
          }

          if (json) controller.enqueue(encoder.encode("]}"));
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });

    if (format === "json") {
      return new NextResponse(stream, {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="payroll-export.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json({ success: false, error: "Failed to export payroll" }, { status: 500 });
  }
}