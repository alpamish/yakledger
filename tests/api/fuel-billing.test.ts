import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, TEST_ADMIN } from "../helpers";
import {
  POST as POST_TRANSACTION,
} from "@/app/api/fuel-transactions/route";
import {
  PUT as PUT_TRANSACTION,
  DELETE as DELETE_TRANSACTION,
} from "@/app/api/fuel-transactions/[id]/route";
import { POST as POST_USAGE } from "@/app/api/fuel-usage/route";
import {
  PUT as PUT_USAGE,
  DELETE as DELETE_USAGE,
} from "@/app/api/fuel-usage/[id]/route";
import { applySettlementToClaim } from "@/services/machinery-supply.service";

/**
 * Fuel charge billing:
 *  - a deductible contractor issue materializes one PENDING settlement
 *  - the charge defaults to the issue cost and accepts a per-unit override
 *  - the charge snapshot is frozen on the fuel row
 *  - a settlement already applied to a claim can no longer be re-priced
 */

let adminToken = "";
let adminId = "";
let contractorId = "";
let contractId = "";
let machineId = "";
let seq = 0;

const txn = (body: Record<string, unknown>) =>
  POST_TRANSACTION(
    buildRequest("/api/fuel-transactions", { token: adminToken, method: "POST", body })
  );

const withId = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

async function container(name: string) {
  seq += 1;
  return db.asset.create({
    data: {
      name: `${name} ${seq}`,
      category: "FUEL",
      purchaseDate: new Date(),
      purchasePrice: 0,
      currentValue: 0,
      fuelType: "DIESEL",
      createdBy: adminId,
    },
  });
}

/** Buy 600 L so the tank cannot go negative across the tests. */
async function stockedContainer(name: string) {
  const c = await container(name);
  const res = await txn({
    type: "PURCHASE",
    fuelType: "DIESEL",
    quantity: 600,
    unitPrice: 60,
    totalCost: 36000,
    containerId: c.id,
  });
  expect(res.status).toBe(201);
  return c;
}

function issueBody(containerId: string, overrides: Record<string, unknown> = {}) {
  return {
    type: "ISSUE",
    fuelType: "DIESEL",
    quantity: 40,
    unitPrice: 60,
    totalCost: 2400,
    containerId,
    contractorId,
    machineryId: machineId,
    billable: true,
    ...overrides,
  };
}

async function makeDraftClaim(amount: number) {
  seq += 1;
  const claim = await db.contractorClaim.create({
    data: {
      claimNumber: `CLM-FUEL-${String(seq).padStart(4, "0")}`,
      contractorId,
      contractId,
      title: `Fuel billing claim ${seq}`,
      periodStart: new Date(),
      periodEnd: new Date(),
      grossAmount: amount,
      netAmount: amount,
      status: "DRAFT",
      createdBy: adminId,
    },
  });
  await db.contractorClaimLine.create({
    data: {
      claimId: claim.id,
      description: "Fuel billing line",
      quantity: 1,
      rateAmount: amount,
      amount: amount,
    },
  });
  return claim;
}

beforeAll(async () => {
  const seeded = await seedUsers();
  adminToken = seeded.adminToken;
  adminId = seeded.admin.id;

  const contractor = await db.contractor.create({
    data: {
      contractorName: "Fuel Billing Co",
      fatherName: "Test",
      phoneNumber: "0700000002",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  contractorId = contractor.id;

  const contract = await db.contractorContract.create({
    data: {
      contractNumber: "CON-FUEL-001",
      contractorId,
      title: "Fuel billing contract",
      startDate: new Date(),
      createdBy: adminId,
    },
  });
  contractId = contract.id;

  const machine = await db.machinery.create({
    data: {
      machineryName: "Fuel Billing Dozer",
      machineryType: "DOZER",
      assignedContractorId: contractorId,
      ownershipType: "CONTRACTOR_OWNED",
      fuelType: "DIESEL",
      createdBy: adminId,
    },
  });
  machineId = machine.id;
});

describe("fuel issue — billed charge", () => {
  it("charges the per-unit override and freezes the snapshot", async () => {
    const c = await stockedContainer("Override tank");

    const res = await txn(issueBody(c.id, { billingUnitPrice: 80 }));
    expect(res.status).toBe(201);
    const { data } = await res.json();

    // 80 AFN/L × 40 L = 3,200 AFN = 320,000 minor.
    expect(data.billingUnitPrice).toBe(80);
    expect(data.billingTotal).toBe(3200);

    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.id },
    });
    expect(settlement!.amountMinor).toBe(320000);
    expect(settlement!.sourceType).toBe("FUEL");
    expect(settlement!.status).toBe("PENDING");
  });

  it("defaults to the issue cost when no override is given", async () => {
    const c = await stockedContainer("Cost tank");

    const res = await txn(issueBody(c.id));
    const { data } = await res.json();

    // 60 AFN/L × 40 L.
    expect(data.billingUnitPrice).toBe(60);
    expect(data.billingTotal).toBe(2400);

    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.id },
    });
    expect(settlement!.amountMinor).toBe(240000);
  });

  it("creates no settlement for a non-billable issue", async () => {
    const c = await stockedContainer("Non-billable tank");

    const res = await txn(issueBody(c.id, { billable: false }));
    expect(res.status).toBe(201);
    const { data } = await res.json();

    expect(data.billingUnitPrice).toBeNull();
    expect(data.billingTotal).toBeNull();
    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.id },
    });
    expect(settlement).toBeNull();
  });

  it("re-syncs a pending settlement when the issue is re-priced", async () => {
    const c = await stockedContainer("Reprice tank");
    const created = await txn(issueBody(c.id, { billingUnitPrice: 80 }));
    const { data } = await created.json();

    const res = await PUT_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${data.id}`, {
        token: adminToken,
        method: "PUT",
        body: { quantity: 50, billingUnitPrice: 100 },
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    // 100 AFN/L × 50 L = 5,000 AFN.
    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.id },
    });
    expect(settlement!.amountMinor).toBe(500000);

    const fuelRow = await db.fuelTransaction.findUnique({ where: { id: data.id } });
    expect(fuelRow!.billingUnitPrice).toBe(100);
    expect(fuelRow!.billingTotal).toBe(5000);
  });

  it("keeps the stored override when only the quantity changes", async () => {
    const c = await stockedContainer("Keep override tank");
    const created = await txn(issueBody(c.id, { billingUnitPrice: 80 }));
    const { data } = await created.json();

    const res = await PUT_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${data.id}`, {
        token: adminToken,
        method: "PUT",
        body: { quantity: 30 },
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    // Still 80 AFN/L → 2,400 AFN.
    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.id },
    });
    expect(settlement!.amountMinor).toBe(240000);
  });

  it("refuses to re-price a settlement already applied to a claim", async () => {
    const c = await stockedContainer("Locked tank");
    const created = await txn(issueBody(c.id, { billingUnitPrice: 80 }));
    const { data } = await created.json();

    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.id },
    });
    const claim = await makeDraftClaim(5000);
    await applySettlementToClaim(settlement!.id, claim.id, { id: adminId, role: "ADMIN" } as never);

    const res = await PUT_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${data.id}`, {
        token: adminToken,
        method: "PUT",
        body: { billingUnitPrice: 120 },
      }),
      withId(data.id)
    );
    expect(res.status).toBe(409);

    // The applied settlement keeps its original amount.
    const unchanged = await db.supplySettlement.findUnique({
      where: { id: settlement!.id },
    });
    expect(unchanged!.amountMinor).toBe(320000);
    expect(unchanged!.status).toBe("APPLIED");
  });

  it("voids a pending settlement when the issue is deleted", async () => {
    const c = await stockedContainer("Void tank");
    const created = await txn(issueBody(c.id));
    const { data } = await created.json();

    const res = await DELETE_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${data.id}`, {
        token: adminToken,
        method: "DELETE",
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    expect(await db.fuelTransaction.findUnique({ where: { id: data.id } })).toBeNull();
    expect(
      await db.supplySettlement.findUnique({ where: { fuelTransactionId: data.id } })
    ).toBeNull();
  });

  it("blocks deleting an issue whose charge is locked on a claim", async () => {
    const c = await stockedContainer("Locked delete tank");
    const created = await txn(issueBody(c.id, { billingUnitPrice: 80 }));
    const { data } = await created.json();

    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.id },
    });
    const claim = await makeDraftClaim(5000);
    await applySettlementToClaim(settlement!.id, claim.id, { id: adminId, role: "ADMIN" } as never);
    // Submit the claim so the charge becomes immutable.
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { status: "SUBMITTED" },
    });

    const res = await DELETE_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${data.id}`, {
        token: adminToken,
        method: "DELETE",
      }),
      withId(data.id)
    );
    expect(res.status).toBe(409);
    expect(await db.fuelTransaction.findUnique({ where: { id: data.id } })).not.toBeNull();
  });

  it("clears the charge and voids a pending settlement when the issue stops being an issue", async () => {
    const c = await stockedContainer("Unbill tank");
    const created = await txn(issueBody(c.id));
    const { data } = await created.json();

    const res = await PUT_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${data.id}`, {
        token: adminToken,
        method: "PUT",
        body: { type: "PURCHASE" },
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    const row = await db.fuelTransaction.findUniqueOrThrow({ where: { id: data.id } });
    expect(row.type).toBe("PURCHASE");
    expect(row.billingUnitPrice).toBeNull();
    expect(row.billingTotal).toBeNull();
    expect(
      await db.supplySettlement.findUnique({ where: { fuelTransactionId: data.id } })
    ).toBeNull();
  });

  it("refuses to reattribute an existing settlement to another contractor", async () => {
    const c = await stockedContainer("Reattribute tank");
    const created = await txn(issueBody(c.id));
    const { data } = await created.json();

    seq += 1;
    const otherContractor = await db.contractor.create({
      data: {
        contractorNumber: `CON-FUEL-OTHER-${seq}`,
        contractorName: "Fuel Reattribute Co",
        fatherName: "Test",
        phoneNumber: `072${String(seq).padStart(7, "0")}`,
        contractorType: "MACHINERY_CONTRACTOR",
        createdBy: adminId,
      },
    });
    const otherMachine = await db.machinery.create({
      data: {
        machineryName: "Fuel Reattribute Loader",
        machineryType: "LOADER",
        assignedContractorId: otherContractor.id,
        ownershipType: "CONTRACTOR_OWNED",
        fuelType: "DIESEL",
        createdBy: adminId,
      },
    });

    const res = await PUT_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${data.id}`, {
        token: adminToken,
        method: "PUT",
        body: {
          contractorId: otherContractor.id,
          machineryId: otherMachine.id,
        },
      }),
      withId(data.id)
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/contractor or machinery/i);

    const unchanged = await db.fuelTransaction.findUniqueOrThrow({ where: { id: data.id } });
    expect(unchanged.contractorId).toBe(contractorId);
    expect(unchanged.machineryId).toBe(machineId);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { fuelTransactionId: data.id },
    });
    expect(settlement.contractorId).toBe(contractorId);
    expect(settlement.machineryId).toBe(machineId);
  });

  it("recomputes the draft claim when deleting an applied fuel issue", async () => {
    const c = await stockedContainer("Applied delete tank");
    const created = await txn(issueBody(c.id));
    const { data } = await created.json();

    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { fuelTransactionId: data.id },
    });
    const claim = await makeDraftClaim(5000);
    await applySettlementToClaim(settlement.id, claim.id, {
      id: adminId,
      role: "ADMIN",
    } as never);

    const appliedClaim = await db.contractorClaim.findUniqueOrThrow({
      where: { id: claim.id },
    });
    expect(appliedClaim.deductionsTotal).toBe(2400);
    expect(appliedClaim.netAmount).toBe(2600);

    const res = await DELETE_TRANSACTION(
      buildRequest(`/api/fuel-transactions/${data.id}`, {
        token: adminToken,
        method: "DELETE",
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    expect(await db.fuelTransaction.findUnique({ where: { id: data.id } })).toBeNull();
    expect(
      await db.supplySettlement.count({ where: { fuelTransactionId: data.id } })
    ).toBe(0);
    expect(
      await db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } })
    ).toBe(0);

    const refreshedClaim = await db.contractorClaim.findUniqueOrThrow({
      where: { id: claim.id },
    });
    expect(refreshedClaim.deductionsTotal).toBe(0);
    expect(refreshedClaim.netAmount).toBe(5000);
  });
});

describe("fuel usage — billed charge (UI path)", () => {
  const usageBody = (containerId: string, overrides: Record<string, unknown> = {}) => ({
    contractorId,
    machineryId: machineId,
    fuelType: "DIESEL",
    quantity: 20,
    unitPrice: 60,
    date: new Date().toISOString().slice(0, 10),
    containerId,
    billable: true,
    ...overrides,
  });

  const createUsage = (body: Record<string, unknown>) =>
    POST_USAGE(
      buildRequest("/api/fuel-usage", { token: adminToken, method: "POST", body })
    );

  it("creates a settlement at the override rate", async () => {
    const c = await stockedContainer("Usage override tank");

    const res = await createUsage(usageBody(c.id, { billingUnitPrice: 90 }));
    expect(res.status).toBe(201);
    const { data } = await res.json();

    const fuelTxn = await db.fuelTransaction.findUnique({
      where: { id: data.fuelTransactionId },
    });
    expect(fuelTxn!.billingUnitPrice).toBe(90);
    expect(fuelTxn!.billingTotal).toBe(1800);

    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.fuelTransactionId },
    });
    expect(settlement!.amountMinor).toBe(180000);
    expect(settlement!.sourceType).toBe("FUEL");
  });

  it("creates no settlement for a non-billable usage", async () => {
    const c = await stockedContainer("Usage free tank");
    const res = await createUsage(usageBody(c.id, { billable: false }));
    expect(res.status).toBe(201);
    const { data } = await res.json();

    expect(
      await db.supplySettlement.findUnique({
        where: { fuelTransactionId: data.fuelTransactionId },
      })
    ).toBeNull();
  });

  it("re-syncs the settlement when the usage is edited", async () => {
    const c = await stockedContainer("Usage edit tank");
    const created = await createUsage(usageBody(c.id, { billingUnitPrice: 90 }));
    const { data } = await created.json();

    const res = await PUT_USAGE(
      buildRequest(`/api/fuel-usage/${data.id}`, {
        token: adminToken,
        method: "PUT",
        body: { quantity: 10, billingUnitPrice: 110 },
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    const settlement = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: data.fuelTransactionId },
    });
    expect(settlement!.amountMinor).toBe(110000); // 110 × 10
  });

  it("voids the settlement when the usage is deleted", async () => {
    const c = await stockedContainer("Usage delete tank");
    const created = await createUsage(usageBody(c.id));
    const { data } = await created.json();

    const res = await DELETE_USAGE(
      buildRequest(`/api/fuel-usage/${data.id}`, {
        token: adminToken,
        method: "DELETE",
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    expect(
      await db.supplySettlement.findUnique({
        where: { fuelTransactionId: data.fuelTransactionId },
      })
    ).toBeNull();
  });

  it("voids an applied settlement and recomputes the draft claim when usage is unbilled", async () => {
    const c = await stockedContainer("Usage unbill tank");
    const created = await createUsage(usageBody(c.id));
    const { data } = await created.json();

    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { fuelTransactionId: data.fuelTransactionId },
    });
    const claim = await makeDraftClaim(5000);
    await applySettlementToClaim(settlement.id, claim.id, {
      id: adminId,
      role: "ADMIN",
    } as never);

    const res = await PUT_USAGE(
      buildRequest(`/api/fuel-usage/${data.id}`, {
        token: adminToken,
        method: "PUT",
        body: { billable: false },
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    const voided = await db.supplySettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    expect(voided.status).toBe("REVERSED");
    expect(voided.claimId).toBeNull();
    expect(
      await db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } })
    ).toBe(0);

    const refreshedClaim = await db.contractorClaim.findUniqueOrThrow({
      where: { id: claim.id },
    });
    expect(refreshedClaim.deductionsTotal).toBe(0);
    expect(refreshedClaim.netAmount).toBe(5000);

    const fuelTxn = await db.fuelTransaction.findUniqueOrThrow({
      where: { id: data.fuelTransactionId },
    });
    expect(fuelTxn.billingUnitPrice).toBeNull();
    expect(fuelTxn.billingTotal).toBeNull();
  });

  it("deletes an applied usage with its settlement and recomputes the draft claim", async () => {
    const c = await stockedContainer("Usage applied delete tank");
    const created = await createUsage(usageBody(c.id));
    const { data } = await created.json();

    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { fuelTransactionId: data.fuelTransactionId },
    });
    const claim = await makeDraftClaim(5000);
    await applySettlementToClaim(settlement.id, claim.id, {
      id: adminId,
      role: "ADMIN",
    } as never);

    const res = await DELETE_USAGE(
      buildRequest(`/api/fuel-usage/${data.id}`, {
        token: adminToken,
        method: "DELETE",
      }),
      withId(data.id)
    );
    expect(res.status).toBe(200);

    expect(await db.fuelUsage.findUnique({ where: { id: data.id } })).toBeNull();
    expect(
      await db.fuelTransaction.findUnique({ where: { id: data.fuelTransactionId } })
    ).toBeNull();
    expect(
      await db.supplySettlement.count({ where: { fuelTransactionId: data.fuelTransactionId } })
    ).toBe(0);
    expect(
      await db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } })
    ).toBe(0);

    const refreshedClaim = await db.contractorClaim.findUniqueOrThrow({
      where: { id: claim.id },
    });
    expect(refreshedClaim.deductionsTotal).toBe(0);
    expect(refreshedClaim.netAmount).toBe(5000);
  });

  it("does not write a DELETE audit row when a locked usage cannot be deleted", async () => {
    const c = await stockedContainer("Usage locked delete tank");
    const created = await createUsage(usageBody(c.id));
    const { data } = await created.json();

    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { fuelTransactionId: data.fuelTransactionId },
    });
    const claim = await makeDraftClaim(5000);
    await applySettlementToClaim(settlement.id, claim.id, {
      id: adminId,
      role: "ADMIN",
    } as never);
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { status: "SUBMITTED" },
    });

    const auditBefore = await db.auditLog.count({
      where: { action: "DELETE", entity: "FuelUsage", entityId: data.id },
    });
    const res = await DELETE_USAGE(
      buildRequest(`/api/fuel-usage/${data.id}`, {
        token: adminToken,
        method: "DELETE",
      }),
      withId(data.id)
    );
    expect(res.status).toBe(409);

    expect(
      await db.auditLog.count({
        where: { action: "DELETE", entity: "FuelUsage", entityId: data.id },
      })
    ).toBe(auditBefore);
    expect(await db.fuelUsage.findUnique({ where: { id: data.id } })).not.toBeNull();
    expect(
      await db.supplySettlement.findUnique({ where: { id: settlement.id } })
    ).toMatchObject({ status: "APPLIED", claimId: claim.id });
    expect(
      await db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } })
    ).toBe(1);
  });
});
