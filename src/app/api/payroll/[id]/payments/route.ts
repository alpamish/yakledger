import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/permissions";
import { db } from "@/lib/db";
import { recordPayrollPayment } from "@/services/hr.service";
import { PAYROLL_PAYMENT_METHODS } from "@/lib/payroll-status";
import { fromMinor } from "@/lib/money";
import { findScopedPayroll } from "@/lib/payroll-access";
import { companyWalletService } from "@/services/company-wallet.service";

const paymentSchema = z.object({
  // Integer minor units; omitted = pay whatever is still outstanding.
  amountMinor: z.number().int().positive().optional(),
  paymentMethod: z.enum(PAYROLL_PAYMENT_METHODS),
  walletId: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
  reference: z.string().optional().nullable(),
  evidenceUrl: z.string().optional().nullable(),
});

/**
 * POST /api/payroll/[id]/payments — record one (possibly partial) salary
 * payment against an approved payroll (Plan-payroll.pdf §2 action 6).
 * Each payment is a separate transaction and may use a different method.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:payroll:manage");
  if ("status" in result) return result;
  const user = result.user;

  try {
    const payrollAccess = await findScopedPayroll(user, id);
    if (!payrollAccess) return NextResponse.json({ success: false, error: "Payroll not found" }, { status: 404 });
    const raw = await request.json().catch(() => ({}));
    const parsed = paymentSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    if (parsed.data.paymentMethod === "COMPANY_WALLET") {
      const walletId = parsed.data.walletId ?? payrollAccess.walletId;
      if (!walletId) {
        return NextResponse.json({ success: false, error: "Select a company wallet" }, { status: 400 });
      }
      const wallet = await db.wallet.findFirst({
        where: {
          id: walletId,
          isActive: true,
          OR: [
            { employees: { none: {} } },
            { employees: { some: { employeeId: payrollAccess.employeeId } } },
          ],
        },
        select: { id: true },
      });
      const hasUserAccess = await companyWalletService.hasUserAccess(walletId, user.id, user.role);
      if (!wallet || !hasUserAccess) {
        return NextResponse.json({ success: false, error: "Wallet not found or not accessible" }, { status: 404 });
      }
    }

    const payroll = await recordPayrollPayment(id, user.id, {
      amountMinor: parsed.data.amountMinor,
      paymentMethod: parsed.data.paymentMethod,
      walletId: parsed.data.walletId ?? undefined,
      note: parsed.data.note ?? undefined,
      reference: parsed.data.reference ?? undefined,
      evidenceUrl: parsed.data.evidenceUrl ?? undefined,
      actorRole: user.role,
    });

    return NextResponse.json({
      success: true,
      data: payroll,
      message: "Payment recorded successfully",
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to record payment";
    const status = /changed during payment|retry the payment/i.test(message)
      ? 409
      : /must be approved|already fully paid|exceeds|requires a wallet|Unsupported/.test(message)
        ? 400
        : /not found or not accessible/i.test(message)
          ? 404
          : 500;
    return NextResponse.json({ success: false, error: message }, { status });
  }
}

/** GET /api/payroll/[id]/payments — the payment history of a payroll. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const result = await requirePermission(request, "employees:payroll:view");
  if ("status" in result) return result;

  try {
    const payroll = await findScopedPayroll(result.user, id);
    if (!payroll) return NextResponse.json({ success: false, error: "Payroll not found" }, { status: 404 });
    const payments = await db.payrollPayment.findMany({
      where: { payrollId: id },
      include: {
        wallet: { select: { id: true, name: true, currency: true } },
        createdBy: { select: { id: true, name: true } },
      },
      orderBy: { paidAt: "asc" },
    });

    const payrollDetails = await db.payroll.findUnique({ where: { id } });
    if (!payrollDetails) {
      return NextResponse.json({ success: false, error: "Payroll not found" }, { status: 404 });
    }

    const paidMinor = payments.reduce((s, p) => s + p.amountMinor, 0);
    return NextResponse.json({
      success: true,
      data: {
        payments,
        paidMinor,
        paid: fromMinor(paidMinor),
      },
    });
  } catch (e) {
    return NextResponse.json(
      { success: false, error: e instanceof Error ? e.message : "Failed to fetch payments" },
      { status: 500 }
    );
  }
}
