// Project Cost page (/api/project-cost) + Cost Summary report
// (/api/project-cost/summary) must price timesheets with the canonical
// linked-tier snapshot resolution used everywhere else (Work Hours,
// Machinery Summary, contractor profile): linked tier -> default tier ->
// machinery rates, per-sheet round2. Previously both routes priced
// `hours × (linked tier ?? 0)` — unlinked sheets cost 0 — and the page
// additionally double-counted machinery payments across sections and
// inflated detail totals by adding payments on top of earned cost.
import { GET as GET_PROJECT_COST } from "@/app/api/project-cost/route";
import { GET as GET_SUMMARY } from "@/app/api/project-cost/summary/route";
import { GET as GET_WORK_HOURS } from "@/app/api/machinery/work-hours-summary/route";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { POST as POST_MACHINERY } from "@/app/api/machinery/route";
import { POST as POST_RATE } from "@/app/api/machinery/[id]/rates/route";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN, TEST_USER, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let machineryContractorId: string;
let laborContractorId: string;
let machineryId: string;
let secondTierId: string;

async function createContractor(name: string, contractorType: string): Promise<string> {
  const res = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: name,
        fatherName: "Father",
        phoneNumber: "0704000000",
        contractorType,
      },
    })
  );
  const body = await res.json();
  expect(res.status).toBe(201);
  return body.data.id;
}

/** Recent date so the page's 6-month monthly trend always includes it. */
function recentDate(): Date {
  return new Date(Date.now() - 24 * 60 * 60 * 1000);
}

async function setUserPermission(
  userId: string,
  permissionName: string,
  granted: boolean
): Promise<void> {
  const permission = await db.permission.findUniqueOrThrow({
    where: { name: permissionName },
  });
  if (granted) {
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId, permissionId: permission.id } },
      create: { userId, permissionId: permission.id, granted: true },
      update: { granted: true },
    });
  } else {
    await db.userPermission.deleteMany({
      where: { userId, permissionId: permission.id },
    });
  }
}

beforeAll(async () => {
  tokens = await seedUsers();
  machineryContractorId = await createContractor("PC Excavator Co", "MACHINERY_CONTRACTOR");
  laborContractorId = await createContractor("PC Labor Co", "LABOR_CONTRACTOR");

  // Machine with auto default tier @100 plus a non-default tier @80.
  const resM = await POST_MACHINERY(
    buildRequest("/api/machinery", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        machineryName: "PC Excavator",
        machineryType: "EXCAVATOR",
        assignedContractorId: machineryContractorId,
        hourlyRate: 100,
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

  // Approved work: 10h on the linked @80 tier + 5h unlinked (default @100)
  // = 1,300. A PENDING sheet (2h) must be excluded everywhere.
  const base = {
    contractorId: machineryContractorId,
    machineryId,
    createdBy: TEST_ADMIN.id,
  };
  await db.timesheet.create({
    data: { ...base, machineryRateId: secondTierId, date: recentDate(), totalHours: 10, approvalStatus: "APPROVED" },
  });
  await db.timesheet.create({
    data: { ...base, date: recentDate(), totalHours: 5, approvalStatus: "APPROVED" },
  });
  await db.timesheet.create({
    data: { ...base, date: recentDate(), totalHours: 2, approvalStatus: "PENDING" },
  });

  // Payments: 400 to the machinery contractor, 300 to the labor contractor.
  const expense = (paidToContractorId: string, amount: number) =>
    db.expense.create({
      data: {
        title: "Contractor payment",
        category: "MISCELLANEOUS",
        amount,
        paymentMethod: "CASH",
        paidTo: "contractor",
        paidBy: TEST_ADMIN.id,
        expenseDate: recentDate(),
        createdBy: TEST_ADMIN.id,
        paidToContractorId,
        approvalStatus: "APPROVED",
      },
    });
  await expense(machineryContractorId, 400);
  await expense(laborContractorId, 300);
});

// Canonical expectations for the seed data above.
const EARNED = 10 * 80 + 5 * 100; // 1300 — linked @80 + default @100, PENDING excluded
const HOURS = 15;

describe("GET /api/project-cost/summary (Reports → Cost Summary)", () => {
  it("requires authentication", async () => {
    const res = await GET_SUMMARY(buildRequest("/api/project-cost/summary"));
    expect(res.status).toBe(401);
  });

  it("prices approved timesheets at their linked/default tier, not 0 for unlinked ones", async () => {
    const res = await GET_SUMMARY(
      buildRequest("/api/project-cost/summary", { token: tokens.adminToken })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);

    expect(body.data.totalMachinery).toBe(EARNED);
    const detail = body.data.machineryDetails.find(
      (d: { name: string }) => d.name === "PC Excavator Co"
    );
    expect(detail).toBeDefined();
    expect(detail.totalHours).toBe(HOURS); // PENDING 2h excluded
    expect(detail.total).toBe(EARNED);
    expect(detail.paid).toBe(400);
    expect(detail.unpaid).toBe(900);
    // Effective rate verifies by hand: hours × rate ≈ cost.
    expect(detail.hourlyRate).toBe(Math.round((EARNED / HOURS) * 100) / 100);
  });

  it("requires employees:salary:view on both project-cost endpoints", async () => {
    await setUserPermission(TEST_USER.id, "projectCost:view", true);
    await setUserPermission(TEST_USER.id, "employees:salary:view", false);
    try {
      const summaryRes = await GET_SUMMARY(
        buildRequest("/api/project-cost/summary", { token: tokens.userToken })
      );
      expect(summaryRes.status).toBe(403);
      const pageRes = await GET_PROJECT_COST(
        buildRequest("/api/project-cost", { token: tokens.userToken })
      );
      expect(pageRes.status).toBe(403);
    } finally {
      await setUserPermission(TEST_USER.id, "projectCost:view", false);
    }
  });

  it("does not expose salary details for employees outside the actor's employee scope", async () => {
    const hiddenEmployee = await db.employee.create({
      data: {
        fullName: "Project Cost Hidden Salary Employee",
        fatherName: "Test",
        phoneNumber: "0704999000",
        jobTitle: "Operator",
        department: "OPERATIONS",
        salary: 30000,
        hireDate: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
        status: "ACTIVE",
        createdBy: TEST_ADMIN.id,
      },
    });
    await setUserPermission(TEST_USER.id, "projectCost:view", true);
    await setUserPermission(TEST_USER.id, "employees:salary:view", true);
    await setUserPermission(TEST_USER.id, "employees:attendance:view", true);
    try {
      const response = await GET_SUMMARY(
        buildRequest("/api/project-cost/summary", { token: tokens.userToken })
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data.salaryDetails.some(
        (detail: { name: string }) => detail.name === hiddenEmployee.fullName
      )).toBe(false);
    } finally {
      await setUserPermission(TEST_USER.id, "projectCost:view", false);
      await setUserPermission(TEST_USER.id, "employees:salary:view", false);
      await setUserPermission(TEST_USER.id, "employees:attendance:view", false);
      await db.employee.delete({ where: { id: hiddenEmployee.id } });
    }
  });

  it("ties out exactly with the Work Hours per Machinery report", async () => {
    const resS = await GET_SUMMARY(
      buildRequest("/api/project-cost/summary", { token: tokens.adminToken })
    );
    const summary = (await resS.json()).data;

    const resW = await GET_WORK_HOURS(
      buildRequest("/api/machinery/work-hours-summary?pageSize=1000", { token: tokens.adminToken })
    );
    const whRow = (await resW.json()).data.data.find(
      (r: { machineryId: string }) => r.machineryId === machineryId
    );
    expect(whRow).toBeDefined();

    expect(summary.totalMachinery).toBe(whRow.totalCost);
    expect(summary.machineryDetails[0].hourlyRate).toBe(whRow.effectiveHourlyRate);
  });
});

describe("GET /api/project-cost (Project Cost page)", () => {
  it("requires authentication", async () => {
    const res = await GET_PROJECT_COST(buildRequest("/api/project-cost"));
    expect(res.status).toBe(401);
  });

  it("computes machinery cost canonically (paid + max(0, earned − paid))", async () => {
    const res = await GET_PROJECT_COST(
      buildRequest("/api/project-cost", { token: tokens.adminToken })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);

    expect(body.data.machinery.paid).toBe(400);
    expect(body.data.machinery.unpaid).toBe(EARNED - 400);
    expect(body.data.machinery.total).toBe(EARNED); // 1300, not 2h×0 extra
  });

  it("does not double-count machinery contractors in Contractor Payments", async () => {
    const res = await GET_PROJECT_COST(
      buildRequest("/api/project-cost", { token: tokens.adminToken })
    );
    const data = (await res.json()).data;

    // Only the labor contractor's 300 — the machinery contractor's 400 lives
    // in the Machinery section.
    expect(data.contractorPayments.paid).toBe(300);
    expect(data.contractorPayments.total).toBe(300);
    const names = data.details.contractorPayments.map((d: { name: string }) => d.name);
    expect(names).toContain("PC Labor Co");
    expect(names).not.toContain("PC Excavator Co");
  });

  it("shows detail rows as earned cost with payments separate (no inflation)", async () => {
    const res = await GET_PROJECT_COST(
      buildRequest("/api/project-cost", { token: tokens.adminToken })
    );
    const data = (await res.json()).data;

    const detail = data.details.machinery.find(
      (d: { name: string }) => d.name === "PC Excavator Co"
    );
    expect(detail).toBeDefined();
    // Old bug: total = earned + paid = 1700. Now total is the earned cost.
    expect(detail.total).toBe(EARNED);
    expect(detail.paid).toBe(400);
    expect(detail.unpaid).toBe(EARNED - 400);
  });

  it("excludes pending timesheets and includes approved work in the monthly trend", async () => {
    const res = await GET_PROJECT_COST(
      buildRequest("/api/project-cost", { token: tokens.adminToken })
    );
    const data = (await res.json()).data;

    const monthKey = recentDate().toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
    });
    const trend = data.monthlyTrend.find((m: { month: string }) => m.month === monthKey);
    expect(trend).toBeDefined();
    expect(trend.machineryCost).toBe(EARNED); // PENDING 2h at 0 or 100 would break this
    expect(trend.contractorCost).toBe(0); // labor sheets don't exist / aren't machinery-priced
  });

  it("includes project-assigned employees in attendance-based salary costs only", async () => {
    const assigned = await db.employee.create({
      data: {
        fullName: "Project Cost Assigned Attendance Employee",
        fatherName: "Test",
        phoneNumber: "0704999011",
        jobTitle: "Operator",
        department: "OPERATIONS",
        salary: 30000,
        hireDate: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
        status: "ACTIVE",
        createdBy: TEST_ADMIN.id,
      },
    });
    const outside = await db.employee.create({
      data: {
        fullName: "Project Cost Outside Attendance Employee",
        fatherName: "Test",
        phoneNumber: "0704999012",
        jobTitle: "Operator",
        department: "OPERATIONS",
        salary: 30000,
        hireDate: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
        status: "ACTIVE",
        createdBy: TEST_ADMIN.id,
      },
    });
    const project = `Project Cost Attendance ${Date.now()}`;
    await db.employeeProjectAssignment.create({
      data: {
        employeeId: assigned.id,
        project,
        startDate: new Date("2026-01-01"),
        createdById: TEST_ADMIN.id,
      },
    });
    await db.userProjectAccess.create({
      data: {
        userId: TEST_USER.id,
        project,
        accessLevel: "READ",
        grantedById: TEST_ADMIN.id,
      },
    });
    const date = recentDate();
    await db.attendance.createMany({
      data: [
        {
          employeeId: assigned.id,
          date,
          status: "PRESENT",
          createdBy: TEST_ADMIN.id,
          approvalStatus: "APPROVED",
        },
        {
          employeeId: outside.id,
          date,
          status: "PRESENT",
          createdBy: TEST_ADMIN.id,
          approvalStatus: "APPROVED",
        },
      ],
    });
    await setUserPermission(TEST_USER.id, "projectCost:view", true);
    await setUserPermission(TEST_USER.id, "employees:salary:view", true);
    await setUserPermission(TEST_USER.id, "employees:attendance:view", true);
    try {
      const response = await GET_PROJECT_COST(
        buildRequest("/api/project-cost", { token: tokens.userToken })
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      const names = body.data.details.employeeSalaries.map(
        (detail: { name: string }) => detail.name
      );
      expect(names).toContain(assigned.fullName);
      expect(names).not.toContain(outside.fullName);
    } finally {
      await db.attendance.deleteMany({
        where: { employeeId: { in: [assigned.id, outside.id] } },
      });
      await db.employeeProjectAssignment.deleteMany({
        where: { employeeId: assigned.id, project },
      });
      await db.userProjectAccess.deleteMany({
        where: { userId: TEST_USER.id, project },
      });
      await db.employee.deleteMany({
        where: { id: { in: [assigned.id, outside.id] } },
      });
      await setUserPermission(TEST_USER.id, "projectCost:view", false);
      await setUserPermission(TEST_USER.id, "employees:salary:view", false);
      await setUserPermission(TEST_USER.id, "employees:attendance:view", false);
    }
  });

  it("redacts related contractor and employee names outside the actor's scope", async () => {
    const hiddenEmployee = await db.employee.create({
      data: {
        fullName: "Project Cost Hidden Advance Employee",
        fatherName: "Test",
        phoneNumber: "0704999001",
        jobTitle: "Operator",
        department: "OPERATIONS",
        salary: 25000,
        hireDate: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000),
        status: "ACTIVE",
        createdBy: TEST_ADMIN.id,
      },
    });
    const hiddenContractor = await db.contractor.create({
      data: {
        contractorName: "Project Cost Hidden Contractor",
        fatherName: "Test",
        phoneNumber: "0704999002",
        contractorType: "LABOR_CONTRACTOR",
        createdBy: TEST_ADMIN.id,
      },
    });
    await setUserPermission(TEST_USER.id, "projectCost:view", true);
    await setUserPermission(TEST_USER.id, "employees:salary:view", true);
    await setUserPermission(TEST_USER.id, "employees:attendance:view", true);
    const probe = await db.expense.create({
      data: {
        title: "Scoped contractor leakage probe",
        category: "MISCELLANEOUS",
        amount: 321,
        paymentMethod: "CASH",
        paidTo: "probe",
        paidBy: "probe",
        expenseDate: recentDate(),
        createdBy: TEST_USER.id,
        paidToContractorId: hiddenContractor.id,
        paidToId: hiddenEmployee.id,
        approvalStatus: "APPROVED",
      },
    });
    const advance = await db.cashTransaction.create({
      data: {
        employeeId: hiddenEmployee.id,
        type: "ADVANCE",
        amount: 654,
        createdBy: TEST_USER.id,
        approvalStatus: "APPROVED",
      },
    });
    try {
      const res = await GET_PROJECT_COST(
        buildRequest("/api/project-cost", { token: tokens.userToken })
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(hiddenContractor.contractorName);
      expect(text).not.toContain(hiddenEmployee.fullName);
      expect(text).toContain(`Contractor ${hiddenContractor.id.slice(0, 8)}`);
      expect(text).toContain(`Employee ${hiddenEmployee.id.slice(0, 8)}`);
    } finally {
      await db.expense.delete({ where: { id: probe.id } });
      await db.cashTransaction.delete({ where: { id: advance.id } });
      await db.contractor.delete({ where: { id: hiddenContractor.id } });
      await db.employee.delete({ where: { id: hiddenEmployee.id } });
      await setUserPermission(TEST_USER.id, "projectCost:view", false);
      await setUserPermission(TEST_USER.id, "employees:salary:view", false);
      await setUserPermission(TEST_USER.id, "employees:attendance:view", false);
    }
  });
});
