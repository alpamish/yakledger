import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { ContractType, ClaimStatus, ContractorLedgerEntryType } from "@prisma/client";
import { seedUsers, buildRequest } from "../helpers";
import { PUT as PUT_TIMESHEET, DELETE as DELETE_TIMESHEET } from "@/app/api/timesheets/[id]/route";
import {
  approveAndPostClaim,
  createClaimFromTimesheets,
  createManualClaim,
  addDeduction,
  submitClaim,
  reverseClaim,
  releaseRetention,
  voidClaim,
} from "@/services/contractor-claim.service";
import {
  allocatePayment,
  reversePayment,
  recordPayment,
} from "@/services/contractor-payment.service";
import { createAdvance, writeOffAdvance } from "@/services/contractor-advance.service";
import { changeLifecycle } from "@/services/contractor-lifecycle.service";
import { companyWalletService } from "@/services/company-wallet.service";

let users: Awaited<ReturnType<typeof seedUsers>>;
let seq = 0;
const uniq = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;

async function makeContractor(): Promise<string> {
  const contractor = await db.contractor.create({
    data: {
      contractorNumber: `CON-${uniq()}`,
      contractorName: "Concurrency Contractor",
      fatherName: "F",
      phoneNumber: "0700000999",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: users.admin.id,
    },
  });
  return contractor.id;
}

async function makeContract(contractorId: string, contractType: ContractType = ContractType.MACHINERY_HIRE): Promise<string> {
  const contract = await db.contractorContract.create({
    data: {
      contractNumber: `CNT-${uniq()}`,
      contractorId,
      title: "Concurrency contract",
      contractType,
      value: 100000,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
      retentionPercent: 10,
      createdBy: users.admin.id,
    },
  });
  return contract.id;
}

async function makeClaim(opts: {
  contractorId: string;
  contractId: string;
  gross?: number;
  retention?: number;
  net?: number;
  paid?: number;
  status?: ClaimStatus;
  postedAt?: Date | null;
}) {
  return db.contractorClaim.create({
    data: {
      claimNumber: `CLM-${uniq()}`,
      contractorId: opts.contractorId,
      contractId: opts.contractId,
      title: "Concurrency claim",
      periodStart: new Date("2026-02-01"),
      periodEnd: new Date("2026-02-28"),
      grossAmount: opts.gross ?? 1000,
      retentionPercent: 10,
      retentionAmount: opts.retention ?? 100,
      netAmount: opts.net ?? 900,
      paidAmount: opts.paid ?? 0,
      status: opts.status ?? ClaimStatus.SUBMITTED,
      approvalStatus: "PENDING",
      postedAt: opts.postedAt ?? null,
      createdBy: users.admin.id,
    },
  });
}

async function ledgerSum(contractorId: string, type?: ContractorLedgerEntryType): Promise<number> {
  const agg = await db.contractorLedgerEntry.aggregate({
    _sum: { amount: true },
    where: { contractorId, ...(type ? { type } : {}) },
  });
  return Math.round((agg._sum?.amount ?? 0) * 100) / 100;
}

async function makeWallet(funding: number): Promise<string> {
  const wallet = await db.wallet.create({
    data: { name: `Conc Cash ${uniq()}`, type: "CASH", currency: "AFN" },
  });
  await db.walletTransaction.create({
    data: { walletId: wallet.id, type: "FUNDING", amount: funding, createdBy: users.admin.id },
  });
  return wallet.id;
}

async function walletNet(walletId: string): Promise<number> {
  const agg = await db.walletTransaction.aggregate({
    _sum: { amount: true },
    where: { walletId },
  });
  return Math.round((agg._sum.amount ?? 0) * 100) / 100;
}

beforeAll(async () => {
  users = await seedUsers();
});

describe("Contractor claim creation and draft mutation concurrency", () => {
  it("competing claims cannot claim the same approved timesheet twice", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const timesheet = await db.timesheet.create({
      data: {
        contractorId, contractId, date: new Date("2026-05-10"),
        totalHours: 8, rateLabel: "HOUR", rateAmount: 100,
        approvalStatus: "APPROVED", createdBy: users.admin.id,
      },
    });
    const create = () => createClaimFromTimesheets({
      contractId, timesheetIds: [timesheet.id], userId: users.admin.id,
    });
    const results = await Promise.allSettled([create(), create()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await db.contractorClaimLine.count({ where: { timesheetId: timesheet.id } })).toBe(1);
    expect(await db.contractorClaim.count({ where: { contractorId } })).toBe(1);
  });

  it("competing manual claims cannot bill one schedule period twice", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId, "BUILDING");
    const scheduleItem = await db.contractScheduleItem.create({
      data: {
        contractId, dueDate: new Date("2026-05-01"),
        periodLabel: "2026-05", amount: 2500,
      },
    });
    const create = () => createManualClaim({
      contractId, lines: [], scheduleItemIds: [scheduleItem.id], userId: users.admin.id,
    });
    const results = await Promise.allSettled([create(), create()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await db.contractorClaim.count({ where: { contractId } })).toBe(1);
    const after = await db.contractScheduleItem.findUniqueOrThrow({ where: { id: scheduleItem.id } });
    expect(after.claimId).toBeTruthy();
    expect(await db.contractorClaimLine.count({
      where: { claimId: after.claimId!, description: { contains: "2026-05" } },
    })).toBe(1);
  });

  it("draft deduction racing submission is serialized and preserves posted totals", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const timesheet = await db.timesheet.create({
      data: {
        contractorId, contractId, date: new Date("2026-05-11"),
        totalHours: 10, rateLabel: "HOUR", rateAmount: 100,
        approvalStatus: "APPROVED", createdBy: users.admin.id,
      },
    });
    const claim = await createClaimFromTimesheets({
      contractId, timesheetIds: [timesheet.id], userId: users.admin.id,
    });
    const results = await Promise.allSettled([
      addDeduction({
        claimId: claim.id, type: "PENALTY", description: "Concurrency test",
        amount: 100, userId: users.admin.id,
      }),
      submitClaim(claim.id, users.admin.id),
    ]);
    // Submission always succeeds. The deduction either commits before it
    // (and is included) or observes SUBMITTED and is rejected.
    expect(results[1].status).toBe("fulfilled");
    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.status).toBe("SUBMITTED");
    const deductionCount = await db.contractorDeduction.count({ where: { claimId: claim.id } });
    if (deductionCount === 1) {
      expect(results[0].status).toBe("fulfilled");
      expect(after.netAmount).toBe(800);
      expect(after.deductionsTotal).toBe(100);
    } else {
      expect(results[0].status).toBe("rejected");
      expect(after.netAmount).toBe(900);
      expect(after.deductionsTotal).toBe(0);
    }
  });
});

describe("Claimed timesheet immutability", () => {
  it("rejects editing and deleting a timesheet already included in a non-void claim", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const timesheet = await db.timesheet.create({
      data: {
        contractorId, contractId, date: new Date("2026-05-12"),
        totalHours: 8, rateLabel: "HOUR", rateAmount: 100,
        approvalStatus: "APPROVED", createdBy: users.admin.id,
      },
    });
    await createClaimFromTimesheets({
      contractId, timesheetIds: [timesheet.id], userId: users.admin.id,
    });

    const update = await PUT_TIMESHEET(
      buildRequest(`/api/timesheets/${timesheet.id}`, {
        token: users.adminToken, method: "PUT", body: { notes: "attempted edit" },
      }),
      { params: Promise.resolve({ id: timesheet.id }) }
    );
    expect(update.status).toBe(409);
    expect((await db.timesheet.findUniqueOrThrow({ where: { id: timesheet.id } })).notes).toBeNull();

    const remove = await DELETE_TIMESHEET(
      buildRequest(`/api/timesheets/${timesheet.id}`, {
        token: users.adminToken, method: "DELETE",
      }),
      { params: Promise.resolve({ id: timesheet.id }) }
    );
    expect(remove.status).toBe(409);
    expect(await db.timesheet.findUnique({ where: { id: timesheet.id } })).not.toBeNull();
  });
});

describe("Contractor financial concurrency", () => {
  it("two concurrent claim approvals post the liability exactly once", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const claim = await makeClaim({ contractorId, contractId });

    const results = await Promise.allSettled([
      approveAndPostClaim(claim.id, users.admin.id),
      approveAndPostClaim(claim.id, users.admin.id),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected"
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    // The loser is refused by one of the two idempotency guards: the status
    // check (POSTED) or the postedAt check.
    expect(String(rejected[0].reason)).toMatch(/already posted|status POSTED/);

    // Ledger posted once: net 900 + retention held 100 = gross 1000.
    expect(await ledgerSum(contractorId, "CLAIM_POSTED")).toBe(900);
    expect(await ledgerSum(contractorId, "RETENTION_HELD")).toBe(100);
    expect(await ledgerSum(contractorId)).toBe(1000);
    expect(
      await db.contractorLedgerEntry.count({
        where: { claimId: claim.id, type: "CLAIM_POSTED" },
      })
    ).toBe(1);

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.status).toBe("POSTED");
    expect(after.postedAt).not.toBeNull();
  });

  it("two concurrent claim reversals never write a second compensating entry", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const claim = await makeClaim({ contractorId, contractId });
    await approveAndPostClaim(claim.id, users.admin.id);

    const results = await Promise.allSettled([
      reverseClaim(claim.id, users.admin.id, "duplicate reversal"),
      reverseClaim(claim.id, users.admin.id, "duplicate reversal"),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      await db.contractorLedgerEntry.count({
        where: { claimId: claim.id, type: "CLAIM_REVERSAL" },
      })
    ).toBe(1);
    expect(
      await db.contractorLedgerEntry.count({
        where: { claimId: claim.id, type: "RETENTION_RELEASED" },
      })
    ).toBe(1);

    // Net ledger back to zero (CLAIM_POSTED + RETENTION_HELD + their reversals).
    expect(await ledgerSum(contractorId)).toBe(0);

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.status).toBe("VOID");
    expect(after.advanceRecoveryTotal).toBe(0);
  });

  it("two concurrent payment reversals credit the wallet and ledger once", async () => {
    const contractorId = await makeContractor();
    const wallet = await companyWalletService.create({
      name: `Concurrent payment reversal wallet ${uniq()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance: 1000,
      createdBy: users.admin.id,
    });
    const recorded = await recordPayment({
      contractorId,
      amount: 500,
      paymentDate: new Date("2026-03-01"),
      method: "CASH",
      walletId: wallet.id,
      userId: users.admin.id,
      authorize: async () => true,
    });
    const payment = recorded.payment;
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(500);

    const results = await Promise.allSettled([
      reversePayment({ paymentId: payment.id, reason: "dup", userId: users.admin.id, authorize: async () => true }),
      reversePayment({ paymentId: payment.id, reason: "dup", userId: users.admin.id, authorize: async () => true }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      await db.contractorLedgerEntry.count({
        where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" },
      })
    ).toBe(1);
    expect(await ledgerSum(contractorId, "PAYMENT_REVERSAL")).toBe(500);
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(1000);
    const walletRows = await db.walletTransaction.findMany({ where: { expenseId: payment.expenseId } });
    expect(walletRows.filter((row) => row.type === "REVERSAL")).toHaveLength(1);

    const after = await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("REVERSED");
  });

  it("concurrent allocations against one claim never exceed its outstanding balance", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const claim = await makeClaim({
      contractorId,
      contractId,
      gross: 1000,
      retention: 0,
      net: 1000,
      status: "POSTED",
      postedAt: new Date("2026-02-28"),
    });

    const makePayment = () =>
      db.contractorPayment.create({
        data: {
          paymentNumber: `PAY-${uniq()}`,
          contractorId,
          amount: 800,
          paymentDate: new Date("2026-03-01"),
          method: "CASH",
          status: "COMPLETED",
          createdBy: users.admin.id,
        },
      });
    const [p1, p2] = await Promise.all([makePayment(), makePayment()]);

    const results = await Promise.allSettled([
      allocatePayment({paymentId: p1.id, allocations: [{ claimId: claim.id, amount: 800 }], userId: users.admin.id,
        authorize: async () => true,
      }),
      allocatePayment({paymentId: p2.id, allocations: [{ claimId: claim.id, amount: 800 }], userId: users.admin.id,
        authorize: async () => true,
      }),
    ]);

    // One allocation fits; the second must be refused (800 > remaining 200).
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/exceeds the outstanding/);

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.paidAmount).toBe(800);
    expect(after.paidAmount).toBeLessThanOrEqual(after.netAmount);

    const allocated = await db.paymentAllocation.aggregate({
      _sum: { amount: true },
      where: { claimId: claim.id },
    });
    expect(Math.round((allocated._sum.amount ?? 0) * 100) / 100).toBe(800);
  });

  it("concurrent retention releases never exceed the held amount", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const claim = await makeClaim({ contractorId, contractId });
    await approveAndPostClaim(claim.id, users.admin.id);

    const release = () =>
      releaseRetention({
        claimId: claim.id,
        amount: 80,
        date: new Date("2026-04-01"),
        reason: "concurrent release",
        userId: users.admin.id,
      });

    const results = await Promise.allSettled([release(), release()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/remains on/);

    const released = await db.retentionRelease.aggregate({
      _sum: { amount: true },
      where: { claimId: claim.id },
    });
    expect(Math.round((released._sum.amount ?? 0) * 100) / 100).toBe(80);
    expect(80).toBeLessThanOrEqual(claim.retentionAmount);

    expect(await ledgerSum(contractorId, "RETENTION_RELEASED")).toBe(-80);
    // Claim posted 900 + retention 100, minus the 80 release = 920.
    expect(await ledgerSum(contractorId)).toBe(920);
  });
});

describe("Contractor payment idempotency", () => {
  it("concurrent same-key payments replay one payment without duplicate financial rows", async () => {
    const contractorId = await makeContractor();
    const walletId = await makeWallet(5000);
    const idempotencyKey = `idem-${uniq()}`;
    const args = {
      contractorId,
      amount: 400,
      paymentDate: new Date("2026-03-15"),
      method: "CASH" as const,
      walletId,
      idempotencyKey,
      userId: users.admin.id,
      authorize: async () => true,
    };

    const results = await Promise.all([recordPayment(args), recordPayment(args)]);

    // Both callers resolve to the same payment; exactly one actually inserted.
    expect(new Set(results.map((r) => r.payment.id)).size).toBe(1);
    expect(results.filter((r) => r.idempotent)).toHaveLength(1);

    expect(await db.contractorPayment.count({ where: { idempotencyKey } })).toBe(1);
    expect(await db.expense.count({ where: { paidToContractorId: contractorId } })).toBe(1);
    expect(await db.contractorLedgerEntry.count({ where: { contractorId, type: "PAYMENT" } })).toBe(1);
    expect(await ledgerSum(contractorId, "PAYMENT")).toBe(-400);

    // Exactly one wallet debit for the payment; funding 5000 − 400 = 4600.
    const payment = results[0].payment;
    expect(
      await db.walletTransaction.count({
        where: { walletId, expenseId: payment.expenseId, amount: -400 },
      })
    ).toBe(1);
    expect(await walletNet(walletId)).toBe(4600);
  });

  it("a sequential same-key retry returns the original payment", async () => {
    const contractorId = await makeContractor();
    const idempotencyKey = `idem-${uniq()}`;
    const args = {
      contractorId,
      amount: 250,
      paymentDate: new Date("2026-03-16"),
      method: "BANK_TRANSFER" as const,
      idempotencyKey,
      userId: users.admin.id,
      authorize: async () => true,
    };

    const first = await recordPayment(args);
    const second = await recordPayment(args);

    expect(second.idempotent).toBe(true);
    expect(second.payment.id).toBe(first.payment.id);
    expect(await db.contractorPayment.count({ where: { idempotencyKey } })).toBe(1);
  });

  it("concurrent same-key requests with different payloads admit exactly one", async () => {
    const contractorId = await makeContractor();
    const idempotencyKey = `idem-${uniq()}`;
    const base = {
      contractorId,
      paymentDate: new Date("2026-03-17"),
      method: "CASH" as const,
      idempotencyKey,
      userId: users.admin.id,
      authorize: async () => true,
    };

    const results = await Promise.allSettled([
      recordPayment({ ...base, amount: 400 }),
      recordPayment({ ...base, amount: 450 }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/different payload/);

    // Only the winner's money exists.
    const fulfilled = results.find(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof recordPayment>>> =>
        r.status === "fulfilled"
    )!;
    expect(await db.contractorPayment.count({ where: { idempotencyKey } })).toBe(1);
    expect(await db.expense.count({ where: { paidToContractorId: contractorId } })).toBe(1);
    expect(await ledgerSum(contractorId, "PAYMENT")).toBe(-fulfilled.value.payment.amount);
  });
});

describe("Contractor advance concurrency", () => {
  it("concurrent disbursements roll back cleanly when the wallet covers only one", async () => {
    const contractorId = await makeContractor();
    const walletId = await makeWallet(1000);
    const disburse = () =>
      createAdvance({
        contractorId,
        amount: 700,
        date: new Date("2026-03-01"),
        walletId,
        recoveryPercent: 10,
        userId: users.admin.id,
        authorize: async () => true,
      });

    const results = await Promise.allSettled([disburse(), disburse()]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    // The loser's expense/ledger/wallet writes rolled back with its transaction.
    expect(await db.contractorAdvance.count({ where: { contractorId } })).toBe(1);
    expect(await db.expense.count({ where: { walletId } })).toBe(1);
    expect(await ledgerSum(contractorId, "ADVANCE_DISBURSED")).toBe(-700);
    expect(await walletNet(walletId)).toBe(300);
  });

  it("concurrent disbursements with ample funds both post atomically", async () => {
    const contractorId = await makeContractor();
    const walletId = await makeWallet(3000);
    const disburse = () =>
      createAdvance({
        contractorId,
        amount: 700,
        date: new Date("2026-03-02"),
        walletId,
        recoveryPercent: 10,
        userId: users.admin.id,
        authorize: async () => true,
      });

    const results = await Promise.allSettled([disburse(), disburse()]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(await db.contractorAdvance.count({ where: { contractorId } })).toBe(2);
    expect(await db.expense.count({ where: { walletId } })).toBe(2);
    expect(await ledgerSum(contractorId, "ADVANCE_DISBURSED")).toBe(-1400);
    expect(await walletNet(walletId)).toBe(1600);
  });

  it("concurrent write-offs post exactly one WRITE_OFF entry", async () => {
    const contractorId = await makeContractor();
    const advance = await createAdvance({
      contractorId,
      amount: 700,
      date: new Date("2026-03-03"),
      recoveryPercent: 10,
      userId: users.admin.id,
      authorize: async () => true,
    });

    const writeOff = () =>
      writeOffAdvance({ advanceId: advance.id, reason: "concurrent write-off", userId: users.admin.id, authorize: async () => true });

    const results = await Promise.allSettled([writeOff(), writeOff()]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/already written off/);

    expect(
      await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "WRITE_OFF" } })
    ).toBe(1);
    expect(await ledgerSum(contractorId, "WRITE_OFF")).toBe(700);
    // −700 disbursed + 700 written off nets to zero.
    expect(await ledgerSum(contractorId)).toBe(0);

    const after = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    expect(after.status).toBe("WRITTEN_OFF");
  });
});

describe("Contractor claim state-transition concurrency", () => {
  it("a void racing an approval leaves exactly one consistent outcome", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const claim = await makeClaim({ contractorId, contractId });

    const results = await Promise.allSettled([
      approveAndPostClaim(claim.id, users.admin.id),
      voidClaim(claim.id, users.admin.id),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    const postedEntries = await db.contractorLedgerEntry.count({
      where: { claimId: claim.id, type: "CLAIM_POSTED" },
    });

    if (after.status === "POSTED") {
      // Approval won: the liability is posted exactly once.
      expect(after.postedAt).not.toBeNull();
      expect(postedEntries).toBe(1);
      expect(await ledgerSum(contractorId, "CLAIM_POSTED")).toBe(claim.netAmount);
    } else {
      // Void won: nothing may have been posted.
      expect(after.status).toBe("VOID");
      expect(postedEntries).toBe(0);
      expect(await ledgerSum(contractorId)).toBe(0);
    }
  });

  it("serializes lifecycle transitions and rejects the stale second transition", async () => {
    const contractorId = await makeContractor();
    const suspend = () =>
      changeLifecycle({
        contractorId,
        action: "suspend",
        reason: "concurrent suspension",
        userId: users.admin.id,
      });

    const results = await Promise.allSettled([suspend(), suspend()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason)).toMatch(/Cannot suspend a contractor with status SUSPENDED/);

    const after = await db.contractor.findUniqueOrThrow({ where: { id: contractorId } });
    expect(after.status).toBe("SUSPENDED");
    expect(
      await db.auditLog.count({
        where: { entity: "Contractor", entityId: contractorId, action: "UPDATE" },
      })
    ).toBe(1);
  });
});

describe("Contractor allocation and reversal integrity", () => {
  it("aggregates duplicate claim allocations and rejects a combined over-allocation", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const claim = await makeClaim({
      contractorId,
      contractId,
      gross: 1000,
      retention: 0,
      net: 1000,
      status: "POSTED",
      postedAt: new Date("2026-02-28"),
    });
    const payment = await db.contractorPayment.create({
      data: {
        paymentNumber: `PAY-${uniq()}`,
        contractorId,
        amount: 1500,
        paymentDate: new Date("2026-03-01"),
        method: "CASH",
        status: "COMPLETED",
        createdBy: users.admin.id,
      },
    });

    // Combined request exceeds the claim's 1000 outstanding even though each
    // individual entry fits.
    await expect(
      allocatePayment({paymentId: payment.id,
        allocations: [
          { claimId: claim.id, amount: 600 },
          { claimId: claim.id, amount: 600 },
        ],
        userId: users.admin.id,
        authorize: async () => true,
      })
    ).rejects.toThrow(/exceeds the outstanding/);

    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(0);
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).paidAmount).toBe(0);

    // Combined request that fits collapses into one allocation row.
    const results = await allocatePayment({paymentId: payment.id,
      allocations: [
        { claimId: claim.id, amount: 600 },
        { claimId: claim.id, amount: 400 },
      ],
      userId: users.admin.id,
      authorize: async () => true,
    });
    expect(results).toHaveLength(1);
    const allocations = await db.paymentAllocation.findMany({ where: { paymentId: payment.id } });
    expect(allocations).toHaveLength(1);
    expect(allocations[0].amount).toBe(1000);
    const updatedClaim = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(updatedClaim.paidAmount).toBe(1000);
    expect(updatedClaim.status).toBe("PAID");
  });

  it("reverses a payment with multiple allocations on one claim without overwriting paidAmount", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const claim = await makeClaim({
      contractorId,
      contractId,
      gross: 1000,
      retention: 0,
      net: 1000,
      status: "POSTED",
      postedAt: new Date("2026-02-28"),
    });
    const paymentResult = await recordPayment({
      contractorId,
      contractId,
      amount: 1000,
      paymentDate: new Date("2026-03-01"),
      method: "BANK_TRANSFER",
      userId: users.admin.id,
      authorize: async () => true,
    });
    const payment = paymentResult.payment;
    await allocatePayment({paymentId: payment.id,
      allocations: [{ claimId: claim.id, amount: 300 }],
      userId: users.admin.id,
      authorize: async () => true,
    });
    await allocatePayment({paymentId: payment.id,
      allocations: [{ claimId: claim.id, amount: 400 }],
      userId: users.admin.id,
      authorize: async () => true,
    });
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(2);
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).paidAmount).toBe(700);

    await reversePayment({
      paymentId: payment.id,
      reason: "multi-allocation reversal",
      userId: users.admin.id,
      authorize: async () => true,
    });

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.paidAmount).toBe(0);
    expect(after.status).toBe("POSTED");
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(0);
    expect(
      await db.contractorLedgerEntry.count({
        where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" },
      })
    ).toBe(1);
  });

  it("reversing a payment rejects its linked expense and still protects it", async () => {
    const contractorId = await makeContractor();
    const recorded = await recordPayment({
      contractorId,
      amount: 250,
      paymentDate: new Date("2026-03-05"),
      method: "BANK_TRANSFER",
      userId: users.admin.id,
      authorize: async () => true,
    });
    const expenseId = recorded.payment.expenseId!;
    expect((await db.expense.findUniqueOrThrow({ where: { id: expenseId } })).approvalStatus).toBe("APPROVED");

    await reversePayment({
      paymentId: recorded.payment.id,
      reason: "bounced transfer",
      userId: users.admin.id,
      authorize: async () => true,
    });

    const expense = await db.expense.findUniqueOrThrow({ where: { id: expenseId } });
    expect(expense.approvalStatus).toBe("REJECTED");
    expect(expense.approvalNote).toMatch(/bounced transfer/);
  });

  it("refuses to reverse a claim that has an active allocation even when paidAmount is stale", async () => {
    const contractorId = await makeContractor();
    const contractId = await makeContract(contractorId);
    const claim = await makeClaim({
      contractorId,
      contractId,
      gross: 1000,
      retention: 0,
      net: 1000,
      status: "POSTED",
      postedAt: new Date("2026-02-28"),
    });
    const payment = await db.contractorPayment.create({
      data: {
        paymentNumber: `PAY-${uniq()}`,
        contractorId,
        amount: 1000,
        paymentDate: new Date("2026-03-01"),
        method: "CASH",
        status: "COMPLETED",
        createdBy: users.admin.id,
      },
    });
    await allocatePayment({paymentId: payment.id,
      allocations: [{ claimId: claim.id, amount: 100 }],
      userId: users.admin.id,
      authorize: async () => true,
    });
    // Simulate a stale/inconsistent counter while an allocation remains active.
    await db.contractorClaim.update({ where: { id: claim.id }, data: { paidAmount: 0 } });

    await expect(
      reverseClaim(claim.id, users.admin.id, "must not erase an allocated payment")
    ).rejects.toThrow("A claim with payments must have those payments reversed first");

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.status).not.toBe("VOID");
    expect(await db.paymentAllocation.count({ where: { claimId: claim.id } })).toBe(1);
  });
});
