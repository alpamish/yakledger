import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthenticatedUser } from "@/lib/auth-middleware";
import { checkUserPermission } from "@/lib/permissions";
import { withScope } from "@/lib/access-control";
import { buildLoanScopeWhere } from "@/lib/loan-access";
import {
  buildCashTransactionApprovalWhere,
  buildTransferApprovalWhere,
} from "@/lib/approval-scope";
import {
  resolveAttendanceAccess,
  attendanceEmployeeWhere,
} from "@/lib/attendance-access";

interface ApprovalItem {
  entity: string;
  id: string;
  summary: string;
  amount?: number;
  totalHours?: number;
  date?: string;
  status: string;
  approvalNote: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
}

const MAX_PAGE_SIZE = 200;
const MAX_SKIP = 5000;

function parsePositiveInt(value: string | null, fallback: number, max: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (Number.isNaN(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

// GET /api/approvals?status=PENDING&entity=expense&page=1&pageSize=50
export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    // Each entity type in the queue is gated by its own permission so holding
    // one approve permission never exposes another module's records. The
    // attendance section is gated by the attendance read capability instead of
    // the employee CRUD/approve permissions.
    const [
      canExpense,
      canTimesheet,
      canFuel,
      canCash,
      canAsset,
      canClaim,
      attendanceAccess,
    ] = await Promise.all([
      checkUserPermission(user.id, user.role, "expenses:approve"),
      checkUserPermission(user.id, user.role, "timesheets:approve"),
      checkUserPermission(user.id, user.role, "fuelUsage:approve"),
      checkUserPermission(user.id, user.role, "cashAdvance:approve"),
      checkUserPermission(user.id, user.role, "assets:approve"),
      checkUserPermission(user.id, user.role, "contractors:claims:approve"),
      resolveAttendanceAccess(user, db),
    ]);
    const canAttendance = attendanceAccess.canRead;

    if (
      !canExpense &&
      !canTimesheet &&
      !canFuel &&
      !canCash &&
      !canAsset &&
      !canClaim &&
      !canAttendance
    ) {
      return NextResponse.json(
        { success: false, error: "Forbidden: insufficient permissions" },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") || "PENDING";
    const entityFilter = searchParams.get("entity");
    const page = parsePositiveInt(searchParams.get("page"), 1, 1_000_000);
    const pageSize = parsePositiveInt(searchParams.get("pageSize"), 50, MAX_PAGE_SIZE);
    const take = Math.min(page * pageSize, MAX_SKIP);

    const where = { approvalStatus: status } as const;
    const canFetch = (allowed: boolean, name: string) =>
      allowed && (!entityFilter || entityFilter === name);

    const fetchExpenses = !canFetch(canExpense, "expense")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.expense.count({ where }),
          db.expense.findMany({
            where,
            include: { creator: { select: { id: true, name: true } } },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "expense",
            id: r.id,
            summary: `${r.title} (${r.category})`,
            amount: r.amount,
            date: r.expenseDate.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.creator,
          })),
        }));

    const fetchTimesheets = !canFetch(canTimesheet, "timesheet")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.timesheet.count({ where }),
          db.timesheet.findMany({
            where,
            include: {
              creator: { select: { id: true, name: true } },
              contractor: { select: { contractorName: true } },
              machinery: { select: { machineryName: true } },
            },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "timesheet",
            id: r.id,
            summary: `${r.contractor?.contractorName ?? "Contractor"} - ${r.machinery?.machineryName ?? "Machinery"}`,
            totalHours: r.totalHours,
            date: r.date.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.creator,
          })),
        }));

    const fetchFuelUsage = !canFetch(canFuel, "fuelUsage")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.fuelUsage.count({ where }),
          db.fuelUsage.findMany({
            where,
            include: {
              creator: { select: { id: true, name: true } },
              contractor: { select: { contractorName: true } },
            },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "fuelUsage",
            id: r.id,
            summary: `${r.contractor?.contractorName ?? "Contractor"} - ${r.quantity}L ${r.fuelType}`,
            amount: r.totalCost,
            date: r.date.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.creator,
          })),
        }));

    const [cashTransactionScope, transferScope] = await Promise.all([
      buildCashTransactionApprovalWhere(user, db),
      buildTransferApprovalWhere(user, db),
    ]);
    const cashTransactionWhere = withScope(where, cashTransactionScope);
    const transferWhere = withScope(where, transferScope);

    const fetchCashTransactions = !canFetch(canCash, "cashTransaction")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.cashTransaction.count({ where: cashTransactionWhere }),
          db.cashTransaction.findMany({
            where: cashTransactionWhere,
            include: {
              creator: { select: { id: true, name: true } },
              employee: { select: { fullName: true } },
            },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "cashTransaction",
            id: r.id,
            summary: `${r.type} - ${r.employee?.fullName ?? "Employee"}`,
            amount: r.amount,
            date: r.createdAt.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.creator,
          })),
        }));

    const fetchTransfers = !canFetch(canCash, "transfer")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.transfer.count({ where: transferWhere }),
          db.transfer.findMany({
            where: transferWhere,
            include: {
              creator: { select: { id: true, name: true } },
              fromEmployee: { select: { fullName: true } },
              toEmployee: { select: { fullName: true } },
            },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "transfer",
            id: r.id,
            summary: `${r.fromEmployee?.fullName ?? "?"} → ${r.toEmployee?.fullName ?? "?"}`,
            amount: r.amount,
            date: r.createdAt.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.creator,
          })),
        }));

    // Attendance queue rows are restricted to the caller's employee attendance
    // read scope. Company-wide visibility requires the explicit
    // employees:attendance:view:company permission; an empty employee scope
    // denies all rows rather than falling back to the whole roster.
    const attendanceWhere = attendanceAccess.companyRead
      ? where
      : {
          AND: [where, attendanceEmployeeWhere(attendanceAccess.employeeReadScope)],
        };

    const fetchAttendance = !canFetch(canAttendance, "attendance")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.attendance.count({ where: attendanceWhere }),
          db.attendance.findMany({
            where: attendanceWhere,
            include: {
              creator: { select: { id: true, name: true } },
              employee: { select: { fullName: true } },
            },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "attendance",
            id: r.id,
            summary: `${r.employee?.fullName ?? "Employee"} - ${r.status}`,
            date: r.date.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.creator,
          })),
        }));

    const fetchAssetLogs = !canFetch(canAsset, "assetLog")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.assetLog.count({ where }),
          db.assetLog.findMany({
            where,
            include: {
              creator: { select: { id: true, name: true } },
              asset: { select: { name: true } },
            },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "assetLog",
            id: r.id,
            summary: `${r.asset?.name ?? "Asset"} - ${r.status}`,
            date: r.createdAt.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.creator,
          })),
        }));

    const loanWhere =
      canFetch(canCash, "loan")
        ? withScope(where, await buildLoanScopeWhere(user, db))
        : where;
    const fetchLoans = !canFetch(canCash, "loan")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.loan.count({ where: loanWhere }),
          db.loan.findMany({
            where: loanWhere,
            include: {
              createdBy: { select: { id: true, name: true } },
              employee: { select: { fullName: true } },
            },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "loan",
            id: r.id,
            summary: `Loan - ${r.employee?.fullName ?? "Employee"}`,
            amount: r.principalMinor / 100,
            date: r.issueDate.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.createdBy,
          })),
        }));

    const fetchContractorClaims = !canFetch(canClaim, "contractorClaim")
      ? Promise.resolve<{ rows: ApprovalItem[]; count: number }>({ rows: [], count: 0 })
      : Promise.all([
          db.contractorClaim.count({
            where: status === "PENDING" ? { ...where, status: { in: ["SUBMITTED", "VERIFIED", "FINANCE_REVIEW"] } } : where,
          }),
          db.contractorClaim.findMany({
            // Drafts are not yet submitted, so they never enter the queue.
            where: status === "PENDING" ? { ...where, status: { in: ["SUBMITTED", "VERIFIED", "FINANCE_REVIEW"] } } : where,
            include: {
              creator: { select: { id: true, name: true } },
              contractor: { select: { contractorName: true } },
            },
            orderBy: { createdAt: "asc" },
            take,
          }),
        ]).then(([count, rows]) => ({
          count,
          rows: rows.map((r) => ({
            entity: "contractorClaim",
            id: r.id,
            summary: `${r.claimNumber} - ${r.contractor?.contractorName ?? "Contractor"} (${r.title})`,
            amount: r.netAmount,
            date: r.periodEnd.toISOString(),
            status: r.approvalStatus,
            approvalNote: r.approvalNote,
            createdAt: r.createdAt.toISOString(),
            createdBy: r.creator,
          })),
        }));

    const [
      expenses,
      timesheets,
      fuelUsage,
      cashTransactions,
      transfers,
      attendance,
      assetLogs,
      loans,
      contractorClaims,
    ] = await Promise.all([
      fetchExpenses,
      fetchTimesheets,
      fetchFuelUsage,
      fetchCashTransactions,
      fetchTransfers,
      fetchAttendance,
      fetchAssetLogs,
      fetchLoans,
      fetchContractorClaims,
    ]);

    const allItems: ApprovalItem[] = [
      ...expenses.rows,
      ...timesheets.rows,
      ...fuelUsage.rows,
      ...cashTransactions.rows,
      ...transfers.rows,
      ...attendance.rows,
      ...assetLogs.rows,
      ...loans.rows,
      ...contractorClaims.rows,
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const total =
      expenses.count +
      timesheets.count +
      fuelUsage.count +
      cashTransactions.count +
      transfers.count +
      attendance.count +
      assetLogs.count +
      loans.count +
      contractorClaims.count;

    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    const items = allItems.slice(start, start + pageSize);

    const counts = {
      expense: expenses.count,
      timesheet: timesheets.count,
      fuelUsage: fuelUsage.count,
      cashTransaction: cashTransactions.count,
      transfer: transfers.count,
      attendance: attendance.count,
      assetLog: assetLogs.count,
      loan: loans.count,
      contractorClaim: contractorClaims.count,
    };

    return NextResponse.json({
      success: true,
      data: { items, counts, total, totalPages, page: safePage, pageSize },
    });
  } catch (error) {
    console.error("Get approvals error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch approvals" },
      { status: 500 }
    );
  }
}