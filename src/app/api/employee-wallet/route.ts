import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { walletService } from "@/services/wallet.service";
import { buildAccessScope, withScope } from "@/lib/access-control";

export async function GET(request: NextRequest) {
  try {
    const result = await requirePermission(request, "cashAdvance:view");
    if ("status" in result) return result;
    const user = result.user;

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get("employeeId");

    const scope = await buildAccessScope(user, "employee");

    if (employeeId) {
      const employee = await db.employee.findFirst({
        where: withScope({ id: employeeId }, scope),
        select: { id: true },
      });
      if (!employee) {
        return NextResponse.json({ success: false, error: "Employee not found" }, { status: 404 });
      }

      const dateFrom = searchParams.get("dateFrom") || undefined;
      const dateTo = searchParams.get("dateTo") || undefined;
      const type = searchParams.get("type") || undefined;
      const search = searchParams.get("search") || undefined;
      const page = Number(searchParams.get("page") || 1);
      const pageSize = Number(searchParams.get("pageSize") || 15);

      const [account, result, summary] = await Promise.all([
        walletService.getAccount(employeeId),
        walletService.getFilteredLedger(employeeId, { dateFrom, dateTo, type, search, page, pageSize }),
        walletService.getLedgerSummary(employeeId),
      ]);
      return NextResponse.json({
        success: true,
        data: {
          account,
          ledger: result.ledger,
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
          summary,
        },
      });
    }

    // Apply employee scope in the database instead of loading every wallet
    // and issuing one employee lookup per account.
    const scopedAccounts = await db.employeeCashAccount.findMany({
      where: { employee: { is: withScope({}, scope) } },
      include: {
        employee: {
          select: { id: true, fullName: true, jobTitle: true, department: true, status: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    });
    return NextResponse.json({ success: true, data: scopedAccounts });
  } catch (error) {
    console.error("Get employee wallets error:", error);
    return NextResponse.json({ success: false, error: "Failed to fetch wallets" }, { status: 500 });
  }
}
