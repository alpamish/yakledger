import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { PATCH as PATCH_PAYROLL } from "@/app/api/payroll/[id]/route";
import { generatePayroll, recordPayrollPayment } from "@/services/hr.service";
import { companyWalletService } from "@/services/company-wallet.service";
import { buildRequest, seedUsers, type SeedResult, TEST_ADMIN, TEST_USER, TEST_MANAGER } from "../helpers";

let tokens: SeedResult;
let employeeId = "";
let foreignEmployeeId = "";
let payrollId = "";
let lineId = "";
let walletId = "";

beforeAll(async () => {
  tokens = await seedUsers();

  const employee = await db.employee.create({
    data: {
      fullName: "Payroll Wallet Scope Employee",
      fatherName: "Test",
      phoneNumber: "0706666000",
      jobTitle: "Supervisor",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_MANAGER.id,
      baseSalaryMinor: 2500000,
    },
  });
  employeeId = employee.id;

  const foreignEmployee = await db.employee.create({
    data: {
      fullName: "Foreign Wallet Employee",
      fatherName: "Test",
      phoneNumber: "0706666001",
      jobTitle: "Worker",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: TEST_ADMIN.id,
    },
  });
  foreignEmployeeId = foreignEmployee.id;

  await db.salaryHistory.create({
    data: {
      employeeId,
      amountMinor: 2500000,
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });

  const generated = await generatePayroll({
    employeeId,
    periodStart: new Date("2026-12-01"),
    periodEnd: new Date("2026-12-31"),
    createdById: TEST_MANAGER.id,
  });
  payrollId = generated.payroll.id;
  lineId = generated.payroll.lines[0].id;

  const wallet = await db.wallet.create({
    data: {
      name: "Foreign Employee Restricted Wallet",
      employees: { create: { employeeId: foreignEmployeeId } },
    },
  });
  walletId = wallet.id;
});

afterAll(async () => {
  const employeeIds = [employeeId, foreignEmployeeId].filter(Boolean);
  // Payroll payments create CashTransaction rows whose employee FK is
  // restrictive; clear them before deleting the employees.
  if (employeeIds.length > 0) {
    await db.cashTransaction.deleteMany({ where: { employeeId: { in: employeeIds } } });
  }
  if (payrollId) await db.payroll.deleteMany({ where: { id: payrollId } });
  if (walletId) await db.wallet.deleteMany({ where: { id: walletId } });
  if (employeeId) {
    await db.salaryHistory.deleteMany({ where: { employeeId } });
    await db.employee.deleteMany({ where: { id: employeeId } });
  }
  if (foreignEmployeeId) await db.employee.deleteMany({ where: { id: foreignEmployeeId } });
});

describe("PATCH /api/payroll/[id] wallet employee scope", () => {
  it("rejects a wallet assigned exclusively to an inaccessible employee", async () => {
    const response = await PATCH_PAYROLL(
      buildRequest(`/api/payroll/${payrollId}`, {
        token: tokens.managerToken,
        method: "PATCH",
        body: { lineId, walletId },
      }),
      { params: Promise.resolve({ id: payrollId }) }
    );
    expect(response.status).toBe(404);
    const unchanged = await db.payroll.findUniqueOrThrow({ where: { id: payrollId } });
    expect(unchanged.walletId).toBeNull();
  });
});


describe("payroll wallet authorization revalidation", () => {
  it("rejects a wallet assigned to a different employee inside the transaction", async () => {
    const allowed = await db.$transaction((tx) =>
      companyWalletService.hasPayrollPaymentAccess(
        tx,
        walletId,
        TEST_USER.id,
        TEST_USER.role,
        employeeId
      )
    );
    expect(allowed).toBe(false);
  });
});


describe("concurrent payroll payment serialization", () => {
  it("prevents two requests from posting against the same stale payroll balance", async () => {
    await db.payroll.update({
      where: { id: payrollId },
      data: {
        status: "APPROVED",
        totalPaidMinor: 0,
        lines: {
          update: {
            where: { id: lineId },
            data: { netPayMinor: 10000, netPayableMinor: 10000, paymentStatus: "UNPAID" },
          },
        },
      },
    });

    const attempts = await Promise.allSettled([
      recordPayrollPayment(payrollId, TEST_MANAGER.id, {
        amountMinor: 10000,
        paymentMethod: "CASH",
        actorRole: "MANAGER",
      }),
      recordPayrollPayment(payrollId, TEST_MANAGER.id, {
        amountMinor: 10000,
        paymentMethod: "CASH",
        actorRole: "MANAGER",
      }),
    ]);

    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    const rejected = attempts.find((attempt) => attempt.status === "rejected");
    expect(rejected?.status).toBe("rejected");
    if (rejected?.status === "rejected") {
      expect(String(rejected.reason)).toMatch(/changed during payment|retry the payment|already fully paid/i);
    }

    const saved = await db.payroll.findUniqueOrThrow({
      where: { id: payrollId },
      include: { payments: true },
    });
    expect(saved.totalPaidMinor).toBe(10000);
    expect(saved.payments.reduce((sum, payment) => sum + payment.amountMinor, 0)).toBe(10000);
  });
});
