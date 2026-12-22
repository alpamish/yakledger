// Multi-type contracts (BUILDING/GROUND/etc.), manual/unit claims, and the
// recurring payment schedule (MONTHLY/ANNUAL cycles).
//
// Covers:
//   - schedule generation on activation (immediate and draft → ACTIVE)
//   - cycleAmount repricing (pending only; billed items keep their snapshot)
//   - manual claim lines (lump-sum + quantity × unit price validation)
//   - type gating (timesheet-billed contracts reject manual lines)
//   - schedule-period billing, double-billing (409), release on rejection
import { GET as GET_CONTRACTS, POST as POST_CONTRACT } from "@/app/api/contracts/route";
import { GET as GET_CONTRACT, PUT as PUT_CONTRACT } from "@/app/api/contracts/[id]/route";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { POST as POST_CLAIM } from "@/app/api/contractor-claims/route";
import { POST as CLAIM_ACTION } from "@/app/api/contractor-claims/[id]/route";
import { db } from "@/lib/db";
import { seedUsers, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let contractorId: string;

beforeAll(async () => {
  tokens = await seedUsers();
  const res = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: "Multi-Type Test Co",
        fatherName: "Father",
        phoneNumber: "0766666666",
        contractorType: "STRUCTURAL_CONTRACTOR",
      },
    })
  );
  const body = await res.json();
  expect(res.status).toBe(201);
  contractorId = body.data.id;
});

async function createContract(overrides: Record<string, unknown> = {}) {
  const res = await POST_CONTRACT(
    buildRequest("/api/contracts", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorId,
        title: "Test contract",
        value: 100000,
        startDate: "2026-01-01",
        ...overrides,
      },
    })
  );
  const body = await res.json();
  return { status: res.status, body };
}

async function getContract(id: string) {
  const res = await GET_CONTRACT(
    buildRequest(`/api/contracts/${id}`, { token: tokens.adminToken }),
    { params: Promise.resolve({ id }) }
  );
  expect(res.status).toBe(200);
  return (await res.json()).data;
}

describe("multi-type contracts", () => {
  it("creates a BUILDING contract and generates a monthly schedule immediately", async () => {
    const { status, body } = await createContract({
      title: "House construction",
      contractType: "BUILDING",
      paymentCycle: "MONTHLY",
      cycleAmount: 50000,
      startDate: "2026-01-15",
      endDate: "2026-03-15",
      retentionPercent: 10,
    });
    expect(status).toBe(201);

    const detail = await getContract(body.data.id);
    expect(detail.paymentCycle).toBe("MONTHLY");
    expect(detail.cycleAmount).toBe(50000);
    // Jan 15 → Mar 15 inclusive: three monthly periods.
    expect(detail.scheduleItems.map((i: { periodLabel: string }) => i.periodLabel)).toEqual([
      "2026-01",
      "2026-02",
      "2026-03",
    ]);
    expect(detail.scheduleItems.every((i: { amount: number }) => i.amount === 50000)).toBe(true);
    // Due dates keep the start date's day-of-month.
    expect(detail.scheduleItems[0].dueDate).toContain("2026-01-15");
  });

  it("creates draft contracts without a schedule, generating it on activation", async () => {
    // USER creates the contract for an ADMIN-owned contractor; explicit
    // contractor access is required now that content permissions do not widen scope.
    await db.recordAccess.upsert({
      where: {
        entity_entityId_userId: { entity: "contractor", entityId: contractorId, userId: tokens.user.id },
      },
      update: { accessType: "edit" },
      create: {
        entity: "contractor",
        entityId: contractorId,
        userId: tokens.user.id,
        grantedBy: tokens.admin.id,
        accessType: "edit",
      },
    });
    const res = await POST_CONTRACT(
      buildRequest("/api/contracts", {
        token: tokens.userToken, // USER has contracts:create but not :approve → DRAFT
        method: "POST",
        body: {
          contractorId,
          title: "Land lease (draft)",
          contractType: "LAND_LEASE",
          paymentCycle: "MONTHLY",
          cycleAmount: 30000,
          startDate: "2026-05-01",
          endDate: "2026-07-31",
        },
      })
    );
    expect(res.status).toBe(201);
    const draftId = (await res.json()).data.id;

    const before = await getContract(draftId);
    expect(before.status).toBe("DRAFT");
    expect(before.scheduleItems).toHaveLength(0);

    const put = await PUT_CONTRACT(
      buildRequest(`/api/contracts/${draftId}`, {
        token: tokens.adminToken,
        method: "PUT",
        body: { status: "ACTIVE" },
      }),
      { params: Promise.resolve({ id: draftId }) }
    );
    expect(put.status).toBe(200);

    const after = await getContract(draftId);
    expect(after.scheduleItems.map((i: { periodLabel: string }) => i.periodLabel)).toEqual([
      "2026-05",
      "2026-06",
      "2026-07",
    ]);
  });

  it("does not generate a schedule for ONE_TIME contracts", async () => {
    const { body } = await createContract({
      title: "One-shot road job",
      contractType: "ROAD_CONSTRUCTION",
      startDate: "2026-02-01",
      endDate: "2026-04-01",
    });
    const detail = await getContract(body.data.id);
    expect(detail.paymentCycle).toBe("ONE_TIME");
    expect(detail.scheduleItems).toHaveLength(0);
  });

  it("accepts every construction type and keeps the type on the record", async () => {
    for (const contractType of [
      "BUILDING",
      "ROAD_CONSTRUCTION",
      "CIVIL_ENGINEERING",
      "GROUND",
      "CONCRETE_WORKS",
      "STEEL_FIXING",
      "SPECIALIZED_WORKS",
      "VEHICLE_HIRE",
      "SERVICES",
    ]) {
      const { status, body } = await createContract({
        title: `Type check ${contractType}`,
        contractType,
      });
      expect(status).toBe(201);
      expect(body.data.contractType).toBe(contractType);
    }
  });

  it("accepts every lease type and keeps the type on the record", async () => {
    for (const contractType of [
      "OFFICE_LEASE",
      "HOUSE_LEASE",
      "LAND_LEASE",
      "CAR_LEASE",
      "VEHICLE_LEASE",
    ]) {
      const { status, body } = await createContract({
        title: `Lease check ${contractType}`,
        contractType,
      });
      expect(status).toBe(201);
      expect(body.data.contractType).toBe(contractType);
    }
  });
});

describe("lease scheduling is parameter-driven", () => {
  it("annual land lease → one annual payable period from the contract's dates", async () => {
    const { body } = await createContract({
      title: "Land lease — AFN 70,000/yr",
      contractType: "LAND_LEASE",
      paymentCycle: "ANNUAL",
      cycleAmount: 70000,
      startDate: "2026-04-01",
      endDate: "2027-03-31",
    });
    const detail = await getContract(body.data.id);
    // One annual payable for the year starting 2026-04-01; the next year's
    // due date (2027-04-01) falls past the contract end, so it is not billed.
    expect(detail.scheduleItems.map((i: { periodLabel: string; amount: number }) => i.periodLabel)).toEqual([
      "2026",
    ]);
    expect(detail.scheduleItems.every((i: { amount: number }) => i.amount === 70000)).toBe(true);
    // Due date keeps the start date's day-of-month.
    expect(detail.scheduleItems[0].dueDate).toContain("2026-04-01");
  });

  it("annual lease within a single year → exactly one period", async () => {
    const { body } = await createContract({
      title: "House lease — AFN 60,000/yr",
      contractType: "HOUSE_LEASE",
      paymentCycle: "ANNUAL",
      cycleAmount: 60000,
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    const detail = await getContract(body.data.id);
    expect(detail.scheduleItems).toHaveLength(1);
    expect(detail.scheduleItems[0].periodLabel).toBe("2026");
    expect(detail.scheduleItems[0].amount).toBe(60000);
  });

  it("monthly office lease spanning one year → 12 monthly periods", async () => {
    const { body } = await createContract({
      title: "Office lease — AFN 15,000/mo",
      contractType: "OFFICE_LEASE",
      paymentCycle: "MONTHLY",
      cycleAmount: 15000,
      startDate: "2026-01-01",
      endDate: "2026-12-31",
    });
    const detail = await getContract(body.data.id);
    const labels = detail.scheduleItems.map((i: { periodLabel: string }) => i.periodLabel);
    expect(labels).toHaveLength(12);
    expect(labels[0]).toBe("2026-01");
    expect(labels[11]).toBe("2026-12");
    expect(detail.scheduleItems.every((i: { amount: number }) => i.amount === 15000)).toBe(true);
  });

  it("monthly vehicle lease → period count derives from the dates, not the type", async () => {
    const { body } = await createContract({
      title: "Vehicle lease — AFN 25,000/mo",
      contractType: "VEHICLE_LEASE",
      paymentCycle: "MONTHLY",
      cycleAmount: 25000,
      startDate: "2026-05-01",
      endDate: "2027-03-31",
    });
    const detail = await getContract(body.data.id);
    const labels = detail.scheduleItems.map((i: { periodLabel: string }) => i.periodLabel);
    // May 2026 → Mar 2027 inclusive: 11 periods.
    expect(labels).toHaveLength(11);
    expect(labels[0]).toBe("2026-05");
    expect(labels[10]).toBe("2027-03");
    expect(detail.scheduleItems.every((i: { amount: number }) => i.amount === 25000)).toBe(true);
  });

  it("monthly car lease bills an open period and releases it on rejection", async () => {
    const { body } = await createContract({
      title: "Car lease — billed period",
      contractType: "CAR_LEASE",
      paymentCycle: "MONTHLY",
      cycleAmount: 8000,
      startDate: "2026-06-01",
      endDate: "2026-08-31",
    });
    const detail = await getContract(body.data.id);
    const first = detail.scheduleItems[0];

    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId: body.data.id, scheduleItemIds: [first.id] },
      })
    );
    expect(res.status).toBe(201);
    const claim = (await res.json()).data;
    expect(claim.grossAmount).toBe(8000);
    expect(claim.lines[0].description).toContain(first.periodLabel);

    const submit = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "submit" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(submit.status).toBe(200);

    const reject = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reject", note: "not due yet" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(reject.status).toBe(200);

    const after = await getContract(body.data.id);
    const released = after.scheduleItems.find((i: { id: string }) => i.id === first.id);
    expect(released.claimId).toBeNull();
  });
});

describe("manual/unit claims", () => {
  it("rejects manual lines on a timesheet-billed (MACHINERY_HIRE) contract", async () => {
    const { body } = await createContract({
      title: "Dozer hire",
      contractType: "MACHINERY_HIRE",
    });
    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractId: body.data.id,
          lines: [{ description: "Should not work", amount: 1000 }],
        },
      })
    );
    expect(res.status).toBe(400);
  });

  it("creates a lump-sum + unit-line claim on a BUILDING contract with retention snapshot", async () => {
    const { body } = await createContract({
      title: "Concrete structure",
      contractType: "BUILDING",
      retentionPercent: 10,
    });
    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractId: body.data.id,
          title: "Milestone 1",
          lines: [
            { description: "Foundation lump sum", amount: 20000 },
            { description: "C25 concrete", quantity: 100, unitLabel: "m³", unitPrice: 50, amount: 5000 },
          ],
        },
      })
    );
    expect(res.status).toBe(201);
    const claim = (await res.json()).data;
    expect(claim.grossAmount).toBe(25000);
    expect(claim.retentionPercent).toBe(10);
    expect(claim.retentionAmount).toBe(2500);
    expect(claim.netAmount).toBe(22500);
    expect(claim.lines.filter((l: { sourceType: string }) => l.sourceType === "MANUAL")).toHaveLength(2);
  });

  it("rejects a unit line whose amount disagrees with quantity × unit price", async () => {
    const { body } = await createContract({
      title: "Rebar works",
      contractType: "STEEL_FIXING",
    });
    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractId: body.data.id,
          lines: [
            { description: "Rebar 16mm", quantity: 10, unitLabel: "ton", unitPrice: 100, amount: 999 },
          ],
        },
      })
    );
    expect(res.status).toBe(400);
  });

  it("rejects an empty manual claim", async () => {
    const { body } = await createContract({
      title: "Civil works",
      contractType: "CIVIL_ENGINEERING",
    });
    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId: body.data.id, lines: [] },
      })
    );
    expect(res.status).toBe(400);
  });
});

describe("scheduled-period billing", () => {
  it("bills a schedule period once, links it, and rejects double-billing", async () => {
    const { body } = await createContract({
      title: "Scheduled house",
      contractType: "BUILDING",
      paymentCycle: "MONTHLY",
      cycleAmount: 40000,
      startDate: "2026-06-01",
      endDate: "2026-08-31",
    });
    const detail = await getContract(body.data.id);
    const first = detail.scheduleItems[0];

    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractId: body.data.id,
          scheduleItemIds: [first.id],
        },
      })
    );
    expect(res.status).toBe(201);
    const claim = (await res.json()).data;
    expect(claim.grossAmount).toBe(40000);
    expect(claim.lines[0].description).toContain(first.periodLabel);
    expect(claim.lines[0].amount).toBe(40000);

    // Item is linked and cannot be billed again.
    const after = await getContract(body.data.id);
    const linked = after.scheduleItems.find((i: { id: string }) => i.id === first.id);
    expect(linked.claimId).toBe(claim.id);
    const second = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId: body.data.id, scheduleItemIds: [first.id] },
      })
    );
    expect(second.status).toBe(409);
  });

  it("releases a claimed period when the claim is rejected", async () => {
    const { body } = await createContract({
      title: "Release on reject",
      contractType: "SERVICES",
      paymentCycle: "MONTHLY",
      cycleAmount: 10000,
      startDate: "2026-06-01",
      endDate: "2026-07-31",
    });
    const detail = await getContract(body.data.id);
    const first = detail.scheduleItems[0];

    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId: body.data.id, scheduleItemIds: [first.id] },
      })
    );
    expect(res.status).toBe(201);
    const claim = (await res.json()).data;

    // Draft claims can't be rejected directly — submit first.
    const submit = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "submit" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(submit.status).toBe(200);

    const reject = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claim.id}`, {
        token: tokens.adminToken,
        method: "POST",
        body: { action: "reject", note: "wrong period" },
      }),
      { params: Promise.resolve({ id: claim.id }) }
    );
    expect(reject.status).toBe(200);

    const after = await getContract(body.data.id);
    const released = after.scheduleItems.find((i: { id: string }) => i.id === first.id);
    expect(released.claimId).toBeNull();

    // The released period can be billed again.
    const rebill = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId: body.data.id, scheduleItemIds: [first.id] },
      })
    );
    expect(rebill.status).toBe(201);
  });

  it("reprices pending periods on cycleAmount change, keeping billed snapshots", async () => {
    const { body } = await createContract({
      title: "Reprice test",
      contractType: "BUILDING",
      paymentCycle: "MONTHLY",
      cycleAmount: 20000,
      startDate: "2026-06-01",
      endDate: "2026-08-31",
    });
    const contractId = body.data.id;
    const before = await getContract(contractId);

    // Bill the first period.
    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: tokens.adminToken,
        method: "POST",
        body: { contractId, scheduleItemIds: [before.scheduleItems[0].id] },
      })
    );
    expect(res.status).toBe(201);

    // Raise the recurring amount.
    const put = await PUT_CONTRACT(
      buildRequest(`/api/contracts/${contractId}`, {
        token: tokens.adminToken,
        method: "PUT",
        body: { cycleAmount: 35000 },
      }),
      { params: Promise.resolve({ id: contractId }) }
    );
    expect(put.status).toBe(200);

    const after = await getContract(contractId);
    const items = after.scheduleItems as Array<{ periodLabel: string; amount: number; claimId: string | null }>;
    expect(items[0].amount).toBe(20000); // billed — snapshot kept
    expect(items[0].claimId).not.toBeNull();
    for (const item of items.slice(1)) {
      expect(item.amount).toBe(35000); // pending — repriced
      expect(item.claimId).toBeNull();
    }
  });
});
