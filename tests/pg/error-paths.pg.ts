import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";
import { recordPayment, PaymentError } from "@/services/contractor-payment.service";
import { createFuelSettlement } from "@/services/machinery-charge.service";
import { issueMachinerySupply } from "@/services/machinery-supply.service";
import { createUnit, InventoryError } from "@/services/inventory.service";
import { postReceipt } from "@/services/stock-transaction.service";
import { toMinor } from "@/lib/money";

/**
 * PostgreSQL-only recovery-path regression tests.
 *
 * Every case here provokes a *real* error from `.prisma/pg-client`, whose
 * `PrismaClientKnownRequestError` class is a different object from the one
 * re-exported by `@prisma/client`. Before the fix, `instanceof` guards were
 * false on PostgreSQL, so the graceful replay/retry/mapping branches never
 * ran. These tests assert the recovery behavior itself, not the mechanism.
 */

let adminId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;
const admin = () => ({ id: adminId, role: "ADMIN" }) as never;

async function makeContractor(name = "PG Error Path Contractor"): Promise<string> {
  const contractor = await db.contractor.create({
    data: {
      contractorNumber: `CON-PGERR-${uniq()}`,
      contractorName: name,
      fatherName: "F",
      phoneNumber: "0700000555",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  return contractor.id;
}

async function makeFuelIssue(contractorId: string) {
  const machinery = await db.machinery.create({
    data: {
      machineryName: `PG Fuel Dozer ${uniq()}`,
      machineryType: "DOZER",
      assignedContractorId: contractorId,
      ownershipType: "CONTRACTOR_OWNED",
      fuelType: "DIESEL",
      createdBy: adminId,
    },
  });
  const fuel = await db.fuelTransaction.create({
    data: {
      type: "ISSUE",
      fuelType: "DIESEL",
      quantity: 10,
      unitPrice: 60,
      totalCost: 600,
      billingUnitPrice: 60,
      billingTotal: 600,
      contractorId,
      machineryId: machinery.id,
      createdBy: adminId,
    },
  });
  return { fuel, machinery };
}

beforeAll(async () => {
  adminId = (await seedUsers()).admin.id;
  // Remove any first-use sequence race from these scenarios: they target the
  // unique-constraint recovery paths, not number allocation.
  for (const name of ["paymentNumber", "supplyNumber"]) {
    await db.sequence.upsert({
      where: { name },
      create: { name, value: 0 },
      update: {},
    });
  }
});

describe("PostgreSQL recovery paths (P2002 / P2025)", () => {
  it("rejects a cross-contractor idempotency-key collision with a typed 409, not a raw Prisma error", async () => {
    const [firstContractor, secondContractor] = await Promise.all([
      makeContractor("Cross A"),
      makeContractor("Cross B"),
    ]);
    const idempotencyKey = `pgcross-${uniq()}`;
    const base = {
      amount: 100,
      paymentDate: new Date("2026-05-01"),
      method: "CASH" as const,
      idempotencyKey,
      userId: adminId,
      authorize: async () => true,
    };

    const results = await Promise.allSettled([
      recordPayment({ ...base, contractorId: firstContractor }),
      recordPayment({ ...base, contractorId: secondContractor }),
    ]);

    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof recordPayment>>> =>
        result.status === "fulfilled"
    );
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    // The unique constraint adjudicates the race; the loser takes the
    // idempotency fallback and is refused because the payload differs.
    expect(rejected[0].reason).toBeInstanceOf(PaymentError);
    expect((rejected[0].reason as PaymentError).status).toBe(409);
    expect((rejected[0].reason as PaymentError).message).toContain(
      "Idempotency key reused with a different payload"
    );

    // Exactly one payment, one expense and one PAYMENT ledger entry.
    expect(await db.contractorPayment.count({ where: { idempotencyKey } })).toBe(1);
    const winners = await db.contractorPayment.findMany({
      where: { idempotencyKey },
      select: { contractorId: true },
    });
    expect(
      await db.expense.count({ where: { paidToContractorId: winners[0].contractorId } })
    ).toBe(1);
    expect(
      await db.contractorLedgerEntry.count({
        where: { contractorId: winners[0].contractorId, type: "PAYMENT" },
      })
    ).toBe(1);
  });

  it("returns the winner when two fuel settlements race the same issue (P2002 retry)", async () => {
    const contractorId = await makeContractor("Fuel Retry");
    const { fuel, machinery } = await makeFuelIssue(contractorId);
    const options = {
      fuelTransactionId: fuel.id,
      machineryId: machinery.id,
      contractorId,
      chargeMinor: toMinor(600),
      userId: adminId,
    };

    const [first, second] = await Promise.all([
      createFuelSettlement(options),
      createFuelSettlement(options),
    ]);

    // Both callers get the same settlement; the loser retried instead of dying.
    expect(first.id).toBe(second.id);
    expect(
      await db.supplySettlement.count({ where: { fuelTransactionId: fuel.id } })
    ).toBe(1);
    const stored = await db.supplySettlement.findUnique({
      where: { fuelTransactionId: fuel.id },
    });
    expect(stored?.status).toBe("PENDING");
    expect(stored?.amountMinor).toBe(toMinor(600));
    expect(stored?.machineryId).toBe(machinery.id);
  });

  it("maps a duplicate machinery-supply idempotency key to InventoryError 409", async () => {
    const uom = await db.unitOfMeasure.create({
      data: { code: `UOM-PG-${uniq()}`, name: "Litre", precision: 2, createdBy: adminId },
    });
    const category = await db.inventoryCategory.create({
      data: { code: `CAT-PG-${uniq()}`, name: "PG oils", sortOrder: 1, createdBy: adminId },
    });
    const item = await db.inventoryItem.create({
      data: {
        itemCode: `ITM-PG-${uniq()}`,
        name: "PG engine oil",
        categoryId: category.id,
        nature: "CONSUMABLE",
        trackingMethod: "QUANTITY",
        accountingTreatment: "INVENTORY",
        baseUomId: uom.id,
        useArea: "MACHINERY",
        isBillable: true,
        purchasePriceMinor: toMinor(10),
        salePriceMinor: toMinor(12),
        createdBy: adminId,
      },
    });
    const warehouse = await db.warehouse.create({
      data: { code: `WH-PG-${uniq()}`, name: "PG store", warehouseType: "MAIN", createdBy: adminId },
    });
    const contractorId = await makeContractor("Supply Retry");
    const machinery = await db.machinery.create({
      data: {
        machineryName: "PG Supply Truck",
        machineryType: "TRUCK",
        assignedContractorId: contractorId,
        ownershipType: "CONTRACTOR_OWNED",
        createdBy: adminId,
      },
    });
    await postReceipt(
      {
        itemId: item.id,
        warehouseId: warehouse.id,
        quantity: 100,
        unitCostMinor: toMinor(10),
        remarks: "PG opening stock",
      },
      adminId
    );

    const idempotencyKey = `pgsup-${uniq()}`;
    const input = {
      itemId: item.id,
      warehouseId: warehouse.id,
      machineryId: machinery.id,
      quantity: 2,
      supplyType: "OIL" as const,
      purpose: "TOPUP" as const,
      settlementMethod: "DEDUCT_FROM_CONTRACTOR" as const,
      idempotencyKey,
    };

    const results = await Promise.allSettled([
      issueMachinerySupply(input, admin()),
      issueMachinerySupply(input, admin()),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected"
    );

    // Either the loser replays the winner (returns the supply) or it is
    // refused with a typed 409 — never a raw Prisma error.
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const failure of rejected) {
      expect(failure.reason).toBeInstanceOf(InventoryError);
      expect((failure.reason as InventoryError).status).toBe(409);
    }
    const supplies = await db.stockTransaction.findUnique({
      where: { idempotencyKey },
      select: { id: true },
    });
    expect(supplies).not.toBeNull();
    expect(
      await db.machinerySupply.count({ where: { stockTransactionId: supplies!.id } })
    ).toBe(1);
    expect(await db.stockTransaction.count({ where: { idempotencyKey } })).toBe(1);
  });

  it("maps a duplicate unit code to InventoryError 409 (P2002)", async () => {
    const code = `UOM-DUP-${uniq()}`;
    await createUnit({ name: "Duplicate unit", precision: 2, isActive: true }, code, adminId);

    let caught: unknown;
    try {
      await createUnit({ name: "Duplicate unit", precision: 2, isActive: true }, code, adminId);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InventoryError);
    expect((caught as InventoryError).status).toBe(409);
    expect((caught as InventoryError).message).toContain("Unit code conflict");
  });

  it("recognises P2025 from the PostgreSQL client for a missing restricted resource", async () => {
    // A contractor update on an unknown id is the canonical P2025 path used by
    // the contractors route.
    const { isPrismaErrorCode } = await import("@/lib/prisma-errors");
    let caught: unknown;
    try {
      await db.contractor.update({
        where: { id: "no-such-contractor" },
        data: { contractorName: "Ghost" },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(isPrismaErrorCode(caught, "P2025")).toBe(true);
  });
});
