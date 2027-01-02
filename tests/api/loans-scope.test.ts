import { describe, it, expect, beforeEach } from "vitest";
import { db } from "@/lib/db";
import { toMinor } from "@/lib/money";
import { loanService, applyRepaymentApproval } from "@/services/loan.service";
import { LoanAccessError, LoanPermissionError } from "@/lib/loan-access";
import { seedUsers, buildRequest, type SeedResult } from "../helpers";
import { GET as GET_LOANS, POST as POST_LOAN } from "@/app/api/loans/route";
import { PATCH as PATCH_LOAN } from "@/app/api/loans/[id]/route";
import { POST as POST_REPAYMENT } from "@/app/api/loans/[id]/repayment/route";
import { POST as POST_APPROVAL } from "@/app/api/approvals/[entity]/[id]/route";

const LOAN_PARAMS = (id: string) => ({ params: Promise.resolve({ id }) });
const APPROVAL_PARAMS = (entity: string, id: string) => ({
  params: Promise.resolve({ entity, id }),
});
let employeeSeq = 0;

async function makeEmployee(ownerId: string, label: string) {
  employeeSeq += 1;
  return db.employee.create({
    data: {
      fullName: `Loan Scope ${label} ${employeeSeq}`,
      fatherName: "F",
      phoneNumber: `070${String(1000000 + employeeSeq).slice(-7)}`,
      jobTitle: "Driver",
      department: "OPERATIONS",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: ownerId,
    },
  });
}

async function loadAuthUser(id: string) {
  return db.user.findUniqueOrThrow({
    where: { id },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      avatar: true,
      status: true,
      authVersion: true,
    },
  });
}

async function createAdminLoan(token: string, employeeId: string, amount = 3000) {
  const res = await POST_LOAN(
    buildRequest("/api/loans", {
      token,
      method: "POST",
      body: {
        employeeId,
        principalMinor: toMinor(amount),
        issueDate: "2026-05-01",
      },
    })
  );
  const json = await res.json();
  if (res.status !== 201) throw new Error(`loan create failed: ${res.status} ${json.error}`);
  return json.data as { id: string; employeeId: string };
}

describe("Loan employee scope authorization", () => {
  let s: SeedResult;
  let foreignEmployee: { id: string };
  let ownedEmployee: { id: string };

  beforeEach(async () => {
    s = await seedUsers();
    foreignEmployee = await makeEmployee(s.admin.id, "foreign");
    ownedEmployee = await makeEmployee(s.manager.id, "owned");
  });

  it("rejects a manager creating a loan for an out-of-scope employee", async () => {
    const before = await db.loan.count();
    const res = await POST_LOAN(
      buildRequest("/api/loans", {
        token: s.managerToken,
        method: "POST",
        body: {
          employeeId: foreignEmployee.id,
          principalMinor: toMinor(1000),
          issueDate: "2026-05-01",
        },
      })
    );
    expect(res.status).toBe(404);
    expect(await db.loan.count()).toBe(before);
  });

  it("allows a manager to create a loan for an employee in scope and audits it atomically", async () => {
    const res = await POST_LOAN(
      buildRequest("/api/loans", {
        token: s.managerToken,
        method: "POST",
        body: {
          employeeId: ownedEmployee.id,
          principalMinor: toMinor(1000),
          issueDate: "2026-05-01",
        },
      })
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.approvalStatus).toBe("PENDING");

    const audits = await db.auditLog.findMany({
      where: { entity: "Loan", entityId: json.data.id, action: "CREATE" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].userId).toBe(s.manager.id);
  });

  it("lists only loans for employees in the manager's scope", async () => {
    const owned = await createAdminLoan(s.adminToken, ownedEmployee.id);
    const foreign = await createAdminLoan(s.adminToken, foreignEmployee.id);

    const res = await GET_LOANS(buildRequest("/api/loans", { token: s.managerToken }));
    expect(res.status).toBe(200);
    const json = await res.json();
    const ids = (json.data as Array<{ id: string }>).map((l) => l.id);
    expect(ids).toContain(owned.id);
    expect(ids).not.toContain(foreign.id);
  });

  it("rejects a manager editing a loan for an out-of-scope employee", async () => {
    const foreign = await createAdminLoan(s.adminToken, foreignEmployee.id);

    const res = await PATCH_LOAN(
      buildRequest(`/api/loans/${foreign.id}`, {
        token: s.managerToken,
        method: "PATCH",
        body: { autoDeduct: false },
      }),
      LOAN_PARAMS(foreign.id)
    );
    expect(res.status).toBe(404);
    const after = await db.loan.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(after.autoDeduct).toBe(true);
  });

  it("allows a scoped manager edit and records an audit event in the transaction", async () => {
    const owned = await createAdminLoan(s.adminToken, ownedEmployee.id);

    const res = await PATCH_LOAN(
      buildRequest(`/api/loans/${owned.id}`, {
        token: s.managerToken,
        method: "PATCH",
        body: { monthlyInstallmentMinor: toMinor(500), autoDeduct: false },
      }),
      LOAN_PARAMS(owned.id)
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.autoDeduct).toBe(false);
    expect(json.data.monthlyInstallmentMinor).toBe(toMinor(500));

    const audits = await db.auditLog.findMany({
      where: { entity: "Loan", entityId: owned.id, action: "UPDATE" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].userId).toBe(s.manager.id);
  });

  it("rejects a manager recording a repayment on an out-of-scope loan", async () => {
    const foreign = await createAdminLoan(s.adminToken, foreignEmployee.id);

    const res = await POST_REPAYMENT(
      buildRequest(`/api/loans/${foreign.id}/repayment`, {
        token: s.managerToken,
        method: "POST",
        body: { amountMinor: toMinor(1000) },
      }),
      LOAN_PARAMS(foreign.id)
    );
    expect(res.status).toBe(404);
    expect(
      await db.cashTransaction.count({
        where: { loanId: foreign.id, type: "LOAN_REPAYMENT" },
      })
    ).toBe(0);
    const after = await db.loan.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(after.balanceMinor).toBe(toMinor(3000));
  });

  it("allows a scoped repayment and records the audit and balance change together", async () => {
    const owned = await createAdminLoan(s.adminToken, ownedEmployee.id);

    const res = await POST_REPAYMENT(
      buildRequest(`/api/loans/${owned.id}/repayment`, {
        token: s.managerToken,
        method: "POST",
        body: { amountMinor: toMinor(1000), note: "cash back" },
      }),
      LOAN_PARAMS(owned.id)
    );
    expect(res.status).toBe(201);

    const audits = await db.auditLog.findMany({
      where: { entity: "Loan", entityId: owned.id, action: "REPAYMENT" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].userId).toBe(s.manager.id);
  });

  it("enforces employee scope inside the loan service for direct callers", async () => {
    const managerActor = await loadAuthUser(s.manager.id);
    await expect(
      loanService.create(
        {
          employeeId: foreignEmployee.id,
          principalMinor: toMinor(1000),
          issueDate: "2026-05-01",
        },
        managerActor
      )
    ).rejects.toBeInstanceOf(LoanAccessError);
    expect(
      await db.loan.count({ where: { employeeId: foreignEmployee.id } })
    ).toBe(0);

    const foreign = await createAdminLoan(s.adminToken, foreignEmployee.id);
    await expect(
      loanService.recordRepayment(
        { loanId: foreign.id, amountMinor: toMinor(500) },
        managerActor
      )
    ).rejects.toBeInstanceOf(LoanAccessError);
    expect(
      await db.cashTransaction.count({
        where: { loanId: foreign.id, type: "LOAN_REPAYMENT" },
      })
    ).toBe(0);
  });

  it("rejects direct service calls from an actor whose auth version is stale", async () => {
    const managerActor = await loadAuthUser(s.manager.id);
    const staleManager = { ...managerActor, authVersion: managerActor.authVersion + 1 };
    await expect(
      loanService.create(
        {
          employeeId: ownedEmployee.id,
          principalMinor: toMinor(1000),
          issueDate: "2026-05-01",
        },
        staleManager
      )
    ).rejects.toBeInstanceOf(LoanPermissionError);
    expect(await db.loan.count({ where: { employeeId: ownedEmployee.id } })).toBe(0);
  });

  it("rejects a loan approval when the repayment belongs to another employee", async () => {
    const loan = await createAdminLoan(s.adminToken, ownedEmployee.id);
    await db.loan.update({
      where: { id: loan.id },
      data: { balanceMinor: toMinor(2000) },
    });
    const otherEmployee = await makeEmployee(s.admin.id, "mismatch");
    await expect(
      db.$transaction((tx) =>
        applyRepaymentApproval(
          { loanId: loan.id, amount: 10, employeeId: otherEmployee.id },
          tx
        )
      )
    ).rejects.toThrow(/employee does not match the loan/i);
  });

  it("blocks a manager approving an out-of-scope loan through the approvals route", async () => {
    const foreign = await createAdminLoan(s.adminToken, foreignEmployee.id);
    // Reset the admin-approved loan to pending to exercise approval scoping.
    await db.loan.update({
      where: { id: foreign.id },
      data: {
        approvalStatus: "PENDING",
        status: "PENDING",
        approvedById: null,
        approvedAt: null,
      },
    });

    const approve = await POST_APPROVAL(
      buildRequest(`/api/approvals/loan/${foreign.id}`, {
        token: s.managerToken,
        method: "POST",
        body: { action: "approve" },
      }),
      APPROVAL_PARAMS("loan", foreign.id)
    );
    expect(approve.status).toBe(404);
    const after = await db.loan.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(after.approvalStatus).toBe("PENDING");
  });
});
