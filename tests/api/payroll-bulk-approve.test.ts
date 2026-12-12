import { describe, it, expect, beforeEach } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, type SeedResult } from "../helpers";
import { POST as bulkApprove } from "@/app/api/payroll/bulk-approve/route";
import { generatePayroll, approvePayroll } from "@/services/hr.service";
import { toMinor } from "@/lib/money";

/**
 * Bulk approval reuses the single-row `approvePayroll` service per draft, so
 * these tests assert the batch wrapper: only DRAFTs are approved, non-drafts
 * are skipped, an empty/oversized body is rejected, and the permission gate
 * holds — without ever creating a payment.
 */

async function makeEmployee(userId: string, n: number) {
  const emp = await db.employee.create({
    data: {
      fullName: `Bulk Emp ${n}`,
      fatherName: "F",
      phoneNumber: `070000000${n}`,
      jobTitle: "Driver",
      department: "LABOR",
      employmentType: "FULL_TIME",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: userId,
      baseSalaryMinor: toMinor(25000),
      workStartTime: "07:00",
      workEndTime: "18:00",
      breakMinutes: 60,
    },
  });
  await db.salaryHistory.create({
    data: {
      employeeId: emp.id,
      amountMinor: toMinor(25000),
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });
  return emp;
}

async function juneDraft(employeeId: string, byId: string) {
  const { payroll } = await generatePayroll({
    employeeId,
    periodStart: new Date("2026-06-01"),
    periodEnd: new Date("2026-06-30"),
    createdById: byId,
  });
  return payroll;
}

const post = (token: string, ids: unknown[]) =>
  bulkApprove(buildRequest("/api/payroll/bulk-approve", { token, method: "POST", body: { ids } }));

describe("POST /api/payroll/bulk-approve", () => {
  let s: SeedResult;

  beforeEach(async () => {
    s = await seedUsers();
  });

  it("approves every selected draft and leaves payments untouched", async () => {
    const e1 = await makeEmployee(s.admin.id, 1);
    const e2 = await makeEmployee(s.admin.id, 2);
    const d1 = await juneDraft(e1.id, s.admin.id);
    const d2 = await juneDraft(e2.id, s.admin.id);

    const res = await post(s.adminToken, [d1.id, d2.id]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.approved).toBe(2);
    expect(body.data.skipped).toBe(0);
    expect(body.data.failed).toHaveLength(0);

    const after = await db.payroll.findMany({ where: { id: { in: [d1.id, d2.id] } } });
    expect(after.every((p) => p.status === "APPROVED")).toBe(true);
    // Approval never records a payment.
    const payments = await db.payrollPayment.count({ where: { payrollId: { in: [d1.id, d2.id] } } });
    expect(payments).toBe(0);
  });

  it("skips payrolls that are not in DRAFT", async () => {
    const e1 = await makeEmployee(s.admin.id, 1);
    const e2 = await makeEmployee(s.admin.id, 2);
    const draft = await juneDraft(e1.id, s.admin.id);
    const alreadyApproved = await juneDraft(e2.id, s.admin.id);
    await approvePayroll(alreadyApproved.id, s.admin.id);

    const res = await post(s.adminToken, [draft.id, alreadyApproved.id]);
    const body = await res.json();
    expect(body.data.approved).toBe(1);
    expect(body.data.skipped).toBe(1);
    expect(body.data.failed).toHaveLength(0);
  });

  it("de-duplicates repeated ids so one payroll is approved once", async () => {
    const e1 = await makeEmployee(s.admin.id, 1);
    const draft = await juneDraft(e1.id, s.admin.id);

    const res = await post(s.adminToken, [draft.id, draft.id, draft.id]);
    const body = await res.json();
    expect(body.data.approved).toBe(1);
    expect(body.data.skipped).toBe(0);
  });

  it("rejects an empty selection and an oversized batch", async () => {
    const empty = await post(s.adminToken, []);
    expect(empty.status).toBe(400);

    const tooMany = await post(
      s.adminToken,
      Array.from({ length: 51 }, (_, i) => `fake-${i}`)
    );
    expect(tooMany.status).toBe(400);
  });

  it("rejects a mixed in-scope and foreign payroll batch before approving either payroll", async () => {
    const ownEmployee = await makeEmployee(s.manager.id, 7);
    const foreignEmployee = await makeEmployee(s.admin.id, 8);
    const ownDraft = await juneDraft(ownEmployee.id, s.manager.id);
    const foreignDraft = await juneDraft(foreignEmployee.id, s.admin.id);

    const res = await post(s.managerToken, [ownDraft.id, foreignDraft.id]);
    expect(res.status).toBe(404);

    const after = await db.payroll.findMany({
      where: { id: { in: [ownDraft.id, foreignDraft.id] } },
    });
    expect(after).toHaveLength(2);
    expect(after.every((payroll) => payroll.status === "DRAFT")).toBe(true);
  });

  it("requires employees:payroll:manage", async () => {
    const res = await post(s.userToken, ["whatever"]);
    expect(res.status).toBe(403);
  });
});
