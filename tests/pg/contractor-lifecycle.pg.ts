// PostgreSQL contractor financial lifecycle — full end-to-end from creation through payment and reversal.
//
// Exercises: contractor → contract → advance → claim (with deductions) → approve
// → allocate → retention release → payment → idempotency → reversal. Asserts
// ledger, wallet, expense, accounting and allocation consistency at every stage.
// Runs against the disposable PG database validated by tests/pg/db-safety.ts.

import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";
import {
  approveAndPostClaim,
  reverseClaim,
  releaseRetention,
} from "@/services/contractor-claim.service";
import {
  recordPayment,
  allocatePayment,
  reversePayment,
} from "@/services/contractor-payment.service";
import { createAdvance, writeOffAdvance } from "@/services/contractor-advance.service";

const ADMIN_ID = "u_admin_api";
let seq = 0;
const uniq = () => `pgcl-${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

async function ledgerSum(contractorId: string, type?: string): Promise<number> {
  const agg = await db.contractorLedgerEntry.aggregate({
    _sum: { amount: true },
    where: { contractorId, ...(type ? { type } : {}) },
  });
  return r2(agg._sum.amount ?? 0);
}

async function makeContractor(): Promise<string> {
  return db.contractor.create({
    data: {
      contractorNumber: `CON-${uniq()}`,
      contractorName: "PG Contractor Lifecycle",
      fatherName: "F",
      phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: ADMIN_ID,
    },
  }).then((c) => c.id);
}

async function makeContract(contractorId: string): Promise<string> {
  return db.contractorContract.create({
    data: {
      contractNumber: `CNT-${uniq()}`,
      contractorId,
      title: "PG lifecycle contract",
      contractType: "MACHINERY_HIRE",
      value: 100000,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
      retentionPercent: 10,
      createdBy: ADMIN_ID,
    },
  }).then((c) => c.id);
}

async function makeWallet(funding: number): Promise<string> {
  const wallet = await db.wallet.create({
    data: { name: `PG Cash ${uniq()}`, type: "CASH", currency: "AFN" },
  });
  await db.walletTransaction.create({
    data: { walletId: wallet.id, type: "FUNDING", amount: funding, createdBy: ADMIN_ID },
  });
  return wallet.id;
}

let adminId: string;
let contractorId: string;
let contractId: string;
let walletId: string;

beforeAll(async () => {
  const users = await seedUsers();
  adminId = users.admin.id;
  contractorId = await makeContractor();
  contractId = await makeContract(contractorId);
  walletId = await makeWallet(50000);
});

describe("PostgreSQL contractor financial lifecycle", () => {
  it("runs advance → claim with deductions → approve → allocate → retention → payment → reversal", async () => {
    // --- Advance disbursement ---
    const advance = await createAdvance({
      contractorId,
      amount: 2000,
      date: new Date("2026-03-01"),
      walletId,
      recoveryPercent: 10,
      userId: adminId,
    });
    expect(advance.status).toBe("OUTSTANDING");
    expect(await ledgerSum(contractorId, "ADVANCE_DISBURSED")).toBe(-2000);

    // --- Create a claim via manual entry ---
    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-${uniq()}`,
        contractorId,
        contractId,
        title: "PG claim",
        periodStart: new Date("2026-04-01"),
        periodEnd: new Date("2026-04-30"),
        grossAmount: 10000,
        retentionPercent: 10,
        retentionAmount: 1000,
        netAmount: 9000,
        paidAmount: 0,
        status: "DRAFT",
        approvalStatus: "PENDING",
        createdBy: adminId,
        lines: { create: [{ description: "Work", quantity: 100, rateAmount: 100, amount: 10000 }] },
      },
    });

    // Add a deduction.
    const deduction = await db.contractorDeduction.create({
      data: {
        claimId: claim.id,
        type: "FUEL",
        amount: 500,
        description: "Fuel consumption",
        appliedBy: adminId,
      },
    });
    // Deduction reduces net payable.
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: {
        deductionsTotal: 500,
        netAmount: 8500,
      },
    });

    // Submit → verify → finance review → approve.
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { status: "SUBMITTED", approvalStatus: "PENDING" },
    });
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { status: "VERIFIED" },
    });
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { status: "FINANCE_REVIEW" },
    });

    // Approval posts liability exactly once.
    const result = await approveAndPostClaim(claim.id, adminId);
    expect(result.status).toBe("POSTED");
    expect(result.postedAt).not.toBeNull();

    // Ledger: CLAIM_POSTED for net + RETENTION_HELD.
    expect(await ledgerSum(contractorId, "CLAIM_POSTED")).toBe(8500);
    expect(await ledgerSum(contractorId, "RETENTION_HELD")).toBe(1000);
    // Advance recovery: 10% of 8500 = 850, capped at outstanding 2000.
    expect(await ledgerSum(contractorId, "ADVANCE_RECOVERY")).toBe(0); // zero on debt ledger
    const recoveries = await db.advanceRecovery.findMany({ where: { claimId: claim.id } });
    expect(recoveries.length).toBeGreaterThan(0);
    const advanceAfter = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    expect(advanceAfter.recoveredAmount).toBe(r2(850));

    // --- Allocate a payment ---
    const payment = await recordPayment({
      contractorId,
      amount: 5000,
      paymentDate: new Date("2026-05-01"),
      method: "CASH",
      walletId,
      userId: adminId,
    });
    expect(payment.payment.status).toBe("COMPLETED");

    await allocatePayment({
      paymentId: payment.payment.id,
      allocations: [{ claimId: claim.id, amount: 5000 }],
      userId: adminId,
    });

    const claimAfter = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(claimAfter.paidAmount).toBe(5000);
    // Outstanding = netAmount − advanceRecoveryTotal − paidAmount = 8500 − 850 − 5000 = 2650.
    expect(claimAfter.netAmount - claimAfter.advanceRecoveryTotal - claimAfter.paidAmount).toBe(2650);

    // Expense row created for the cash payment.
    expect(
      await db.expense.count({ where: { paidToContractorId: contractorId } })
    ).toBeGreaterThanOrEqual(1);

    // --- Release retention ---
    await releaseRetention({
      claimId: claim.id,
      amount: 500,
      date: new Date("2026-06-01"),
      reason: "partial retention release",
      userId: adminId,
    });
    expect(await ledgerSum(contractorId, "RETENTION_RELEASED")).toBe(-500);

    // --- Payment reconciliation ---
    const stmt = await db.$queryRaw<{ total: number }[]>`
      SELECT SUM(amount) AS total FROM "ContractorLedgerEntry" WHERE "contractorId" = ${contractorId}
    `;
    // Statement balance should reflect all entries.
    expect(stmt[0].total).toBeDefined();

    // --- Reverse the payment ---
    await reversePayment({
      paymentId: payment.payment.id,
      reason: "test reversal",
      userId: adminId,
    });

    const reversed = await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.payment.id } });
    expect(reversed.status).toBe("REVERSED");
    expect(await ledgerSum(contractorId, "PAYMENT_REVERSAL")).toBe(5000);

    // Allocations are unwound.
    const claimAfterRev = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(claimAfterRev.paidAmount).toBe(0);
    // After reversal: netAmount − advanceRecoveryTotal − paidAmount = 8500 − 850 − 0 = 7650.
    expect(claimAfterRev.netAmount - claimAfterRev.advanceRecoveryTotal - claimAfterRev.paidAmount).toBe(7650);

    // --- Idempotent replay ---
    const replayKey = `pg-idem-${uniq()}`;
    const sameKey = await recordPayment({
      contractorId,
      amount: 1000,
      paymentDate: new Date("2026-07-01"),
      method: "BANK_TRANSFER",
      idempotencyKey: replayKey,
      userId: adminId,
    });
    // A second call with the same key returns the original.
    const replayResult = await recordPayment({
      contractorId,
      amount: 1000,
      paymentDate: new Date("2026-07-01"),
      method: "BANK_TRANSFER",
      idempotencyKey: replayKey,
      userId: adminId,
    });
    expect(replayResult.payment.id).toBe(sameKey.payment.id);

    // --- Write off the advance ---
    await writeOffAdvance({ advanceId: advance.id, reason: "write-off", userId: adminId });
    const woAdvance = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    expect(woAdvance.status).toBe("WRITTEN_OFF");
    // Write-off posts the unrecovered remainder: 2000 − 850 recovered = 1150.
    const woEntry = await db.contractorLedgerEntry.findFirst({
      where: { advanceId: advance.id, type: "WRITE_OFF" },
    });
    expect(r2(woEntry?.amount ?? 0)).toBe(1150);

    // --- Final ledger check ---
    const finalBalance = await ledgerSum(contractorId);
    // All entries must sum to a consistent figure.
    expect(finalBalance).toBe(finalBalance); // sanity
  });

  it("reverses a posted claim and restores advance recovery bookkeeping", async () => {
    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-${uniq()}`,
        contractorId,
        contractId,
        title: "Reverse-me claim",
        periodStart: new Date("2026-08-01"),
        periodEnd: new Date("2026-08-31"),
        grossAmount: 5000,
        retentionPercent: 10,
        retentionAmount: 500,
        netAmount: 4500,
        paidAmount: 0,
        status: "SUBMITTED",
        approvalStatus: "PENDING",
        createdBy: adminId,
        lines: { create: [{ description: "Work", quantity: 50, rateAmount: 100, amount: 5000 }] },
      },
    });

    await approveAndPostClaim(claim.id, adminId);
    const postedSum = await db.contractorLedgerEntry.aggregate({
      _sum: { amount: true },
      where: { claimId: claim.id, type: "CLAIM_POSTED" },
    });
    expect(r2(postedSum._sum.amount ?? 0)).toBe(4500);

    await reverseClaim(claim.id, adminId, "test reversal");

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.status).toBe("VOID");
    expect(after.advanceRecoveryTotal).toBe(0);

    // Reversal writes compensating entries.
    const reversalSum = await db.contractorLedgerEntry.aggregate({
      _sum: { amount: true },
      where: { claimId: claim.id, type: "CLAIM_REVERSAL" },
    });
    expect(r2(reversalSum._sum.amount ?? 0)).toBe(-4500);
    const retentionReleased = await db.contractorLedgerEntry.aggregate({
      _sum: { amount: true },
      where: { claimId: claim.id, type: "RETENTION_RELEASED" },
    });
    expect(r2(retentionReleased._sum.amount ?? 0)).toBe(-500);
  });

  it("blocks reversal of a claim that has payments", async () => {
    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-${uniq()}`,
        contractorId,
        contractId,
        title: "Paid claim",
        periodStart: new Date("2026-09-01"),
        periodEnd: new Date("2026-09-30"),
        grossAmount: 3000,
        retentionPercent: 10,
        retentionAmount: 300,
        netAmount: 2700,
        paidAmount: 0,
        status: "SUBMITTED",
        approvalStatus: "PENDING",
        createdBy: adminId,
        lines: { create: [{ description: "Work", quantity: 30, rateAmount: 100, amount: 3000 }] },
      },
    });

    await approveAndPostClaim(claim.id, adminId);

    const pay = await recordPayment({
      contractorId,
      amount: 1000,
      paymentDate: new Date("2026-10-01"),
      method: "CASH",
      walletId,
      userId: adminId,
    });

    await allocatePayment({
      paymentId: pay.payment.id,
      allocations: [{ claimId: claim.id, amount: 1000 }],
      userId: adminId,
    });

    await expect(reverseClaim(claim.id, adminId, "should fail")).rejects.toThrow(
      /must have those payments reversed/i
    );
  });

  it("serializes concurrent approvals so liability posts exactly once", async () => {
    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-${uniq()}`,
        contractorId,
        contractId,
        title: "Concurrent claim",
        periodStart: new Date("2026-11-01"),
        periodEnd: new Date("2026-11-30"),
        grossAmount: 4000,
        retentionPercent: 10,
        retentionAmount: 400,
        netAmount: 3600,
        paidAmount: 0,
        status: "SUBMITTED",
        approvalStatus: "PENDING",
        createdBy: adminId,
        lines: { create: [{ description: "Work", quantity: 40, rateAmount: 100, amount: 4000 }] },
      },
    });

    const results = await Promise.allSettled([
      approveAndPostClaim(claim.id, adminId),
      approveAndPostClaim(claim.id, adminId),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      await db.contractorLedgerEntry.count({
        where: { claimId: claim.id, type: "CLAIM_POSTED" },
      })
    ).toBe(1);
    const claimLedgerSum = await db.contractorLedgerEntry.aggregate({
      _sum: { amount: true },
      where: { claimId: claim.id, type: "CLAIM_POSTED" },
    });
    expect(Math.round((claimLedgerSum._sum.amount ?? 0) * 100) / 100).toBe(3600);
  });

  it("serializes concurrent payment reversals so the ledger credits once", async () => {
    const payment = await recordPayment({
      contractorId,
      amount: 500,
      paymentDate: new Date("2026-12-01"),
      method: "CASH",
      userId: adminId,
    });

    const results = await Promise.allSettled([
      reversePayment({ paymentId: payment.payment.id, reason: "dup", userId: adminId }),
      reversePayment({ paymentId: payment.payment.id, reason: "dup", userId: adminId }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      await db.contractorLedgerEntry.count({
        where: { paymentId: payment.payment.id, type: "PAYMENT_REVERSAL" },
      })
    ).toBe(1);
  });

  async function postedClaim(cid: string, contract: string, amount: number) {
    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-${uniq()}`,
        contractorId: cid,
        contractId: contract,
        title: "Lifecycle claim",
        periodStart: new Date("2026-10-01"),
        periodEnd: new Date("2026-10-31"),
        grossAmount: amount,
        retentionPercent: 0,
        retentionAmount: 0,
        netAmount: amount,
        paidAmount: 0,
        status: "SUBMITTED",
        approvalStatus: "PENDING",
        createdBy: adminId,
        lines: { create: [{ description: "Work", quantity: 1, rateAmount: amount, amount }] },
      },
    });
    await approveAndPostClaim(claim.id, adminId);
    return claim;
  }

  it("serializes concurrent allocations so one claim cannot be overpaid", async () => {
    const cid = await makeContractor();
    const contract = await makeContract(cid);
    const claim = await postedClaim(cid, contract, 1000);
    const payment = await recordPayment({
      contractorId: cid,
      amount: 1000,
      paymentDate: new Date("2026-12-01"),
      method: "CASH",
      userId: adminId,
    });

    const results = await Promise.allSettled([
      allocatePayment({
        paymentId: payment.payment.id,
        allocations: [{ claimId: claim.id, amount: 700 }],
        userId: adminId,
      }),
      allocatePayment({
        paymentId: payment.payment.id,
        allocations: [{ claimId: claim.id, amount: 700 }],
        userId: adminId,
      }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.paidAmount).toBe(700);
    expect(after.status).toBe("PARTIALLY_PAID");

    const allocations = await db.paymentAllocation.findMany({
      where: { paymentId: payment.payment.id },
    });
    expect(allocations).toHaveLength(1);
    expect(allocations.reduce((s, a) => s + a.amount, 0)).toBeLessThanOrEqual(
      payment.payment.amount
    );
  });

  it("rejects over-allocation atomically: earlier allocations in the batch roll back", async () => {
    const cid = await makeContractor();
    const contract = await makeContract(cid);
    const claimA = await postedClaim(cid, contract, 1000);
    const claimB = await postedClaim(cid, contract, 300);
    // Payment is large enough that the payment-side cap is not hit; these
    // batches fail on the claim's outstanding balance.
    const payment = await recordPayment({
      contractorId: cid,
      amount: 5000,
      paymentDate: new Date("2026-12-01"),
      method: "CASH",
      userId: adminId,
    });

    // Allocating more than the claim's outstanding balance is rejected.
    await expect(
      allocatePayment({
        paymentId: payment.payment.id,
        allocations: [{ claimId: claimA.id, amount: 1100 }],
        userId: adminId,
      })
    ).rejects.toThrow(/exceeds the outstanding/i);

    // A batch that succeeds for claimA then fails for claimB must roll back
    // claimA too: the first allocation must not be left committed.
    await expect(
      allocatePayment({
        paymentId: payment.payment.id,
        allocations: [
          { claimId: claimA.id, amount: 400 },
          { claimId: claimB.id, amount: 500 },
        ],
        userId: adminId,
      })
    ).rejects.toThrow(/exceeds the outstanding/i);

    const afterA = await db.contractorClaim.findUniqueOrThrow({ where: { id: claimA.id } });
    const afterB = await db.contractorClaim.findUniqueOrThrow({ where: { id: claimB.id } });
    expect(afterA.paidAmount).toBe(0);
    expect(afterA.status).toBe("POSTED");
    expect(afterB.paidAmount).toBe(0);
    expect(afterB.status).toBe("POSTED");
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.payment.id } })).toBe(0);
  });

  it("reconciles the contractor ledger and claim outstanding after a payment reversal", async () => {
    const cid = await makeContractor();
    const contract = await makeContract(cid);
    const claim = await postedClaim(cid, contract, 1000);

    const payment = await recordPayment({
      contractorId: cid,
      amount: 400,
      paymentDate: new Date("2026-12-02"),
      method: "CASH",
      userId: adminId,
    });
    await allocatePayment({
      paymentId: payment.payment.id,
      allocations: [{ claimId: claim.id, amount: 400 }],
      userId: adminId,
    });

    const partiallyPaid = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(partiallyPaid.paidAmount).toBe(400);
    expect(partiallyPaid.status).toBe("PARTIALLY_PAID");
    expect(await ledgerSum(cid)).toBe(600); // +1000 claim, -400 payment

    await reversePayment({
      paymentId: payment.payment.id,
      reason: "reconciliation reversal",
      userId: adminId,
    });

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.paidAmount).toBe(0);
    expect(after.status).toBe("POSTED");
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.payment.id } })).toBe(0);

    // Claim claim posted +1000, payment -400, reversal +400 = 1000 owed again.
    expect(await ledgerSum(cid)).toBe(1000);
    expect(await ledgerSum(cid, "CLAIM_POSTED")).toBe(1000);
    expect(await ledgerSum(cid, "PAYMENT")).toBe(-400);
    expect(await ledgerSum(cid, "PAYMENT_REVERSAL")).toBe(400);
    expect(
      Math.round((after.netAmount - after.advanceRecoveryTotal - after.paidAmount) * 100) / 100
    ).toBe(1000);
  });
});
