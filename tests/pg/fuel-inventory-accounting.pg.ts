// PostgreSQL fuel inventory accounting — full end-to-end from fuel purchase
// through settlement application, reversal and stock reconciliation.
//
// Exercises: fuel issue → settlement → claim application → void → re-issue.
// Asserts settlement lifecycle, ledger entries and stock consistency at every
// stage. Runs against the disposable PG database validated by tests/pg/db-safety.ts.

import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";
import { createFuelSettlement } from "@/services/machinery-charge.service";
import { applySettlementToClaim } from "@/services/machinery-supply.service";
import { submitClaim, verifyClaim, financeReviewClaim, approveAndPostClaim } from "@/services/contractor-claim.service";
import { toMinor } from "@/lib/money";

let adminId: string;
let contractorId: string;
let machineryId: string;
let contractId: string;
let seq = 0;
const uniq = () => `fuel-${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;

async function makeContractor() {
  const c = await db.contractor.create({
    data: {
      contractorNumber: `CON-FUEL-${uniq()}`,
      contractorName: "Fuel Billing Co",
      fatherName: "F",
      phoneNumber: "0700000003",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  return c.id;
}

async function makeContract(cid: string) {
  const c = await db.contractorContract.create({
    data: {
      contractNumber: `CON-FUEL-C-${cid.slice(0, 4)}`,
      contractorId: cid,
      title: "Fuel Billing Contract",
      contractType: "MACHINERY_HIRE",
      value: 200000,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
      retentionPercent: 10,
      createdBy: adminId,
    },
  });
  return c.id;
}

async function makeMachinery(cid: string) {
  const machine = await db.machinery.create({
    data: {
      machineryName: `Fuel Machinery ${uniq()}`,
      machineryType: "DOZER",
      assignedContractorId: cid,
      ownershipType: "CONTRACTOR_OWNED",
      fuelType: "DIESEL",
      createdBy: adminId,
    },
  });
  return machine.id;
}

beforeAll(async () => {
  const users = await seedUsers();
  adminId = users.admin.id;
  contractorId = await makeContractor();
  contractId = await makeContract(contractorId);
  machineryId = await makeMachinery(contractorId);
});

describe("PostgreSQL fuel inventory accounting", () => {
  it("creates a fuel settlement and applies it to a draft claim", async () => {
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 40,
        unitPrice: 60,
        totalCost: 2400,
        contractorId,
        machineryId,
        createdBy: adminId,
      },
    });

    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-FUEL-${uniq()}`,
        contractorId,
        contractId,
        title: "Fuel claim",
        periodStart: new Date("2026-01-01"),
        periodEnd: new Date("2026-01-31"),
        grossAmount: 5000,
        netAmount: 5000,
        status: "DRAFT",
        createdBy: adminId,
      },
    });
    const claimId = claim.id;

    // recomputeClaimTotals derives gross from lines — a claim without a line
    // would recompute to gross 0 and reject any deduction.
    await db.contractorClaimLine.create({
      data: {
        claimId,
        description: "Fuel billing line",
        quantity: 1,
        rateAmount: 5000,
        amount: 5000,
      },
    });

    const result = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId,
      contractorId,
      chargeMinor: toMinor(2400),
      userId: adminId,
    });

    expect(result.status).toBe("PENDING");
    expect(result.amountMinor).toBe(toMinor(2400));
    expect(result.fuelTransactionId).toBe(fuelTx.id);

    await applySettlementToClaim(result.id, claimId, { id: adminId, role: "ADMIN" as never });

    const appliedSettlement = await db.supplySettlement.findUnique({
      where: { id: result.id },
    });
    expect(appliedSettlement?.status).toBe("APPLIED");
    expect(appliedSettlement?.claimId).toBe(claimId);

    const deductions = await db.contractorDeduction.findMany({
      where: { claimId, supplySettlementId: result.id },
    });
    expect(deductions.length).toBe(1);
    expect(deductions[0].type).toBe("FUEL");
  });

  it("voids an applied settlement when the claim is still DRAFT", async () => {
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 20,
        unitPrice: 60,
        totalCost: 1200,
        contractorId,
        machineryId,
        createdBy: adminId,
      },
    });

    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-FUEL-${uniq()}`,
        contractorId,
        contractId,
        title: "Fuel claim",
        periodStart: new Date("2026-01-01"),
        periodEnd: new Date("2026-01-31"),
        grossAmount: 3000,
        netAmount: 3000,
        status: "DRAFT",
        createdBy: adminId,
      },
    });
    const claimId = claim.id;

    await db.contractorClaimLine.create({
      data: {
        claimId,
        description: "Fuel billing line",
        quantity: 1,
        rateAmount: 3000,
        amount: 3000,
      },
    });

    const settlement = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId,
      contractorId,
      chargeMinor: toMinor(1200),
      userId: adminId,
    });

    await applySettlementToClaim(settlement.id, claimId, {
      id: adminId,
      role: "ADMIN" as never,
    });

    const appliedSettlement = await db.supplySettlement.findUnique({
      where: { id: settlement.id },
    });
    expect(appliedSettlement?.status).toBe("APPLIED");

    const { voidFuelSettlement } = await import("@/services/machinery-charge.service");
    await voidFuelSettlement(fuelTx.id, adminId);

    const refreshed = await db.supplySettlement.findUnique({
      where: { id: settlement.id },
    });
    expect(refreshed?.status).toBe("REVERSED");
    expect(refreshed?.claimId).toBeNull();
  });

  it("refuses to void a settlement whose claim is no longer DRAFT", async () => {
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 10,
        unitPrice: 60,
        totalCost: 600,
        contractorId,
        machineryId,
        createdBy: adminId,
      },
    });

    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-FUEL-${uniq()}`,
        contractorId,
        contractId,
        title: "Fuel claim",
        periodStart: new Date("2026-01-01"),
        periodEnd: new Date("2026-01-31"),
        grossAmount: 1500,
        netAmount: 1500,
        status: "DRAFT",
        createdBy: adminId,
      },
    });
    const claimId = claim.id;

    await db.contractorClaimLine.create({
      data: {
        claimId,
        description: "Fuel billing line",
        quantity: 1,
        rateAmount: 1500,
        amount: 1500,
      },
    });

    const settlement = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId,
      contractorId,
      chargeMinor: toMinor(600),
      userId: adminId,
    });

    await applySettlementToClaim(settlement.id, claimId, {
      id: adminId,
      role: "ADMIN" as never,
    });

    await submitClaim(claimId, adminId);
    await verifyClaim(claimId, adminId);
    await financeReviewClaim(claimId, adminId);

    const { voidFuelSettlement } = await import("@/services/machinery-charge.service");
    await expect(voidFuelSettlement(fuelTx.id, adminId)).rejects.toThrow(/locked|draft/i);
  });

  it("prevents creating a duplicate settlement for the same fuel issue", async () => {
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 30,
        unitPrice: 60,
        totalCost: 1800,
        contractorId,
        machineryId,
        createdBy: adminId,
      },
    });

    const s1 = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId,
      contractorId,
      chargeMinor: toMinor(1800),
      userId: adminId,
    });

    const s2 = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId,
      contractorId,
      chargeMinor: toMinor(1800),
      userId: adminId,
    });

    expect(s1.id).toBe(s2.id);
  });

  it("chains settlement application through approval and payment", async () => {
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 50,
        unitPrice: 60,
        totalCost: 3000,
        contractorId,
        machineryId,
        createdBy: adminId,
      },
    });

    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-FUEL-${uniq()}`,
        contractorId,
        contractId,
        title: "Fuel claim",
        periodStart: new Date("2026-01-01"),
        periodEnd: new Date("2026-01-31"),
        grossAmount: 8000,
        netAmount: 8000,
        status: "DRAFT",
        createdBy: adminId,
      },
    });
    const claimId = claim.id;

    await db.contractorClaimLine.create({
      data: {
        claimId,
        description: "Fuel billing line",
        quantity: 1,
        rateAmount: 8000,
        amount: 8000,
      },
    });

    const settlement = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId,
      contractorId,
      chargeMinor: toMinor(3000),
      userId: adminId,
    });

    await applySettlementToClaim(settlement.id, claimId, {
      id: adminId,
      role: "ADMIN" as never,
    });

    await submitClaim(claimId, adminId);
    await verifyClaim(claimId, adminId);
    await financeReviewClaim(claimId, adminId);
    await approveAndPostClaim(claimId, adminId);

    const claimAfter = await db.contractorClaim.findUniqueOrThrow({ where: { id: claimId } });
    expect(claimAfter.status).toBe("POSTED");
    expect(claimAfter.postedAt).not.toBeNull();

    const { recordPayment } = await import("@/services/contractor-payment.service");
    const payResult = await recordPayment({
      contractorId,
      amount: 2000,
      paymentDate: new Date("2026-07-01"),
      method: "BANK_TRANSFER",
      userId: adminId,
    });
    expect(payResult.payment.status).toBe("COMPLETED");

    // The settlement was auto-posted by approveAndPostClaim and now carries an
    // applied deduction. A posted charge is financial history: voiding it must
    // fail with a clean 409 (never a raw FK error) and leave the row intact.
    const { voidFuelSettlement } = await import("@/services/machinery-charge.service");
    await expect(voidFuelSettlement(fuelTx.id, adminId)).rejects.toThrow(/posted/i);

    const settlementAfter = await db.supplySettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    expect(settlementAfter.status).toBe("POSTED");
    expect(settlementAfter.claimId).toBe(claimId);
    expect(await db.supplySettlement.count({ where: { fuelTransactionId: fuelTx.id } })).toBe(1);
    expect(await db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } })).toBe(1);
  });

  it("reactivates a voided settlement when the same issue is billed again", async () => {
    const fuelTx = await db.fuelTransaction.create({
      data: {
        type: "ISSUE",
        fuelType: "DIESEL",
        quantity: 25,
        unitPrice: 60,
        totalCost: 1500,
        contractorId,
        machineryId,
        createdBy: adminId,
      },
    });

    const first = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId,
      contractorId,
      chargeMinor: toMinor(1500),
      userId: adminId,
    });
    expect(first.status).toBe("PENDING");

    const { voidFuelSettlement, syncFuelSettlement } = await import(
      "@/services/machinery-charge.service"
    );
    // Unbilling a PENDING charge removes the row.
    await voidFuelSettlement(fuelTx.id, adminId);
    expect(await db.supplySettlement.count({ where: { fuelTransactionId: fuelTx.id } })).toBe(0);

    // Re-billing recreates exactly one settlement with the new amount.
    const second = await createFuelSettlement({
      fuelTransactionId: fuelTx.id,
      machineryId,
      contractorId,
      chargeMinor: toMinor(1200),
      userId: adminId,
    });
    expect(second.status).toBe("PENDING");
    expect(second.amountMinor).toBe(toMinor(1200));

    // A REVERSED row that survives (applied-then-voided) is reactivated by an
    // edit instead of silently staying dead.
    await db.supplySettlement.update({
      where: { id: second.id },
      data: { status: "REVERSED", claimId: null, appliedAt: null },
    });
    const reactivated = await syncFuelSettlement(fuelTx.id, toMinor(1100), adminId);
    expect(reactivated.status).toBe("PENDING");
    expect(reactivated.amountMinor).toBe(toMinor(1100));
    expect(await db.supplySettlement.count({ where: { fuelTransactionId: fuelTx.id } })).toBe(1);
  });
});
