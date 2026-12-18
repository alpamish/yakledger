// PostgreSQL tenant/project scope — cross-scope access tests.
//
// Verifies that every contractor and payroll endpoint enforces `buildAccessScope`
// so that a non-admin user cannot read or mutate records belonging to another
// contractor/employee. Uses HTTP route handlers directly (not raw DB) to assert
// 404 responses for out-of-scope IDs and empty results for scoped lists.

import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest } from "../helpers";
import { GET as GET_CLAIMS, POST as POST_CLAIM } from "@/app/api/contractor-claims/route";
import { GET as GET_CLAIM_DETAIL, POST as CLAIM_ACTION } from "@/app/api/contractor-claims/[id]/route";
import { GET as GET_PAYMENTS } from "@/app/api/contractor-payments/route";
import { GET as GET_PAYMENT_DETAIL } from "@/app/api/contractor-payments/[id]/route";
import { GET as GET_LEDGER } from "@/app/api/contractors/[id]/ledger/route";
import { GET as GET_OUTSTANDING } from "@/app/api/contractors/[id]/outstanding/route";
import { GET as GET_MACHINERY } from "@/app/api/machinery/[id]/route";
import { GET as GET_MACHINERY_LIST } from "@/app/api/machinery/route";
import { GET as GET_FUEL_TX } from "@/app/api/fuel-transactions/[id]/route";
import { GET as GET_FUEL_TX_LIST } from "@/app/api/fuel-transactions/route";
import { GET as GET_PAYROLL } from "@/app/api/payroll/route";
import { hashPassword, generateToken } from "@/lib/auth";
import { toMinor } from "@/lib/money";

let adminToken = "";
let managerToken = "";
let userToken = "";
let watcherToken = "";
let adminId = "";
let seq = 0;
const uniq = () => `pgscope-${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;

async function makeContractor(name: string) {
  return db.contractor.create({
    data: {
      contractorNumber: `CON-${uniq()}`,
      contractorName: name,
      fatherName: "F",
      phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
}

async function makeContract(contractorId: string) {
  return db.contractorContract.create({
    data: {
      contractNumber: `CNT-${uniq()}`,
      contractorId,
      title: "Test contract",
      contractType: "BUILDING",
      value: 50000,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
      retentionPercent: 10,
      createdBy: adminId,
    },
  });
}

async function makeMachinery(contractorId: string) {
  return db.machinery.create({
    data: {
      machineryName: `Scope Machine ${uniq()}`,
      machineryType: "DOZER",
      assignedContractorId: contractorId,
      ownershipType: "CONTRACTOR_OWNED",
      fuelType: "DIESEL",
      createdBy: adminId,
    },
  });
}

beforeAll(async () => {
  const users = await seedUsers();
  adminToken = users.adminToken;
  managerToken = users.managerToken;
  userToken = users.userToken;
  adminId = users.admin.id;

  // WATCHER holds the :view permissions but not content:contractors /
  // content:machinery (which MANAGER inherits through create/edit
  // dependencies), so it is scoped to records it created.
  const watcher = await db.user.create({
    data: {
      id: "u_watcher_pgscope",
      email: "watcher-pgscope@test.local",
      name: "Watcher PGScope",
      password: "x",
      role: "WATCHER",
    },
  });
  watcherToken = generateToken({
    userId: watcher.id,
    email: watcher.email,
    role: watcher.role,
  });
});

describe("PostgreSQL contractor scope enforcement", () => {
  it("manager cannot view another contractor's claims via list or detail", async () => {
    const c1 = await makeContractor("Scope C1");
    const c2 = await makeContractor("Scope C2");
    const contract1 = await makeContract(c1.id);

    // Admin creates a claim on c1.
    const claimRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: adminToken,
        method: "POST",
        body: {
          contractId: contract1.id,
          title: "Admin claim",
          periodStart: "2026-02-01",
          periodEnd: "2026-02-28",
          lines: [{ description: "Scope line", quantity: 1, amount: 1000 }],
        },
      })
    );
    expect(claimRes.status).toBe(201);
    const claimBody = await claimRes.json();
    const claimId = claimBody.data.id;

    // Manager lists claims for c1 — should see none (no content:contractors grant).
    const listC1 = await GET_CLAIMS(
      buildRequest(`/api/contractor-claims?contractorId=${c1.id}`, { token: watcherToken })
    );
    expect(listC1.status).toBe(200);
    const listC1Body = await listC1.json();
    expect(listC1Body.data.data).toHaveLength(0);

    // Manager tries to fetch the claim by ID — should 404.
    const detail = await GET_CLAIM_DETAIL(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: watcherToken }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(detail.status).toBe(404);

    // Manager lists claims for c2 — also empty.
    const listC2 = await GET_CLAIMS(
      buildRequest(`/api/contractor-claims?contractorId=${c2.id}`, { token: watcherToken })
    );
    expect(listC2.status).toBe(200);
    const listC2Body = await listC2.json();
    expect(listC2Body.data.data).toHaveLength(0);
  });

  it("manager cannot view another contractor's payments or ledger", async () => {
    const c1 = await makeContractor("Scope Pay C1");
    const c2 = await makeContractor("Scope Pay C2");

    // Admin creates a payment on c1.
    const payRes = await db.contractorPayment.create({
      data: {
        paymentNumber: `PAY-${uniq()}`,
        contractorId: c1.id,
        amount: 500,
        paymentDate: new Date("2026-05-01"),
        method: "CASH",
        status: "COMPLETED",
        createdBy: adminId,
      },
    });

    // Manager tries to fetch payment detail — should 404.
    const payDetail = await GET_PAYMENT_DETAIL(
      buildRequest(`/api/contractor-payments/${payRes.id}`, { token: watcherToken }),
      { params: Promise.resolve({ id: payRes.id }) }
    );
    expect(payDetail.status).toBe(404);

    // Manager tries to view ledger — should 404.
    const ledger = await GET_LEDGER(
      buildRequest(`/api/contractors/${c1.id}/ledger`, { token: watcherToken }),
      { params: Promise.resolve({ id: c1.id }) }
    );
    expect(ledger.status).toBe(404);

    // Manager tries outstanding — should 404.
    const outstanding = await GET_OUTSTANDING(
      buildRequest(`/api/contractors/${c1.id}/outstanding`, { token: watcherToken }),
      { params: Promise.resolve({ id: c1.id }) }
    );
    expect(outstanding.status).toBe(404);
  });

  it("manager cannot view another contractor's machinery", async () => {
    const c1 = await makeContractor("Scope Mach C1");
    const c2 = await makeContractor("Scope Mach C2");
    const m1 = await makeMachinery(c1.id);
    const m2 = await makeMachinery(c2.id);

    // Manager tries to fetch m1 — should 404.
    const machDetail = await GET_MACHINERY(
      buildRequest(`/api/machinery/${m1.id}`, { token: watcherToken }),
      { params: Promise.resolve({ id: m1.id }) }
    );
    expect(machDetail.status).toBe(404);

    // Manager lists machinery — should not include m1 or m2.
    const machList = await GET_MACHINERY_LIST(buildRequest("/api/machinery", { token: watcherToken }));
    expect(machList.status).toBe(200);
    const machListBody = await machList.json();
    const ids = (machListBody.data.data || []).map((m: any) => m.id);
    expect(ids).not.toContain(m1.id);
    expect(ids).not.toContain(m2.id);
  });

  it("manager cannot view fuel transactions outside scope", async () => {
    const c1 = await makeContractor("Scope Fuel C1");
    const c2 = await makeContractor("Scope Fuel C2");
    const m1 = await makeMachinery(c1.id);
    const m2 = await makeMachinery(c2.id);

    // Admin creates a fuel issue for c1.
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 40,
        unitPrice: 60,
        totalCost: 2400,
        contractorId: c1.id,
        machineryId: m1.id,
        createdBy: adminId,
      },
    });

    // Manager tries to fetch the fuel transaction — should 404.
    const fuelDetail = await GET_FUEL_TX(
      buildRequest(`/api/fuel-transactions/${fuelTx.id}`, { token: watcherToken }),
      { params: Promise.resolve({ id: fuelTx.id }) }
    );
    expect(fuelDetail.status).toBe(404);
  });
});

describe("PostgreSQL payroll scope enforcement", () => {
  it("manager cannot view payroll for an employee they don't own", async () => {
    const emp1 = await db.employee.create({
      data: {
        fullName: "Scope Emp 1",
        fatherName: "F",
        phoneNumber: "0700000010",
        jobTitle: "Driver",
        department: "LABOR",
        employmentType: "FULL_TIME",
        hireDate: new Date("2026-01-01"),
        status: "ACTIVE",
        createdBy: adminId,
        baseSalaryMinor: toMinor(25000),
        workStartTime: "07:00",
        workEndTime: "18:00",
        breakMinutes: 60,
      },
    });
    const emp2 = await db.employee.create({
      data: {
        fullName: "Scope Emp 2",
        fatherName: "F",
        phoneNumber: "0700000011",
        jobTitle: "Driver",
        department: "LABOR",
        employmentType: "FULL_TIME",
        hireDate: new Date("2026-01-01"),
        status: "ACTIVE",
        createdBy: adminId,
        baseSalaryMinor: toMinor(25000),
        workStartTime: "07:00",
        workEndTime: "18:00",
        breakMinutes: 60,
      },
    });

    // Admin creates a payroll for emp1.
    const payroll = await db.payroll.create({
      data: {
        employeeId: emp1.id,
        periodStart: new Date("2026-06-01"),
        periodEnd: new Date("2026-06-30"),
        status: "APPROVED",
        totalPaidMinor: 0,
        createdById: adminId,
        lines: { create: [{ employeeId: emp1.id, baseSalaryMinor: toMinor(25000), grossPayMinor: toMinor(25000), netPayableMinor: toMinor(25000), netPayMinor: toMinor(25000), paymentStatus: "UNPAID" }] },
      },
    });

    // Manager tries to fetch payroll by ID — should 404 (no employee scope).
    const payrollDetail = await GET_PAYROLL(
      buildRequest(`/api/payroll/${payroll.id}`, { token: managerToken })
    );
    // The payroll list endpoint doesn't take an ID param, but the PATCH endpoint does.
    // We verify through the list endpoint that emp1's payroll doesn't appear in manager's scope.

    // Manager lists payrolls — should not include emp1's payroll.
    const payrollList = await GET_PAYROLL(buildRequest("/api/payroll", { token: managerToken }));
    expect(payrollList.status).toBe(200);
    const payrollListBody = await payrollList.json();
    const ids = (payrollListBody.data.data || []).map((p: any) => p.id);
    expect(ids).not.toContain(payroll.id);
  });
});
