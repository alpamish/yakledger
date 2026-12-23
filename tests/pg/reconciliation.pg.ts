import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { ContractorLedgerEntryType } from "@prisma/client";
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

/**
 * Phase 5 — financial reconciliation on PostgreSQL.
 *
 * Runs one full contractor lifecycle and then proves the derived figures agree
 * with their authoritative rows: claim paid amounts vs. allocations, retention
 * releases vs. RETENTION_RELEASED, advance disbursement/write-off vs. the
 * ledger, wallet balance vs. wallet transactions, and no duplicated financial
 * rows. The concurrency suites assert the same invariants per race; this test
 * checks them across a mixed lifecycle.
 */

const uniq = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

async function ledgerSum(contractorId: string, type?: string): Promise<number> {
  const agg = await db.contractorLedgerEntry.aggregate({
    _sum: { amount: true },
    where: { contractorId, ...(type ? { type: type as ContractorLedgerEntryType } : {}) },
  });
  return r2(agg._sum?.amount ?? 0);
}

async function makeContractor(adminId: string): Promise<string> {
  const contractor = await db.contractor.create({
    data: {
      contractorNumber: `CON-${uniq()}`,
      contractorName: "Reconciliation Contractor",
      fatherName: "F",
      phoneNumber: "0700000888",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  return contractor.id;
}

async function makeContract(contractorId: string, adminId: string): Promise<string> {
  const contract = await db.contractorContract.create({
    data: {
      contractNumber: `CNT-${uniq()}`,
      contractorId,
      title: "Reconciliation contract",
      contractType: "MACHINERY_HIRE",
      value: 100000,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
      retentionPercent: 10,
      createdBy: adminId,
    },
  });
  return contract.id;
}

async function makeClaim(opts: {
  contractorId: string;
  contractId: string;
  gross: number;
  retention: number;
  net: number;
  adminId: string;
}) {
  return db.contractorClaim.create({
    data: {
      claimNumber: `CLM-${uniq()}`,
      contractorId: opts.contractorId,
      contractId: opts.contractId,
      title: "Reconciliation claim",
      periodStart: new Date("2026-02-01"),
      periodEnd: new Date("2026-02-28"),
      grossAmount: opts.gross,
      retentionPercent: 10,
      retentionAmount: opts.retention,
      netAmount: opts.net,
      paidAmount: 0,
      status: "SUBMITTED",
      approvalStatus: "PENDING",
      createdBy: opts.adminId,
    },
  });
}

let adminId: string;

beforeAll(async () => {
  const users = await seedUsers();
  adminId = users.admin.id;
});

describe("PostgreSQL financial reconciliation", () => {
  it("reconciles ledger, allocations, retention, advances and the wallet", async () => {
    const contractorId = await makeContractor(adminId);
    const contractId = await makeContract(contractorId, adminId);

    const wallet = await db.wallet.create({
      data: { name: `Recon Cash ${uniq()}`, type: "CASH", currency: "AFN" },
    });
    await db.walletTransaction.create({
      data: { walletId: wallet.id, type: "FUNDING", amount: 5000, createdBy: adminId },
    });

    // Claim 1: approve, pay 400, allocate 300, release 80 retention.
    const claim1 = await makeClaim({
      contractorId,
      contractId,
      gross: 1000,
      retention: 100,
      net: 900,
      adminId,
    });
    await approveAndPostClaim(claim1.id, adminId);

    const payment1 = await recordPayment({
      contractorId,
      amount: 400,
      paymentDate: new Date("2026-03-01"),
      method: "CASH",
      walletId: wallet.id,
      userId: adminId,
    });
    await allocatePayment({
      paymentId: payment1.payment.id,
      allocations: [{ claimId: claim1.id, amount: 300 }],
      userId: adminId,
    });
    await releaseRetention({
      claimId: claim1.id,
      amount: 80,
      date: new Date("2026-04-01"),
      reason: "reconciliation release",
      userId: adminId,
    });

    // Advance 200, then written off.
    const advance = await createAdvance({
      contractorId,
      amount: 200,
      date: new Date("2026-05-01"),
      walletId: wallet.id,
      recoveryPercent: 10,
      userId: adminId,
    });
    await writeOffAdvance({ advanceId: advance.id, reason: "reconciliation write-off", userId: adminId });

    // Claim 2: approve then reverse — must net to zero.
    const claim2 = await makeClaim({
      contractorId,
      contractId,
      gross: 500,
      retention: 50,
      net: 450,
      adminId,
    });
    await approveAndPostClaim(claim2.id, adminId);
    await reverseClaim(claim2.id, adminId, "reconciliation reversal");

    // A payment that is reversed must leave no net cash effect.
    const payment2 = await recordPayment({
      contractorId,
      amount: 150,
      paymentDate: new Date("2026-06-01"),
      method: "BANK_TRANSFER",
      userId: adminId,
    });
    await reversePayment({ paymentId: payment2.payment.id, reason: "reconciliation reversal", userId: adminId });

    // --- Claim paid amount vs. allocations -------------------------------
    const claim1After = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim1.id } });
    const allocated = await db.paymentAllocation.aggregate({
      _sum: { amount: true },
      where: { claimId: claim1.id },
    });
    expect(r2(allocated._sum.amount ?? 0)).toBe(300);
    expect(claim1After.paidAmount).toBe(300);
    expect(claim1After.paidAmount).toBeLessThanOrEqual(claim1After.netAmount);

    // --- Claim liability vs. CLAIM_POSTED / CLAIM_REVERSAL --------------
    expect(await ledgerSum(contractorId, "CLAIM_POSTED")).toBe(900 + 450);
    expect(await ledgerSum(contractorId, "CLAIM_REVERSAL")).toBe(-450);
    expect(
      await db.contractorLedgerEntry.count({ where: { claimId: claim1.id, type: "CLAIM_POSTED" } })
    ).toBe(1);
    expect(
      await db.contractorLedgerEntry.count({ where: { claimId: claim2.id, type: "CLAIM_REVERSAL" } })
    ).toBe(1);

    const claim2After = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim2.id } });
    expect(claim2After.status).toBe("VOID");

    // --- Retention vs. RETENTION_HELD / RETENTION_RELEASED --------------
    expect(await ledgerSum(contractorId, "RETENTION_HELD")).toBe(100 + 50);
    // 80 explicit release + 50 released by reversing claim 2.
    expect(await ledgerSum(contractorId, "RETENTION_RELEASED")).toBe(-80 - 50);
    // Only the explicit release creates a RetentionRelease row; reverseClaim
    // writes the compensating ledger entry directly.
    const released = await db.retentionRelease.aggregate({
      _sum: { amount: true },
      where: { claimId: claim1.id },
    });
    expect(r2(released._sum.amount ?? 0)).toBe(80);

    // --- Advances vs. ADVANCE_DISBURSED / WRITE_OFF ---------------------
    const advanceAfter = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    expect(advanceAfter.status).toBe("WRITTEN_OFF");
    expect(advanceAfter.recoveredAmount).toBe(0);
    expect(await ledgerSum(contractorId, "ADVANCE_DISBURSED")).toBe(-200);
    expect(await ledgerSum(contractorId, "WRITE_OFF")).toBe(200);
    expect(
      await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "WRITE_OFF" } })
    ).toBe(1);

    // --- Payments vs. PAYMENT / PAYMENT_REVERSAL ------------------------
    expect(await ledgerSum(contractorId, "PAYMENT")).toBe(-400 - 150);
    expect(await ledgerSum(contractorId, "PAYMENT_REVERSAL")).toBe(150);
    const payment2After = await db.contractorPayment.findUniqueOrThrow({
      where: { id: payment2.payment.id },
    });
    expect(payment2After.status).toBe("REVERSED");
    expect(
      await db.contractorLedgerEntry.count({
        where: { paymentId: payment2.payment.id, type: "PAYMENT_REVERSAL" },
      })
    ).toBe(1);

    // --- Total ledger: 900 + 100 − 80 − 400 − 200 + 200 = 520 -----------
    expect(await ledgerSum(contractorId)).toBe(520);

    // --- Wallet balance is authoritative from its transactions ----------
    const walletAfter = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    const walletTx = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId: wallet.id },
    });
    const walletNet = r2(walletTx._sum.amount ?? 0);
    expect(r2(walletAfter.balance)).toBe(walletNet);
    // funding 5000 − payment 400 − advance 200; the reversed payment was a
    // bank transfer and never touched cash.
    expect(walletNet).toBe(4400);

    // --- No duplicated accounting/expense rows --------------------------
    // One expense per payment (2). The advance creates its own expense but
    // links via expenseId, not paidToContractorId.
    expect(
      await db.expense.count({ where: { paidToContractorId: contractorId } })
    ).toBe(2);
    const advanceExpense = await db.expense.findUnique({
      where: { id: advance.expenseId! },
    });
    expect(advanceExpense?.amount).toBe(200);
    expect(
      await db.contractorLedgerEntry.count({
        where: { contractorId, type: "ADVANCE_DISBURSED" },
      })
    ).toBe(1);
    expect(
      await db.contractorLedgerEntry.count({ where: { contractorId, type: "WRITE_OFF" } })
    ).toBe(1);
    expect(
      await db.contractorLedgerEntry.count({ where: { contractorId, type: "PAYMENT", paymentId: payment1.payment.id } })
    ).toBe(1);
  });
});
