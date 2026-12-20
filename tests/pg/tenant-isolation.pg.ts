// PostgreSQL tenant/access-scope isolation — authenticated API boundary tests.
//
// The repository has no Company/companyId column: tenant isolation is enforced
// as record-ownership scope (`createdBy` + `RecordAccess` grants) through
// `buildAccessScope` / `withScope`. Each test therefore has two distinct
// owners — ADMIN (owner A) creates the record, and a scoped MANAGER (owner B)
// attempts to read or mutate it through the real authenticated route handlers.
//
// Owner B is a MANAGER whose `content:contractors` / `content:machinery`
// permissions are explicitly revoked via a UserPermission override, so it keeps
// every mutation permission (claims:approve, payments:reverse, payroll:manage,
// machinery:edit, fuelUsage:edit) while being restricted to its own records.
//
// For every module we assert BOTH the collection endpoint and the detail
// endpoint separately, plus at least one mutation attempt that must leave the
// foreign record untouched (no side effects).

import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest } from "../helpers";
import { generateToken } from "@/lib/auth";
import { toMinor } from "@/lib/money";
import { generatePayroll, approvePayroll } from "@/services/hr.service";

import { GET as GET_CONTRACTORS } from "@/app/api/contractors/route";
import { GET as GET_CONTRACTORS_LIST } from "@/app/api/contractors/list/route";
import {
  GET as GET_CONTRACTOR,
  PUT as PUT_CONTRACTOR,
  DELETE as DELETE_CONTRACTOR,
} from "@/app/api/contractors/[id]/route";
import { GET as GET_CONTRACTOR_LEDGER } from "@/app/api/contractors/[id]/ledger/route";
import { GET as GET_CONTRACTOR_OUTSTANDING } from "@/app/api/contractors/[id]/outstanding/route";
import {
  GET as GET_ADVANCES,
  POST as POST_ADVANCE,
} from "@/app/api/contractor-advances/route";
import {
  GET as GET_ADVANCE,
  PUT as PUT_ADVANCE,
} from "@/app/api/contractor-advances/[id]/route";
import { GET as GET_CONTRACTS } from "@/app/api/contracts/route";
import { GET as GET_CONTRACT, PUT as PUT_CONTRACT } from "@/app/api/contracts/[id]/route";
import { GET as GET_CLAIMS, POST as POST_CLAIM } from "@/app/api/contractor-claims/route";
import {
  GET as GET_CLAIM,
  PUT as PUT_CLAIM,
  POST as CLAIM_ACTION,
} from "@/app/api/contractor-claims/[id]/route";
import { GET as GET_PAYMENTS, POST as POST_PAYMENT } from "@/app/api/contractor-payments/route";
import { GET as GET_PAYMENT } from "@/app/api/contractor-payments/[id]/route";
import { POST as REVERSE_PAYMENT } from "@/app/api/contractor-payments/[id]/reverse/route";
import { GET as GET_EMPLOYEES } from "@/app/api/employees/route";
import { GET as GET_EMPLOYEES_LIST } from "@/app/api/employees/list/route";
import { GET as GET_EMPLOYEE, PUT as PUT_EMPLOYEE } from "@/app/api/employees/[id]/route";
import { GET as GET_PAYROLL } from "@/app/api/payroll/route";
import { PATCH as PATCH_PAYROLL } from "@/app/api/payroll/[id]/route";
import { POST as POST_PAYROLL_PAYMENT } from "@/app/api/payroll/[id]/payments/route";
import { GET as GET_MACHINERY_LIST } from "@/app/api/machinery/route";
import { GET as GET_MACHINERY, PUT as PUT_MACHINERY } from "@/app/api/machinery/[id]/route";
import { GET as GET_FUEL_LIST } from "@/app/api/fuel-transactions/route";
import {
  GET as GET_FUEL,
  PUT as PUT_FUEL,
  DELETE as DELETE_FUEL,
} from "@/app/api/fuel-transactions/[id]/route";
import {
  PUT as PUT_USAGE,
  DELETE as DELETE_USAGE,
} from "@/app/api/fuel-usage/[id]/route";
import { POST as POST_BULK_FUEL_USAGE } from "@/app/api/fuel-usage/bulk/route";
import { getContainerBalance } from "@/lib/fuel-stock";

let adminToken = "";
let ownerBToken = "";
let adminId = "";
let ownerBId = "";
let seq = 0;
const uniq = () => `pgscope-${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;

/** Extract row ids from any paginated/unpaginated list payload. */
function listIds(body: any): string[] {
  const bucket = body?.data;
  const rows = Array.isArray(bucket) ? bucket : Array.isArray(bucket?.data) ? bucket.data : [];
  return rows.map((r: any) => r.id);
}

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
      title: "Scope contract",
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

async function makeEmployee(name: string) {
  return db.employee.create({
    data: {
      fullName: name,
      fatherName: "F",
      phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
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
}

beforeAll(async () => {
  const users = await seedUsers();
  adminToken = users.adminToken;
  adminId = users.admin.id;

  // Owner B: full manager mutation rights, but stripped of the content:
  // reference-list grants so every module is scoped to records it created.
  const ownerB = await db.user.create({
    data: {
      id: "u_owner_b_pgscope",
      email: "owner-b-pgscope@test.local",
      name: "Owner B PGScope",
      password: "x",
      role: "MANAGER",
    },
  });

  for (const name of [
    "content:contractors",
    "content:machinery",
    "content:machinery-rates",
    "content:fuel-containers",
  ]) {
    const permission = await db.permission.upsert({
      where: { name },
      update: {},
      create: { name, label: name, module: "content" },
    });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: ownerB.id, permissionId: permission.id } },
      update: { granted: false },
      create: { userId: ownerB.id, permissionId: permission.id, granted: false },
    });
  }

  ownerBId = ownerB.id;
  ownerBToken = generateToken({
    userId: ownerB.id,
    email: ownerB.email,
    role: ownerB.role,
  });
});

describe("PostgreSQL contractor isolation", () => {
  it("contractor collection, detail and mutation are scoped to the owner", async () => {
    const foreign = await makeContractor("Foreign Contractor");

    // Collection endpoints (paginated list + dropdown list).
    const list = await GET_CONTRACTORS(
      buildRequest("/api/contractors?pageSize=100", { token: ownerBToken })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(foreign.id);

    const dropdown = await GET_CONTRACTORS_LIST(
      buildRequest("/api/contractors/list", { token: ownerBToken })
    );
    expect(dropdown.status).toBe(200);
    expect(listIds(await dropdown.json())).not.toContain(foreign.id);

    // Detail endpoint.
    const detail = await GET_CONTRACTOR(
      buildRequest(`/api/contractors/${foreign.id}`, { token: ownerBToken }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(detail.status).toBe(404);

    // Mutation attempts: must 404 and leave the record untouched.
    const put = await PUT_CONTRACTOR(
      buildRequest(`/api/contractors/${foreign.id}`, {
        token: ownerBToken,
        method: "PUT",
        body: { contractorName: "Hijacked Contractor" },
      }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(put.status).toBe(404);

    const del = await DELETE_CONTRACTOR(
      buildRequest(`/api/contractors/${foreign.id}`, {
        token: ownerBToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(del.status).toBe(404);

    const after = await db.contractor.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(after.contractorName).toBe("Foreign Contractor");
  });

  it("contractor ledger, outstanding and advances are scoped to the owner", async () => {
    const foreign = await makeContractor("Foreign Ledger Contractor");

    // Admin creates the advance through the real route.
    const created = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: adminToken,
        method: "POST",
        body: {
          contractorId: foreign.id,
          amount: 1000,
          date: "2026-05-01",
          recoveryPercent: 10,
        },
      })
    );
    expect(created.status).toBe(201);
    const advanceId = (await created.json()).data.id;

    const ledger = await GET_CONTRACTOR_LEDGER(
      buildRequest(`/api/contractors/${foreign.id}/ledger`, { token: ownerBToken }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(ledger.status).toBe(404);

    const outstanding = await GET_CONTRACTOR_OUTSTANDING(
      buildRequest(`/api/contractors/${foreign.id}/outstanding`, { token: ownerBToken }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(outstanding.status).toBe(404);

    // Collection excludes the foreign advance.
    const list = await GET_ADVANCES(
      buildRequest(`/api/contractor-advances?contractorId=${foreign.id}&pageSize=100`, {
        token: ownerBToken,
      })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(advanceId);

    // Detail.
    const detail = await GET_ADVANCE(
      buildRequest(`/api/contractor-advances/${advanceId}`, { token: ownerBToken }),
      { params: Promise.resolve({ id: advanceId }) }
    );
    expect(detail.status).toBe(404);

    // Editing recovery terms must 404 and leave the row untouched.
    const put = await PUT_ADVANCE(
      buildRequest(`/api/contractor-advances/${advanceId}`, {
        token: ownerBToken,
        method: "PUT",
        body: { recoveryPercent: 90, notes: "Hijacked advance" },
      }),
      { params: Promise.resolve({ id: advanceId }) }
    );
    expect(put.status).toBe(404);

    // Creating an advance against a foreign contractor is refused as 404.
    const advancesBefore = await db.contractorAdvance.count();
    const post = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: ownerBToken,
        method: "POST",
        body: { contractorId: foreign.id, amount: 250, date: "2026-05-02" },
      })
    );
    expect(post.status).toBe(404);
    expect(await db.contractorAdvance.count()).toBe(advancesBefore);

    const after = await db.contractorAdvance.findUniqueOrThrow({ where: { id: advanceId } });
    expect(after.recoveryPercent).toBe(10);
    expect(after.notes).toBeNull();
  });

  it("contract collection and detail are scoped to the owner", async () => {
    const foreignContractor = await makeContractor("Foreign Contract Owner");
    const foreignContract = await makeContract(foreignContractor.id);

    const list = await GET_CONTRACTS(
      buildRequest("/api/contracts?pageSize=100", { token: ownerBToken })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(foreignContract.id);

    const detail = await GET_CONTRACT(
      buildRequest(`/api/contracts/${foreignContract.id}`, { token: ownerBToken }),
      { params: Promise.resolve({ id: foreignContract.id }) }
    );
    expect(detail.status).toBe(404);

    const put = await PUT_CONTRACT(
      buildRequest(`/api/contracts/${foreignContract.id}`, {
        token: ownerBToken,
        method: "PUT",
        body: { title: "Hijacked Contract" },
      }),
      { params: Promise.resolve({ id: foreignContract.id }) }
    );
    expect(put.status).toBe(404);

    const after = await db.contractorContract.findUniqueOrThrow({
      where: { id: foreignContract.id },
    });
    expect(after.title).toBe("Scope contract");
  });

  it("claim collection, detail and workflow action are scoped to the owner", async () => {
    const foreignContractor = await makeContractor("Foreign Claim Contractor");
    const foreignContract = await makeContract(foreignContractor.id);

    // Admin creates the claim through the real route.
    const created = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: adminToken,
        method: "POST",
        body: {
          contractId: foreignContract.id,
          title: "Foreign claim",
          periodStart: "2026-02-01",
          periodEnd: "2026-02-28",
          lines: [{ description: "Scope line", quantity: 1, amount: 1000 }],
        },
      })
    );
    expect(created.status).toBe(201);
    const claimId = (await created.json()).data.id;

    // Collection (scoped by contractorId).
    const list = await GET_CLAIMS(
      buildRequest(`/api/contractor-claims?contractorId=${foreignContractor.id}`, {
        token: ownerBToken,
      })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(claimId);

    // Detail.
    const detail = await GET_CLAIM(
      buildRequest(`/api/contractor-claims/${claimId}`, { token: ownerBToken }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(detail.status).toBe(404);

    // Draft edit and workflow action must both 404.
    const put = await PUT_CLAIM(
      buildRequest(`/api/contractor-claims/${claimId}`, {
        token: ownerBToken,
        method: "PUT",
        body: { title: "Hijacked Claim" },
      }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(put.status).toBe(404);

    const action = await CLAIM_ACTION(
      buildRequest(`/api/contractor-claims/${claimId}`, {
        token: ownerBToken,
        method: "POST",
        body: { action: "submit" },
      }),
      { params: Promise.resolve({ id: claimId }) }
    );
    expect(action.status).toBe(404);

    // No side effects: still DRAFT, no ledger entries, title unchanged.
    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claimId } });
    expect(after.status).toBe("DRAFT");
    expect(after.title).toBe("Foreign claim");
    expect(
      await db.contractorLedgerEntry.count({ where: { claimId } })
    ).toBe(0);
  });

  it("payment collection, detail and reversal are scoped to the owner", async () => {
    const foreignContractor = await makeContractor("Foreign Payment Contractor");

    // Admin records the payment through the real route.
    const created = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: adminToken,
        method: "POST",
        body: {
          contractorId: foreignContractor.id,
          amount: 500,
          paymentDate: "2026-05-01",
          method: "CASH",
        },
      })
    );
    expect(created.status).toBe(201);
    const paymentId = (await created.json()).data.id;

    // Collection.
    const list = await GET_PAYMENTS(
      buildRequest(`/api/contractor-payments?contractorId=${foreignContractor.id}`, {
        token: ownerBToken,
      })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(paymentId);

    // Detail.
    const detail = await GET_PAYMENT(
      buildRequest(`/api/contractor-payments/${paymentId}`, { token: ownerBToken }),
      { params: Promise.resolve({ id: paymentId }) }
    );
    expect(detail.status).toBe(404);

    // Reversal attempt must 404 and leave the payment COMPLETED with no ledger reversal.
    const reverse = await REVERSE_PAYMENT(
      buildRequest(`/api/contractor-payments/${paymentId}/reverse`, {
        token: ownerBToken,
        method: "POST",
        body: { reason: "unauthorized attempt" },
      }),
      { params: Promise.resolve({ id: paymentId }) }
    );
    expect(reverse.status).toBe(404);

    const after = await db.contractorPayment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(after.status).toBe("COMPLETED");
    expect(
      await db.contractorLedgerEntry.count({
        where: { paymentId, type: "PAYMENT_REVERSAL" },
      })
    ).toBe(0);
  });
});

describe("PostgreSQL employee and payroll isolation", () => {
  it("employee collection, detail and mutation are scoped to the owner", async () => {
    const foreign = await makeEmployee("Foreign Employee");

    const list = await GET_EMPLOYEES(
      buildRequest("/api/employees?pageSize=100", { token: ownerBToken })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(foreign.id);

    const dropdown = await GET_EMPLOYEES_LIST(
      buildRequest("/api/employees/list", { token: ownerBToken })
    );
    expect(dropdown.status).toBe(200);
    expect(listIds(await dropdown.json())).not.toContain(foreign.id);

    const detail = await GET_EMPLOYEE(
      buildRequest(`/api/employees/${foreign.id}`, { token: ownerBToken }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(detail.status).toBe(404);

    const put = await PUT_EMPLOYEE(
      buildRequest(`/api/employees/${foreign.id}`, {
        token: ownerBToken,
        method: "PUT",
        body: { fullName: "Hijacked Employee" },
      }),
      { params: Promise.resolve({ id: foreign.id }) }
    );
    expect(put.status).toBe(404);

    const after = await db.employee.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(after.fullName).toBe("Foreign Employee");
  });

  it("payroll collection, line edit and payment are scoped to the owner", async () => {
    const foreign = await makeEmployee("Foreign Payroll Employee");
    await db.salaryHistory.create({
      data: {
        employeeId: foreign.id,
        amountMinor: toMinor(25000),
        currency: "AFN",
        effectiveFrom: new Date("2026-01-01"),
      },
    });

    const generated = await generatePayroll({
      employeeId: foreign.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      createdById: adminId,
    });
    const payrollId = generated.payroll.id;
    await approvePayroll(payrollId, adminId);

    const payrollRow = await db.payroll.findUniqueOrThrow({
      where: { id: payrollId },
      include: { lines: true },
    });
    const line = payrollRow.lines[0];
    const netBefore = line.netPayMinor;

    // Collection.
    const list = await GET_PAYROLL(
      buildRequest("/api/payroll?pageSize=100", { token: ownerBToken })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(payrollId);

    // Detail: the route has no GET; PATCH is the detail-scoped write and must 404.
    const patch = await PATCH_PAYROLL(
      buildRequest(`/api/payroll/${payrollId}`, {
        token: ownerBToken,
        method: "PATCH",
        body: { lineId: line.id, bonusesMinor: 1000 },
      }),
      { params: Promise.resolve({ id: payrollId }) }
    );
    expect(patch.status).toBe(404);

    // Payment attempt must 404 and leave the payroll unpaid.
    const payment = await POST_PAYROLL_PAYMENT(
      buildRequest(`/api/payroll/${payrollId}/payments`, {
        token: ownerBToken,
        method: "POST",
        body: { amountMinor: netBefore, paymentMethod: "CASH" },
      }),
      { params: Promise.resolve({ id: payrollId }) }
    );
    expect(payment.status).toBe(404);

    const lineAfter = await db.payrollLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(lineAfter.netPayMinor).toBe(netBefore);
    const payrollAfter = await db.payroll.findUniqueOrThrow({ where: { id: payrollId } });
    expect(payrollAfter.totalPaidMinor).toBe(0);
    expect(await db.payrollPayment.count({ where: { payrollId } })).toBe(0);
  });
});

describe("PostgreSQL machinery and fuel isolation", () => {
  it("machinery collection, detail and mutation are scoped to the owner", async () => {
    const foreignContractor = await makeContractor("Foreign Machinery Contractor");
    const foreignMachine = await makeMachinery(foreignContractor.id);

    const list = await GET_MACHINERY_LIST(
      buildRequest("/api/machinery?pageSize=100", { token: ownerBToken })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(foreignMachine.id);

    const detail = await GET_MACHINERY(
      buildRequest(`/api/machinery/${foreignMachine.id}`, { token: ownerBToken }),
      { params: Promise.resolve({ id: foreignMachine.id }) }
    );
    expect(detail.status).toBe(404);

    const put = await PUT_MACHINERY(
      buildRequest(`/api/machinery/${foreignMachine.id}`, {
        token: ownerBToken,
        method: "PUT",
        body: { machineryName: "Hijacked Machine" },
      }),
      { params: Promise.resolve({ id: foreignMachine.id }) }
    );
    expect(put.status).toBe(404);

    const after = await db.machinery.findUniqueOrThrow({ where: { id: foreignMachine.id } });
    expect(after.machineryName).toBe(foreignMachine.machineryName);
  });

  it("fuel transaction collection, detail and deletion are scoped to the owner", async () => {
    const foreignContractor = await makeContractor("Foreign Fuel Contractor");
    const foreignMachine = await makeMachinery(foreignContractor.id);
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 40,
        unitPrice: 60,
        totalCost: 2400,
        contractorId: foreignContractor.id,
        machineryId: foreignMachine.id,
        createdBy: adminId,
      },
    });

    const list = await GET_FUEL_LIST(
      buildRequest("/api/fuel-transactions?pageSize=100", { token: ownerBToken })
    );
    expect(list.status).toBe(200);
    expect(listIds(await list.json())).not.toContain(fuelTx.id);

    const detail = await GET_FUEL(
      buildRequest(`/api/fuel-transactions/${fuelTx.id}`, { token: ownerBToken }),
      { params: Promise.resolve({ id: fuelTx.id }) }
    );
    expect(detail.status).toBe(404);

    // MANAGER lacks fuelUsage:delete, so deletion is forbidden (403) and the row survives.
    const del = await DELETE_FUEL(
      buildRequest(`/api/fuel-transactions/${fuelTx.id}`, {
        token: ownerBToken,
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: fuelTx.id }) }
    );
    expect(del.status).toBe(403);

    expect(await db.fuelTransaction.count({ where: { id: fuelTx.id } })).toBe(1);
  });

  it("bulk fuel usage enforces container and contractor scope", async () => {
    const makeContainer = async (createdBy: string) => {
      const asset = await db.asset.create({
        data: {
          name: `Scope Tank ${uniq()}`,
          category: "FUEL",
          purchaseDate: new Date("2026-01-01"),
          purchasePrice: 6000,
          currentValue: 6000,
          fuelType: "DIESEL",
          fuelCapacity: 200,
          createdBy,
        },
      });
      await db.fuelTransaction.create({
        data: {
          type: "PURCHASE",
          fuelType: "DIESEL",
          quantity: 100,
          unitPrice: 60,
          totalCost: 6000,
          containerId: asset.id,
          date: new Date("2026-08-01"),
          createdBy,
        },
      });
      return asset.id;
    };

    const foreignContainerId = await makeContainer(adminId);
    const foreignContractor = await makeContractor("Foreign Bulk Contractor");
    const foreignMachine = await makeMachinery(foreignContractor.id);

    const ownContainerId = await makeContainer(ownerBId);
    const ownContractor = await db.contractor.create({
      data: {
        contractorNumber: `CON-${uniq()}`,
        contractorName: "Owner B Bulk Contractor",
        fatherName: "F",
        phoneNumber: `070${Math.floor(Math.random() * 1e7)}`,
        contractorType: "MACHINERY_CONTRACTOR",
        createdBy: ownerBId,
      },
    });
    const ownMachine = await db.machinery.create({
      data: {
        machineryName: `Owner B Bulk Machine ${uniq()}`,
        machineryType: "DOZER",
        assignedContractorId: ownContractor.id,
        ownershipType: "CONTRACTOR_OWNED",
        fuelType: "DIESEL",
        createdBy: ownerBId,
      },
    });

    const record = (contractorId: string, machineryId: string) => ({
      contractorId,
      machineryId,
      fuelType: "DIESEL",
      quantity: 5,
      unitPrice: 60,
      date: "2026-08-02",
    });

    const usageBefore = await db.fuelUsage.count();
    const auditBefore = await db.auditLog.count({ where: { entity: "FuelUsage" } });

    const foreignContainer = await POST_BULK_FUEL_USAGE(
      buildRequest("/api/fuel-usage/bulk", {
        token: ownerBToken,
        method: "POST",
        body: {
          containerId: foreignContainerId,
          records: [record(foreignContractor.id, foreignMachine.id)],
        },
      })
    );
    expect(foreignContainer.status).toBe(404);

    const foreignContractorRes = await POST_BULK_FUEL_USAGE(
      buildRequest("/api/fuel-usage/bulk", {
        token: ownerBToken,
        method: "POST",
        body: {
          containerId: ownContainerId,
          records: [record(foreignContractor.id, foreignMachine.id)],
        },
      })
    );
    expect(foreignContractorRes.status).toBe(404);

    expect(await db.fuelUsage.count()).toBe(usageBefore);
    expect(await db.auditLog.count({ where: { entity: "FuelUsage" } })).toBe(auditBefore);
    expect(await getContainerBalance(db, ownContainerId, "DIESEL")).toBe(100);
    expect(await getContainerBalance(db, foreignContainerId, "DIESEL")).toBe(100);

    const ownBatch = await POST_BULK_FUEL_USAGE(
      buildRequest("/api/fuel-usage/bulk", {
        token: ownerBToken,
        method: "POST",
        body: {
          containerId: ownContainerId,
          records: [record(ownContractor.id, ownMachine.id)],
        },
      })
    );
    expect(ownBatch.status).toBe(201);
    expect(await getContainerBalance(db, ownContainerId, "DIESEL")).toBe(95);
  });

  it("claim creation against a foreign contract is refused", async () => {
    const foreignContractor = await makeContractor("Foreign Claim Create Contractor");
    const foreignContract = await makeContract(foreignContractor.id);
    const before = await db.contractorClaim.count();
    const res = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: ownerBToken,
        method: "POST",
        body: {
          contractId: foreignContract.id,
          lines: [{ description: "Foreign claim", amount: 1000 }],
        },
      })
    );
    expect(res.status).toBe(404);
    expect(await db.contractorClaim.count()).toBe(before);
  });

  it("fuel transaction detail, update and deletion enforce parent scope even with record access", async () => {
    const foreignContractor = await makeContractor("Foreign Fuel Parent Contractor");
    const foreignMachine = await makeMachinery(foreignContractor.id);
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 10,
        unitPrice: 60,
        totalCost: 600,
        contractorId: foreignContractor.id,
        machineryId: foreignMachine.id,
        createdBy: adminId,
      },
    });
    await db.recordAccess.create({
      data: {
        entity: "fuelTransaction",
        entityId: fuelTx.id,
        userId: ownerBId,
        grantedBy: adminId,
        accessType: "edit",
      },
    });
    const deletePermission = await db.permission.findUnique({
      where: { name: "fuelUsage:delete" },
    });
    expect(deletePermission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: ownerBId, permissionId: deletePermission!.id } },
      create: { userId: ownerBId, permissionId: deletePermission!.id, granted: true },
      update: { granted: true },
    });
    try {
      const detail = await GET_FUEL(
        buildRequest(`/api/fuel-transactions/${fuelTx.id}`, { token: ownerBToken }),
        { params: Promise.resolve({ id: fuelTx.id }) }
      );
      expect(detail.status).toBe(404);

      const put = await PUT_FUEL(
        buildRequest(`/api/fuel-transactions/${fuelTx.id}`, {
          token: ownerBToken,
          method: "PUT",
          body: { notes: "Hijacked fuel txn" },
        }),
        { params: Promise.resolve({ id: fuelTx.id }) }
      );
      expect(put.status).toBe(404);

      const del = await DELETE_FUEL(
        buildRequest(`/api/fuel-transactions/${fuelTx.id}`, {
          token: ownerBToken,
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: fuelTx.id }) }
      );
      expect(del.status).toBe(404);

      const after = await db.fuelTransaction.findUniqueOrThrow({ where: { id: fuelTx.id } });
      expect(after.notes).toBeNull();
    } finally {
      await db.recordAccess.deleteMany({
        where: { userId: ownerBId, entityId: fuelTx.id },
      });
      await db.userPermission.deleteMany({
        where: { userId: ownerBId, permissionId: deletePermission!.id },
      });
    }
  });

  it("fuel usage update and deletion enforce parent scope even with record access", async () => {
    const foreignContractor = await makeContractor("Foreign Fuel Usage Contractor");
    const foreignMachine = await makeMachinery(foreignContractor.id);
    const usage = await db.fuelUsage.create({
      data: {
        contractorId: foreignContractor.id,
        machineryId: foreignMachine.id,
        fuelType: "DIESEL",
        quantity: 5,
        unitPrice: 60,
        totalCost: 300,
        date: new Date("2026-08-01"),
        approvalStatus: "PENDING",
        createdBy: adminId,
      },
    });
    await db.recordAccess.create({
      data: {
        entity: "fuelUsage",
        entityId: usage.id,
        userId: ownerBId,
        grantedBy: adminId,
        accessType: "edit",
      },
    });
    const deletePermission = await db.permission.findUnique({
      where: { name: "fuelUsage:delete" },
    });
    expect(deletePermission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: ownerBId, permissionId: deletePermission!.id } },
      create: { userId: ownerBId, permissionId: deletePermission!.id, granted: true },
      update: { granted: true },
    });
    try {
      const put = await PUT_USAGE(
        buildRequest(`/api/fuel-usage/${usage.id}`, {
          token: ownerBToken,
          method: "PUT",
          body: { notes: "Hijacked fuel usage" },
        }),
        { params: Promise.resolve({ id: usage.id }) }
      );
      expect(put.status).toBe(404);

      const del = await DELETE_USAGE(
        buildRequest(`/api/fuel-usage/${usage.id}`, {
          token: ownerBToken,
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: usage.id }) }
      );
      expect(del.status).toBe(404);

      const after = await db.fuelUsage.findUniqueOrThrow({ where: { id: usage.id } });
      expect(after.notes).toBeNull();
    } finally {
      await db.recordAccess.deleteMany({
        where: { userId: ownerBId, entityId: usage.id },
      });
      await db.userPermission.deleteMany({
        where: { userId: ownerBId, permissionId: deletePermission!.id },
      });
    }
  });
});
