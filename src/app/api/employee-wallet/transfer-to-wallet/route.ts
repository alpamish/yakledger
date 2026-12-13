import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/permissions";
import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { walletService } from "@/services/wallet.service";

const createTransferToWalletSchema = z.object({
  employeeId: z.string().min(1, "Employee is required"),
  walletId: z.string().min(1, "Wallet is required"),
  amount: z.number().positive("Amount must be positive"),
  note: z.string().optional().nullable(),
  force: z.boolean().optional().default(false),
});

export async function POST(request: NextRequest) {
  try {
    const cashResult = await requirePermission(request, "cashAdvance:create");
    if ("status" in cashResult) return cashResult;
    const walletResult = await requirePermission(request, "wallets:manage");
    if ("status" in walletResult) return walletResult;
    const user = walletResult.user;

    const body = await request.json();
    const parsed = createTransferToWalletSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    const data = parsed.data;
    const employeeScope = await buildAccessScope(user, "employee");
    const employee = await db.employee.findFirst({
      where: withScope({ id: data.employeeId }, employeeScope),
      select: { id: true },
    });
    if (!employee) {
      return NextResponse.json({ success: false, error: "Employee not found" }, { status: 404 });
    }
    if (data.force) {
      const approvalResult = await requirePermission(request, "cashAdvance:approve");
      if ("status" in approvalResult) return approvalResult;
    }

    const txn = await walletService.transferToCompanyWallet(
      data.employeeId,
      data.walletId,
      data.amount,
      user,
      data.note ?? undefined,
      data.force,
    );

    return NextResponse.json(
      { success: true, data: txn, message: "Cash transferred to wallet" },
      { status: 201 }
    );
  } catch (error) {
    console.error("Transfer to wallet error:", error);
    const message = error instanceof Error ? error.message : "Failed to transfer cash to wallet";
    const errorCode =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    const status =
      /insufficient employee wallet balance|database is locked|SQLITE_BUSY|P2034|P1008/i.test(`${message} ${errorCode}`)
        ? 409
        : /employee not found|wallet not found|selected wallet not found|does not have a wallet/i.test(message)
          ? 404
          : 500;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}
