// Work Hours per Machinery: cost must use the canonical linked-tier snapshot
// resolution (linked tier -> default tier -> machinery rates) — never 0 just
// because a timesheet has no linked rate tier (that bug undercounted real
// data by ~388k AFN). Every row must also satisfy hours × effective rate = cost.
import { GET as GET_SUMMARY } from "@/app/api/machinery/work-hours-summary/route";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { POST as POST_MACHINERY } from "@/app/api/machinery/route";
import { POST as POST_RATE } from "@/app/api/machinery/[id]/rates/route";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let contractorId: string;
let machineAId: string; // default tier @100 + "Second Contract" @873.02
let machineBId: string; // no rate tiers at all; dailyRate 720 / 8h = 90
let secondTierId: string;

async function createContractor(name: string): Promise<string> {
  const res = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: name,
        fatherName: "Father",
        phoneNumber: "0702000000",
        contractorType: "MACHINERY_CONTRACTOR",
      },
    })
  );
  const body = await res.json();
  expect(res.status).toBe(201);
  return body.data.id;
}

async function createTimesheet(machineryId: string, totalHours: number, machineryRateId?: string) {
  const ts = await db.timesheet.create({
    data: {
      contractorId,
      machineryId,
      machineryRateId: machineryRateId ?? null,
      date: new Date("2026-06-10T00:00:00.000Z"),
      totalHours,
      approvalStatus: "APPROVED",
      createdBy: TEST_ADMIN.id,
    },
  });
  return ts.id;
}

beforeAll(async () => {
  tokens = await seedUsers();
  contractorId = await createContractor("Work Hours Co");

  // Machine A: created with hourlyRate 100 → auto default tier @100.
  const resA = await POST_MACHINERY(
    buildRequest("/api/machinery", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        machineryName: "WH Excavator",
        machineryType: "EXCAVATOR",
        assignedContractorId: contractorId,
        hourlyRate: 100,
        dailyRate: 0,
        monthlyRate: 0,
      },
    })
  );
  const bodyA = await resA.json();
  expect(resA.status).toBe(201);
  machineAId = bodyA.data.id;

  const tierRes = await POST_RATE(
    buildRequest(`/api/machinery/${machineAId}/rates`, {
      token: tokens.adminToken,
      method: "POST",
      body: { rateName: "Second Contract", hourlyRate: 873.02, isDefault: false },
    }),
    { params: Promise.resolve({ id: machineAId }) }
  );
  const tierBody = await tierRes.json();
  expect(tierRes.status).toBe(201);
  secondTierId = tierBody.data.id;

  // Machine B of the SAME contractor, but created straight in the DB so it
  // has no rate tiers — its cost must fall back to the machine's own rates.
  const machineB = await db.machinery.create({
    data: {
      machineryName: "WH Dozer",
      machineryType: "DOZER",
      assignedContractorId: contractorId,
      hourlyRate: 0,
      dailyRate: 720,
      monthlyRate: 0,
      workHoursPerDay: 8,
      createdBy: TEST_ADMIN.id,
    },
  });
  machineBId = machineB.id;

  // A: 10h on the linked non-default tier + 5h with no tier linked.
  await createTimesheet(machineAId, 10, secondTierId);
  await createTimesheet(machineAId, 5);
  // B: 4h, no tiers exist → 720 daily / 8 work hours = 90/hr.
  await createTimesheet(machineBId, 4);
});

async function fetchRows() {
  const res = await GET_SUMMARY(
    buildRequest("/api/machinery/work-hours-summary?pageSize=1000", { token: tokens.adminToken })
  );
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.success).toBe(true);
  return body.data.data as Array<{
    machineryId: string;
    totalHours: number;
    hourlyRate: number;
    effectiveHourlyRate: number;
    totalCost: number;
    rateName?: string;
  }>;
}

describe("GET /api/machinery/work-hours-summary — cost resolution", () => {
  it("requires authentication", async () => {
    const res = await GET_SUMMARY(buildRequest("/api/machinery/work-hours-summary"));
    expect(res.status).toBe(401);
  });

  it("prices the linked tier for linked sheets and the default tier for unlinked ones", async () => {
    const rows = await fetchRows();
    const rowA = rows.find((r) => r.machineryId === machineAId);
    expect(rowA).toBeDefined();

    // 10h × 873.02 (linked Second Contract) + 5h × 100 (default fallback).
    expect(rowA!.totalHours).toBe(15);
    expect(rowA!.totalCost).toBeCloseTo(10 * 873.02 + 5 * 100, 2);
    expect(rowA!.rateName).toContain("Second Contract");
    expect(rowA!.rateName).toContain("Default");
  });

  it("falls back to the machine's own rates when the machine has no tiers at all", async () => {
    const rows = await fetchRows();
    const rowB = rows.find((r) => r.machineryId === machineBId);
    expect(rowB).toBeDefined();
    expect(rowB!.totalHours).toBe(4);
    expect(rowB!.totalCost).toBeCloseTo(4 * 90, 2); // 720 / 8h, never hard-coded 9
    expect(rowB!.effectiveHourlyRate).toBeCloseTo(90, 2);
  });

  it("never reports zero cost for machinery that has hours", async () => {
    const rows = await fetchRows();
    const broken = rows.filter((r) => r.totalHours > 0 && r.totalCost === 0);
    expect(broken).toEqual([]);
  });

  it("reports an effective rate that verifies the row by hand (hours × rate = cost)", async () => {
    const rows = await fetchRows();
    for (const row of rows) {
      if (row.totalHours <= 0) continue;
      expect(row.effectiveHourlyRate).toBe(
        Math.round((row.totalCost / row.totalHours) * 100) / 100
      );
      expect(Math.abs(row.effectiveHourlyRate * row.totalHours - row.totalCost)).toBeLessThanOrEqual(0.1);
    }
  });

  it("keeps costs independent per machine for a multi-machine contractor", async () => {
    const rows = await fetchRows();
    const rowA = rows.find((r) => r.machineryId === machineAId);
    const rowB = rows.find((r) => r.machineryId === machineBId);
    // B must not absorb any of A's 15 hours and vice versa.
    expect(rowB!.totalHours).toBe(4);
    expect(rowA!.totalHours).toBe(15);
    expect(rowB!.totalCost).toBeCloseTo(360, 2);
    expect(rowA!.totalCost).toBeCloseTo(9230.2, 2);
  });
});
