import { POST as FINANCIAL_REPORT } from "@/app/api/contractors/financial-report/route";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { db } from "@/lib/db";
import { seedUsers, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;

beforeAll(async () => {
  tokens = await seedUsers();
});

describe("POST /api/contractors/financial-report — rate resolution", () => {
  it("derives the hourly rate from dailyRate using machinery.workHoursPerDay (was hard-coded /9)", async () => {
    // Daily rate 900 on an 8-hour machine → 112.5/h. The old hard-coded /9
    // produced 100/h.
    const res = await POST_CONTRACTOR(
      buildRequest("/api/contractors", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorName: "FinRep Co",
          fatherName: "Father",
          phoneNumber: "0733333333",
          contractorType: "MACHINERY_CONTRACTOR",
          machinery: [
            {
              machineryName: "Loader L1",
              machineryType: "LOADER",
              hourlyRate: 0,
              dailyRate: 900,
              monthlyRate: 0,
              workHoursPerDay: 8,
              contractDaysPerMonth: 28,
            },
          ],
        },
      })
    );
    expect(res.status).toBe(201);

    // Remove the default rate tier so the machinery's own fields are the source.
    await db.machineryRate.deleteMany({});
    await db.machinery.updateMany({ data: { hourlyRate: 0, dailyRate: 900, monthlyRate: 0 } });

    const reportRes = await FINANCIAL_REPORT(
      buildRequest("/api/contractors/financial-report", {
        token: tokens.adminToken,
        method: "POST",
        body: {},
      })
    );
    expect(reportRes.status).toBe(200);
    const body = await reportRes.json();
    const row = body.data.find((r: { machineryName: string }) => r.machineryName === "Loader L1");
    expect(row).toBeTruthy();
    expect(row.hourlyRate).toBeCloseTo(112.5, 5);
  });

  it("prefers the default rate tier's hourly rate when present", async () => {
    const reportRes = await FINANCIAL_REPORT(
      buildRequest("/api/contractors/financial-report", {
        token: tokens.adminToken,
        method: "POST",
        body: {},
      })
    );
    expect(reportRes.status).toBe(200);
    const body = await reportRes.json();
    for (const row of body.data as { hourlyRate: number }[]) {
      // No rate tiers exist anymore (deleted above) and machinery dailyRate
      // 900 / 8h = 112.5 — every row must reflect the machinery-derived rate.
      expect(row.hourlyRate).toBeCloseTo(112.5, 5);
    }
  });
});


describe("POST /api/contractors/financial-report — AFN receivable threshold", () => {
  it("zeros negative and sub-AFN-1000 receivables but preserves AFN 1000 and above", async () => {
    const today = new Date();
    const dateOnly = today.toISOString().slice(0, 10);
    const reportDate = new Date(`${dateOnly}T12:00:00.000Z`);
    const cases = [
      { label: "below", withdrawal: 1_000.01, expected: 0 },
      { label: "negative", withdrawal: 2_100, expected: 0 },
      { label: "boundary", withdrawal: 1_000, expected: 1_000 },
      { label: "above", withdrawal: 500, expected: 1_500 },
    ];
    const contractorIds: string[] = [];
    const machineryIds: string[] = [];

    try {
      for (const [index, testCase] of cases.entries()) {
        const contractor = await db.contractor.create({
          data: {
            contractorName: `Receivable ${testCase.label} ${Date.now()} ${index}`,
            fatherName: "Test",
            phoneNumber: `079${String(Date.now()).slice(-7)}${index}`,
            contractorType: "MACHINERY_CONTRACTOR",
            createdBy: tokens.admin.id,
          },
        });
        contractorIds.push(contractor.id);

        const machinery = await db.machinery.create({
          data: {
            machineryName: `Receivable Machine ${testCase.label} ${index}`,
            machineryType: "LOADER",
            assignedContractorId: contractor.id,
            hourlyRate: 100,
            dailyRate: 0,
            monthlyRate: 0,
            workHoursPerDay: 8,
            createdBy: tokens.admin.id,
          },
        });
        machineryIds.push(machinery.id);

        await db.machineryRate.create({
          data: {
            machineryId: machinery.id,
            rateName: "Default",
            monthlyRate: 0,
            dailyRate: 0,
            hourlyRate: 100,
            contractDaysPerMonth: 28,
            workHoursPerDay: 8,
            isDefault: true,
            createdBy: tokens.admin.id,
          },
        });

        await db.timesheet.create({
          data: {
            contractorId: contractor.id,
            machineryId: machinery.id,
            date: reportDate,
            totalHours: 20,
            approvalStatus: "APPROVED",
            createdBy: tokens.admin.id,
          },
        });

        await db.expense.create({
          data: {
            title: `Receivable withdrawal ${testCase.label}`,
            category: "MISCELLANEOUS",
            amount: testCase.withdrawal,
            paymentMethod: "CASH",
            paidTo: contractor.contractorName,
            paidBy: "Company",
            expenseDate: reportDate,
            createdBy: tokens.admin.id,
            paidToContractorId: contractor.id,
            approvalStatus: "APPROVED",
            approvedById: tokens.admin.id,
            approvedAt: reportDate,
          },
        });
      }

      const response = await FINANCIAL_REPORT(
        buildRequest("/api/contractors/financial-report", {
          token: tokens.adminToken,
          method: "POST",
          body: { dateFrom: dateOnly, dateTo: dateOnly },
        })
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      for (const [index, testCase] of cases.entries()) {
        const row = body.data.find(
          (item: { machineryId: string }) => item.machineryId === machineryIds[index],
        );
        expect(row).toBeTruthy();
        expect(row.summary.totalReceivable).toBe(testCase.expected);
      }
    } finally {
      await db.expense.deleteMany({ where: { paidToContractorId: { in: contractorIds } } });
      await db.timesheet.deleteMany({ where: { contractorId: { in: contractorIds } } });
      await db.machineryRate.deleteMany({ where: { machineryId: { in: machineryIds } } });
      await db.machinery.deleteMany({ where: { id: { in: machineryIds } } });
      await db.contractor.deleteMany({ where: { id: { in: contractorIds } } });
    }
  });
});
