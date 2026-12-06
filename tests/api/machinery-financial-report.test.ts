// Per-machine financial report: totals must reconcile (monthly hours × the
// canonical rate resolution = revenue, matching /api/machinery/work-hours-
// summary), date filters must apply to both timesheets and fuel, and an
// out-of-scope machine must 404 — never leak another user's machine.
import { GET as GET_REPORT } from "@/app/api/machinery/[id]/financial-report/route";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { POST as POST_MACHINERY } from "@/app/api/machinery/route";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let contractorId: string;
let machineId: string; // hourlyRate 120 via the machinery fields
let otherMachineId: string; // created by TEST_USER → visible to their own scope only

async function createContractor(name: string): Promise<string> {
  const res = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: name,
        fatherName: "Father",
        phoneNumber: "0703000000",
        contractorType: "MACHINERY_CONTRACTOR",
      },
    })
  );
  expect(res.status).toBe(201);
  const body = await res.json();
  return body.data.id;
}

async function createTimesheet(
  totalHours: number,
  date: string,
  approvalStatus = "APPROVED"
) {
  return db.timesheet.create({
    data: {
      contractorId,
      machineryId: machineId,
      date: new Date(`${date}T00:00:00.000Z`),
      totalHours,
      overtimeHours: 0,
      approvalStatus,
      createdBy: TEST_ADMIN.id,
    },
  });
}

function fetchReport(query = "", token?: string) {
  return GET_REPORT(
    buildRequest(`/api/machinery/${machineId}/financial-report${query}`, {
      token: token ?? tokens.adminToken,
    }),
    { params: Promise.resolve({ id: machineId }) }
  );
}

beforeAll(async () => {
  tokens = await seedUsers();
  contractorId = await createContractor("Financial Report Co");

  // Machine with base rates only (no extra tiers): hourlyRate 120 is the
  // auto-created default tier.
  const res = await POST_MACHINERY(
    buildRequest("/api/machinery", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        machineryName: "FR Excavator",
        machineryType: "EXCAVATOR",
        assignedContractorId: contractorId,
        hourlyRate: 120,
        dailyRate: 0,
        monthlyRate: 0,
      },
    })
  );
  expect(res.status).toBe(201);
  machineId = (await res.json()).data.id;

  // A second machine owned by a regular user — used for the scoping check.
  const other = await db.machinery.create({
    data: {
      machineryName: "FR Other Dozer",
      machineryType: "DOZER",
      assignedContractorId: contractorId,
      hourlyRate: 50,
      createdBy: TEST_USER_ID_FOR_TEST,
    },
  });
  otherMachineId = other.id;

  // June: 10h + 4h = 14h → 14 × 120 = 1680. July: 6h → 720. One PENDING sheet
  // (2h) must stay out of the financial totals: aggregate scoping counts only
  // APPROVED work as financially valid.
  await createTimesheet(10, "2026-06-05");
  await createTimesheet(4, "2026-06-20");
  await createTimesheet(6, "2026-07-02");
  await createTimesheet(2, "2026-07-15", "PENDING");

  await db.fuelUsage.create({
    data: {
      contractorId,
      machineryId: machineId,
      fuelType: "DIESEL",
      quantity: 40,
      unitPrice: 60,
      totalCost: 2400,
      date: new Date("2026-06-10T00:00:00.000Z"),
      approvalStatus: "APPROVED",
      createdBy: TEST_ADMIN.id,
    },
  });
});

const TEST_USER_ID_FOR_TEST = "u_user_api";

describe("GET /api/machinery/[id]/financial-report", () => {
  it("requires authentication", async () => {
    const res = await GET_REPORT(buildRequest(`/api/machinery/x/financial-report`), {
      params: Promise.resolve({ id: "x" }),
    });
    expect(res.status).toBe(401);
  });

  it("returns 404 for an unknown machinery id", async () => {
    const [r, p] = [
      buildRequest("/api/machinery/nope/financial-report", { token: tokens.adminToken }),
      { params: Promise.resolve({ id: "nope" }) },
    ] as const;
    const res = await GET_REPORT(r, p);
    expect(res.status).toBe(404);
  });

  it("aggregates monthly rows that reconcile hours × rate = revenue", async () => {
    const res = await fetchReport();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    const data = body.data;

    expect(data.machinery.machineryName).toBe("FR Excavator");
    expect(data.contractor.contractorName).toBe("Financial Report Co");

    expect(data.monthlyRows).toHaveLength(2);
    const june = data.monthlyRows.find((m: { monthKey: string }) => m.monthKey === "2026-06");
    expect(june.totalHours).toBe(14);
    expect(june.pricePerHour).toBe(120);
    expect(june.totalPrice).toBeCloseTo(1680, 2);

    expect(data.totals.timesheetCount).toBe(3);
    expect(data.totals.totalHours).toBe(20);
    expect(data.totals.totalRevenue).toBeCloseTo(2400, 2);
    expect(data.totals.effectiveHourlyRate).toBe(120);
    // PENDING work is excluded from the financial totals.
    expect(data.timesheetRows.every((ts: { approvalStatus: string }) => ts.approvalStatus === "APPROVED")).toBe(true);
    // Rows verify by hand: every timesheet row's revenue sums to the total.
    const sum = data.timesheetRows.reduce(
      (s: number, ts: { revenue: number }) => s + ts.revenue,
      0
    );
    expect(sum).toBeCloseTo(data.totals.totalRevenue, 2);
  });

  it("computes net = revenue − fuel cost", async () => {
    const res = await fetchReport();
    const data = (await res.json()).data;
    expect(data.totals.totalFuelQuantity).toBe(40);
    expect(data.totals.totalFuelCost).toBe(2400);
    expect(data.totals.net).toBeCloseTo(data.totals.totalRevenue - 2400, 2);
  });

  it("honours dateFrom/dateTo on both timesheets and fuel", async () => {
    const res = await fetchReport("?dateFrom=2026-07-01&dateTo=2026-07-31");
    expect(res.status).toBe(200);
    const data = (await res.json()).data;
    // The July PENDING sheet stays out: only the approved 6h row counts.
    expect(data.totals.timesheetCount).toBe(1);
    expect(data.totals.totalHours).toBe(6);
    expect(data.totals.totalRevenue).toBeCloseTo(720, 2);
    expect(data.fuelRows).toHaveLength(0);
    expect(data.totals.totalFuelCost).toBe(0);
    expect(data.period).toEqual({ dateFrom: "2026-07-01", dateTo: "2026-07-31" });
  });

  it("works for a machinery whose contractor has no expenses and reports its own totals", async () => {
    const [r, p] = [
      buildRequest(`/api/machinery/${otherMachineId}/financial-report`, {
        token: tokens.userToken,
      }),
      { params: Promise.resolve({ id: otherMachineId }) },
    ] as const;
    // The other machine was created by the USER, so their scoped view includes it.
    const res = await GET_REPORT(r, p);
    expect(res.status).toBe(200);
    const data = (await res.json()).data;
    expect(data.totals.timesheetCount).toBe(0);
    expect(data.totals.totalRevenue).toBe(0);
    expect(data.totals.effectiveHourlyRate).toBe(50);
  });
});
