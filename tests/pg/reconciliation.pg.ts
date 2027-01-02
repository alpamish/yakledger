import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { db } from "@/lib/db";
import { ContractorLedgerEntryType } from "@prisma/client";
import { toMinor } from "@/lib/money";
import { loanService } from "@/services/loan.service";
import { generatePayroll, approvePayroll, recordPayrollPayment } from "@/services/hr.service";
import { reconcileOperationalSubledgers } from "@/services/operational-reconciliation.service";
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
import { createUnit, createCategory, createWarehouse, createItem } from "@/services/inventory.service";
import {
  postReceipt,
  postIssue,
  reverseStockTransaction,
} from "@/services/stock-transaction.service";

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
let reconciliationContractorId: string;

beforeAll(async () => {
  const users = await seedUsers();
  adminId = users.admin.id;
});

describe("PostgreSQL financial reconciliation", () => {
  it("reconciles ledger, allocations, retention, advances and the wallet", async () => {
    const contractorId = await makeContractor(adminId);
    reconciliationContractorId = contractorId;
    const contractId = await makeContract(contractorId, adminId);

    const wallet = await db.wallet.create({
      data: { name: `Recon Cash ${uniq()}`, type: "CASH", currency: "AFN" },
    });
    await db.walletTransaction.create({
      data: { walletId: wallet.id, type: "FUNDING", amount: 5000, createdBy: adminId },
    });

    // Advance 200 is available for FIFO recovery against the following claims.
    const advance = await createAdvance({
      contractorId,
      amount: 200,
      date: new Date("2026-05-01"),
      walletId: wallet.id,
      recoveryPercent: 10,
      userId: adminId,
      authorize: async () => true,
    });

    // Claim 1: recover 90 from the advance, pay 400, allocate 300, release 80 retention.
    const claim1 = await makeClaim({
      contractorId,
      contractId,
      gross: 1000,
      retention: 100,
      net: 900,
      adminId,
    });
    await approveAndPostClaim(claim1.id, adminId);

    const claim1AfterPosting = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim1.id } });
    const advanceAfterClaim1 = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    const claim1Recovery = await db.advanceRecovery.aggregate({
      _sum: { amount: true },
      where: { claimId: claim1.id, advanceId: advance.id },
    });
    expect(r2(claim1AfterPosting.advanceRecoveryTotal)).toBe(90);
    expect(r2(claim1Recovery._sum.amount ?? 0)).toBe(90);
    expect(r2(advanceAfterClaim1.recoveredAmount)).toBe(90);

    const payment1 = await recordPayment({
      contractorId,
      amount: 400,
      paymentDate: new Date("2026-03-01"),
      method: "CASH",
      walletId: wallet.id,
      userId: adminId,
      authorize: async () => true,
    });
    await allocatePayment({
      paymentId: payment1.payment.id,
      allocations: [{ claimId: claim1.id, amount: 300 }],
      userId: adminId,
      authorize: async () => true,
    });
    await releaseRetention({
      claimId: claim1.id,
      amount: 80,
      date: new Date("2026-04-01"),
      reason: "reconciliation release",
      userId: adminId,
    });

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
    await expect(
      releaseRetention({
        claimId: claim2.id,
        amount: 1,
        date: new Date("2026-04-02"),
        reason: "must not pay retention on a void claim",
        userId: adminId,
      })
    ).rejects.toThrow("Retention cannot be released on a voided claim");

    const claim2AfterReverse = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim2.id } });
    const advanceAfterClaim2Reverse = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    const claim2RecoveryCount = await db.advanceRecovery.count({ where: { claimId: claim2.id } });
    expect(claim2AfterReverse.advanceRecoveryTotal).toBe(0);
    expect(claim2RecoveryCount).toBe(0);
    // Reversing claim 2 restores its 45 recovery; claim 1's 90 remains.
    expect(r2(advanceAfterClaim2Reverse.recoveredAmount)).toBe(90);

    await writeOffAdvance({ advanceId: advance.id, reason: "reconciliation write-off", userId: adminId, authorize: async () => true });

    // A payment that is reversed must leave no net cash effect.
    const payment2 = await recordPayment({
      contractorId,
      amount: 150,
      paymentDate: new Date("2026-06-01"),
      method: "BANK_TRANSFER",
      userId: adminId,
      authorize: async () => true,
    });
    await reversePayment({ paymentId: payment2.payment.id, reason: "reconciliation reversal", userId: adminId, authorize: async () => true });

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
    expect(advanceAfter.recoveredAmount).toBe(90);
    expect(await ledgerSum(contractorId, "ADVANCE_DISBURSED")).toBe(-200);
    expect(await ledgerSum(contractorId, "WRITE_OFF")).toBe(110);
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

    // --- Total ledger includes the 110 remaining advance written off ----
    expect(await ledgerSum(contractorId)).toBe(430);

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

    expect(await reconcileOperationalSubledgers(db, { contractorId })).toEqual([]);

    // Source records and the signed contractor ledger must agree, not merely
    // the cached counters and allocations.
    const writeOffLedgerEntry = await db.contractorLedgerEntry.findFirstOrThrow({
      where: { advanceId: advance.id, type: "WRITE_OFF" },
    });
    await db.contractorLedgerEntry.update({
      where: { id: writeOffLedgerEntry.id },
      data: { amount: 109 },
    });
    const writeOffLedgerDrift = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      writeOffLedgerDrift.some((finding) => finding.code === "CONTRACTOR_ADVANCE_WRITEOFF_LEDGER_MISMATCH")
    ).toBe(true);
    await db.contractorLedgerEntry.update({
      where: { id: writeOffLedgerEntry.id },
      data: { amount: 110 },
    });

    const paymentLedgerEntry = await db.contractorLedgerEntry.findFirstOrThrow({
      where: { paymentId: payment1.payment.id, type: "PAYMENT" },
    });
    await db.contractorLedgerEntry.update({
      where: { id: paymentLedgerEntry.id },
      data: { amount: -399 },
    });
    const paymentLedgerDrift = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      paymentLedgerDrift.some((finding) => finding.code === "CONTRACTOR_PAYMENT_LEDGER_MISMATCH")
    ).toBe(true);
    await db.contractorLedgerEntry.update({
      where: { id: paymentLedgerEntry.id },
      data: { amount: -400 },
    });
    expect(await reconcileOperationalSubledgers(db, { contractorId })).toEqual([]);

    // Recovery markers are zero-value audit events, but each active source
    // recovery must still map to exactly one marker for the same claim/advance.
    const recoveryMarker = await db.contractorLedgerEntry.findFirstOrThrow({
      where: { advanceId: advance.id, claimId: claim1.id, type: "ADVANCE_RECOVERY" },
    });
    await db.contractorLedgerEntry.update({
      where: { id: recoveryMarker.id },
      data: { amount: 1 },
    });
    const recoveryMarkerAmountDrift = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      recoveryMarkerAmountDrift.some(
        (finding) => finding.code === "CONTRACTOR_ADVANCE_RECOVERY_LEDGER_AMOUNT_MISMATCH" ||
          finding.code === "CONTRACTOR_CLAIM_ADVANCE_RECOVERY_LEDGER_AMOUNT_MISMATCH"
      )
    ).toBe(true);
    await db.contractorLedgerEntry.update({
      where: { id: recoveryMarker.id },
      data: { amount: 0 },
    });

    const duplicateRecoveryMarker = await db.contractorLedgerEntry.create({
      data: {
        contractorId,
        contractId,
        claimId: claim1.id,
        advanceId: advance.id,
        type: "ADVANCE_RECOVERY",
        amount: 0,
        balanceAfter: recoveryMarker.balanceAfter,
        reference: "deliberate duplicate recovery marker",
        occurredAt: new Date("2026-05-02"),
        createdBy: adminId,
      },
    });
    const duplicateRecoveryDrift = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      duplicateRecoveryDrift.some(
        (finding) => finding.code === "CONTRACTOR_ADVANCE_RECOVERY_LEDGER_COUNT_MISMATCH" ||
          finding.code === "CONTRACTOR_CLAIM_ADVANCE_RECOVERY_LEDGER_COUNT_MISMATCH"
      )
    ).toBe(true);
    await db.contractorLedgerEntry.delete({ where: { id: duplicateRecoveryMarker.id } });

    const retentionRelease = await db.retentionRelease.findFirstOrThrow({
      where: { claimId: claim1.id },
    });
    const retentionLedgerEntry = await db.contractorLedgerEntry.findFirstOrThrow({
      where: { retentionReleaseId: retentionRelease.id, type: "RETENTION_RELEASED" },
    });
    await db.contractorLedgerEntry.update({
      where: { id: retentionLedgerEntry.id },
      data: { amount: -79 },
    });
    const retentionReleaseDrift = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      retentionReleaseDrift.some(
        (finding) => finding.code === "CONTRACTOR_RETENTION_RELEASE_LEDGER_MISMATCH"
      )
    ).toBe(true);
    await db.contractorLedgerEntry.update({
      where: { id: retentionLedgerEntry.id },
      data: { amount: -80 },
    });
    expect(await reconcileOperationalSubledgers(db, { contractorId })).toEqual([]);

    // Source rows themselves must be valid, even if the signed ledger happens
    // to mirror a corrupted source amount.
    await db.retentionRelease.update({
      where: { id: retentionRelease.id },
      data: { amount: 101 },
    });
    const overReleasedRetention = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      overReleasedRetention.some((finding) => finding.code === "CONTRACTOR_RETENTION_RELEASE_EXCEEDS_HELD")
    ).toBe(true);
    await db.retentionRelease.update({
      where: { id: retentionRelease.id },
      data: { amount: 80 },
    });

    await db.retentionRelease.update({
      where: { id: retentionRelease.id },
      data: { amount: -1 },
    });
    const invalidRetentionSource = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      invalidRetentionSource.some((finding) => finding.code === "CONTRACTOR_RETENTION_RELEASE_INVALID_AMOUNT")
    ).toBe(true);
    await db.retentionRelease.update({
      where: { id: retentionRelease.id },
      data: { amount: 80 },
    });

    const advanceRecovery = await db.advanceRecovery.findFirstOrThrow({
      where: { advanceId: advance.id, claimId: claim1.id },
    });
    await db.advanceRecovery.update({
      where: { id: advanceRecovery.id },
      data: { amount: -1 },
    });
    const invalidRecoverySource = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      invalidRecoverySource.some((finding) => finding.code === "CONTRACTOR_ADVANCE_RECOVERY_INVALID_AMOUNT")
    ).toBe(true);
    await db.advanceRecovery.update({
      where: { id: advanceRecovery.id },
      data: { amount: 90 },
    });
    expect(await reconcileOperationalSubledgers(db, { contractorId })).toEqual([]);

    // A retention payout is a completed cash-out. The claim cannot be reversed
    // while that payout remains active, or its liability would be erased while
    // the contractor keeps the cash.
    const claimWithReleasedRetention = await makeClaim({
      contractorId,
      contractId,
      gross: 200,
      retention: 20,
      net: 180,
      adminId,
    });
    await approveAndPostClaim(claimWithReleasedRetention.id, adminId);
    await releaseRetention({
      claimId: claimWithReleasedRetention.id,
      amount: 5,
      date: new Date("2026-07-01"),
      reason: "partial retention payout",
      userId: adminId,
    });
    await expect(
      reverseClaim(claimWithReleasedRetention.id, adminId, "must not erase paid retention")
    ).rejects.toThrow("A claim with released retention cannot be reversed");
    const claimAfterBlockedReverse = await db.contractorClaim.findUniqueOrThrow({
      where: { id: claimWithReleasedRetention.id },
    });
    expect(claimAfterBlockedReverse.status).toBe("POSTED");
    expect(await reconcileOperationalSubledgers(db, { contractorId })).toEqual([]);

    await db.contractorAdvance.update({
      where: { id: advance.id },
      data: { recoveredAmount: 91 },
    });
    const recoveryDrift = await reconcileOperationalSubledgers(db, { contractorId });
    expect(recoveryDrift.some((finding) => finding.code === "CONTRACTOR_ADVANCE_RECOVERY_MISMATCH")).toBe(true);
    await db.contractorAdvance.update({
      where: { id: advance.id },
      data: { recoveredAmount: 90 },
    });
    expect(await reconcileOperationalSubledgers(db, { contractorId })).toEqual([]);

    const orphanLedgerEntry = await db.contractorLedgerEntry.create({
      data: {
        contractorId,
        type: "PAYMENT",
        amount: -1,
        balanceAfter: 0,
        reference: "orphan ledger source regression",
        occurredAt: new Date("2026-07-02"),
        createdBy: adminId,
        paymentId: "missing-contractor-payment",
      },
    });
    const orphanFindings = await reconcileOperationalSubledgers(db, { contractorId });
    expect(
      orphanFindings.some((finding) => finding.code === "CONTRACTOR_LEDGER_SOURCE_REFERENCE_ORPHAN")
    ).toBe(true);
    await db.contractorLedgerEntry.delete({ where: { id: orphanLedgerEntry.id } });
    expect(await reconcileOperationalSubledgers(db, { contractorId })).toEqual([]);
  });

  it("reconciles payroll payment rows, salary expenses, loan deductions and allocations", async () => {
    const employee = await db.employee.create({
      data: {
        fullName: "Reconciliation Payroll Employee",
        fatherName: "F",
        phoneNumber: `070${Math.floor(Math.random() * 10_000_000).toString().padStart(7, "0")}`,
        jobTitle: "Driver",
        department: "LABOR",
        employmentType: "FULL_TIME",
        hireDate: new Date("2026-01-01"),
        status: "ACTIVE",
        createdBy: adminId,
        baseSalaryMinor: toMinor(25000),
        workStartTime: "07:00",
        workEndTime: "18:00",
        breakMinutes: 60,
      },
    });
    await db.salaryHistory.create({
      data: {
        employeeId: employee.id,
        amountMinor: toMinor(25000),
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });

    const loanActor = await db.user.findUniqueOrThrow({
      where: { id: adminId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        avatar: true,
        status: true,
        authVersion: true,
      },
    });
    const loan = await loanService.create(
      {
        employeeId: employee.id,
        principalMinor: toMinor(3000),
        monthlyInstallmentMinor: toMinor(1000),
        issueDate: new Date("2026-05-01"),
      },
      loanActor
    );

    const { payroll } = await generatePayroll({
      employeeId: employee.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: adminId,
    });
    await approvePayroll(payroll.id, adminId);
    const approved = await db.payroll.findUniqueOrThrow({
      where: { id: payroll.id },
      include: { lines: true },
    });
    const loanAllocations = await db.payrollLoanAllocation.aggregate({
      _sum: { amountMinor: true },
      where: { payrollId: payroll.id },
    });
    const loanAfterPayroll = await db.loan.findUniqueOrThrow({ where: { id: loan.id } });

    expect(approved.lines[0].loanDeductionMinor).toBe(toMinor(1000));
    expect(loanAllocations._sum.amountMinor).toBe(approved.lines[0].loanDeductionMinor);
    expect(loanAfterPayroll.balanceMinor).toBe(toMinor(2000));

    await recordPayrollPayment(payroll.id, adminId, {
      amountMinor: toMinor(5000),
      paymentMethod: "CASH",
    });

    const settled = await db.payroll.findUniqueOrThrow({
      where: { id: payroll.id },
      include: { lines: true },
    });
    const paymentRows = await db.payrollPayment.aggregate({
      _sum: { amountMinor: true },
      where: { payrollId: payroll.id },
    });
    const salaryExpenses = await db.expense.aggregate({
      _sum: { amount: true },
      where: { payrollId: payroll.id, category: "SALARY", approvalStatus: "APPROVED" },
    });

    expect(settled.totalPaidMinor).toBe(toMinor(5000));
    expect(paymentRows._sum.amountMinor).toBe(settled.totalPaidMinor);
    expect(Math.round((salaryExpenses._sum.amount ?? 0) * 100)).toBe(settled.totalPaidMinor);
    expect(settled.status).toBe("PARTIALLY_PAID");

    expect(await reconcileOperationalSubledgers(db, { employeeId: employee.id })).toEqual([]);
    await db.loan.update({ where: { id: loan.id }, data: { balanceMinor: toMinor(1999) } });
    const loanDrift = await reconcileOperationalSubledgers(db, { employeeId: employee.id });
    expect(loanDrift.some((finding) => finding.code === "LOAN_BALANCE_MISMATCH")).toBe(true);
    await db.loan.update({ where: { id: loan.id }, data: { balanceMinor: toMinor(2000) } });

    // CI supplies a separate SELECT-only connection. Exercise the actual CLI
    // against the populated, reconciled lifecycle fixtures, not just an empty DB.
    if (process.env.READ_ONLY_DATABASE_URL) {
      const output = execFileSync(
        "bun",
        [
          "scripts/reconcile-operational-subledgers.ts",
          `--employee=${employee.id}`,
          `--contractor=${reconciliationContractorId}`,
        ],
        {
          encoding: "utf8",
          timeout: 300_000,
          env: { ...process.env, READ_ONLY_DATABASE_URL: process.env.READ_ONLY_DATABASE_URL },
        }
      );
      expect(JSON.parse(output).findingCount).toBe(0);
    }
  });

  it("blocks reversing a claim after its recovered advance has been written off", async () => {
    const contractorId = await makeContractor(adminId);
    const contractId = await makeContract(contractorId, adminId);
    const advance = await createAdvance({
      contractorId,
      amount: 200,
      date: new Date("2026-08-01"),
      recoveryPercent: 10,
      userId: adminId,
      authorize: async () => true,
    });
    const claim = await makeClaim({
      contractorId,
      contractId,
      gross: 1000,
      retention: 0,
      net: 1000,
      adminId,
    });
    await approveAndPostClaim(claim.id, adminId);

    const afterRecovery = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    expect(afterRecovery.recoveredAmount).toBe(100);
    expect(afterRecovery.status).toBe("PARTIALLY_RECOVERED");

    await writeOffAdvance({ advanceId: advance.id, reason: "finalize remaining balance", userId: adminId, authorize: async () => true });
    await expect(
      reverseClaim(claim.id, adminId, "must not undo a written-off recovery")
    ).rejects.toThrow("A claim linked to a written-off advance cannot be reversed");

    const claimAfter = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    const advanceAfter = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    expect(claimAfter.status).toBe("POSTED");
    expect(advanceAfter.status).toBe("WRITTEN_OFF");
    expect(advanceAfter.recoveredAmount).toBe(100);
    expect(await reconcileOperationalSubledgers(db, { contractorId })).toEqual([]);
  });

  it.skipIf(!process.env.READ_ONLY_DATABASE_URL)("runs the inventory reconciliation CLI on a restricted connection", async () => {
    const suffix = uniq();
    const unit = await createUnit({ name: `Reconcile Unit ${suffix}`, precision: 0, isActive: true }, undefined, adminId);
    const category = await createCategory(
      { name: `Reconcile Category ${suffix}`, defaultNature: "CONSUMABLE", sortOrder: 0, isActive: true },
      undefined,
      adminId
    );
    const warehouse = await createWarehouse(
      { name: `Reconcile Warehouse ${suffix}`, warehouseType: "MAIN", isActive: true },
      undefined,
      adminId
    );
    const item = await createItem(
      {
        name: `Reconcile Item ${suffix}`,
        categoryId: category.id,
        nature: "CONSUMABLE",
        trackingMethod: "QUANTITY",
        accountingTreatment: "INVENTORY",
        isBillable: false,
        defaultSettlementMethod: "FREE_COMPANY_SUPPLIED",
        baseUomId: unit.id,
        isActive: true,
      },
      undefined,
      adminId
    );

    let staleItemId: string | null = null;
    try {
      await postReceipt({ itemId: item.id, warehouseId: warehouse.id, quantity: 7, unitCostMinor: 1250 }, adminId);
      const issue = await postIssue({
        itemId: item.id,
        warehouseId: warehouse.id,
        quantity: 2,
        idempotencyKey: `reconcile-issue-${suffix}`,
      }, adminId);
      await reverseStockTransaction(issue.id, "verify reversal replay", adminId);

      // A reversed issue remains in physical history together with its
      // mirrored REVERSAL row; the read-only replay must net both to zero.
      const output = execFileSync(
        "bun",
        ["scripts/reconcile-inventory.ts", `--warehouse=${warehouse.code}`],
        {
          encoding: "utf8",
          timeout: 300_000,
          env: { ...process.env, READ_ONLY_DATABASE_URL: process.env.READ_ONLY_DATABASE_URL },
        }
      );
      expect(output).toContain("No drift — balances match the ledger.");

      const staleItem = await createItem(
        {
          name: `Stale Zero Balance ${suffix}`,
          categoryId: category.id,
          nature: "CONSUMABLE",
          trackingMethod: "QUANTITY",
          accountingTreatment: "INVENTORY",
          isBillable: false,
          defaultSettlementMethod: "FREE_COMPANY_SUPPLIED",
          baseUomId: unit.id,
          isActive: true,
        },
        undefined,
        adminId
      );
      staleItemId = staleItem.id;
      await db.inventoryBalance.create({
        data: {
          itemId: staleItem.id,
          warehouseId: warehouse.id,
          quantity: 0,
          avgUnitCostMinor: 999,
          createdBy: adminId,
        },
      });
      const staleOutput = execFileSync(
        "bun",
        ["scripts/reconcile-inventory.ts", `--warehouse=${warehouse.code}`],
        {
          encoding: "utf8",
          timeout: 300_000,
          env: { ...process.env, READ_ONLY_DATABASE_URL: process.env.READ_ONLY_DATABASE_URL },
        }
      );
      expect(staleOutput).toContain("Drift detected in 1 balance row(s):");
      expect(staleOutput).toContain("stored 0 but no ledger rows");
      const unchanged = await db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId: staleItem.id, warehouseId: warehouse.id } },
      });
      expect(unchanged.avgUnitCostMinor).toBe(999);
      await db.inventoryBalance.delete({ where: { id: unchanged.id } });
      await db.inventoryItem.delete({ where: { id: staleItem.id } });
      staleItemId = null;
    } finally {
      if (staleItemId) {
        await db.inventoryBalance.deleteMany({ where: { itemId: staleItemId } });
        await db.inventoryItem.deleteMany({ where: { id: staleItemId } });
      }
      await db.stockTransaction.deleteMany({ where: { itemId: item.id } });
      await db.inventoryBalance.deleteMany({ where: { itemId: item.id } });
      await db.inventoryItem.delete({ where: { id: item.id } });
      await db.warehouse.delete({ where: { id: warehouse.id } });
      await db.inventoryCategory.delete({ where: { id: category.id } });
      await db.unitOfMeasure.delete({ where: { id: unit.id } });
    }
  });
});
