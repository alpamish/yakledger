// The Machinery Summary (financial report) and Work Hours per Machinery must
// price the same work identically: each timesheet bills at its linked rate
// tier (snapshot), falling back to the machine's default tier, then the
// machine's own rates. Previously the financial report priced every hour at
// the current default tier, so the two reports disagreed wherever a rate
// tier had changed over history.
import { POST as POST_FINANCIAL } from "@/app/api/contractors/financial-report/route";
import { GET as GET_WORK_HOURS } from "@/app/api/machinery/work-hours-summary/route";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { POST as POST_MACHINERY } from "@/app/api/machinery/route";
import { POST as POST_RATE } from "@/app/api/machinery/[id]/rates/route";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let contractorId: string;
let machineryId: string;
let secondTierId: string;

async function makeApprovedTimesheet(date: string, totalHours: number, machineryRateId?: string) {
  await db.timesheet.create({
    data: {
      contractorId,
      machineryId,
      machineryRateId: machineryRateId ?? null,
      date: new Date(`${date}T00:00:00.000Z`),
      totalHours,
      approvalStatus: "APPROVED",
      createdBy: TEST_ADMIN.id,
    },
  });
}

beforeAll(async () => {
  tokens = await seedUsers();

  const conRes = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: "Rate Alignment Co",
        fatherName: "Father",
        phoneNumber: "0703000000",
        contractorType: "MACHINERY_CONTRACTOR",
      },
    })
  );
  const conBody = await conRes.json();
  expect(conRes.status).toBe(201);
  contractorId = conBody.data.id;

  const resM = await POST_MACHINERY(
    buildRequest("/api/machinery", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        machineryName: "Align Excavator",
        machineryType: "EXCAVATOR",
        assignedContractorId: contractorId,
        hourlyRate: 100, // auto default tier @100
        dailyRate: 0,
        monthlyRate: 0,
      },
    })
  );
  const bodyM = await resM.json();
  expect(resM.status).toBe(201);
  machineryId = bodyM.data.id;

  const tierRes = await POST_RATE(
    buildRequest(`/api/machinery/${machineryId}/rates`, {
      token: tokens.adminToken,
      method: "POST",
      body: { rateName: "Second Contract", hourlyRate: 80, isDefault: false },
    }),
    { params: Promise.resolve({ id: machineryId }) }
  );
  const tierBody = await tierRes.json();
  expect(tierRes.status).toBe(201);
  secondTierId = tierBody.data.id;

  // June: 10h on the linked non-default tier @80 + 5h unlinked (default @100).
  await makeApprovedTimesheet("2026-06-10", 10, secondTierId);
  await makeApprovedTimesheet("2026-06-20", 5);
  // July: 4h unlinked (default @100).
  await makeApprovedTimesheet("2026-07-05", 4);
});

async function fetchFinancialRow() {
  const res = await POST_FINANCIAL(
    buildRequest("/api/contractors/financial-report", {
      token: tokens.adminToken,
      method: "POST",
      body: {},
    })
  );
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.success).toBe(true);
  const row = (body.data as Array<{
    machineryId: string;
    hourlyRate: number;
    summary: { totalHours: number; totalMoney: number };
    monthlyWork: Array<{ monthLabel: string; totalHours: number; pricePerHour: number; totalPrice: number }>;
  }>).find((r) => r.machineryId === machineryId);
  expect(row).toBeDefined();
  return row!;
}

describe("financial report — per-timesheet linked-tier pricing", () => {
  it("prices each timesheet at its linked tier instead of the current default for all hours", async () => {
    const row = await fetchFinancialRow();
    // 10h × 80 (linked) + 9h × 100 (default fallback) = 1,700 — NOT 19 × 100.
    expect(row.summary.totalHours).toBe(19);
    expect(row.summary.totalMoney).toBe(1700);
    expect(row.summary.totalMoney).not.toBe(1900);
    // Effective rate: 1700 / 19 so hours × rate verifies by hand.
    expect(row.hourlyRate).toBe(Math.round((1700 / 19) * 100) / 100);
  });

  it("prices each month with that month's weighted rate", async () => {
    const row = await fetchFinancialRow();
    expect(row.monthlyWork.map((m) => m.monthLabel)).toEqual(["June 2026", "July 2026"]);

    const june = row.monthlyWork[0];
    expect(june.totalHours).toBe(15);
    expect(june.totalPrice).toBe(1300); // 800 + 500
    expect(june.pricePerHour).toBe(86.67); // 1300 / 15

    const july = row.monthlyWork[1];
    expect(july.totalHours).toBe(4);
    expect(july.totalPrice).toBe(400);
    expect(july.pricePerHour).toBe(100);
  });

  it("ties out exactly with the Work Hours per Machinery report", async () => {
    const finRow = await fetchFinancialRow();

    const res = await GET_WORK_HOURS(
      buildRequest("/api/machinery/work-hours-summary?pageSize=1000", { token: tokens.adminToken })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const whRow = (body.data.data as Array<{
      machineryId: string;
      totalHours: number;
      totalCost: number;
      effectiveHourlyRate: number;
    }>).find((r) => r.machineryId === machineryId);
    expect(whRow).toBeDefined();

    // Same work, same answer in both reports.
    expect(whRow!.totalCost).toBe(finRow.summary.totalMoney);
    expect(whRow!.totalHours).toBe(finRow.summary.totalHours);
    expect(whRow!.effectiveHourlyRate).toBe(finRow.hourlyRate);
  });
});
