import { NextRequest, NextResponse } from "next/server";
import { requirePermission, checkUserPermission } from "@/lib/permissions";
import { withScope } from "@/lib/access-control";
import { buildAttendanceEmployeeScope } from "@/lib/attendance-access";
import { db } from "@/lib/db";
import { parsePayrollQuery, buildPayrollWhere, buildPayrollOrderBy } from "@/lib/payroll-filters";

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
  const canReadAttendance =
    (await checkUserPermission(user.id, user.role, "employees:attendance:view")) ||
    (await checkUserPermission(user.id, user.role, "employees:attendance:view_all"));
  if (!canReadAttendance) {
    return NextResponse.json(
      { success: false, error: "Attendance view permission is required for payroll export" },
      { status: 403 }
    );
  }
  const { searchParams } = new URL(request.url);
  const q = parsePayrollQuery(searchParams);
  const format = searchParams.get("format") || "csv";

  try {
    const { scope: employeeScope } = await buildAttendanceEmployeeScope(user, "read");
    const where = withScope(buildPayrollWhere(q), {
      employee: { is: withScope({}, employeeScope) },
    });
    const orderBy = [buildPayrollOrderBy(q), { id: "asc" }];
    const encoder = new TextEncoder();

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

            if (json) {
              for (const payroll of batch) {
                if (!firstJsonRow) controller.enqueue(encoder.encode(","));
                controller.enqueue(encoder.encode(JSON.stringify(payroll)));
                firstJsonRow = false;
              }
            } else {
              const lines = batch.flatMap(payrollCsvRows);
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