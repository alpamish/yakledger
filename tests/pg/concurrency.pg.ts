// PostgreSQL concurrency and tenant isolation — cross-module invariants.
// Exercises concurrent mutations (payroll, contractor, fuel) under the same
// employee/contractor/machinery lock, and verifies that:
// - exactly one financial mutation posts (postedAt guard, idempotency key).
// - cross-scope access returns 404/empty and produces no side effects.
// - all financial side effects (ledger entries, wallet movements, expense rows)
//   remain consistent under concurrent load.

import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest } from "../helpers";
import {
  generatePayroll,
  approvePayroll,
  recordPayrollPayment,
  revertPayroll,
  updatePayrollLine,
} from "@/services/hr.service";
import {
  approveAndPostClaim,
  releaseRetention,
  createManualClaim,
  createClaimFromTimesheets,
} from "@/services/contractor-claim.service";
import { applySettlementToClaim } from "@/services/machinery-supply.service";
import { reversePayment, recordPayment } from "@/services/contractor-payment.service";
import { createAdvance, writeOffAdvance } from "@/services/contractor-advance.service";
import { reconcilePayrollPaymentsFromExpenses } from "@/services/payroll-reconcile.service";
import { PUT as PUT_ADVANCE } from "@/app/api/contractor-advances/[id]/route";
import {
  createFuelSettlement,
  voidFuelSettlement,
} from "@/services/machinery-charge.service";
import { POST as POST_FUEL } from "@/app/api/fuel-transactions/route";
import { getContainerBalance } from "@/lib/fuel-stock";
import { toMinor } from "@/lib/money";

const ADMIN_ID = "u_admin_api";
let adminToken = "";
beforeAll(async () => {
  const users = await seedUsers();
  adminToken = users.adminToken;
});
let seq = 0;
const uniq = () => `pgconc-${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;

async function makeEmployee() {
  const e = await db.employee.create({
    data: {
      fullName: "Concurrent Test Emp",
      fatherName: "F",
      phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
      jobTitle: "Operator",
      department: "LABOR",
      employmentType: "FULL_TIME",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: ADMIN_ID,
      baseSalaryMinor: toMinor(25000),
      workStartTime: "07:00",
      workEndTime: "18:00",
      breakMinutes: 60,
    },
  });
  return e.id;
}

async function makeSalary(empId: string) {
  await db.salaryHistory.create({
    data: {
      employeeId: empId,
      amountMinor: toMinor(25000),
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });
}

async function makeWallet(funding = 10000) {
  const w = await db.wallet.create({ data: { name: `Conc ${uniq()}`, type: "CASH", currency: "AFN" } });
  await db.walletTransaction.create({ data: { walletId: w.id, type: "FUNDING", amount: funding, createdBy: ADMIN_ID } });
  return w.id;
}

describe("PostgreSQL concurrency invariants", () => {
  it("concurrent payments for the same payroll serialize: only one pays", async () => {
    const empId = await makeEmployee();
    await makeSalary(empId);
    const p = await generatePayroll({ employeeId: empId, periodStart: new Date("2026-06-01"), periodEnd: new Date("2026-06-30"), createdById: ADMIN_ID });
    await approvePayroll(p.payroll.id, ADMIN_ID);
    const payrollRow = await db.payroll.findUniqueOrThrow({
      where: { id: p.payroll.id },
      include: { lines: true },
    });
    const net = payrollRow.lines[0].netPayMinor;

    const results = await Promise.allSettled([
      recordPayrollPayment(p.payroll.id, ADMIN_ID, { paymentMethod: "CASH", amountMinor: net }),
      recordPayrollPayment(p.payroll.id, ADMIN_ID, { paymentMethod: "CASH", amountMinor: net }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const saved = await db.payroll.findUniqueOrThrow({ where: { id: p.payroll.id }, include: { payments: true } });
    expect(saved.totalPaidMinor).toBe(net);
    expect(saved.payments.length).toBe(1);

    const cashOut = await db.cashTransaction.aggregate({
      _sum: { amount: true },
      where: { employeeId: empId, type: "SALARY_PAYMENT" },
    });
    expect(Math.round((cashOut._sum.amount ?? 0) * 100)).toBe(net);
  });

  it("concurrent reverts reverse the payroll accrual exactly once", async () => {
    const empId = await makeEmployee();
    await makeSalary(empId);
    const p = await generatePayroll({
      employeeId: empId,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: ADMIN_ID,
    });
    await approvePayroll(p.payroll.id, ADMIN_ID);

    const results = await Promise.allSettled([
      revertPayroll(p.payroll.id, ADMIN_ID, "duplicate revert"),
      revertPayroll(p.payroll.id, ADMIN_ID, "duplicate revert"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(String(rejected!.reason)).toMatch(/already been reverted|only an unpaid/i);

    const saved = await db.payroll.findUniqueOrThrow({ where: { id: p.payroll.id } });
    expect(saved.status).toBe("DRAFT");
    expect(saved.revertedAt).not.toBeNull();
    expect(
      await db.accountingEntry.count({
        where: { payrollId: p.payroll.id, type: "PAYROLL_REVERSAL" },
      })
    ).toBe(1);
    expect(
      await db.payrollAuditLog.count({
        where: { payrollId: p.payroll.id, action: "REVERTED" },
      })
    ).toBe(1);
  });

  it("a line edit racing a full payment leaves exactly one settled outcome", async () => {
    const empId = await makeEmployee();
    await makeSalary(empId);
    const p = await generatePayroll({
      employeeId: empId,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: ADMIN_ID,
    });
    await approvePayroll(p.payroll.id, ADMIN_ID);
    const payrollRow = await db.payroll.findUniqueOrThrow({
      where: { id: p.payroll.id },
      include: { lines: true },
    });
    const line = payrollRow.lines[0];
    const netBefore = line.netPayMinor;

    const results = await Promise.allSettled([
      updatePayrollLine(line.id, { bonusesMinor: toMinor(500) }, ADMIN_ID),
      recordPayrollPayment(p.payroll.id, ADMIN_ID, {
        paymentMethod: "CASH",
        amountMinor: netBefore,
      }),
    ]);

    // One of them wins the employee lock; the loser must revalidate against
    // the committed state instead of overwriting it.
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(String(result.reason)).toMatch(/cannot be edited|changed during payment/i);
      }
    }

    const saved = await db.payroll.findUniqueOrThrow({
      where: { id: p.payroll.id },
      include: { lines: true, payments: true },
    });
    const paidMinor = saved.payments.reduce((sum, payment) => sum + payment.amountMinor, 0);
    expect(saved.totalPaidMinor).toBe(paidMinor);
    expect(Math.max(saved.lines[0].netPayMinor, 0)).toBeGreaterThanOrEqual(paidMinor);
    if (results[0].status === "fulfilled") {
      expect(saved.lines[0].bonusesMinor).toBe(toMinor(500));
    } else {
      expect(saved.lines[0].bonusesMinor).toBe(0);
    }
  });

  it("concurrent claim approvals post liability exactly once", async () => {
    const contractorId = await db.contractor.create({
      data: { contractorNumber: "CON-" + uniq(), contractorName: "Concur", fatherName: "F", phoneNumber: "0700000899", contractorType: "MACHINERY_CONTRACTOR", createdBy: ADMIN_ID },
    }).then(r => r.id);

    const contractId = await db.contractorContract.create({
      data: { contractNumber: `CNT-${uniq()}`, contractorId, title: "Concur", contractType: "MACHINERY_HIRE", value: 100000, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), retentionPercent: 10, createdBy: ADMIN_ID },
    }).then(r => r.id);

    const claimId = await db.contractorClaim.create({
      data: { claimNumber: `CLM-${uniq()}`, contractorId, contractId, title: "Concur claim", periodStart: new Date("2026-02-01"), periodEnd: new Date("2026-02-28"), grossAmount: 1000, retentionPercent: 10, retentionAmount: 100, netAmount: 900, paidAmount: 0, status: "SUBMITTED", approvalStatus: "PENDING", createdBy: ADMIN_ID },
    }).then(r => r.id);

    const results = await Promise.allSettled([
      approveAndPostClaim(claimId, ADMIN_ID),
      approveAndPostClaim(claimId, ADMIN_ID),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(String(rejected!.reason)).toMatch(/already posted|status POSTED/);

    expect(await db.contractorLedgerEntry.count({ where: { claimId, type: "CLAIM_POSTED" } })).toBe(1);
    expect(await db.contractorLedgerEntry.count({ where: { claimId, type: "RETENTION_HELD" } })).toBe(1);
    const postedClaim = await db.contractorClaim.findUniqueOrThrow({ where: { id: claimId } });
    expect(postedClaim.status).toBe("POSTED");
    expect(postedClaim.postedAt).not.toBeNull();
  });

  it("concurrent payment reversals credit the wallet once", async () => {
    const contractor = await db.contractor.create({
      data: { contractorNumber: "CON-" + uniq(), contractorName: "PayRev", fatherName: "F", phoneNumber: "0700000999", contractorType: "MACHINERY_CONTRACTOR", createdBy: ADMIN_ID },
    });
    const payment = await db.contractorPayment.create({
      data: { paymentNumber: "PAY-" + uniq(), contractorId: contractor.id, amount: 500, paymentDate: new Date("2026-03-01"), method: "CASH", status: "COMPLETED", createdBy: ADMIN_ID },
    });

    const results = await Promise.allSettled([
      reversePayment({ paymentId: payment.id, reason: "dup", userId: ADMIN_ID }),
      reversePayment({ paymentId: payment.id, reason: "dup", userId: ADMIN_ID }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const reversed = await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(reversed.status).toBe("REVERSED");
    expect(await db.contractorLedgerEntry.count({ where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" } })).toBe(1);
  });

  it("concurrent advance disbursements: first posts, second rolls back", async () => {
    const contractorId = await db.contractor.create({
      data: { contractorNumber: "CON-" + uniq(), contractorName: "AdvanceCon", fatherName: "F", phoneNumber: "0700000998", contractorType: "MACHINERY_CONTRACTOR", createdBy: ADMIN_ID },
    }).then(r => r.id);
    const walletId = await makeWallet(1500);

    const results = await Promise.allSettled([
      createAdvance({ contractorId, amount: 1000, date: new Date("2026-04-01"), walletId, recoveryPercent: 10, userId: ADMIN_ID }),
      createAdvance({ contractorId, amount: 1000, date: new Date("2026-04-01"), walletId, recoveryPercent: 10, userId: ADMIN_ID }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
    const advances = await db.contractorAdvance.findMany({ where: { contractorId } });
    expect(advances.length).toBe(1);
  });

  it("two concurrent retention releases do not exceed the held amount", async () => {
    const contractorId = await db.contractor.create({
      data: { contractorNumber: "CON-" + uniq(), contractorName: "RetCon", fatherName: "F", phoneNumber: "0700000997", contractorType: "MACHINERY_CONTRACTOR", createdBy: ADMIN_ID },
    }).then(r => r.id);
    const contractId = await db.contractorContract.create({
      data: { contractNumber: `CNT-${uniq()}`, contractorId, title: "RetCon", contractType: "MACHINERY_HIRE", value: 50000, startDate: new Date("2026-01-01"), endDate: new Date("2026-12-31"), retentionPercent: 20, createdBy: ADMIN_ID },
    }).then(r => r.id);
    const claimId = await db.contractorClaim.create({
      data: { claimNumber: `CLM-${uniq()}`, contractorId, contractId, title: "RetCon claim", periodStart: new Date("2026-03-01"), periodEnd: new Date("2026-03-31"), grossAmount: 5000, retentionPercent: 20, retentionAmount: 1000, netAmount: 4000, paidAmount: 0, status: "SUBMITTED", approvalStatus: "PENDING", createdBy: ADMIN_ID },
    }).then(r => r.id);

    await approveAndPostClaim(claimId, ADMIN_ID);

    const results = await Promise.allSettled([
      releaseRetention({ claimId, amount: 600, date: new Date("2026-04-01"), reason: "first", userId: ADMIN_ID }),
      releaseRetention({ claimId, amount: 600, date: new Date("2026-04-01"), reason: "second", userId: ADMIN_ID }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const released = await db.retentionRelease.findMany({ where: { claimId } });
    expect(released.length).toBe(1);
    expect(released[0].amount).toBe(600);
  });

  it("rejected over-payment rolls back: no payment row, no cash movement, balance intact", async () => {
    const empId = await makeEmployee();
    await makeSalary(empId);
    const p = await generatePayroll({
      employeeId: empId,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: ADMIN_ID,
    });
    await approvePayroll(p.payroll.id, ADMIN_ID);
    const payrollRow = await db.payroll.findUniqueOrThrow({
      where: { id: p.payroll.id },
      include: { lines: true },
    });
    const net = payrollRow.lines[0].netPayMinor;

    // Paying more than the remaining payable must be rejected before any write.
    await expect(
      recordPayrollPayment(p.payroll.id, ADMIN_ID, {
        paymentMethod: "CASH",
        amountMinor: net + 1,
      })
    ).rejects.toThrow(/exceeds/i);

    const saved = await db.payroll.findUniqueOrThrow({
      where: { id: p.payroll.id },
      include: { payments: true },
    });
    expect(saved.totalPaidMinor).toBe(0);
    expect(saved.payments).toHaveLength(0);
    expect(
      await db.cashTransaction.count({
        where: { employeeId: empId, type: "SALARY_PAYMENT" },
      })
    ).toBe(0);
  });

  it("duplicate payment request with the same idempotency key records exactly one payment", async () => {
    const contractor = await db.contractor.create({
      data: {
        contractorNumber: "CON-" + uniq(),
        contractorName: "Idem Pay",
        fatherName: "F",
        phoneNumber: "0700000996",
        contractorType: "MACHINERY_CONTRACTOR",
        createdBy: ADMIN_ID,
      },
    });
    const key = `idem-${uniq()}`;
    const input = {
      contractorId: contractor.id,
      amount: 400,
      paymentDate: new Date("2026-05-01"),
      method: "CASH" as const,
      idempotencyKey: key,
      userId: ADMIN_ID,
    };

    const first = await recordPayment(input);
    const second = await recordPayment(input);

    expect(first.idempotent).toBe(false);
    expect(second.idempotent).toBe(true);
    expect(second.payment.id).toBe(first.payment.id);
    expect(await db.contractorPayment.count({ where: { contractorId: contractor.id } })).toBe(1);
    expect(
      await db.contractorLedgerEntry.count({
        where: { paymentId: first.payment.id, type: "PAYMENT" },
      })
    ).toBe(1);
  });

  it("concurrent settlement creation for one fuel issue yields exactly one settlement", async () => {
    const contractor = await db.contractor.create({
      data: {
        contractorNumber: "CON-" + uniq(),
        contractorName: "Fuel Race",
        fatherName: "F",
        phoneNumber: "0700000995",
        contractorType: "MACHINERY_CONTRACTOR",
        createdBy: ADMIN_ID,
      },
    });
    const machine = await db.machinery.create({
      data: {
        machineryName: `Fuel Race Machine ${uniq()}`,
        machineryType: "DOZER",
        assignedContractorId: contractor.id,
        ownershipType: "CONTRACTOR_OWNED",
        fuelType: "DIESEL",
        createdBy: ADMIN_ID,
      },
    });
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 30,
        unitPrice: 60,
        totalCost: 1800,
        contractorId: contractor.id,
        machineryId: machine.id,
        createdBy: ADMIN_ID,
      },
    });

    const results = await Promise.allSettled([
      createFuelSettlement({
        fuelTransactionId: fuelTx.id,
        machineryId: machine.id,
        contractorId: contractor.id,
        chargeMinor: toMinor(1800),
        userId: ADMIN_ID,
      }),
      createFuelSettlement({
        fuelTransactionId: fuelTx.id,
        machineryId: machine.id,
        contractorId: contractor.id,
        chargeMinor: toMinor(1800),
        userId: ADMIN_ID,
      }),
    ]);

    // Both calls must converge on the single unique settlement: one creates it,
    // the other loses on the unique key and is recovered as an idempotent replay.
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<{ id: string }> => r.status === "fulfilled"
    );
    expect(fulfilled.length).toBe(2);
    const settlementIds = new Set(fulfilled.map((r) => r.value.id));
    expect(settlementIds.size).toBe(1);

    const settlements = await db.supplySettlement.findMany({
      where: { fuelTransactionId: fuelTx.id },
    });
    expect(settlements).toHaveLength(1);
    expect(settlements[0].status).toBe("PENDING");
    expect(settlements[0].amountMinor).toBe(toMinor(1800));
  });

  it("a settlement apply racing a void leaves the draft claim totals consistent", async () => {
    const contractor = await db.contractor.create({
      data: {
        contractorNumber: "CON-" + uniq(),
        contractorName: "Fuel Apply Void Race",
        fatherName: "F",
        phoneNumber: "0700000994",
        contractorType: "MACHINERY_CONTRACTOR",
        createdBy: ADMIN_ID,
      },
    });
    const contract = await db.contractorContract.create({
      data: {
        contractNumber: `CNT-${uniq()}`,
        contractorId: contractor.id,
        title: "Fuel Apply Void Race",
        contractType: "MACHINERY_HIRE",
        value: 50000,
        startDate: new Date("2026-01-01"),
        endDate: new Date("2026-12-31"),
        retentionPercent: 10,
        createdBy: ADMIN_ID,
      },
    });
    const machine = await db.machinery.create({
      data: {
        machineryName: `Fuel Race Machine ${uniq()}`,
        machineryType: "DOZER",
        assignedContractorId: contractor.id,
        ownershipType: "CONTRACTOR_OWNED",
        fuelType: "DIESEL",
        createdBy: ADMIN_ID,
      },
    });
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 20,
        unitPrice: 60,
        totalCost: 1200,
        contractorId: contractor.id,
        machineryId: machine.id,
        createdBy: ADMIN_ID,
      },
    });
    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-${uniq()}`,
        contractorId: contractor.id,
        contractId: contract.id,
        title: "Fuel race claim",
        periodStart: new Date("2026-01-01"),
        periodEnd: new Date("2026-01-31"),
        grossAmount: 5000,
        netAmount: 5000,
        status: "DRAFT",
        createdBy: ADMIN_ID,
      },
    });
    await db.contractorClaimLine.create({
      data: {
        claimId: claim.id,
        description: "Fuel race line",
        quantity: 1,
        rateAmount: 5000,
        amount: 5000,
      },
    });
    const settlement = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId: machine.id,
      contractorId: contractor.id,
      chargeMinor: toMinor(1200),
      userId: ADMIN_ID,
    });

    const results = await Promise.allSettled([
      applySettlementToClaim(settlement.id, claim.id, {
        id: ADMIN_ID,
        role: "ADMIN",
      } as never),
      voidFuelSettlement(fuelTx.id, ADMIN_ID),
    ]);
    // The void must always settle; the apply either wins first or sees the
    // settlement gone.
    expect(results[1].status).toBe("fulfilled");

    const claimAfter = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    const liveDeductions = await db.contractorDeduction.count({
      where: { supplySettlementId: settlement.id },
    });
    const savedSettlement = await db.supplySettlement.findUnique({
      where: { id: settlement.id },
    });
    if (savedSettlement && savedSettlement.status === "APPLIED") {
      // Only reachable if the void did not run; not expected here, but the
      // invariant would still require the claim totals to match the deduction.
      expect(liveDeductions).toBe(1);
      expect(claimAfter.deductionsTotal).toBe(1200);
      expect(claimAfter.netAmount).toBe(3800);
    } else {
      expect(savedSettlement?.status ?? "REVERSED").toBe("REVERSED");
      expect(liveDeductions).toBe(0);
      expect(claimAfter.deductionsTotal).toBe(0);
      expect(claimAfter.netAmount).toBe(5000);
    }
  });

  it("concurrent payroll approvals post the accrual exactly once", async () => {
    const empId = await makeEmployee();
    await makeSalary(empId);
    const p = await generatePayroll({
      employeeId: empId,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: ADMIN_ID,
    });
    expect(p.payroll.status).toBe("DRAFT");

    const results = await Promise.allSettled([
      approvePayroll(p.payroll.id, ADMIN_ID),
      approvePayroll(p.payroll.id, ADMIN_ID),
    ]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);

    const payroll = await db.payroll.findUniqueOrThrow({
      where: { id: p.payroll.id },
      include: { lines: true },
    });
    expect(payroll.status).toBe("APPROVED");
    expect(payroll.approvedAt).not.toBeNull();
    expect(
      await db.accountingEntry.count({
        where: { payrollId: p.payroll.id, type: "PAYROLL_APPROVAL" },
      })
    ).toBe(1);
    expect(
      await db.employeeAuditEvent.count({
        where: { employeeId: empId, action: "PAYROLL_APPROVED" },
      })
    ).toBe(1);
  });

  it("approving an already-approved payroll is an idempotent no-op", async () => {
    const empId = await makeEmployee();
    await makeSalary(empId);
    const p = await generatePayroll({
      employeeId: empId,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: ADMIN_ID,
    });

    await approvePayroll(p.payroll.id, ADMIN_ID);
    const again = await approvePayroll(p.payroll.id, ADMIN_ID);
    expect(again?.status).toBe("APPROVED");

    expect(
      await db.accountingEntry.count({
        where: { payrollId: p.payroll.id, type: "PAYROLL_APPROVAL" },
      })
    ).toBe(1);
    expect(
      await db.employeeAuditEvent.count({
        where: { employeeId: empId, action: "PAYROLL_APPROVED" },
      })
    ).toBe(1);
  });

  it("concurrent payroll generation resolves to the same payroll", async () => {
    const empId = await makeEmployee();
    await makeSalary(empId);
    const params = {
      employeeId: empId,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: ADMIN_ID,
    };

    const results = await Promise.allSettled([
      generatePayroll(params),
      generatePayroll(params),
    ]);
    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof generatePayroll>>> =>
        r.status === "fulfilled"
    );
    expect(fulfilled).toHaveLength(2);
    expect(new Set(fulfilled.map((r) => r.value.payroll.id)).size).toBe(1);
    expect(fulfilled.filter((r) => r.value.created)).toHaveLength(1);
    expect(
      await db.payroll.count({
        where: {
          employeeId: empId,
          periodStart: new Date("2026-06-01"),
          periodEnd: new Date("2026-06-30"),
        },
      })
    ).toBe(1);
  });

  it("concurrent fuel issues cannot overdraw a container", async () => {
    const container = await db.asset.create({
      data: {
        name: `PG Fuel Container ${uniq()}`,
        category: "FUEL",
        purchaseDate: new Date("2026-01-01"),
        purchasePrice: 6000,
        currentValue: 6000,
        fuelType: "DIESEL",
        fuelCapacity: 100,
        isMainContainer: true,
        createdBy: ADMIN_ID,
      },
    });
    await db.fuelTransaction.create({
      data: {
        type: "PURCHASE",
        fuelType: "DIESEL",
        quantity: 100,
        unitPrice: 60,
        totalCost: 6000,
        containerId: container.id,
        date: new Date("2026-08-01"),
        createdBy: ADMIN_ID,
      },
    });

    const issue = () =>
      POST_FUEL(
        buildRequest("/api/fuel-transactions", {
          token: adminToken,
          method: "POST",
          body: {
            type: "ISSUE",
            fuelType: "DIESEL",
            quantity: 80,
            unitPrice: 60,
            totalCost: 4800,
            containerId: container.id,
            date: "2026-08-02",
          },
        })
      );

    const [a, b] = await Promise.all([issue(), issue()]);
    expect([a.status, b.status].sort()).toEqual([201, 400]);

    expect(
      await db.fuelTransaction.count({
        where: { containerId: container.id, type: "ISSUE" },
      })
    ).toBe(1);
    const balance = await getContainerBalance(db, container.id, "DIESEL");
    expect(balance).toBe(20);
    expect(balance).toBeGreaterThanOrEqual(0);
  });

  it("concurrent manual claims for one schedule period bill it exactly once", async () => {
    const contractor = await db.contractor.create({
      data: {
        contractorNumber: `CON-${uniq()}`,
        contractorName: `Schedule race contractor ${uniq()}`,
        fatherName: "F",
        phoneNumber: `07${Math.floor(Math.random() * 1e7)}`,
        contractorType: "STRUCTURAL_CONTRACTOR",
        createdBy: ADMIN_ID,
      },
    });
    const contract = await db.contractorContract.create({
      data: {
        contractNumber: `CNT-${uniq()}`,
        contractorId: contractor.id,
        title: "Schedule race contract",
        contractType: "BUILDING",
        value: 50000,
        startDate: new Date("2026-01-01"),
        endDate: new Date("2026-12-31"),
        retentionPercent: 10,
        createdBy: ADMIN_ID,
      },
    });
    const item = await db.contractScheduleItem.create({
      data: {
        contractId: contract.id,
        dueDate: new Date("2026-09-01"),
        periodLabel: "2026-09",
        amount: 5000,
      },
    });

    const results = await Promise.allSettled([
      createManualClaim({
        contractId: contract.id,
        lines: [],
        scheduleItemIds: [item.id],
        userId: ADMIN_ID,
      }),
      createManualClaim({
        contractId: contract.id,
        lines: [],
        scheduleItemIds: [item.id],
        userId: ADMIN_ID,
      }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.status).toBe("rejected");
    if (rejected?.status === "rejected") {
      expect(String(rejected.reason)).toMatch(/already billed/i);
    }

    const claims = await db.contractorClaim.findMany({
      where: { contractId: contract.id },
    });
    expect(claims).toHaveLength(1);
    const savedItem = await db.contractScheduleItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(savedItem.claimId).toBe(claims[0].id);
  });

  it("concurrent claims for one timesheet bill it exactly once", async () => {
    const contractor = await db.contractor.create({
      data: {
        contractorNumber: `CON-${uniq()}`,
        contractorName: `Timesheet race contractor ${uniq()}`,
        fatherName: "F",
        phoneNumber: `07${Math.floor(Math.random() * 1e7)}`,
        contractorType: "MACHINERY_CONTRACTOR",
        createdBy: ADMIN_ID,
      },
    });
    const contract = await db.contractorContract.create({
      data: {
        contractNumber: `CNT-${uniq()}`,
        contractorId: contractor.id,
        title: "Timesheet race contract",
        contractType: "MACHINERY_HIRE",
        value: 50000,
        startDate: new Date("2026-01-01"),
        endDate: new Date("2026-12-31"),
        retentionPercent: 10,
        createdBy: ADMIN_ID,
      },
    });
    const timesheet = await db.timesheet.create({
      data: {
        contractorId: contractor.id,
        contractId: contract.id,
        rateLabel: "HOUR",
        rateAmount: 150,
        date: new Date("2026-09-01"),
        totalHours: 8,
        approvalStatus: "APPROVED",
        approvedBy: ADMIN_ID,
        approvedAt: new Date(),
        createdBy: ADMIN_ID,
      },
    });

    const results = await Promise.allSettled([
      createClaimFromTimesheets({
        contractId: contract.id,
        timesheetIds: [timesheet.id],
        userId: ADMIN_ID,
      }),
      createClaimFromTimesheets({
        contractId: contract.id,
        timesheetIds: [timesheet.id],
        userId: ADMIN_ID,
      }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.status).toBe("rejected");
    if (rejected?.status === "rejected") {
      expect(String(rejected.reason)).toMatch(/already claimed/i);
    }

    const claims = await db.contractorClaim.findMany({
      where: { contractId: contract.id },
    });
    expect(claims).toHaveLength(1);
    expect(
      await db.contractorClaimLine.count({
        where: { timesheetId: timesheet.id },
      })
    ).toBe(1);
  });

  it("payroll reconciliation racing a payment never overwrites the payment", async () => {
    const empId = await makeEmployee();
    await makeSalary(empId);
    const p = await generatePayroll({
      employeeId: empId,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: ADMIN_ID,
    });
    await approvePayroll(p.payroll.id, ADMIN_ID);
    const employee = await db.employee.findUniqueOrThrow({ where: { id: empId } });
    await db.expense.create({
      data: {
        title: "Salary payment",
        category: "SALARY",
        amount: 10_000,
        paymentMethod: "CASH",
        paidTo: employee.fullName,
        paidBy: "Admin",
        expenseDate: new Date("2026-06-30"),
        createdBy: ADMIN_ID,
        approvalStatus: "APPROVED",
        payrollId: p.payroll.id,
      },
    });

    const [reconcile, payment] = await Promise.allSettled([
      reconcilePayrollPaymentsFromExpenses({ payrollIds: [p.payroll.id] }),
      recordPayrollPayment(p.payroll.id, ADMIN_ID, {
        paymentMethod: "CASH",
        amountMinor: 1_500_000,
      }),
    ]);
    expect(reconcile.status).toBe("fulfilled");

    const saved = await db.payroll.findUniqueOrThrow({
      where: { id: p.payroll.id },
      include: { payments: true },
    });
    if (payment.status === "fulfilled") {
      // The payment committed: reconciliation must not overwrite it with the
      // smaller stale expense snapshot.
      expect(saved.payments).toHaveLength(1);
      expect(saved.totalPaidMinor).toBeGreaterThanOrEqual(1_500_000);
    } else {
      // Reconciliation committed first; the stale payment is rejected instead
      // of double-posting or overwriting the reconciled amount.
      expect(String(payment.reason)).toMatch(/changed during payment/i);
      expect(saved.payments).toHaveLength(0);
      expect(saved.totalPaidMinor).toBe(1_000_000);
    }
    expect(["PARTIALLY_PAID", "PAID"]).toContain(saved.status);
  });

  it("advance edit racing a write-off never edits after write-off", async () => {
    const contractor = await db.contractor.create({
      data: {
        contractorNumber: `CON-${uniq()}`,
        contractorName: `Advance race contractor ${uniq()}`,
        fatherName: "F",
        phoneNumber: `07${Math.floor(Math.random() * 1e7)}`,
        contractorType: "MACHINERY_CONTRACTOR",
        createdBy: ADMIN_ID,
      },
    });
    const advance = await createAdvance({
      contractorId: contractor.id,
      amount: 1000,
      date: new Date("2026-09-01"),
      userId: ADMIN_ID,
    });

    const [putResult, writeOffResult] = await Promise.allSettled([
      PUT_ADVANCE(
        buildRequest(`/api/contractor-advances/${advance.id}`, {
          token: adminToken,
          method: "PUT",
          body: { notes: "race edit", recoveryPercent: 50 },
        }),
        { params: Promise.resolve({ id: advance.id }) }
      ),
      writeOffAdvance({
        advanceId: advance.id,
        reason: "race write-off",
        userId: ADMIN_ID,
      }),
    ]);

    expect(putResult.status).toBe("fulfilled");
    expect(writeOffResult.status).toBe("fulfilled");
    const putStatus = putResult.status === "fulfilled" ? putResult.value.status : 0;
    expect([200, 409]).toContain(putStatus);

    const saved = await db.contractorAdvance.findUniqueOrThrow({
      where: { id: advance.id },
    });
    expect(saved.status).toBe("WRITTEN_OFF");
    if (putStatus === 409) {
      expect(saved.notes).toBeNull();
      expect(saved.recoveryPercent).toBeNull();
    } else {
      expect(saved.notes).toBe("race edit");
    }
    expect(
      await db.contractorLedgerEntry.count({
        where: { advanceId: advance.id, type: "WRITE_OFF" },
      })
    ).toBe(1);
  });
});
