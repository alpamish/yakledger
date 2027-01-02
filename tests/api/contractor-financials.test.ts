import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { POST as POST_CONTRACT } from "@/app/api/contracts/route";
import { POST as POST_RATE } from "@/app/api/contracts/[id]/rates/route";
import { POST as POST_TIMESHEET } from "@/app/api/timesheets/route";
import { POST as POST_CLAIM, GET as GET_CLAIMS } from "@/app/api/contractor-claims/route";
import { GET as GET_CLAIM_DETAIL, POST as CLAIM_ACTION, PUT as CLAIM_PUT, DELETE as DELETE_CLAIM } from "@/app/api/contractor-claims/[id]/route";
import { POST as ADD_DEDUCTION, DELETE as DELETE_DEDUCTION } from "@/app/api/contractor-claims/[id]/deductions/route";
import { POST as POST_APPROVAL_ACTION } from "@/app/api/approvals/[entity]/[id]/route";
import { GET as GET_APPROVALS } from "@/app/api/approvals/route";
import { POST as POST_ADVANCE } from "@/app/api/contractor-advances/route";
import { companyWalletService } from "@/services/company-wallet.service";
import { POST as REVERSE_ADVANCE } from "@/app/api/contractor-advances/[id]/reverse/route";
import { createAdvance, writeOffAdvance, reverseAdvance, AdvanceError } from "@/services/contractor-advance.service";
import { allocatePayment, removeAllocation, reversePayment, PaymentError } from "@/services/contractor-payment.service";
import { POST as WRITE_OFF } from "@/app/api/contractor-advances/[id]/write-off/route";
import { POST as POST_PAYMENT, GET as GET_PAYMENTS } from "@/app/api/contractor-payments/route";
import { GET as GET_PAYMENT_DETAIL } from "@/app/api/contractor-payments/[id]/route";
import { POST as ALLOCATE } from "@/app/api/contractor-payments/[id]/allocations/route";
import { POST as REVERSE_PAYMENT } from "@/app/api/contractor-payments/[id]/reverse/route";
import { GET as GET_LEDGER } from "@/app/api/contractors/[id]/ledger/route";
import { GET as GET_OUTSTANDING } from "@/app/api/contractors/[id]/outstanding/route";
import { db } from "@/lib/db";
import { hashPassword, generateToken } from "@/lib/auth";
import { seedUsers, buildRequest, grantRecordAccess } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let contractorId: string;
let machineryId: string;
let contractId: string;

/** Create + approve a timesheet of 8h on the shared contract. */
async function makeTimesheet(date: string): Promise<string> {
  const res = await POST_TIMESHEET(
    buildRequest("/api/timesheets", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, machineryId, contractId, rateLabel: "HOUR", date, totalHours: 8 },
    })
  );
  const body = await res.json();
  expect(res.status).toBe(201);
  return body.data.id;
}

beforeAll(async () => {
  tokens = await seedUsers();

  const conRes = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: "Financials Co",
        fatherName: "Father",
        phoneNumber: "0777777777",
        contractorType: "MACHINERY_CONTRACTOR",
        machinery: [
          { machineryName: "Excavator E1", machineryType: "EXCAVATOR", hourlyRate: 150, dailyRate: 0, monthlyRate: 0 },
        ],
      },
    })
  );
  const conBody = await conRes.json();
  expect(conRes.status).toBe(201);
  contractorId = conBody.data.id;
  const machinery = await db.machinery.findFirst({ where: { assignedContractorId: contractorId } });
  machineryId = machinery!.id;

  const contractRes = await POST_CONTRACT(
    buildRequest("/api/contracts", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorId,
        title: "Financials test contract",
        contractType: "MACHINERY_HIRE",
        value: 500000,
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        retentionPercent: 10,
        workHoursPerDay: 8,
      },
    })
  );
  const contractBody = await contractRes.json();
  expect(contractRes.status).toBe(201);
  contractId = contractBody.data.id;

  const rateRes = await POST_RATE(
    buildRequest(`/api/contracts/${contractId}/rates`, {
      token: tokens.adminToken,
      method: "POST",
      body: { label: "HOUR", rateType: "HOURLY", amount: 150, effectiveFrom: "2026-01-01", isDefault: true },
    }),
    { params: Promise.resolve({ id: contractId }) }
  );
  expect(rateRes.status).toBe(201);
  // The non-admin workflow test creates a timesheet against these shared
  // fixtures, so explicitly share each referenced record with USER.
  await grantRecordAccess("contractor", contractorId, tokens.user.id);
  await grantRecordAccess("machinery", machineryId, tokens.user.id);
  await grantRecordAccess("contract", contractId, tokens.user.id);
});

async function createDraftClaim(timesheetIds: string[]): Promise<{ id: string; claimNumber: string }> {
  const res = await POST_CLAIM(
    buildRequest("/api/contractor-claims", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractId, timesheetIds, title: "Test claim" },
    })
  );
  expect(res.status).toBe(201);
  const body = await res.json();
  return body.data;
}

/** Draft → submit → approve&post a claim on one fresh timesheet. Net = 1080 (retention 120). */
async function createPostedClaim(date: string): Promise<{ id: string; claimNumber: string }> {
  const claim = await createDraftClaim([await makeTimesheet(date)]);
  await CLAIM_ACTION(
    buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }),
    { params: Promise.resolve({ id: claim.id }) }
  );
  const res = await CLAIM_ACTION(
    buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "approve" } }),
    { params: Promise.resolve({ id: claim.id }) }
  );
  expect(res.status).toBe(200);
  return claim;
}

describe("Claim creation and math", () => {
  it("builds a claim from approved timesheets with snapshot rates and retention", async () => {
    const tsIds = [await makeTimesheet("2026-02-01"), await makeTimesheet("2026-02-02")];
    const claim = await createDraftClaim(tsIds);

    const detail = await GET_CLAIM_DETAIL(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    const body = (await detail.json()).data;

    expect(body.claimNumber).toMatch(/^CLM-\d{5}$/);
    expect(body.grossAmount).toBe(2400); // 2 × 8h × 150
    expect(body.retentionPercent).toBe(10);
    expect(body.retentionAmount).toBe(240);
    expect(body.netAmount).toBe(2160); // 2400 − 240
    expect(body.lines).toHaveLength(2);
    expect(body.lines[0].rateAmount).toBe(150); // snapshot
    expect(body.status).toBe("DRAFT");
  });

  it("rejects an unapproved timesheet", async () => {
    // USER-created timesheets stay PENDING (non-admin).
    const res = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: { contractorId, machineryId, contractId, date: "2026-02-05", totalHours: 8 },
      })
    );
    const ts = (await res.json()).data;

    const claimRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId, timesheetIds: [ts.id] },
      })
    );
    expect(claimRes.status).toBe(400);
    const err = await claimRes.json();
    expect(err.error).toContain("not approved");
  });

  it("rejects a timesheet from another contract", async () => {
    const tsId = await makeTimesheet("2026-02-06");
    const otherRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId, timesheetIds: [tsId], title: "Will fail" },
      })
    );
    expect(otherRes.status).toBe(201); // first claim succeeds

    // A second contract for the same contractor; its claim cannot reuse the timesheet.
    const c2 = await POST_CONTRACT(
      buildRequest("/api/contracts", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, title: "Second contract", startDate: "2026-01-01", contractType: "MACHINERY_HIRE" },
      })
    );
    const c2Body = (await c2.json()).data;

    const dupRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId: c2Body.id, timesheetIds: [tsId] },
      })
    );
    // Cross-contract timesheets are a validation error (400); a timesheet
    // already claimed on the same contract would be 409.
    expect(dupRes.status).toBe(400);
    expect((await dupRes.json()).error).toContain("different contract");
  });

  it("requires claims:create (USER gets 403)", async () => {
    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.userToken,
        method: "POST",
        body: { contractId, timesheetIds: ["x"] },
      })
    );
    expect(res.status).toBe(403);
  });
});

describe("Deductions", () => {
  let claimId: string;

  beforeAll(async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-03-01")]);
    claimId = claim.id;
  });

  it("adds a deduction and recomputes net", async () => {
    const res = await ADD_DEDUCTION(
      buildRequest(`/api/contractor-claims/${claimId}/deductions`, {
        token: tokens.adminToken,
        method: "POST",
        body: { type: "FUEL", description: "Fuel recovered", amount: 100 },
      }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(res.status).toBe(201);
    const body = (await res.json()).data;
    expect(body.grossAmount).toBe(1200); // 8h × 150
    expect(body.retentionAmount).toBe(120);
    expect(body.deductionsTotal).toBe(100);
    expect(body.netAmount).toBe(980); // 1200 − 120 − 100
  });

  it("deletes a deduction and recomputes", async () => {
    const detail = await GET_CLAIM_DETAIL(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: tokens.adminToken }),
      { params: Promise.resolve({ id: claimId }) }
    );
    const deduction = (await detail.json()).data.deductions[0];

    const res = await DELETE_DEDUCTION(
      buildRequest(`/api/contractor-claims/${claimId}/deductions?deductionId=${deduction.id}`, {
        token: tokens.adminToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()).data;
    expect(body.deductionsTotal).toBe(0);
    expect(body.netAmount).toBe(1080); // 1200 − 120
  });

  it("blocks deductions once submitted", async () => {
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claimId}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "submit" },
      }),
      { params: Promise.resolve({ id: claimId }) }
    );
    const res = await ADD_DEDUCTION(
      buildRequest(`/api/contractor-claims/${claimId}/deductions`, {
        token: tokens.adminToken,
        method: "POST",
        body: { type: "PENALTY", description: "Late", amount: 50 },
      }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(res.status).toBe(409);
  });
});

describe("Claim workflow + approvals integration (D3)", () => {
  let claimId: string;

  beforeAll(async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-04-01")]);
    claimId = claim.id;
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }),
      { params: Promise.resolve({ id: claimId }) }
    );
  });

  it("appears on the approvals queue once submitted", async () => {
    const res = await GET_APPROVALS(
      buildRequest(`/api/approvals?status=PENDING&entity=contractorClaim`, { token: tokens.adminToken })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const found = body.data.items.find((i: { id: string }) => i.id === claimId);
    expect(found).toBeTruthy();
    expect(found.entity).toBe("contractorClaim");
    expect(body.data.counts.contractorClaim).toBeGreaterThan(0);
  });

  it("moves SUBMITTED → VERIFIED → FINANCE_REVIEW with guards", async () => {
    // Cannot verify before... actually SUBMITTED → VERIFIED is valid.
    const v = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: tokens.adminToken, method: "POST", body: { action: "verify" } }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(v.status).toBe(200);
    expect((await v.json()).data.status).toBe("VERIFIED");

    // Cannot submit a submitted claim (guard).
    const bad = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(bad.status).toBe(409);

    const f = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: tokens.adminToken, method: "POST", body: { action: "financeReview" } }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(f.status).toBe(200);
    expect((await f.json()).data.status).toBe("FINANCE_REVIEW");
  });

  it("approval through the queue posts the liability once", async () => {
    const res = await POST_APPROVAL_ACTION(
      buildRequest(`/api/approvals/contractorClaim/${claimId}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "approve" },
      }),
      { params: Promise.resolve({ entity: "contractorClaim", id: claimId }) }
    );
    expect(res.status).toBe(200);
    const claim = (await res.json()).data;
    expect(claim.status).toBe("POSTED");
    expect(claim.postedAt).toBeTruthy();

    // Ledger: CLAIM_POSTED + RETENTION_HELD.
    const entries = await db.contractorLedgerEntry.findMany({ where: { claimId } });
    const posted = entries.find((e) => e.type === "CLAIM_POSTED");
    const held = entries.find((e) => e.type === "RETENTION_HELD");
    expect(posted?.amount).toBe(1080); // 1200 − 120 retention
    expect(held?.amount).toBe(120);
  });

  it("rejects a second approval (liability posted exactly once)", async () => {
    const res = await POST_APPROVAL_ACTION(
      buildRequest(`/api/approvals/contractorClaim/${claimId}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "approve" },
      }),
      { params: Promise.resolve({ entity: "contractorClaim", id: claimId }) }
    );
    expect(res.status).toBe(409);
  });

  it("a concurrent double-approve still posts the liability exactly once", async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-04-20")]);
    const submit = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "submit" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(submit.status).toBe(200);

    // Two approvals race each other; the postedAt guard inside the posting
    // transaction must let exactly one through (§9: posted exactly once).
    const approve = () =>
      POST_APPROVAL_ACTION(
        buildRequest(`/api/approvals/contractorClaim/${claim.id}`, {
          token: tokens.adminToken,
          method: "POST",
          body: { action: "approve" },
        }),
        { params: Promise.resolve({ entity: "contractorClaim", id: claim.id }) }
      );
    const [a, b] = await Promise.all([approve(), approve()]);
    const statuses = [a.status, b.status].sort((x, y) => x - y);
    expect(statuses).toEqual([200, 409]);

    const row = await db.contractorClaim.findUnique({ where: { id: claim.id } });
    expect(row?.status).toBe("POSTED");
    expect(row?.postedAt).toBeTruthy();

    // Exactly one liability posting — no double-counted claim, retention, or balance.
    const entries = await db.contractorLedgerEntry.findMany({ where: { claimId: claim.id } });
    expect(entries.filter((e) => e.type === "CLAIM_POSTED")).toHaveLength(1);
    expect(entries.filter((e) => e.type === "RETENTION_HELD")).toHaveLength(1);
  });

  it("editing a posted claim is blocked", async () => {
    const res = await CLAIM_PUT(
      buildRequest(`/api/contractor-claims/${claimId}`, {
        token: tokens.adminToken,
        method: "PUT",
        body: { title: "Renamed" },
      }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(res.status).toBe(409);
  });

  it("rejecting a claim marks it REJECTED", async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-04-10")]);
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    const res = await POST_APPROVAL_ACTION(
      buildRequest(`/api/approvals/contractorClaim/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reject", note: "budget" },
      }),
      { params: Promise.resolve({ entity: "contractorClaim", id: claim.id }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()).data;
    expect(body.status).toBe("REJECTED");
    // No ledger entries for a rejected claim.
    const entries = await db.contractorLedgerEntry.findMany({ where: { claimId: claim.id } });
    expect(entries).toHaveLength(0);
  });
});

describe("Advances", () => {
  it("rejects non-finite advance creation inputs at the service boundary", async () => {
    const common = {
      contractorId,
      date: new Date("2026-05-01T00:00:00.000Z"),
      userId: tokens.admin.id,
      authorize: async () => true,
    };
    await expect(createAdvance({
      ...common,
      amount: Number.POSITIVE_INFINITY,
    })).rejects.toMatchObject({ name: "AdvanceError", status: 400 } satisfies Partial<AdvanceError>);
    await expect(createAdvance({
      ...common,
      amount: 100,
      recoveryPercent: Number.NaN,
    })).rejects.toMatchObject({ name: "AdvanceError", status: 400 } satisfies Partial<AdvanceError>);
    expect(await db.contractorAdvance.count({ where: { contractorId } })).toBe(0);
  });

  it("rejects claim posting when an outstanding advance has an invalid recovered counter", async () => {
    const advanceRes = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 700, date: "2026-05-02", recoveryPercent: 37 },
    }));
    expect(advanceRes.status).toBe(201);
    const advance = (await advanceRes.json()).data;
    const claim = await createDraftClaim([await makeTimesheet("2026-05-03")]);
    await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, {
      token: tokens.adminToken, method: "POST", body: { action: "submit" },
    }), { params: Promise.resolve({ id: claim.id }) });

    try {
      await db.contractorAdvance.update({
        where: { id: advance.id },
        data: { recoveredAmount: -1 },
      });
      const posted = await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken, method: "POST", body: { action: "approve" },
      }), { params: Promise.resolve({ id: claim.id }) });

      expect(posted.status).toBe(409);
      expect((await posted.json()).error).toContain("invalid recovered balance or status");
      expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).status).toBe("SUBMITTED");
      expect(await db.advanceRecovery.count({ where: { advanceId: advance.id } })).toBe(0);
    } finally {
      await db.advanceRecovery.deleteMany({ where: { advanceId: advance.id } });
      await db.contractorLedgerEntry.deleteMany({ where: { advanceId: advance.id } });
      await db.contractorLedgerEntry.deleteMany({ where: { claimId: claim.id } });
      await db.contractorClaim.update({
        where: { id: claim.id },
        data: { status: "SUBMITTED", postedAt: null, advanceRecoveryTotal: 0 },
      });
      await db.contractorAdvance.delete({ where: { id: advance.id } });
      await db.expense.delete({ where: { id: advance.expenseId } });
    }
  });

  it("disburses an advance and posts ADVANCE_DISBURSED", async () => {
    const res = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 500, date: "2026-05-01", recoveryPercent: 25 },
      })
    );
    expect(res.status).toBe(201);
    const advance = (await res.json()).data;
    expect(advance.advanceNumber).toMatch(/^ADV-\d{5}$/);

    const entry = await db.contractorLedgerEntry.findFirst({ where: { advanceId: advance.id } });
    expect(entry?.type).toBe("ADVANCE_DISBURSED");
    expect(entry?.amount).toBe(-500);
  });

  it("recovers the advance FIFO when a claim is approved", async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-05-10")]); // net 1080
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    const res = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "approve" } }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()).data;
    // 25% of net 1080 = 270, capped at nothing → recovery 270.
    expect(body.advanceRecoveryTotal).toBe(270);

    const advance = await db.contractorAdvance.findFirst({
      where: { contractorId, recoveryPercent: 25 },
      orderBy: { date: "asc" },
    });
    expect(advance?.recoveredAmount).toBe(270);
    expect(advance?.status).toBe("PARTIALLY_RECOVERED");

    // Cash payable = net − recovery; a payment of that size fully closes the claim.
    const paymentRes = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 810, paymentDate: "2026-05-15", method: "BANK_TRANSFER" },
      })
    );
    const payment = (await paymentRes.json()).data;
    const alloc = await ALLOCATE(
      buildRequest(`/api/contractor-payments/${payment.id}/allocations`, {
        token: tokens.adminToken,
        method: "POST",
        body: { allocations: [{ claimId: claim.id, amount: 810 }] },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );
    expect(alloc.status).toBe(201);
    const closedClaim = await db.contractorClaim.findUnique({ where: { id: claim.id } });
    expect(closedClaim?.status).toBe("PAID");
    expect(closedClaim?.paidAmount).toBe(810);
  });

  it("reversing an unpaid claim restores every advance recovery without deleting its ledger audit", async () => {
    const advanceRes = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 700, date: "2026-05-11", recoveryPercent: 37 },
      })
    );
    expect(advanceRes.status).toBe(201);
    const advance = (await advanceRes.json()).data;

    const claim = await createDraftClaim([await makeTimesheet("2026-05-12")]);
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "submit" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    const approved = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "approve" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(approved.status).toBe(200);

    const recoveredAdvance = await db.contractorAdvance.findUnique({ where: { id: advance.id } });
    expect(recoveredAdvance?.recoveredAmount).toBe(399.6); // 37% of claim net (1080), below the advance balance.
    expect(recoveredAdvance?.status).toBe("PARTIALLY_RECOVERED");
    const recovery = await db.advanceRecovery.findFirst({
      where: { advanceId: advance.id, claimId: claim.id },
    });
    expect(recovery?.amount).toBe(399.6);

    const recoveryAudit = await db.contractorLedgerEntry.findFirst({
      where: { advanceId: advance.id, claimId: claim.id, type: "ADVANCE_RECOVERY" },
    });
    expect(recoveryAudit).toBeTruthy();
    expect(recoveryAudit?.amount).toBe(0);

    await db.contractorAdvance.update({
      where: { id: advance.id },
      data: { status: "REVERSED" },
    });
    const reversedAdvanceGuard = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reverse", reason: "must not reopen a reversed advance" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(reversedAdvanceGuard.status).toBe(409);
    expect((await reversedAdvanceGuard.json()).error).toContain("reversed advance");
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).status).toBe("POSTED");
    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).recoveredAmount).toBe(399.6);
    await db.contractorAdvance.update({
      where: { id: advance.id },
      data: { status: "PARTIALLY_RECOVERED" },
    });

    const reversed = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reverse", reason: "source document correction" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(reversed.status).toBe(200);

    const restoredAdvance = await db.contractorAdvance.findUnique({ where: { id: advance.id } });
    expect(restoredAdvance?.recoveredAmount).toBe(0);
    expect(restoredAdvance?.status).toBe("OUTSTANDING");
    expect(await db.advanceRecovery.count({ where: { claimId: claim.id } })).toBe(0);

    // Keep the original zero-value recovery event as an immutable audit row.
    expect(
      await db.contractorLedgerEntry.count({
        where: { advanceId: advance.id, claimId: claim.id, type: "ADVANCE_RECOVERY" },
      })
    ).toBe(1);
    expect(
      await db.contractorLedgerEntry.count({
        where: { claimId: claim.id, type: "CLAIM_REVERSAL", amount: -1080 },
      })
    ).toBe(1);

    const advanceReversed = await REVERSE_ADVANCE(
      buildRequest(`/api/contractor-advances/${advance.id}/reverse`, {
        token: tokens.adminToken,
        method: "POST",
        body: { reason: "claim recovery was already reversed" },
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(advanceReversed.status).toBe(200);
    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("REVERSED");
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "ADVANCE_REVERSAL" } })).toBe(1);
  });

  it("write-off forgives the remainder", async () => {
    const advance = await db.contractorAdvance.findFirst({
      where: { contractorId, status: "PARTIALLY_RECOVERED" },
    });
    const res = await WRITE_OFF(
      buildRequest(`/api/contractor-advances/${advance!.id}/write-off`, {
        token: tokens.adminToken,
        method: "POST",
        body: { reason: "Commercial settlement" },
      }),
      { params: Promise.resolve({ id: advance!.id }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()).data;
    expect(body.status).toBe("WRITTEN_OFF");

    const entry = await db.contractorLedgerEntry.findFirst({
      where: { advanceId: advance!.id, type: "WRITE_OFF" },
    });
    expect(entry?.amount).toBe(230); // 500 − 270 recovered
  });

  it("rejects an advance contract belonging to a different contractor", async () => {
    const otherContractorRes = await POST_CONTRACTOR(buildRequest("/api/contractors", {
      token: tokens.adminToken, method: "POST",
      body: { contractorName: "Foreign Advance Contractor", fatherName: "Father", phoneNumber: "0788888888", contractorType: "MACHINERY_CONTRACTOR" },
    }));
    expect(otherContractorRes.status).toBe(201);
    const otherContractor = (await otherContractorRes.json()).data;
    const otherContractRes = await POST_CONTRACT(buildRequest("/api/contracts", {
      token: tokens.adminToken, method: "POST",
      body: { contractorId: otherContractor.id, title: "Foreign contract", startDate: "2026-01-01", contractType: "MACHINERY_HIRE" },
    }));
    expect(otherContractRes.status).toBe(201);
    const otherContract = (await otherContractRes.json()).data;

    const response = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken, method: "POST",
      body: { contractorId, contractId: otherContract.id, amount: 100, date: "2026-05-28" },
    }));
    expect(response.status).toBe(400);
    expect(await db.contractorAdvance.count({ where: { contractorId, contractId: otherContract.id } })).toBe(0);
  });

  it("requires access to the selected contract and company wallet before advance disbursement", async () => {
    const contractRes = await POST_CONTRACT(buildRequest("/api/contracts", {
      token: tokens.adminToken, method: "POST",
      body: { contractorId, title: "Private advance contract", startDate: "2026-01-01", contractType: "MACHINERY_HIRE" },
    }));
    expect(contractRes.status).toBe(201);
    const privateContract = (await contractRes.json()).data;
    const permission = await db.permission.findUniqueOrThrow({ where: { name: "contractors:advances:create" } });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: tokens.user.id, permissionId: permission.id } },
      update: { granted: true },
      create: { userId: tokens.user.id, permissionId: permission.id, granted: true },
    });

    const privateWallet = await companyWalletService.create({
      name: `Restricted advance wallet ${Date.now()}`, type: "CASH", currency: "AFN", initialBalance: 500, createdBy: tokens.admin.id,
    });
    await db.walletUser.create({ data: { walletId: privateWallet.id, userId: tokens.admin.id } });

    const contractDenied = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.userToken, method: "POST",
      body: { contractorId, contractId: privateContract.id, amount: 50, date: "2026-05-29" },
    }));
    expect(contractDenied.status).toBe(404);

    const walletDenied = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.userToken, method: "POST",
      body: { contractorId, amount: 50, date: "2026-05-30", walletId: privateWallet.id },
    }));
    expect(walletDenied.status).toBe(404);
    expect(await db.contractorAdvance.count({ where: { createdBy: tokens.user.id } })).toBe(0);
  });
  it("requires transaction-scoped authorization for service-level advance reversal", async () => {
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 90, date: "2026-05-22" },
    }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;

    await expect(reverseAdvance({
      advanceId: advance.id,
      reason: "scope revoked before reversal",
      userId: tokens.manager.id,
      authorize: async () => false,
    })).rejects.toMatchObject({ name: "AdvanceError", status: 404 } satisfies Partial<AdvanceError>);

    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("OUTSTANDING");
    expect((await db.expense.findUniqueOrThrow({ where: { id: advance.expenseId } })).approvalStatus).toBe("APPROVED");
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "ADVANCE_REVERSAL" } })).toBe(0);
  });

  it("refuses advance reversal when the original expense wallet flags drift", async () => {
    const wallet = await companyWalletService.create({
      name: `Advance source guard wallet ${Date.now()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance: 500,
      createdBy: tokens.admin.id,
    });
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 60, date: "2026-05-23", walletId: wallet.id },
    }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;
    await db.expense.update({ where: { id: advance.expenseId }, data: { deductFromWallet: false } });
    const balanceBefore = (await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance;

    const denied = await REVERSE_ADVANCE(buildRequest(`/api/contractor-advances/${advance.id}/reverse`, {
      token: tokens.adminToken,
      method: "POST",
      body: { reason: "source expense flags changed" },
    }), { params: Promise.resolve({ id: advance.id }) });

    expect(denied.status).toBe(409);
    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("OUTSTANDING");
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(balanceBefore);
    expect(await db.walletTransaction.count({ where: { expenseId: advance.expenseId, type: "REVERSAL" } })).toBe(0);
  });

  it("rechecks wallet access before reversing a wallet-backed advance", async () => {
    const permission = await db.permission.findUniqueOrThrow({ where: { name: "contractors:advances:reverse" } });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: tokens.user.id, permissionId: permission.id } },
      update: { granted: true },
      create: { userId: tokens.user.id, permissionId: permission.id, granted: true },
    });
    const wallet = await companyWalletService.create({
      name: `Private advance reversal wallet ${Date.now()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance: 500,
      createdBy: tokens.admin.id,
    });
    await db.walletUser.create({ data: { walletId: wallet.id, userId: tokens.admin.id } });
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 55, date: "2026-05-22", walletId: wallet.id },
    }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;
    const balanceBefore = (await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance;

    const denied = await REVERSE_ADVANCE(buildRequest(`/api/contractor-advances/${advance.id}/reverse`, {
      token: tokens.userToken,
      method: "POST",
      body: { reason: "wallet scope must be enforced" },
    }), { params: Promise.resolve({ id: advance.id }) });

    expect(denied.status).toBe(404);
    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("OUTSTANDING");
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(balanceBefore);
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "ADVANCE_REVERSAL" } })).toBe(0);
  });

  it("blocks advance write-off when recovery counters disagree with recovery rows", async () => {
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 1000, date: "2026-07-14", recoveryPercent: 25 },
    }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;
    await createPostedClaim("2026-07-15");
    const recovered = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } });
    expect(recovered.status).toBe("PARTIALLY_RECOVERED");
    expect(recovered.recoveredAmount).toBeGreaterThan(0);

    await db.contractorAdvance.update({
      where: { id: advance.id },
      data: { recoveredAmount: recovered.recoveredAmount - 10 },
    });

    await expect(writeOffAdvance({
      advanceId: advance.id,
      reason: "recovery counter integrity",
      userId: tokens.admin.id,
      authorize: async () => true,
    })).rejects.toMatchObject({ name: "AdvanceError", status: 409 } satisfies Partial<AdvanceError>);

    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("PARTIALLY_RECOVERED");
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "WRITE_OFF" } })).toBe(0);
  });

  it("does not allow a reversed advance to be written off", async () => {
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 75, date: "2026-05-22" },
    }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;
    const reversed = await REVERSE_ADVANCE(buildRequest(`/api/contractor-advances/${advance.id}/reverse`, {
      token: tokens.adminToken,
      method: "POST",
      body: { reason: "terminal state guard" },
    }), { params: Promise.resolve({ id: advance.id }) });
    expect(reversed.status).toBe(200);

    await expect(writeOffAdvance({
      advanceId: advance.id,
      reason: "must not write off a reversed advance",
      userId: tokens.admin.id,
      authorize: async () => true,
    })).rejects.toMatchObject({ name: "AdvanceError", status: 409 } satisfies Partial<AdvanceError>);

    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("REVERSED");
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "WRITE_OFF" } })).toBe(0);
  });

  it("reverses an unrecovered advance and preserves its source and ledger history", async () => {
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", { token: tokens.adminToken, method: "POST", body: { contractorId, amount: 145, date: "2026-05-23" } }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;
    expect((await db.expense.findUnique({ where: { id: advance.expenseId } }))?.approvalStatus).toBe("APPROVED");
    await db.expense.update({
      where: { id: advance.expenseId },
      data: {
        reimbursedAt: new Date(),
        reimbursedById: tokens.admin.id,
        reimbursementMethod: "CASH",
      },
    });
    const reimbursedSource = await REVERSE_ADVANCE(
      buildRequest(`/api/contractor-advances/${advance.id}/reverse`, {
        token: tokens.adminToken,
        method: "POST",
        body: { reason: "must not reverse a reimbursed source expense" },
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );
    expect(reimbursedSource.status).toBe(409);
    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("OUTSTANDING");
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "ADVANCE_REVERSAL" } })).toBe(0);
    await db.expense.update({
      where: { id: advance.expenseId },
      data: { reimbursedAt: null, reimbursedById: null, reimbursementMethod: null },
    });
    const fuelUsage = await db.fuelUsage.create({
      data: {
        contractorId,
        fuelType: "DIESEL",
        quantity: 1,
        unitPrice: 100,
        totalCost: 100,
        date: new Date("2026-05-23T00:00:00.000Z"),
        linkedExpenseId: advance.expenseId,
        createdBy: tokens.admin.id,
      },
    });
    try {
      const fuelLinkedSource = await REVERSE_ADVANCE(
        buildRequest(`/api/contractor-advances/${advance.id}/reverse`, {
          token: tokens.adminToken,
          method: "POST",
          body: { reason: "must not reverse a fuel-linked source expense" },
        }),
        { params: Promise.resolve({ id: advance.id }) }
      );
      expect(fuelLinkedSource.status).toBe(409);
      expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).status).toBe("OUTSTANDING");
      expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "ADVANCE_REVERSAL" } })).toBe(0);
    } finally {
      await db.fuelUsage.delete({ where: { id: fuelUsage.id } });
    }

    const reversed = await REVERSE_ADVANCE(buildRequest(`/api/contractor-advances/${advance.id}/reverse`, { token: tokens.adminToken, method: "POST", body: { reason: "duplicate disbursement" } }), { params: Promise.resolve({ id: advance.id }) });
    expect(reversed.status).toBe(200);
    const body = (await reversed.json()).data;
    expect(body.status).toBe("REVERSED");
    expect(body.reversedAt).toBeTruthy();
    const expense = await db.expense.findUnique({ where: { id: advance.expenseId } });
    expect(expense?.approvalStatus).toBe("REJECTED");
    expect(expense?.approvalNote).toContain("duplicate disbursement");
    const entries = await db.contractorLedgerEntry.findMany({ where: { advanceId: advance.id } });
    expect(entries).toHaveLength(2);
    expect(entries.find((entry) => entry.type === "ADVANCE_DISBURSED")?.amount).toBe(-145);
    expect(entries.find((entry) => entry.type === "ADVANCE_REVERSAL")?.amount).toBe(145);
    const duplicate = await REVERSE_ADVANCE(buildRequest(`/api/contractor-advances/${advance.id}/reverse`, { token: tokens.adminToken, method: "POST", body: { reason: "duplicate retry" } }), { params: Promise.resolve({ id: advance.id }) });
    expect(duplicate.status).toBe(409);
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "ADVANCE_REVERSAL" } })).toBe(1);
  });

  it("credits the original company wallet exactly once when reversing a wallet-backed advance", async () => {
    const wallet = await companyWalletService.create({
      name: `Advance reversal wallet ${Date.now()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance: 1000,
      createdBy: tokens.admin.id,
    });
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken, method: "POST",
      body: { contractorId, amount: 125, date: "2026-05-27", walletId: wallet.id },
    }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(875);

    const response = await REVERSE_ADVANCE(buildRequest(`/api/contractor-advances/${advance.id}/reverse`, {
      token: tokens.adminToken, method: "POST", body: { reason: "wallet refund regression" },
    }), { params: Promise.resolve({ id: advance.id }) });
    expect(response.status).toBe(200);
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(1000);
    const walletRows = await db.walletTransaction.findMany({ where: { expenseId: advance.expenseId }, orderBy: { createdAt: "asc" } });
    expect(walletRows).toHaveLength(2);
    expect(walletRows[0]).toMatchObject({ type: "EXPENSE", amount: -125, walletId: wallet.id });
    expect(walletRows[1]).toMatchObject({ type: "REVERSAL", amount: 125, walletId: wallet.id });
  });
  it("refuses to reverse an advance after any claim recovery", async () => {
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", { token: tokens.adminToken, method: "POST", body: { contractorId, amount: 300, date: "2026-05-24", recoveryPercent: 25 } }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;
    const claim = await createDraftClaim([await makeTimesheet("2026-05-25")]);
    await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }), { params: Promise.resolve({ id: claim.id }) });
    await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "approve" } }), { params: Promise.resolve({ id: claim.id }) });
    const response = await REVERSE_ADVANCE(buildRequest(`/api/contractor-advances/${advance.id}/reverse`, { token: tokens.adminToken, method: "POST", body: { reason: "must not reverse recovered advance" } }), { params: Promise.resolve({ id: advance.id }) });
    expect(response.status).toBe(409);
    expect((await db.contractorAdvance.findUnique({ where: { id: advance.id } }))?.status).toBe("PARTIALLY_RECOVERED");
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "ADVANCE_REVERSAL" } })).toBe(0);
  });

  it("refuses advance reversal when its expense has accounting entries", async () => {
    const created = await POST_ADVANCE(buildRequest("/api/contractor-advances", { token: tokens.adminToken, method: "POST", body: { contractorId, amount: 80, date: "2026-05-26" } }));
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;
    await db.accountingEntry.create({ data: { type: "MANUAL_EXPENSE_POSTING", amountMinor: 8000, expenseId: advance.expenseId } });
    const response = await REVERSE_ADVANCE(buildRequest(`/api/contractor-advances/${advance.id}/reverse`, { token: tokens.adminToken, method: "POST", body: { reason: "accounting guard" } }), { params: Promise.resolve({ id: advance.id }) });
    expect(response.status).toBe(409);
    expect(await db.contractorLedgerEntry.count({ where: { advanceId: advance.id, type: "ADVANCE_REVERSAL" } })).toBe(0);
    expect((await db.contractorAdvance.findUnique({ where: { id: advance.id } }))?.status).toBe("OUTSTANDING");
  });
  it("does not write off an advance outside the caller's current contractor scope", async () => {
    const created = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 125, date: "2026-05-21" },
      })
    );
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;

    const response = await WRITE_OFF(
      buildRequest(`/api/contractor-advances/${advance.id}/write-off`, {
        token: tokens.managerToken,
        method: "POST",
        body: { reason: "out-of-scope attempt" },
      }),
      { params: Promise.resolve({ id: advance.id }) }
    );

    expect(response.status).toBe(404);
    const unchanged = await db.contractorAdvance.findUnique({ where: { id: advance.id } });
    expect(unchanged?.status).toBe("OUTSTANDING");
    expect(
      await db.contractorLedgerEntry.count({
        where: { advanceId: advance.id, type: "WRITE_OFF" },
      })
    ).toBe(0);
  });
  it("rechecks contractor authorization inside the locked write-off transaction", async () => {
    const created = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 95, date: "2026-05-22" },
      })
    );
    expect(created.status).toBe(201);
    const advance = (await created.json()).data;

    await expect(
      writeOffAdvance({
        advanceId: advance.id,
        reason: "authorization revoked before write",
        userId: tokens.manager.id,
        authorize: async () => false,
      })
    ).rejects.toMatchObject({
      name: "AdvanceError",
      status: 404,
    } satisfies Partial<AdvanceError>);

    const unchanged = await db.contractorAdvance.findUnique({ where: { id: advance.id } });
    expect(unchanged?.status).toBe("OUTSTANDING");
    expect(
      await db.contractorLedgerEntry.count({
        where: { advanceId: advance.id, type: "WRITE_OFF" },
      })
    ).toBe(0);
  });
  it("requires advances:writeOff (USER gets 403)", async () => {
    const advance = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 100, date: "2026-05-20" },
      })
    );
    const a = (await advance.json()).data;
    const res = await WRITE_OFF(
      buildRequest(`/api/contractor-advances/${a.id}/write-off`, {
        token: tokens.userToken,
        method: "POST",
        body: { reason: "nope" },
      }),
      { params: Promise.resolve({ id: a.id }) }
    );
    expect(res.status).toBe(403);
  });
});

describe("Payments", () => {
  let claimId: string;
  let claimOutstanding: number;

  beforeAll(async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-06-01")]); // net 1080
    claimId = claim.id;
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: tokens.adminToken, method: "POST", body: { action: "approve" } }),
      { params: Promise.resolve({ id: claimId }) }
    );
    claimOutstanding = 1080;
  });

  it("records a payment with an Expense cash-out row", async () => {
    const res = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 300, paymentDate: "2026-06-10", method: "BANK_TRANSFER", notes: "partial" },
      })
    );
    expect(res.status).toBe(201);
    const payment = (await res.json()).data;
    expect(payment.paymentNumber).toMatch(/^PAY-\d{5}$/);
    expect(payment.expenseId).toBeTruthy();

    const expense = await db.expense.findUnique({ where: { id: payment.expenseId } });
    expect(expense?.paidToContractorId).toBe(contractorId);
    expect(expense?.amount).toBe(300);

    const entry = await db.contractorLedgerEntry.findFirst({ where: { paymentId: payment.id } });
    expect(entry?.type).toBe("PAYMENT");
    expect(entry?.amount).toBe(-300);
  });

  it("is idempotent for retried requests (same Idempotency-Key)", async () => {
    const key = "test-idem-key-1";
    const mk = () =>
      POST_PAYMENT(
        buildRequest("/api/contractor-payments", {
          token: tokens.adminToken,
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: { contractorId, amount: 50, paymentDate: "2026-06-11", method: "BANK_TRANSFER" },
        })
      );
    const first = await mk();
    const second = await mk();
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    const p1 = (await first.json()).data;
    const p2 = (await second.json()).data;
    expect(p2.id).toBe(p1.id);

    // Only one payment row exists for that key.
    const count = await db.contractorPayment.count({ where: { idempotencyKey: key } });
    expect(count).toBe(1);
    const permission = await db.permission.findUniqueOrThrow({ where: { name: "contractors:payments:create" } });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: tokens.user.id, permissionId: permission.id } },
      update: { granted: true },
      create: { userId: tokens.user.id, permissionId: permission.id, granted: true },
    });
    const otherActor = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.userToken, method: "POST", headers: { "Idempotency-Key": key },
      body: { contractorId, amount: 50, paymentDate: "2026-06-11", method: "BANK_TRANSFER" },
    }));
    expect(otherActor.status).toBe(409);
    expect((await otherActor.json()).error).toContain("different payload");
  });

  it("rejects foreign contracts and contracts or wallets outside the caller's access scope for payments", async () => {
    const foreignContractor = await POST_CONTRACTOR(buildRequest("/api/contractors", { token: tokens.adminToken, method: "POST", body: { contractorName: "Foreign Payment Contractor", fatherName: "Father", phoneNumber: "0788888889", contractorType: "MACHINERY_CONTRACTOR" } }));
    expect(foreignContractor.status).toBe(201);
    const foreign = (await foreignContractor.json()).data;
    const foreignContractRes = await POST_CONTRACT(buildRequest("/api/contracts", { token: tokens.adminToken, method: "POST", body: { contractorId: foreign.id, title: "Foreign payment contract", startDate: "2026-01-01", contractType: "MACHINERY_HIRE" } }));
    expect(foreignContractRes.status).toBe(201);
    const foreignContract = (await foreignContractRes.json()).data;
    const invalidContract = await POST_PAYMENT(buildRequest("/api/contractor-payments", { token: tokens.adminToken, method: "POST", body: { contractorId, contractId: foreignContract.id, amount: 25, paymentDate: "2026-06-12", method: "BANK_TRANSFER" } }));
    expect(invalidContract.status).toBe(400);

    const permission = await db.permission.findUniqueOrThrow({ where: { name: "contractors:payments:create" } });
    await db.userPermission.upsert({ where: { userId_permissionId: { userId: tokens.user.id, permissionId: permission.id } }, update: { granted: true }, create: { userId: tokens.user.id, permissionId: permission.id, granted: true } });
    const privateContractRes = await POST_CONTRACT(buildRequest("/api/contracts", { token: tokens.adminToken, method: "POST", body: { contractorId, title: "Private payment contract", startDate: "2026-01-01", contractType: "MACHINERY_HIRE" } }));
    expect(privateContractRes.status).toBe(201);
    const privateContract = (await privateContractRes.json()).data;
    const privateWallet = await companyWalletService.create({ name: `Restricted payment wallet ${Date.now()}`, type: "CASH", currency: "AFN", initialBalance: 500, createdBy: tokens.admin.id });
    await db.walletUser.create({ data: { walletId: privateWallet.id, userId: tokens.admin.id } });
    const deniedContract = await POST_PAYMENT(buildRequest("/api/contractor-payments", { token: tokens.userToken, method: "POST", body: { contractorId, contractId: privateContract.id, amount: 25, paymentDate: "2026-06-13", method: "BANK_TRANSFER" } }));
    expect(deniedContract.status).toBe(404);
    const deniedWallet = await POST_PAYMENT(buildRequest("/api/contractor-payments", { token: tokens.userToken, method: "POST", body: { contractorId, amount: 25, paymentDate: "2026-06-14", method: "CASH", walletId: privateWallet.id } }));
    expect(deniedWallet.status).toBe(404);
    expect(await db.contractorPayment.count({ where: { createdBy: tokens.user.id } })).toBe(0);
  });
  it("rechecks payment and allocation access under the contractor lock", async () => {
    const claim = await createPostedClaim("2026-06-15");
    const paymentRes = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 100, paymentDate: "2026-06-15", method: "BANK_TRANSFER" },
    }));
    expect(paymentRes.status).toBe(201);
    const payment = (await paymentRes.json()).data;

    const deniedAuthorize = async () => false;
    await expect(allocatePayment({
      paymentId: payment.id,
      allocations: [{ claimId: claim.id, amount: 25 }],
      userId: tokens.user.id,
      authorize: deniedAuthorize,
    })).rejects.toMatchObject({ status: 404 });
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(0);
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).paidAmount).toBe(0);

    const allocated = await allocatePayment({
      paymentId: payment.id,
      allocations: [{ claimId: claim.id, amount: 25 }],
      userId: tokens.admin.id,
      authorize: async () => true,
    });
    expect(allocated).toHaveLength(1);
    const allocation = await db.paymentAllocation.findFirstOrThrow({ where: { paymentId: payment.id } });
    await expect(removeAllocation({
      paymentId: payment.id,
      allocationId: allocation.id,
      userId: tokens.user.id,
      authorize: deniedAuthorize,
    })).rejects.toMatchObject({ status: 404 });
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(1);
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).paidAmount).toBe(25);
  });

  it("rejects non-finite payment allocation inputs and claim counters", async () => {
    const claim = await createPostedClaim("2026-09-10");
    const paymentRes = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 100, paymentDate: "2026-09-11", method: "BANK_TRANSFER" },
    }));
    expect(paymentRes.status).toBe(201);
    const payment = (await paymentRes.json()).data;

    await expect(allocatePayment({
      paymentId: payment.id,
      allocations: [{ claimId: claim.id, amount: Number.NaN }],
      userId: tokens.admin.id,
      authorize: async () => true,
    })).rejects.toMatchObject({ name: "PaymentError", status: 400 } satisfies Partial<PaymentError>);

    const originalClaim = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    await db.contractorClaim.update({ where: { id: claim.id }, data: { paidAmount: -1 } });
    try {
      await expect(allocatePayment({
        paymentId: payment.id,
        allocations: [{ claimId: claim.id, amount: 10 }],
        userId: tokens.admin.id,
        authorize: async () => true,
      })).rejects.toMatchObject({ name: "PaymentError", status: 409 } satisfies Partial<PaymentError>);
    } finally {
      await db.contractorClaim.update({ where: { id: claim.id }, data: { paidAmount: originalClaim.paidAmount } });
    }

    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(0);
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).paidAmount).toBe(originalClaim.paidAmount);
  });

  it("refuses to remove a payment allocation when the claim paid counter is inconsistent", async () => {
    const claim = await createPostedClaim("2026-09-11");
    const paymentRes = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken, method: "POST",
      body: { contractorId, amount: 100, paymentDate: "2026-09-12", method: "BANK_TRANSFER" },
    }));
    expect(paymentRes.status).toBe(201);
    const payment = (await paymentRes.json()).data;
    await allocatePayment({ paymentId: payment.id, allocations: [{ claimId: claim.id, amount: 25 }], userId: tokens.admin.id, authorize: async () => true });
    const allocation = await db.paymentAllocation.findFirstOrThrow({ where: { paymentId: payment.id, claimId: claim.id } });
    await db.contractorClaim.update({ where: { id: claim.id }, data: { paidAmount: 50 } });

    await expect(removeAllocation({
      paymentId: payment.id, allocationId: allocation.id, userId: tokens.admin.id, authorize: async () => true,
    })).rejects.toMatchObject({ name: "PaymentError", status: 409 } satisfies Partial<PaymentError>);
    await expect(allocatePayment({
      paymentId: payment.id,
      allocations: [{ claimId: claim.id, amount: 5 }],
      userId: tokens.admin.id,
      authorize: async () => true,
    })).rejects.toMatchObject({ name: "PaymentError", status: 409 } satisfies Partial<PaymentError>);
    await expect(reversePayment({
      paymentId: payment.id,
      reason: "claim allocation drift",
      userId: tokens.admin.id,
      authorize: async () => true,
    })).rejects.toMatchObject({ name: "PaymentError", status: 409 } satisfies Partial<PaymentError>);
    expect((await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("COMPLETED");
    expect(await db.paymentAllocation.count({ where: { id: allocation.id } })).toBe(1);
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).paidAmount).toBe(50);
  });
  it("allocates across claims and guards the outstanding balance", async () => {
    const payments = await GET_PAYMENTS(
      buildRequest(`/api/contractor-payments?contractorId=${contractorId}`, { token: tokens.adminToken })
    );
    const list = (await payments.json()).data.data;
    const payment = list.find((p: { amount: number; allocations: unknown[] }) => p.amount === 300 && p.allocations.length === 0);

    // Over-allocation is rejected.
    const over = await ALLOCATE(
      buildRequest(`/api/contractor-payments/${payment.id}/allocations`, {
        token: tokens.adminToken,
        method: "POST",
        body: { allocations: [{ claimId, amount: 1000 }] },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );
    expect(over.status).toBe(400);

    // Valid partial allocation.
    const ok = await ALLOCATE(
      buildRequest(`/api/contractor-payments/${payment.id}/allocations`, {
        token: tokens.adminToken,
        method: "POST",
        body: { allocations: [{ claimId, amount: 300 }] },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );
    expect(ok.status).toBe(201);
    const claim = await db.contractorClaim.findUnique({ where: { id: claimId } });
    expect(claim?.paidAmount).toBe(300);
    expect(claim?.status).toBe("PARTIALLY_PAID");
    expect(claimOutstanding - 300).toBe(780);
  });

  it("refuses payment reversal when the source expense has accounting entries", async () => {
    const created = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken, method: "POST",
      body: { contractorId, amount: 45, paymentDate: "2026-06-21", method: "BANK_TRANSFER" },
    }));
    expect(created.status).toBe(201);
    const payment = (await created.json()).data;
    await db.accountingEntry.create({ data: { type: "MANUAL_PAYMENT_POSTING", amountMinor: 4500, expenseId: payment.expenseId } });
    const response = await REVERSE_PAYMENT(buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
      token: tokens.adminToken, method: "POST", body: { reason: "accounting guard" },
    }), { params: Promise.resolve({ id: payment.id }) });
    expect(response.status).toBe(409);
    expect((await db.contractorPayment.findUnique({ where: { id: payment.id } }))?.status).toBe("COMPLETED");
    expect((await db.expense.findUnique({ where: { id: payment.expenseId } }))?.approvalStatus).toBe("APPROVED");
    expect(await db.contractorLedgerEntry.count({ where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" } })).toBe(0);
  });

  it("refuses payment reversal when the source expense payment flags drift", async () => {
    const created = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 45, paymentDate: "2026-06-24", method: "BANK_TRANSFER" },
    }));
    expect(created.status).toBe(201);
    const payment = (await created.json()).data;
    await db.expense.update({
      where: { id: payment.expenseId },
      data: { paymentMethod: "CASH", deductFromWallet: true },
    });

    const response = await REVERSE_PAYMENT(buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
      token: tokens.adminToken,
      method: "POST",
      body: { reason: "source expense payment flags changed" },
    }), { params: Promise.resolve({ id: payment.id }) });

    expect(response.status).toBe(409);
    expect((await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("COMPLETED");
    expect((await db.expense.findUniqueOrThrow({ where: { id: payment.expenseId } })).approvalStatus).toBe("APPROVED");
    expect(await db.contractorLedgerEntry.count({ where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" } })).toBe(0);
  });

  it("refuses payment reversal when the source expense is reimbursed or linked to fuel usage", async () => {
    const created = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 45, paymentDate: "2026-06-25", method: "BANK_TRANSFER" },
    }));
    expect(created.status).toBe(201);
    const payment = (await created.json()).data;

    await db.expense.update({
      where: { id: payment.expenseId },
      data: {
        reimbursedAt: new Date(),
        reimbursedById: tokens.admin.id,
        reimbursementMethod: "CASH",
      },
    });
    const reimbursed = await REVERSE_PAYMENT(buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
      token: tokens.adminToken,
      method: "POST",
      body: { reason: "reimbursed source expense guard" },
    }), { params: Promise.resolve({ id: payment.id }) });
    expect(reimbursed.status).toBe(409);
    expect((await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("COMPLETED");

    await db.expense.update({
      where: { id: payment.expenseId },
      data: { reimbursedAt: null, reimbursedById: null, reimbursementMethod: null },
    });
    const fuelUsage = await db.fuelUsage.create({
      data: {
        contractorId,
        fuelType: "DIESEL",
        quantity: 1,
        unitPrice: 100,
        totalCost: 100,
        date: new Date("2026-06-25T00:00:00.000Z"),
        linkedExpenseId: payment.expenseId,
        createdBy: tokens.admin.id,
      },
    });
    try {
      const fuelLinked = await REVERSE_PAYMENT(buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
        token: tokens.adminToken,
        method: "POST",
        body: { reason: "fuel-linked source expense guard" },
      }), { params: Promise.resolve({ id: payment.id }) });
      expect(fuelLinked.status).toBe(409);
      expect((await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("COMPLETED");
      expect(await db.contractorLedgerEntry.count({ where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" } })).toBe(0);
    } finally {
      await db.fuelUsage.delete({ where: { id: fuelUsage.id } });
    }
  });

  it("refuses payment reversal when the original wallet deduction is missing", async () => {
    const testWallet = await companyWalletService.create({
      name: `Missing payment deduction wallet ${Date.now()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance: 500,
      createdBy: tokens.admin.id,
    });
    const walletId = testWallet.id;
    const created = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken, method: "POST",
      body: { contractorId, amount: 60, paymentDate: "2026-06-22", method: "CASH", walletId },
    }));
    expect(created.status).toBe(201);
    const payment = (await created.json()).data;
    const balanceBefore = (await db.wallet.findUniqueOrThrow({ where: { id: walletId } })).balance;
    await db.walletTransaction.deleteMany({ where: { expenseId: payment.expenseId, type: "EXPENSE" } });
    const response = await REVERSE_PAYMENT(buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
      token: tokens.adminToken, method: "POST", body: { reason: "missing source deduction guard" },
    }), { params: Promise.resolve({ id: payment.id }) });
    expect(response.status).toBe(409);
    expect((await db.wallet.findUniqueOrThrow({ where: { id: walletId } })).balance).toBe(balanceBefore);
    expect((await db.contractorPayment.findUnique({ where: { id: payment.id } }))?.status).toBe("COMPLETED");
    expect(await db.contractorLedgerEntry.count({ where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" } })).toBe(0);
  });

  it("refuses payment reversal when an allocation amount is non-finite", async () => {
    const claim = await createPostedClaim("2026-06-21");
    const paymentRes = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 100, paymentDate: "2026-06-22", method: "BANK_TRANSFER" },
    }));
    expect(paymentRes.status).toBe(201);
    const payment = (await paymentRes.json()).data;
    await allocatePayment({
      paymentId: payment.id,
      allocations: [{ claimId: claim.id, amount: 25 }],
      userId: tokens.admin.id,
      authorize: async () => true,
    });
    const allocation = await db.paymentAllocation.findFirstOrThrow({ where: { paymentId: payment.id } });
    await db.paymentAllocation.update({ where: { id: allocation.id }, data: { amount: -1 } });
    try {
      await expect(reversePayment({
        paymentId: payment.id,
        reason: "invalid allocation amount guard",
        userId: tokens.admin.id,
        authorize: async () => true,
      })).rejects.toMatchObject({ name: "PaymentError", status: 409 } satisfies Partial<PaymentError>);
    } finally {
      await db.paymentAllocation.update({ where: { id: allocation.id }, data: { amount: allocation.amount } });
    }

    expect((await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("COMPLETED");
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).paidAmount).toBe(25);
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(1);
    expect(await db.contractorLedgerEntry.count({ where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" } })).toBe(0);
  });

  it("refuses payment reversal when the original contractor ledger entry is inconsistent", async () => {
    const created = await POST_PAYMENT(buildRequest("/api/contractor-payments", {
      token: tokens.adminToken, method: "POST",
      body: { contractorId, amount: 75, paymentDate: "2026-06-23", method: "BANK_TRANSFER" },
    }));
    expect(created.status).toBe(201);
    const payment = (await created.json()).data;
    await db.contractorLedgerEntry.updateMany({ where: { paymentId: payment.id, type: "PAYMENT" }, data: { amount: -74 } });
    const response = await REVERSE_PAYMENT(buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
      token: tokens.adminToken, method: "POST", body: { reason: "ledger mismatch guard" },
    }), { params: Promise.resolve({ id: payment.id }) });
    expect(response.status).toBe(409);
    expect((await db.contractorPayment.findUnique({ where: { id: payment.id } }))?.status).toBe("COMPLETED");
    expect(await db.contractorLedgerEntry.count({ where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" } })).toBe(0);
  });
  it("reversing a payment unwinds allocations and the ledger", async () => {
    const payments = await GET_PAYMENTS(
      buildRequest(`/api/contractor-payments?contractorId=${contractorId}`, { token: tokens.adminToken })
    );
    const list = (await payments.json()).data.data;
    const payment = list.find((p: { amount: number; allocations: { claimId: string }[] }) =>
      p.amount === 300 && p.allocations.some((a) => a.claimId === claimId)
    );

    const res = await REVERSE_PAYMENT(
      buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
        token: tokens.adminToken,
        method: "POST",
        body: { reason: "bounced cheque" },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.status).toBe("REVERSED");

    const claim = await db.contractorClaim.findUnique({ where: { id: claimId } });
    expect(claim?.paidAmount).toBe(0);
    expect(claim?.status).toBe("POSTED");

    const reversal = await db.contractorLedgerEntry.findFirst({
      where: { paymentId: payment.id, type: "PAYMENT_REVERSAL" },
    });
    expect(reversal?.amount).toBe(300);
  });

  it("requires payments:reverse for reversal (USER gets 403)", async () => {
    const res = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 10, paymentDate: "2026-06-20", method: "BANK_TRANSFER" },
      })
    );
    const payment = (await res.json()).data;
    const denied = await REVERSE_PAYMENT(
      buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
        token: tokens.userToken,
        method: "POST",
        body: { reason: "nope" },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );
    expect(denied.status).toBe(403);
  });
});

describe("Ledger, outstanding and claim reversal", () => {
  it("requires the dedicated claims:reverse permission rather than claims:approve", async () => {
    const permissions = await db.permission.findMany({
      where: { name: { in: ["contractors:claims:approve", "contractors:claims:reverse"] } },
    });
    expect(permissions).toHaveLength(2);
    const originalOverrides = await db.userPermission.findMany({
      where: { userId: tokens.user.id, permissionId: { in: permissions.map((permission) => permission.id) } },
    });
    const approve = permissions.find((permission) => permission.name === "contractors:claims:approve")!;
    const reverse = permissions.find((permission) => permission.name === "contractors:claims:reverse")!;
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: tokens.user.id, permissionId: approve.id } },
      create: { userId: tokens.user.id, permissionId: approve.id, granted: true },
      update: { granted: true },
    });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: tokens.user.id, permissionId: reverse.id } },
      create: { userId: tokens.user.id, permissionId: reverse.id, granted: false },
      update: { granted: false },
    });
    try {
      const denied = await CLAIM_ACTION(
        buildRequest("/api/contractor-claims/permission-check", {
          token: tokens.userToken, method: "POST",
          body: { action: "reverse", reason: "permission regression" },
        }),
        { params: Promise.resolve({ id: "permission-check" }) }
      );
      expect(denied.status).toBe(403);
    } finally {
      await db.userPermission.deleteMany({
        where: { userId: tokens.user.id, permissionId: { in: permissions.map((permission) => permission.id) } },
      });
      if (originalOverrides.length > 0) {
        await db.userPermission.createMany({
          data: originalOverrides.map((override) => ({
            userId: override.userId, permissionId: override.permissionId, granted: override.granted,
          })),
          skipDuplicates: true,
        });
      }
    }
  });

  it("the statement balance equals the sum of all entries", async () => {
    const res = await GET_LEDGER(
      buildRequest(`/api/contractors/${contractorId}/ledger?pageSize=200`, { token: tokens.adminToken }),
      { params: Promise.resolve({ id: contractorId }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()).data;

    const sum = await db.contractorLedgerEntry.aggregate({
      _sum: { amount: true },
      where: { contractorId },
    });
    expect(body.balance).toBe(Math.round((sum._sum.amount ?? 0) * 100) / 100);
    expect(body.data.length).toBeGreaterThan(0);
  });

  it("outstanding reflects net − recovery − paid per claim", async () => {
    const res = await GET_OUTSTANDING(
      buildRequest(`/api/contractors/${contractorId}/outstanding`, { token: tokens.adminToken }),
      { params: Promise.resolve({ id: contractorId }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()).data;

    for (const row of body.claims) {
      expect(row.outstanding).toBe(
        Math.round((row.netAmount - row.advanceRecoveryTotal - row.paidAmount) * 100) / 100
      );
    }
    expect(body.totalOutstanding).toBe(
      Math.round(body.claims.reduce((s: number, r: { outstanding: number }) => s + r.outstanding, 0) * 100) / 100
    );
    // Aging buckets sum to the outstanding total.
    const bucketSum = body.aging.buckets.reduce((s: number, b: { amount: number }) => s + b.amount, 0);
    expect(Math.round(bucketSum * 100) / 100).toBe(body.totalOutstanding);
  });

  it("reverses a posted unpaid claim with compensating ledger entries", async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-07-01")]); // net 1080, retention 120
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "approve" } }),
      { params: Promise.resolve({ id: claim.id }) }
    );

    const balanceBefore = await db.contractorLedgerEntry.aggregate({
      _sum: { amount: true },
      where: { contractorId },
    });

    const res = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reverse", reason: "duplicate claim" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.status).toBe("VOID");

    const balanceAfter = await db.contractorLedgerEntry.aggregate({
      _sum: { amount: true },
      where: { contractorId },
    });
    // Reversal removes net + retention from the balance.
    expect(Math.round(((balanceAfter._sum.amount ?? 0) - (balanceBefore._sum.amount ?? 0)) * 100) / 100).toBe(-1200);
  });

  it("refuses claim reversal when the recovery summary is non-finite", async () => {
    const advanceRes = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 700, date: "2026-07-03", recoveryPercent: 37 },
    }));
    expect(advanceRes.status).toBe(201);
    const advance = (await advanceRes.json()).data;
    const claim = await createDraftClaim([await makeTimesheet("2026-07-04")]);
    await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, {
      token: tokens.adminToken, method: "POST", body: { action: "submit" },
    }), { params: Promise.resolve({ id: claim.id }) });
    const posted = await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, {
      token: tokens.adminToken, method: "POST", body: { action: "approve" },
    }), { params: Promise.resolve({ id: claim.id }) });
    expect(posted.status).toBe(200);

    const originalClaim = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    await db.contractorClaim.update({ where: { id: claim.id }, data: { advanceRecoveryTotal: -1 } });
    try {
      const reversed = await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reverse", reason: "reject negative recovery summary" },
      }), { params: Promise.resolve({ id: claim.id }) });

      expect(reversed.status).toBe(409);
      expect((await reversed.json()).error).toContain("values are invalid");
    } finally {
      await db.contractorClaim.update({
        where: { id: claim.id },
        data: { advanceRecoveryTotal: originalClaim.advanceRecoveryTotal },
      });
    }
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).status).toBe("POSTED");
    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).recoveredAmount).toBe(399.6);
    expect(await db.advanceRecovery.count({ where: { advanceId: advance.id, claimId: claim.id } })).toBe(1);
  });

  it("refuses claim reversal when an advance-recovery ledger row has mismatched source links", async () => {
    const advanceRes = await POST_ADVANCE(buildRequest("/api/contractor-advances", {
      token: tokens.adminToken,
      method: "POST",
      body: { contractorId, amount: 700, date: "2026-07-04", recoveryPercent: 37 },
    }));
    expect(advanceRes.status).toBe(201);
    const advance = (await advanceRes.json()).data;

    const claim = await createDraftClaim([await makeTimesheet("2026-07-05")]);
    await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, {
      token: tokens.adminToken, method: "POST", body: { action: "submit" },
    }), { params: Promise.resolve({ id: claim.id }) });
    const posted = await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, {
      token: tokens.adminToken, method: "POST", body: { action: "approve" },
    }), { params: Promise.resolve({ id: claim.id }) });
    expect(posted.status).toBe(200);

    const recoveryAudit = await db.contractorLedgerEntry.findFirstOrThrow({
      where: { advanceId: advance.id, claimId: claim.id, type: "ADVANCE_RECOVERY" },
    });
    await db.contractorLedgerEntry.update({
      where: { id: recoveryAudit.id },
      data: { contractId: "mismatched-contract-reference" },
    });

    const reversed = await CLAIM_ACTION(buildRequest(`/api/contractor-claims/${claim.id}`, {
      token: tokens.adminToken,
      method: "POST",
      body: { action: "reverse", reason: "reject mismatched recovery ledger source" },
    }), { params: Promise.resolve({ id: claim.id }) });

    expect(reversed.status).toBe(409);
    expect((await reversed.json()).error).toContain("ledger history is inconsistent");
    expect((await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).status).toBe("POSTED");
    expect((await db.contractorAdvance.findUniqueOrThrow({ where: { id: advance.id } })).recoveredAmount).toBe(399.6);
    expect(await db.advanceRecovery.count({ where: { advanceId: advance.id, claimId: claim.id } })).toBe(1);
    expect(await db.contractorLedgerEntry.count({ where: { claimId: claim.id, type: "CLAIM_REVERSAL" } })).toBe(0);
  });

  it("refuses claim reversal when the recovery summary disagrees with recovery rows", async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-07-05")]);
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken, method: "POST", body: { action: "submit" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    const posted = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken, method: "POST", body: { action: "approve" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(posted.status).toBe(200);

    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { advanceRecoveryTotal: 1 },
    });

    const res = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reverse", reason: "recovery integrity regression" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("does not match its recovery records");

    const unchanged = await db.contractorClaim.findUnique({ where: { id: claim.id } });
    expect(unchanged?.status).toBe("POSTED");
    expect(unchanged?.advanceRecoveryTotal).toBe(1);
  });

  it("a claim with payments cannot be reversed", async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-07-10")]);
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "submit" } }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "POST", body: { action: "approve" } }),
      { params: Promise.resolve({ id: claim.id }) }
    );

    const paymentRes = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 200, paymentDate: "2026-07-15", method: "BANK_TRANSFER" },
      })
    );
    const payment = (await paymentRes.json()).data;
    await ALLOCATE(
      buildRequest(`/api/contractor-payments/${payment.id}/allocations`, {
        token: tokens.adminToken,
        method: "POST",
        body: { allocations: [{ claimId: claim.id, amount: 200 }] },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );

    const res = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reverse", reason: "should fail" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(res.status).toBe(409);
  });

  it("voids only unposted claims (draft delete)", async () => {
    const claim = await createDraftClaim([await makeTimesheet("2026-07-20")]);
    const res = await DELETE_CLAIM(
      buildRequest(`/api/contractor-claims/${claim.id}`, { token: tokens.adminToken, method: "DELETE" }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.status).toBe("VOID");
  });
});

describe("Partial payment twice keeps outstanding correct", () => {
  it("two partial allocations reduce outstanding step by step", async () => {
    const claim = await createPostedClaim("2026-08-01"); // net 1080, no recovery outstanding
    const pay = async (value: number) => {
      const res = await POST_PAYMENT(
        buildRequest("/api/contractor-payments", {
          token: tokens.adminToken,
          method: "POST",
          body: { contractorId, amount: value, paymentDate: "2026-08-05", method: "BANK_TRANSFER" },
        })
      );
      expect(res.status).toBe(201);
      const payment = (await res.json()).data;
      const alloc = await ALLOCATE(
        buildRequest(`/api/contractor-payments/${payment.id}/allocations`, {
          token: tokens.adminToken,
          method: "POST",
          body: { allocations: [{ claimId: claim.id, amount: value }] },
        }),
        { params: Promise.resolve({ id: payment.id }) }
      );
      expect(alloc.status).toBe(201);
    };

    const outstandingOf = async () => {
      const res = await GET_OUTSTANDING(
        buildRequest(`/api/contractors/${contractorId}/outstanding`, { token: tokens.adminToken }),
        { params: Promise.resolve({ id: contractorId }) }
      );
      const body = (await res.json()).data;
      return body.claims.find((c: { claimId: string }) => c.claimId === claim.id).outstanding;
    };

    expect(await outstandingOf()).toBe(1080);

    await pay(300);
    let row = await db.contractorClaim.findUnique({ where: { id: claim.id } });
    expect(row?.paidAmount).toBe(300);
    expect(row?.status).toBe("PARTIALLY_PAID");
    expect(await outstandingOf()).toBe(780);

    await pay(480);
    row = await db.contractorClaim.findUnique({ where: { id: claim.id } });
    expect(row?.paidAmount).toBe(780);
    expect(await outstandingOf()).toBe(300);

    // Closing the claim flips it to PAID.
    await pay(300);
    row = await db.contractorClaim.findUnique({ where: { id: claim.id } });
    expect(row?.status).toBe("PAID");
    expect(await outstandingOf()).toBe(0);
  });
});

describe("Retention release", () => {
  it("releases retention in tranches, capped at the remaining held amount", async () => {
    const claim = await createPostedClaim("2026-08-15"); // retention 120 held
    const release = (value: number) =>
      CLAIM_ACTION(
        buildRequest(`/api/contractor-claims/${claim.id}`, {
          token: tokens.adminToken,
          method: "POST",
          body: { action: "releaseRetention", amount: value, reason: "Milestone accepted" },
        }),
        { params: Promise.resolve({ id: claim.id }) }
      );

    const first = await release(50);
    expect(first.status).toBe(200);
    const entry = await db.contractorLedgerEntry.findFirst({
      where: { claimId: claim.id, type: "RETENTION_RELEASED" },
    });
    expect(entry?.amount).toBe(-50);

    // Over-release is rejected: only 70 remains.
    const over = await release(100);
    expect(over.status).toBe(400);
    expect((await over.json()).error).toContain("remains");

    const rest = await release(70);
    expect(rest.status).toBe(200);
    const totalReleased = await db.retentionRelease.aggregate({
      _sum: { amount: true },
      where: { claimId: claim.id },
    });
    expect(totalReleased._sum.amount).toBe(120);
  });
});

describe("Contract-bound payment allocation integrity", () => {
  it("rejects cross-contract allocation and fails closed on corrupted cross-contract history", async () => {
    const secondContractRes = await POST_CONTRACT(
      buildRequest("/api/contracts", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId,
          title: "Separate payment allocation contract",
          contractType: "MACHINERY_HIRE",
          value: 500000,
          startDate: "2026-01-01",
          endDate: "2026-12-31",
          retentionPercent: 10,
          workHoursPerDay: 8,
        },
      })
    );
    expect(secondContractRes.status).toBe(201);
    const secondContractId = (await secondContractRes.json()).data.id as string;

    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-CROSS-CONTRACT-${Date.now()}`,
        contractorId,
        contractId: secondContractId,
        title: "Claim on a different contract",
        periodStart: new Date("2026-10-01T00:00:00.000Z"),
        periodEnd: new Date("2026-10-31T00:00:00.000Z"),
        grossAmount: 100,
        retentionPercent: 0,
        retentionAmount: 0,
        deductionsTotal: 0,
        advanceRecoveryTotal: 0,
        netAmount: 100,
        paidAmount: 0,
        status: "POSTED",
        approvalStatus: "APPROVED",
        approvedById: tokens.admin.id,
        approvedAt: new Date(),
        postedAt: new Date(),
        createdBy: tokens.admin.id,
      },
    });

    const paymentRes = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId,
          contractId,
          amount: 100,
          paymentDate: "2026-10-15",
          method: "BANK_TRANSFER",
        },
      })
    );
    expect(paymentRes.status).toBe(201);
    const payment = (await paymentRes.json()).data;

    const allocationRes = await ALLOCATE(
      buildRequest(`/api/contractor-payments/${payment.id}/allocations`, {
        token: tokens.adminToken,
        method: "POST",
        body: { allocations: [{ claimId: claim.id, amount: 100 }] },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );
    expect(allocationRes.status).toBe(400);
    expect((await allocationRes.json()).error).toContain("different contract");
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(0);

    // Simulate an invalid historical allocation so both correction and reversal
    // paths prove they fail closed instead of mutating another contract's claim.
    const corrupted = await db.paymentAllocation.create({
      data: { paymentId: payment.id, claimId: claim.id, amount: 100 },
    });
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { paidAmount: 100, status: "PARTIALLY_PAID" },
    });

    await expect(removeAllocation({
      paymentId: payment.id,
      allocationId: corrupted.id,
      userId: tokens.admin.id,
      authorize: async () => true,
    })).rejects.toMatchObject({ status: 409 });

    await expect(reversePayment({
      paymentId: payment.id,
      reason: "cross-contract integrity regression",
      userId: tokens.admin.id,
      authorize: async () => true,
    })).rejects.toMatchObject({ status: 409 });

    const unchangedClaim = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(unchangedClaim.paidAmount).toBe(100);
    expect(unchangedClaim.status).toBe("PARTIALLY_PAID");
    expect(await db.paymentAllocation.count({ where: { paymentId: payment.id } })).toBe(1);
    expect((await db.contractorPayment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("COMPLETED");
  });
});

describe("CASH payments debit the wallet and reversals credit it back", () => {
  let walletId: string;

  beforeAll(async () => {
    const wallet = await db.wallet.create({
      data: { name: "Fin Test Cash", type: "CASH", currency: "AFN" },
    });
    walletId = wallet.id;
    await db.walletTransaction.create({
      data: { walletId, type: "FUNDING", amount: 5000, createdBy: tokens.admin.id },
    });
  });

  it("records a CASH payment with a wallet deduction, then reversal credits back", async () => {
    const claim = await createPostedClaim("2026-09-01"); // outstanding 1080

    const payRes = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 400, paymentDate: "2026-09-05", method: "CASH", walletId },
      })
    );
    expect(payRes.status).toBe(201);
    const payment = (await payRes.json()).data;
    expect(payment.expenseId).toBeTruthy();

    // Expense wired to the contractor + wallet debit written.
    const expense = await db.expense.findUnique({ where: { id: payment.expenseId } });
    expect(expense?.paidToContractorId).toBe(contractorId);
    expect(expense?.walletId).toBe(walletId);
    const debit = await db.walletTransaction.findFirst({
      where: { walletId, expenseId: payment.expenseId, amount: -400 },
    });
    expect(debit?.type).toBe("EXPENSE");

    const alloc = await ALLOCATE(
      buildRequest(`/api/contractor-payments/${payment.id}/allocations`, {
        token: tokens.adminToken,
        method: "POST",
        body: { allocations: [{ claimId: claim.id, amount: 400 }] },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );
    expect(alloc.status).toBe(201);

    // Reverse: allocation unwound, wallet credited, ledger compensated.
    const revRes = await REVERSE_PAYMENT(
      buildRequest(`/api/contractor-payments/${payment.id}/reverse`, {
        token: tokens.adminToken,
        method: "POST",
        body: { reason: "cash returned" },
      }),
      { params: Promise.resolve({ id: payment.id }) }
    );
    expect(revRes.status).toBe(200);

    const credit = await db.walletTransaction.findFirst({
      where: { walletId, expenseId: payment.expenseId, amount: 400 },
    });
    expect(credit?.type).toBe("REVERSAL");

    const agg = await db.walletTransaction.aggregate({
      _sum: { amount: true },
      where: { walletId },
    });
    expect(agg._sum.amount).toBe(5000); // funding − debit + credit

    const claimRow = await db.contractorClaim.findUnique({ where: { id: claim.id } });
    expect(claimRow?.paidAmount).toBe(0);
    expect(claimRow?.status).toBe("POSTED");
  });

  it("rejects a CASH payment larger than the wallet balance", async () => {
    const res = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractorId, amount: 999999, paymentDate: "2026-09-10", method: "CASH", walletId },
      })
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Insufficient balance");
    // Nothing was double-posted: no payment row exists for that amount.
    const count = await db.contractorPayment.count({
      where: { contractorId, amount: 999999 },
    });
    expect(count).toBe(0);
  });
});

describe("Out-of-scope access by ID returns 404", () => {
  let watcherToken: string;

  beforeAll(async () => {
    const watcher = await db.user.upsert({
      where: { email: "watcher@fin.test" },
      update: {},
      create: {
        id: "u_watch_fin",
        email: "watcher@fin.test",
        name: "Watcher Fin",
        password: await hashPassword("watcher-fin-pw"),
        role: "WATCHER",
      },
    });
    watcherToken = generateToken({ userId: watcher.id, email: watcher.email, role: watcher.role });
  });

  it("a watcher sees an empty claim list and 404s on direct IDs", async () => {
    // The watcher holds view permissions but no content:contractors grant, so
    // every record outside their own (empty) contractor scope is invisible.
    const list = await GET_CLAIMS(
      buildRequest(`/api/contractor-claims?contractorId=${contractorId}`, { token: watcherToken })
    );
    expect(list.status).toBe(200);
    expect((await list.json()).data.data).toHaveLength(0);

    const claim = await db.contractorClaim.findFirst({ where: { contractorId } });
    const detail = await GET_CLAIM_DETAIL(
      buildRequest(`/api/contractor-claims/${claim!.id}`, { token: watcherToken }),
      { params: Promise.resolve({ id: claim!.id }) }
    );
    expect(detail.status).toBe(404);

    const payment = await db.contractorPayment.findFirst({ where: { contractorId } });
    const payDetail = await GET_PAYMENT_DETAIL(
      buildRequest(`/api/contractor-payments/${payment!.id}`, { token: watcherToken }),
      { params: Promise.resolve({ id: payment!.id }) }
    );
    expect(payDetail.status).toBe(404);

    const ledger = await GET_LEDGER(
      buildRequest(`/api/contractors/${contractorId}/ledger`, { token: watcherToken }),
      { params: Promise.resolve({ id: contractorId }) }
    );
    expect(ledger.status).toBe(404);
  });
});
