import { describe, it, expect } from "vitest";
import {
  buildMachinerySummaryExcelData,
  paymentMonthKey,
  monthKeyToLabel,
  monthLabelToKey,
  type ReportItem,
  type ReportMonthlyWork,
} from "@/lib/machinery-summary-excel";

function work(
  monthLabel: string,
  totalHours: number,
  pricePerHour: number,
  totalWorkDays: number | null = 20,
): ReportMonthlyWork {
  return {
    monthLabel,
    totalHours,
    totalWorkDays,
    pricePerHour,
    totalPrice: Math.round(totalHours * pricePerHour * 100) / 100,
  };
}

function makeItem(overrides: Partial<ReportItem> & { machineryId: string }): ReportItem {
  return {
    machineryName: `Machine ${overrides.machineryId}`,
    driverName: null,
    plateNumber: `P-${overrides.machineryId}`,
    hourlyRate: 1000,
    contractorId: "c1",
    contractorName: "Contractor 1",
    monthlyWork: [],
    payments: [],
    ...overrides,
  };
}

function monthRow(
  rows: ReturnType<typeof buildMachinerySummaryExcelData>["monthlyRows"],
  machineryId: string,
  monthKey: string,
) {
  const row = rows.find((r) => r.machineryId === machineryId && r.monthKey === monthKey);
  expect(row, `row for ${machineryId} @ ${monthKey}`).toBeDefined();
  return row!;
}

describe("machinery summary excel — month key helpers", () => {
  it("extracts a yyyy-MM key from the route's payment dates", () => {
    expect(paymentMonthKey("2025/06/14")).toBe("2025-06");
    expect(paymentMonthKey("2025/12/01")).toBe("2025-12");
    expect(paymentMonthKey("garbage")).toBeNull();
    expect(paymentMonthKey("")).toBeNull();
  });

  it("round-trips month labels and keys", () => {
    expect(monthKeyToLabel("2025-06")).toBe("June 2025");
    expect(monthLabelToKey("June 2025")).toBe("2025-06");
    expect(monthLabelToKey("not a month")).toBeNull();
  });
});

describe("buildMachinerySummaryExcelData — date-matched payments", () => {
  it("subtracts each payment only from the month it was paid in (no FIFO)", () => {
    // 10,000 paid in June, 50,000 paid in May: June loses 10,000, May 50,000.
    const data = buildMachinerySummaryExcelData([
      makeItem({
        machineryId: "m1",
        monthlyWork: [
          work("May 2025", 50, 2000), // 100,000
          work("June 2025", 30, 2000), // 60,000
        ],
        payments: [
          { date: "2025/05/10", amount: 50000 },
          { date: "2025/06/10", amount: 10000 },
        ],
      }),
    ]);

    const may = monthRow(data.monthlyRows, "m1", "2025-05");
    const june = monthRow(data.monthlyRows, "m1", "2025-06");

    expect(may.totalPrice).toBe(100000);
    expect(may.paid).toBe(50000);
    expect(may.net).toBe(50000);

    expect(june.totalPrice).toBe(60000);
    expect(june.paid).toBe(10000);
    expect(june.net).toBe(50000);

    // Months come out chronological, one sheet per month.
    expect(data.months.map((m) => m.monthKey)).toEqual(["2025-05", "2025-06"]);
    expect(data.months[0].monthLabel).toBe("May 2025");
    expect(data.months[1].monthLabel).toBe("June 2025");
  });

  it("shows a negative net when a month is overpaid", () => {
    const data = buildMachinerySummaryExcelData([
      makeItem({
        machineryId: "m1",
        monthlyWork: [work("May 2025", 30, 1000)], // 30,000 earned
        payments: [{ date: "2025/05/20", amount: 50000 }],
      }),
    ]);

    const may = monthRow(data.monthlyRows, "m1", "2025-05");
    expect(may.paid).toBe(50000);
    expect(may.net).toBe(-20000);
    expect(data.summaryRows[0].totalReceivable).toBe(-20000);
  });

  it("includes a payment-only month with zero work", () => {
    const data = buildMachinerySummaryExcelData([
      makeItem({
        machineryId: "m1",
        monthlyWork: [work("June 2025", 10, 1000)], // 10,000 earned in June
        payments: [{ date: "2025/07/05", amount: 7000 }], // paid in July
      }),
    ]);

    expect(data.months.map((m) => m.monthKey)).toEqual(["2025-06", "2025-07"]);

    const july = monthRow(data.monthlyRows, "m1", "2025-07");
    expect(july.hours).toBe(0);
    expect(july.totalPrice).toBe(0);
    expect(july.paid).toBe(7000);
    expect(july.net).toBe(-7000);

    const june = monthRow(data.monthlyRows, "m1", "2025-06");
    expect(june.paid).toBe(0);
    expect(june.net).toBe(10000);
  });
});

describe("buildMachinerySummaryExcelData — multi-machine contractors", () => {
  it("splits each month's contractor payment pro-rata by that month's earnings, counted once", () => {
    const payments = [
      { date: "2025/05/10", amount: 10000 },
      { date: "2025/06/10", amount: 8000 },
    ];
    // Both machines carry the identical contractor payment list (as the route returns it).
    const data = buildMachinerySummaryExcelData([
      makeItem({
        machineryId: "mA",
        contractorId: "c1",
        monthlyWork: [
          work("May 2025", 30, 2000), // 60,000 of May's 100,000
          work("June 2025", 10, 2000), // 20,000 of June's 40,000
        ],
        payments,
      }),
      makeItem({
        machineryId: "mB",
        contractorId: "c1",
        monthlyWork: [
          work("May 2025", 20, 2000), // 40,000 of May's 100,000
        ],
        payments,
      }),
    ]);

    // May: 60/40 split of 10,000. June: only mA earned, so it takes all 8,000.
    expect(monthRow(data.monthlyRows, "mA", "2025-05").paid).toBe(6000);
    expect(monthRow(data.monthlyRows, "mB", "2025-05").paid).toBe(4000);
    expect(monthRow(data.monthlyRows, "mA", "2025-06").paid).toBe(8000);

    // No double counting: total paid across machines equals total payments.
    const totalPaid = data.monthlyRows.reduce((s, r) => s + r.paid, 0);
    expect(Math.round(totalPaid * 100) / 100).toBe(18000);
  });

  it("assigns a payment made in a zero-earning month to the contractor's first machine", () => {
    const payments = [{ date: "2025/03/15", amount: 5000 }];
    const data = buildMachinerySummaryExcelData([
      makeItem({ machineryId: "mA", contractorId: "c1", monthlyWork: [], payments }),
      makeItem({ machineryId: "mB", contractorId: "c1", monthlyWork: [], payments }),
    ]);

    expect(data.months.map((m) => m.monthKey)).toEqual(["2025-03"]);
    expect(monthRow(data.monthlyRows, "mA", "2025-03").paid).toBe(5000);
    expect(data.monthlyRows.filter((r) => r.machineryId === "mB")).toHaveLength(0);
  });

  it("keeps machines of different contractors independent", () => {
    const data = buildMachinerySummaryExcelData([
      makeItem({
        machineryId: "mA",
        contractorId: "c1",
        contractorName: "Contractor 1",
        monthlyWork: [work("May 2025", 10, 1000)], // 10,000
        payments: [{ date: "2025/05/10", amount: 4000 }],
      }),
      makeItem({
        machineryId: "mB",
        contractorId: "c2",
        contractorName: "Contractor 2",
        monthlyWork: [work("May 2025", 10, 1000)], // 10,000
        payments: [{ date: "2025/05/10", amount: 9000 }],
      }),
    ]);

    expect(monthRow(data.monthlyRows, "mA", "2025-05").paid).toBe(4000);
    expect(monthRow(data.monthlyRows, "mB", "2025-05").paid).toBe(9000);
  });
});

describe("buildMachinerySummaryExcelData — summary tie-out", () => {
  it("summary totals equal the sums of the month sheets", () => {
    const data = buildMachinerySummaryExcelData([
      makeItem({
        machineryId: "mA",
        contractorId: "c1",
        monthlyWork: [
          work("May 2025", 30, 2000),
          work("June 2025", 10, 2000),
        ],
        payments: [
          { date: "2025/05/10", amount: 12000 },
          { date: "2025/06/10", amount: 3000 },
        ],
      }),
      makeItem({
        machineryId: "mB",
        contractorId: "c1",
        monthlyWork: [work("May 2025", 20, 2000)],
        payments: [
          { date: "2025/05/10", amount: 12000 },
          { date: "2025/06/10", amount: 3000 },
        ],
      }),
    ]);

    for (const summary of data.summaryRows) {
      const rows = data.monthlyRows.filter((r) => r.machineryId === summary.machineryId);
      const sum = (pick: (r: (typeof rows)[number]) => number) =>
        Math.round(rows.reduce((s, r) => s + pick(r), 0) * 100) / 100;

      expect(summary.totalHours).toBe(sum((r) => r.hours));
      expect(summary.totalMoney).toBe(sum((r) => r.totalPrice));
      expect(summary.totalPaid).toBe(sum((r) => r.paid));
      expect(summary.totalReceivable).toBe(Math.round((summary.totalMoney - summary.totalPaid) * 100) / 100);
    }

    // Everything paid is attributed somewhere.
    expect(Math.round(data.summaryRows.reduce((s, r) => s + r.totalPaid, 0) * 100) / 100).toBe(15000);
    // Grand totals: earnings 60,000 + 20,000 + 40,000 = 120,000; 120,000 - 15,000 = 105,000.
    expect(Math.round(data.summaryRows.reduce((s, r) => s + r.totalMoney, 0) * 100) / 100).toBe(120000);
    expect(Math.round(data.summaryRows.reduce((s, r) => s + r.totalReceivable, 0) * 100) / 100).toBe(105000);
  });
});
