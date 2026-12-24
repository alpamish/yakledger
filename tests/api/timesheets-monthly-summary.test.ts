import { GET as GET_MONTHLY_SUMMARY } from "@/app/api/timesheets/monthly-summary/route";
import { POST as POST_TIMESHEET } from "@/app/api/timesheets/route";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, grantRecordAccess } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let contractorName: string;
let excavatorId: string;
let loaderId: string;

async function createTimesheet(
  token: string,
  machineryId: string,
  date: string,
  totalHours: number,
  overtimeHours = 0
) {
  const res = await POST_TIMESHEET(
    buildRequest("/api/timesheets", {
      token,
      method: "POST",
      body: {
        contractorId: (await db.machinery.findUniqueOrThrow({ where: { id: machineryId } })).assignedContractorId,
        machineryId,
        date,
        totalHours,
        overtimeHours,
      },
    })
  );
  expect(res.status).toBe(201);
  return res;
}

function summaryRequest(month: string, options: { token?: string; machineryId?: string } = {}) {
  const params = new URLSearchParams({ month });
  if (options.machineryId) params.set("machineryId", options.machineryId);
  return buildRequest(`/api/timesheets/monthly-summary?${params.toString()}`, {
    token: options.token ?? tokens.adminToken,
  });
}

beforeAll(async () => {
  tokens = await seedUsers();
  contractorName = "Monthly Summary Co";

  // Hourly rates win over the daily/monthly derived ones, so expected revenue
  // is hours × hourlyRate with no rounding surprises.
  const res = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName,
        fatherName: "Father",
        phoneNumber: "0722222222",
        contractorType: "MACHINERY_CONTRACTOR",
        machinery: [
          {
            machineryName: "Excavator E1",
            machineryType: "EXCAVATOR",
            hourlyRate: 100,
            dailyRate: 800,
            monthlyRate: 0,
            workHoursPerDay: 8,
            contractDaysPerMonth: 28,
          },
          {
            machineryName: "Loader L1",
            machineryType: "LOADER",
            hourlyRate: 50,
            dailyRate: 400,
            monthlyRate: 0,
            workHoursPerDay: 8,
            contractDaysPerMonth: 28,
          },
        ],
      },
    })
  );
  expect(res.status).toBe(201);
  const contractor = await db.contractor.findFirstOrThrow({ where: { contractorName } });
  excavatorId = (
    await db.machinery.findFirstOrThrow({
      where: { assignedContractorId: contractor.id, machineryName: "Excavator E1" },
    })
  ).id;
  loaderId = (
    await db.machinery.findFirstOrThrow({
      where: { assignedContractorId: contractor.id, machineryName: "Loader L1" },
    })
  ).id;
  // The non-admin scoping test below creates a timesheet against these shared
  // fixtures, so share the referenced records with USER explicitly.
  await grantRecordAccess("contractor", contractor.id, tokens.user.id);
  await grantRecordAccess("machinery", excavatorId, tokens.user.id);
  await grantRecordAccess("machinery", loaderId, tokens.user.id);
});

describe("GET /api/timesheets/monthly-summary", () => {
  beforeAll(async () => {
    // Two entries on Jun 2 (one with overtime), one on Jun 15.
    await createTimesheet(tokens.adminToken, excavatorId, "2026-06-02", 8);
    await createTimesheet(tokens.adminToken, excavatorId, "2026-06-02", 4, 2);
    await createTimesheet(tokens.adminToken, loaderId, "2026-06-15", 6);
  });

  it("aggregates daily hours, per-contractor and per-machinery revenue", async () => {
    const res = await GET_MONTHLY_SUMMARY(summaryRequest("2026-06"));
    expect(res.status).toBe(200);
    const { data } = await res.json();

    expect(data.month).toBe("2026-06");
    expect(data.dailyRows).toHaveLength(2);
    expect(data.dailyRows[0]).toMatchObject({
      day: 2,
      date: "2026-06-02",
      totalHours: 12,
      overtimeHours: 2,
      entries: 2,
      contractors: contractorName,
    });
    expect(data.dailyRows[1]).toMatchObject({ day: 15, totalHours: 6, entries: 1 });

    expect(data.totals).toEqual({
      totalHours: 18,
      overtimeHours: 2,
      workingDays: 2,
      entries: 3,
    });

    // 12h × 100 + 6h × 50
    expect(data.byContractor).toEqual([
      { name: contractorName, hours: 18, revenue: 1500 },
    ]);
    expect(data.byMachinery.map((m: { name: string; hours: number; hourlyRate: number; revenue: number }) => ({
      name: m.name,
      hours: m.hours,
      hourlyRate: m.hourlyRate,
      revenue: m.revenue,
    }))).toEqual([
      { name: "Excavator E1", hours: 12, hourlyRate: 100, revenue: 1200 },
      { name: "Loader L1", hours: 6, hourlyRate: 50, revenue: 300 },
    ]);

    expect(data.totalRevenue).toBe(1500);
    expect(data.avgHourlyRate).toBe(83.33);
  });

  it("filters by machinery", async () => {
    const res = await GET_MONTHLY_SUMMARY(
      summaryRequest("2026-06", { machineryId: loaderId })
    );
    expect(res.status).toBe(200);
    const { data } = await res.json();

    expect(data.dailyRows).toHaveLength(1);
    expect(data.dailyRows[0]).toMatchObject({ day: 15, totalHours: 6 });
    expect(data.totals.entries).toBe(1);
    expect(data.totalRevenue).toBe(300);
    expect(data.byMachinery).toHaveLength(1);
    expect(data.byMachinery[0].name).toBe("Loader L1");
  });

  it("returns empty aggregates for a month with no timesheets", async () => {
    const res = await GET_MONTHLY_SUMMARY(summaryRequest("2025-01"));
    expect(res.status).toBe(200);
    const { data } = await res.json();

    expect(data.dailyRows).toEqual([]);
    expect(data.byContractor).toEqual([]);
    expect(data.byMachinery).toEqual([]);
    expect(data.totals).toEqual({
      totalHours: 0,
      overtimeHours: 0,
      workingDays: 0,
      entries: 0,
    });
    expect(data.totalRevenue).toBe(0);
    expect(data.avgHourlyRate).toBe(0);
  });

  it("rejects a malformed month", async () => {
    for (const month of ["2026-13", "2026-6", "nope", ""]) {
      const res = await GET_MONTHLY_SUMMARY(summaryRequest(month));
      expect(res.status).toBe(400);
    }
  });

  it("scopes the aggregation like the list endpoint (pending excluded for admins)", async () => {
    // A plain USER only sees their own records in the list scope, and their
    // new timesheet is PENDING; an admin's list scope is APPROVED + REJECTED.
    await createTimesheet(tokens.userToken, excavatorId, "2026-07-03", 5);

    const adminRes = await GET_MONTHLY_SUMMARY(summaryRequest("2026-07"));
    expect(adminRes.status).toBe(200);
    const adminData = (await adminRes.json()).data;
    expect(adminData.dailyRows).toEqual([]);
    expect(adminData.totalRevenue).toBe(0);

    const userRes = await GET_MONTHLY_SUMMARY(
      summaryRequest("2026-07", { token: tokens.userToken })
    );
    expect(userRes.status).toBe(200);
    const userData = (await userRes.json()).data;
    expect(userData.dailyRows).toHaveLength(1);
    expect(userData.totals.totalHours).toBe(5);
    expect(userData.totalRevenue).toBe(500);
  });
});
