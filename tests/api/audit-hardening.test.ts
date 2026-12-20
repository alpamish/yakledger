import { describe, it, expect, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { POST as POST_CLAIM } from "@/app/api/contractor-claims/route";
import { POST as POST_PAYMENT } from "@/app/api/contractor-payments/route";
import { POST as POST_ADVANCE } from "@/app/api/contractor-advances/route";
import { PUT as PUT_ADVANCE } from "@/app/api/contractor-advances/[id]/route";
import { POST as WRITE_OFF } from "@/app/api/contractor-advances/[id]/write-off/route";
import { POST as POST_PAYROLL } from "@/app/api/payroll/route";
import { seedUsers, buildRequest, TEST_ADMIN, TEST_MANAGER, TEST_USER, type SeedResult } from "../helpers";

let tokens: SeedResult;
const uniq = () => randomUUID().slice(0, 8);

beforeAll(async () => {
  tokens = await seedUsers();
});

async function makeContractor(createdBy = TEST_ADMIN.id) {
  return db.contractor.create({
    data: {
      contractorNumber: `CON-${uniq()}`,
      contractorName: `Audit Contractor ${uniq()}`,
      fatherName: "Father",
      phoneNumber: `07${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy,
    },
  });
}

async function makeContract(contractorId: string, createdBy = TEST_ADMIN.id) {
  return db.contractorContract.create({
    data: {
      contractNumber: `CNT-${uniq()}`,
      contractorId,
      title: "Audit contract",
      contractType: "BUILDING",
      value: 100000,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
      retentionPercent: 10,
      createdBy,
    },
  });
}

async function makeEmployee(createdBy: string) {
  const employee = await db.employee.create({
    data: {
      fullName: `Audit Employee ${uniq()}`,
      fatherName: "F",
      phoneNumber: `07${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
      jobTitle: "Worker",
      department: "LABOR",
      hireDate: new Date("2026-01-01"),
      createdBy,
      baseSalaryMinor: 2_500_000,
    },
  });
  await db.salaryHistory.create({
    data: {
      employeeId: employee.id,
      amountMinor: 2_500_000,
      currency: "AFN",
      effectiveFrom: new Date("2026-01-01"),
    },
  });
  return employee;
}

async function grantPermission(userId: string, name: string) {
  const permission = await db.permission.findUnique({ where: { name } });
  expect(permission).toBeTruthy();
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId, permissionId: permission!.id } },
    create: { userId, permissionId: permission!.id, granted: true },
    update: { granted: true },
  });
  return permission!.id;
}

async function revokePermission(userId: string, permissionId: string) {
  await db.userPermission.deleteMany({ where: { userId, permissionId } });
}

async function denyContentContractors() {
  const permission = await db.permission.findUnique({ where: { name: "content:contractors" } });
  expect(permission).toBeTruthy();
  await db.userPermission.upsert({
    where: { userId_permissionId: { userId: TEST_MANAGER.id, permissionId: permission!.id } },
    create: { userId: TEST_MANAGER.id, permissionId: permission!.id, granted: false },
    update: { granted: false },
  });
  return permission!.id;
}

describe("POST /api/contractor-claims — contractor scope", () => {
  it("rejects creating a claim against a contract outside the actor's scope", async () => {
    const contractor = await makeContractor();
    const contract = await makeContract(contractor.id);
    const permissionId = await denyContentContractors();
    try {
      const res = await POST_CLAIM(
        buildRequest("/api/contractor-claims", {
          token: tokens.managerToken,
          method: "POST",
          body: {
            contractId: contract.id,
            lines: [{ description: "Foreign claim", amount: 1000 }],
          },
        })
      );
      expect(res.status).toBe(404);
      expect(
        await db.contractorClaim.count({ where: { contractId: contract.id } })
      ).toBe(0);
    } finally {
      await db.userPermission.deleteMany({
        where: { userId: TEST_MANAGER.id, permissionId },
      });
    }
  });
});

describe("Contractor payment and advance reference validation", () => {
  it("rejects a payment referencing another contractor's contract", async () => {
    const contractorA = await makeContractor();
    const contractorB = await makeContractor();
    const contractB = await makeContract(contractorB.id);
    const before = await db.contractorPayment.count();
    const res = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: contractorA.id,
          contractId: contractB.id,
          amount: 500,
          paymentDate: "2026-06-01",
          method: "BANK_TRANSFER",
        },
      })
    );
    expect(res.status).toBe(400);
    expect(await db.contractorPayment.count()).toBe(before);
  });

  it("rejects an advance referencing another contractor's contract", async () => {
    const contractorA = await makeContractor();
    const contractorB = await makeContractor();
    const contractB = await makeContract(contractorB.id);
    const before = await db.contractorAdvance.count();
    const res = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: contractorA.id,
          contractId: contractB.id,
          amount: 500,
          date: "2026-06-01",
        },
      })
    );
    expect(res.status).toBe(400);
    expect(await db.contractorAdvance.count()).toBe(before);
  });

  it("rejects a payment from an inactive wallet", async () => {
    const contractor = await makeContractor();
    const wallet = await db.wallet.create({
      data: { name: `Inactive wallet ${uniq()}`, isActive: false },
    });
    const before = await db.contractorPayment.count();
    const res = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.managerToken,
        method: "POST",
        body: {
          contractorId: contractor.id,
          amount: 500,
          paymentDate: "2026-06-01",
          method: "CASH",
          walletId: wallet.id,
        },
      })
    );
    expect(res.status).toBe(404);
    expect(await db.contractorPayment.count()).toBe(before);
  });

  it("rejects a payment from a wallet the actor cannot access", async () => {
    const contractor = await makeContractor();
    const wallet = await db.wallet.create({
      data: {
        name: `Restricted wallet ${uniq()}`,
        users: { create: { userId: TEST_ADMIN.id } },
      },
    });
    const paymentPermission = await grantPermission(TEST_USER.id, "contractors:payments:create");
    const contentPermission = await grantPermission(TEST_USER.id, "content:contractors");
    const before = await db.contractorPayment.count();
    try {
      const res = await POST_PAYMENT(
        buildRequest("/api/contractor-payments", {
          token: tokens.userToken,
          method: "POST",
          body: {
            contractorId: contractor.id,
            amount: 500,
            paymentDate: "2026-06-01",
            method: "CASH",
            walletId: wallet.id,
          },
        })
      );
      expect(res.status).toBe(404);
      expect(await db.contractorPayment.count()).toBe(before);
    } finally {
      await revokePermission(TEST_USER.id, paymentPermission);
      await revokePermission(TEST_USER.id, contentPermission);
    }
  });

  it("rejects an advance from an inactive wallet", async () => {
    const contractor = await makeContractor();
    const wallet = await db.wallet.create({
      data: { name: `Inactive advance wallet ${uniq()}`, isActive: false },
    });
    const before = await db.contractorAdvance.count();
    const res = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.managerToken,
        method: "POST",
        body: {
          contractorId: contractor.id,
          amount: 500,
          date: "2026-06-01",
          walletId: wallet.id,
        },
      })
    );
    expect(res.status).toBe(404);
    expect(await db.contractorAdvance.count()).toBe(before);
  });

  it("rejects an advance from a wallet the actor cannot access", async () => {
    const contractor = await makeContractor();
    const wallet = await db.wallet.create({
      data: {
        name: `Restricted advance wallet ${uniq()}`,
        users: { create: { userId: TEST_ADMIN.id } },
      },
    });
    const advancePermission = await grantPermission(TEST_USER.id, "contractors:advances:create");
    const contentPermission = await grantPermission(TEST_USER.id, "content:contractors");
    const before = await db.contractorAdvance.count();
    try {
      const res = await POST_ADVANCE(
        buildRequest("/api/contractor-advances", {
          token: tokens.userToken,
          method: "POST",
          body: {
            contractorId: contractor.id,
            amount: 500,
            date: "2026-06-01",
            walletId: wallet.id,
          },
        })
      );
      expect(res.status).toBe(404);
      expect(await db.contractorAdvance.count()).toBe(before);
    } finally {
      await revokePermission(TEST_USER.id, advancePermission);
      await revokePermission(TEST_USER.id, contentPermission);
    }
  });

  it("rejects editing an advance after it has been written off", async () => {
    const contractor = await makeContractor();
    const created = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          contractorId: contractor.id,
          amount: 500,
          date: "2026-06-01",
          recoveryPercent: 20,
        },
      })
    );
    expect(created.status).toBe(201);
    const advanceId = (await created.json()).data.id as string;

    const written = await WRITE_OFF(
      buildRequest(`/api/contractor-advances/${advanceId}/write-off`, {
        token: tokens.adminToken,
        method: "POST",
        body: { reason: "Audit write-off" },
      }),
      { params: Promise.resolve({ id: advanceId }) }
    );
    expect(written.status).toBe(200);

    const put = await PUT_ADVANCE(
      buildRequest(`/api/contractor-advances/${advanceId}`, {
        token: tokens.adminToken,
        method: "PUT",
        body: { recoveryPercent: 75, notes: "Should not apply" },
      }),
      { params: Promise.resolve({ id: advanceId }) }
    );
    expect(put.status).toBe(409);

    const saved = await db.contractorAdvance.findUniqueOrThrow({
      where: { id: advanceId },
    });
    expect(saved.recoveryPercent).toBe(20);
    expect(saved.notes).toBeNull();
    expect(saved.status).toBe("WRITTEN_OFF");
  });
});

describe("POST /api/payroll — wallet validation", () => {
  it("rejects an inactive wallet before creating any payroll", async () => {
    const employee = await makeEmployee(TEST_ADMIN.id);
    const wallet = await db.wallet.create({
      data: { name: `Payroll inactive wallet ${uniq()}`, isActive: false },
    });
    const res = await POST_PAYROLL(
      buildRequest("/api/payroll", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          periodStart: "2026-07-01",
          periodEnd: "2026-07-31",
          employeeIds: [employee.id],
          walletId: wallet.id,
        },
      })
    );
    expect(res.status).toBe(404);
    expect(
      await db.payroll.count({ where: { employeeId: employee.id } })
    ).toBe(0);
  });

  it("rejects a wallet the actor cannot access before creating any payroll", async () => {
    const employee = await makeEmployee(TEST_MANAGER.id);
    const wallet = await db.wallet.create({
      data: {
        name: `Payroll restricted wallet ${uniq()}`,
        users: { create: { userId: TEST_ADMIN.id } },
      },
    });
    const payrollPermission = await grantPermission(TEST_USER.id, "employees:payroll:manage");
    const contentPermission = await grantPermission(TEST_USER.id, "content:employees");
    try {
      const res = await POST_PAYROLL(
        buildRequest("/api/payroll", {
          token: tokens.userToken,
          method: "POST",
          body: {
            periodStart: "2026-07-01",
            periodEnd: "2026-07-31",
            employeeIds: [employee.id],
            walletId: wallet.id,
          },
        })
      );
      expect(res.status).toBe(404);
      expect(
        await db.payroll.count({ where: { employeeId: employee.id } })
      ).toBe(0);
    } finally {
      await revokePermission(TEST_USER.id, payrollPermission);
      await revokePermission(TEST_USER.id, contentPermission);
    }
  });

  it("rejects a wallet assigned to a different employee", async () => {
    const employee = await makeEmployee(TEST_ADMIN.id);
    const other = await makeEmployee(TEST_ADMIN.id);
    const wallet = await db.wallet.create({
      data: {
        name: `Payroll other-employee wallet ${uniq()}`,
        employees: { create: { employeeId: other.id } },
      },
    });
    const res = await POST_PAYROLL(
      buildRequest("/api/payroll", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          periodStart: "2026-07-01",
          periodEnd: "2026-07-31",
          employeeIds: [employee.id],
          walletId: wallet.id,
        },
      })
    );
    expect(res.status).toBe(404);
    expect(
      await db.payroll.count({ where: { employeeId: employee.id } })
    ).toBe(0);
  });
});
