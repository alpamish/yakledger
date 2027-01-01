import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { ClaimStatus } from "@prisma/client";
import { mustExist } from "../helpers";
import { seedUsers } from "../helpers";
import {
  issueMachinerySupply,
  reverseMachinerySupply,
  listSupplies,
  supplyConsumptionReport,
  listPendingSettlements,
  applySettlementToClaim,
  removeSettlementFromClaim,
  recordInstallation,
  listInstallations,
  getSupply,
} from "@/services/machinery-supply.service";
import { InventoryError } from "@/services/inventory.service";
import { postReceipt, reverseStockTransaction } from "@/services/stock-transaction.service";
import { approveAndPostClaim, reverseClaim } from "@/services/contractor-claim.service";
import type { AuthUser } from "@/lib/permissions";
import { toMinor, fromMinor, round2 } from "@/lib/money";

// Moving-average cost of the seeded engine oil: 12.50 AFN per litre.
const UNIT_COST_MINOR = toMinor(12.5);

let adminId: string;
// The machinery-supply service enforces resource access from the acting user,
// so it takes the authenticated AuthUser (not a bare id). Claim posting still
// takes a plain user id.
let adminActor: AuthUser;
let contractorId: string;
let contractId: string;
let itemId: string;
let warehouseId: string;
let companyMachineId: string;
let contractorMachineId: string;
let claimCounter = 0;

/** Create a DRAFT claim with one line worth `gross` AFN. */
async function makeClaim(gross: number, status: ClaimStatus = ClaimStatus.DRAFT) {
  claimCounter += 1;
  const claim = await db.contractorClaim.create({
    data: {
      claimNumber: `CLM-P3-${String(claimCounter).padStart(4, "0")}`,
      contractorId,
      contractId,
      title: `P3 claim ${claimCounter}`,
      periodStart: new Date(),
      periodEnd: new Date(),
      grossAmount: gross,
      netAmount: gross,
      status,
      createdBy: adminId,
    },
  });
  await db.contractorClaimLine.create({
    data: {
      claimId: claim.id,
      description: "P3 test line",
      quantity: 1,
      rateAmount: gross,
      amount: gross,
    },
  });
  return claim;
}

async function issue(quantity: number, overrides: Record<string, unknown> = {}) {
  return issueMachinerySupply(
    {
      itemId,
      warehouseId,
      machineryId: contractorMachineId,
      quantity,
      supplyType: "OIL",
      purpose: "TOPUP",
      settlementMethod: "DEDUCT_FROM_CONTRACTOR",
      ...overrides,
    },
    adminActor
  );
}

beforeAll(async () => {
  const { admin } = await seedUsers();
  adminId = admin.id;
  adminActor = {
    id: admin.id,
    email: admin.email,
    name: "Admin API",
    role: admin.role,
    avatar: null,
  };

  const uom = await db.unitOfMeasure.create({
    data: { code: "UOM-L", name: "Litre", precision: 2, createdBy: adminId },
  });
  const category = await db.inventoryCategory.create({
    data: { code: "CAT-P3-OILS", name: "P3 Oils", sortOrder: 99, createdBy: adminId },
  });
  const item = await db.inventoryItem.create({
    data: {
      itemCode: "ITM-P3-OIL",
      name: "Engine Oil 15W-40 (P3)",
      categoryId: category.id,
      nature: "CONSUMABLE",
      trackingMethod: "QUANTITY",
      accountingTreatment: "INVENTORY",
      baseUomId: uom.id,
      useArea: "MACHINERY",
      // Billable at cost so the charge equals the stored cost in these tests.
      isBillable: true,
      purchasePriceMinor: UNIT_COST_MINOR,
      salePriceMinor: UNIT_COST_MINOR,
      defaultSettlementMethod: "DEDUCT_FROM_CONTRACTOR",
      createdBy: adminId,
    },
  });
  const warehouse = await db.warehouse.create({
    data: { code: "WH-P3", name: "P3 Machinery Store", warehouseType: "MAIN", createdBy: adminId },
  });

  const contractor = await db.contractor.create({
    data: {
      contractorName: "P3 Machinery Co",
      fatherName: "Test",
      phoneNumber: "0700000000",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  const contract = await db.contractorContract.create({
    data: {
      contractNumber: "CON-P3-001",
      contractorId: contractor.id,
      title: "P3 machinery hire",
      startDate: new Date(),
      createdBy: adminId,
    },
  });

  const companyMachine = await db.machinery.create({
    data: {
      machineryName: "Excavator X200",
      machineryType: "EXCAVATOR",
      assignedContractorId: contractor.id,
      ownershipType: "COMPANY",
      createdBy: adminId,
    },
  });
  const contractorMachine = await db.machinery.create({
    data: {
      machineryName: "Truck T300",
      machineryType: "TRUCK",
      assignedContractorId: contractor.id,
      ownershipType: "CONTRACTOR_OWNED",
      createdBy: adminId,
    },
  });

  await postReceipt(
    {
      itemId: item.id,
      warehouseId: warehouse.id,
      quantity: 200,
      unitCostMinor: UNIT_COST_MINOR,
      remarks: "P3 opening stock",
    },
    adminId
  );

  contractorId = contractor.id;
  contractId = contract.id;
  itemId = item.id;
  warehouseId = warehouse.id;
  companyMachineId = companyMachine.id;
  contractorMachineId = contractorMachine.id;
});

describe("machinery supply issue", () => {
  it("issues a free company supply without creating a settlement", async () => {
    const supply = await issueMachinerySupply(
      {
        itemId,
        warehouseId,
        machineryId: companyMachineId,
        quantity: 4,
        supplyType: "OIL",
        purpose: "SCHEDULED_REPLACEMENT",
        settlementMethod: "FREE_COMPANY_SUPPLIED",
      },
      adminActor
    );

    expect(supply.supplyNumber).toMatch(/^SUP-\d{5}$/);
    expect(supply.settlementStatus).toBe("NOT_APPLICABLE");
    expect(supply.contractorId).toBeNull();
    expect(supply.totalCostMinor).toBe(4 * UNIT_COST_MINOR);
    expect(supply.unitCostMinor).toBe(UNIT_COST_MINOR);

    // No settlement is ever created for company-supplied stock.
    expect(await db.supplySettlement.count({ where: { machinerySupplyId: supply.id } })).toBe(0);

    // Stock left the store at the moving-average cost.
    const balance = await db.inventoryBalance.findUnique({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(balance?.quantity).toBe(196);
    expect(balance?.avgUnitCostMinor).toBe(UNIT_COST_MINOR);

    const txn = await db.stockTransaction.findUnique({ where: { id: supply.stockTransactionId } });
    expect(txn?.type).toBe("ISSUE");
    expect(txn?.status).toBe("POSTED");
  });

  it("issues a deductible supply with exactly one PENDING settlement", async () => {
    const supply = await issue(10, { supplyType: "FILTER", purpose: "REPAIR" });

    expect(supply.contractorId).toBe(contractorId);
    expect(supply.settlementStatus).toBe("PENDING");
    expect(supply.totalCostMinor).toBe(10 * UNIT_COST_MINOR);

    const settlement = await db.supplySettlement.findUnique({
      where: { machinerySupplyId: supply.id },
    });
    expect(settlement).not.toBeNull();
    expect(settlement?.status).toBe("PENDING");
    expect(settlement?.amountMinor).toBe(10 * UNIT_COST_MINOR);
    expect(settlement?.contractorId).toBe(contractorId);
    expect(settlement?.claimId).toBeNull();
  });

  it("rejects deduct-from-contractor on company-owned machinery", async () => {
    await expect(
      issueMachinerySupply(
        {
          itemId,
          warehouseId,
          machineryId: companyMachineId,
          quantity: 2,
          supplyType: "OIL",
          purpose: "TOPUP",
          settlementMethod: "DEDUCT_FROM_CONTRACTOR",
        },
        adminActor
      )
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects an issue against an inactive inventory item", async () => {
    const activeItem = await db.inventoryItem.findUniqueOrThrow({ where: { id: itemId } });
    const inactiveItem = await db.inventoryItem.create({
      data: {
        itemCode: "ITM-P3-INACTIVE",
        name: "Inactive test item",
        categoryId: activeItem.categoryId,
        nature: activeItem.nature,
        trackingMethod: activeItem.trackingMethod,
        accountingTreatment: activeItem.accountingTreatment,
        baseUomId: activeItem.baseUomId,
        isActive: false,
        createdBy: adminId,
      },
    });
    await expect(issue(1, { itemId: inactiveItem.id })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects an issue against an inactive warehouse", async () => {
    const inactiveWarehouse = await db.warehouse.create({
      data: {
        code: "WH-P3-INACTIVE",
        name: "Inactive test warehouse",
        warehouseType: "MAIN",
        isActive: false,
        createdBy: adminId,
      },
    });
    await expect(issue(1, { warehouseId: inactiveWarehouse.id })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects an issue that would drive stock negative", async () => {
    await expect(issue(10_000)).rejects.toThrow(InventoryError);
  });

  it("links the ISSUE ledger row to the machinery and project reference", async () => {
    const supply = await issue(1, { projectId: "PRJ-P3-LINK" });
    const txn = await db.stockTransaction.findUniqueOrThrow({
      where: { id: supply.stockTransactionId },
    });
    expect(txn.type).toBe("ISSUE");
    expect(txn.machineryId).toBe(contractorMachineId);
    expect(txn.projectId).toBe("PRJ-P3-LINK");
  });
});

describe("machinery supply settlement → claim", () => {
  it("applies a pending settlement as a MATERIALS deduction and recomputes the claim", async () => {
    const supply = await issue(10);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);

    const updated = await applySettlementToClaim(settlement.id, claim.id, adminActor);
    const expectedDeduction = round2(fromMinor(settlement.amountMinor));

    expect(updated.deductionsTotal).toBe(expectedDeduction);
    expect(updated.netAmount).toBe(round2(500 - expectedDeduction));

    const deduction = await db.contractorDeduction.findFirst({
      where: { supplySettlementId: settlement.id },
    });
    expect(deduction).not.toBeNull();
    expect(deduction?.type).toBe("MATERIALS");
    expect(deduction?.amount).toBe(expectedDeduction);
    expect(deduction?.claimId).toBe(claim.id);

    const settled = await db.supplySettlement.findUnique({ where: { id: settlement.id } });
    expect(settled?.status).toBe("APPLIED");
    expect(settled?.claimId).toBe(claim.id);
    expect(settled?.appliedAt).not.toBeNull();
  });

  it("detaches an applied settlement and restores the claim totals", async () => {
    const supply = await issue(5);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await applySettlementToClaim(settlement.id, claim.id, adminActor);

    const updated = await removeSettlementFromClaim(settlement.id, claim.id, adminActor);
    expect(updated.deductionsTotal).toBe(0);
    expect(updated.netAmount).toBe(500);

    const settled = await db.supplySettlement.findUnique({ where: { id: settlement.id } });
    expect(settled?.status).toBe("PENDING");
    expect(settled?.claimId).toBeNull();
    expect(settled?.appliedAt).toBeNull();

    expect(
      await db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } })
    ).toBe(0);
  });

  it("refuses to apply a settlement to a claim that is no longer a draft", async () => {
    const supply = await issue(3);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);

    await applySettlementToClaim(settlement.id, claim.id, adminActor);
    await db.contractorClaim.update({ where: { id: claim.id }, data: { status: ClaimStatus.SUBMITTED } });

    await expect(applySettlementToClaim(settlement.id, claim.id, adminActor)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("refuses to apply the same settlement twice", async () => {
    const supply = await issue(2);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await applySettlementToClaim(settlement.id, claim.id, adminActor);

    await expect(applySettlementToClaim(settlement.id, claim.id, adminActor)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("refuses to apply a settlement belonging to a different contractor", async () => {
    const other = await db.contractor.create({
      data: {
        contractorName: "Other P3 Co",
        fatherName: "Test",
        phoneNumber: "0700000001",
        contractorType: "MACHINERY_CONTRACTOR",
        createdBy: adminId,
      },
    });
    const supply = await issue(2);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { contractorId: other.id },
    });

    await expect(applySettlementToClaim(settlement.id, claim.id, adminActor)).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("machinery supply reversal", () => {
  it("reverses a supply: stock returns, settlement reverses, a twin row is written", async () => {
    const before = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    const supply = await issue(6);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const after = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(after.quantity).toBe(before.quantity - 6);

    const result = await reverseMachinerySupply(supply.id, "Wrong oil grade", adminActor);
    expect(result.original.status).toBe("REVERSED");
    expect(result.original.settlementStatus).toBe("REVERSED");
    expect(result.reversal.status).toBe("REVERSED");
    expect(result.stockTxnReversed).toMatch(/^STK-\d{5}$/);
    expect(result.stockReversal).toMatch(/^STK-\d{5}$/);

    const original = await db.machinerySupply.findUnique({ where: { id: supply.id } });
    expect(original?.status).toBe("REVERSED");
    expect(original?.settlementStatus).toBe("REVERSED");

    const twin = await db.machinerySupply.findFirst({ where: { reversalOfId: supply.id } });
    expect(twin).not.toBeNull();
    expect(twin?.status).toBe("REVERSED");
    expect(twin?.supplyNumber).toMatch(/^SUP-\d{5}$/);
    expect(twin?.supplyNumber).not.toBe(supply.supplyNumber);
    expect(twin?.notes).toContain("Wrong oil grade");

    const settled = await db.supplySettlement.findUnique({ where: { id: settlement.id } });
    expect(settled?.status).toBe("REVERSED");

    const restored = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(restored.quantity).toBe(after.quantity + 6);
  });

  it("retires a draft-claim deduction when the supply is reversed", async () => {
    const supply = await issue(2);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await applySettlementToClaim(settlement.id, claim.id, adminActor);

    await reverseMachinerySupply(supply.id, "Draft claim correction", adminActor);

    expect(
      await db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } })
    ).toBe(0);
    const updated = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(updated.deductionsTotal).toBe(0);
    expect(updated.netAmount).toBe(500);
  });

  it("blocks reversal while the deduction sits on a non-draft claim", async () => {
    const supply = await issue(3);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await applySettlementToClaim(settlement.id, claim.id, adminActor);
    await db.contractorClaim.update({ where: { id: claim.id }, data: { status: "SUBMITTED" } });

    await expect(reverseMachinerySupply(supply.id, "blocked", adminActor)).rejects.toMatchObject({
      status: 409,
    });

    // The supply is untouched after the refused reversal.
    const untouched = await db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } });
    expect(untouched.status).toBe("ACTIVE");
  });

  it("blocks reversal of a posted claim settlement", async () => {
    const supply = await issue(3);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await applySettlementToClaim(settlement.id, claim.id, adminActor);
    await db.contractorClaim.update({ where: { id: claim.id }, data: { status: "SUBMITTED" } });
    await approveAndPostClaim(claim.id, adminId, "Approved");

    await expect(
      reverseMachinerySupply(supply.id, "posted settlement reversal", adminActor)
    ).rejects.toMatchObject({ status: 409 });

    const settlementAfter = await db.supplySettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    const supplyAfter = await db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } });
    expect(settlementAfter.status).toBe("POSTED");
    expect(supplyAfter.status).toBe("ACTIVE");
  });

  it("rejects a reversal without a reason", async () => {
    const supply = await issue(1);
    await expect(reverseMachinerySupply(supply.id, "   ", adminActor)).rejects.toMatchObject({
      status: 400,
    });
  });

  it("blocks generic stock reversal of a supply movement even inside a transaction client", async () => {
    const supply = await issue(2);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const balanceAfterIssue = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });

    await expect(
      db.$transaction((tx) =>
        reverseStockTransaction(supply.stockTransactionId, "attempted bypass", adminId, tx)
      )
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("machinery supply"),
    });

    const [txn, balance, supplyRow, settlementRow, reversalCount] = await Promise.all([
      db.stockTransaction.findUniqueOrThrow({ where: { id: supply.stockTransactionId } }),
      db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId, warehouseId } },
      }),
      db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } }),
      db.supplySettlement.findUniqueOrThrow({ where: { id: settlement.id } }),
      db.stockTransaction.count({ where: { reversalOfId: supply.stockTransactionId } }),
    ]);
    expect(txn.status).toBe("POSTED");
    expect(balance.quantity).toBe(balanceAfterIssue.quantity);
    expect(supplyRow.status).toBe("ACTIVE");
    expect(settlementRow.status).toBe("PENDING");
    expect(reversalCount).toBe(0);
  });

  it("blocks generic reversal of a free company supply movement", async () => {
    const supply = await issueMachinerySupply(
      {
        itemId,
        warehouseId,
        machineryId: companyMachineId,
        quantity: 3,
        supplyType: "OIL",
        purpose: "TOPUP",
        settlementMethod: "FREE_COMPANY_SUPPLIED",
      },
      adminActor
    );
    const balanceAfterIssue = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });

    await expect(
      reverseStockTransaction(supply.stockTransactionId, "generic free supply", adminId)
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("machinery supply"),
    });

    const [txn, balance, supplyRow, reversalCount] = await Promise.all([
      db.stockTransaction.findUniqueOrThrow({ where: { id: supply.stockTransactionId } }),
      db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId, warehouseId } },
      }),
      db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } }),
      db.stockTransaction.count({ where: { reversalOfId: supply.stockTransactionId } }),
    ]);
    expect(txn.status).toBe("POSTED");
    expect(balance.quantity).toBe(balanceAfterIssue.quantity);
    expect(supplyRow.status).toBe("ACTIVE");
    expect(reversalCount).toBe(0);
  });

  it("blocks generic reversal while a supply deduction sits on a draft claim", async () => {
    const supply = await issue(2);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await applySettlementToClaim(settlement.id, claim.id, adminActor);
    const balanceAfterApply = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    const claimBefore = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });

    await expect(
      reverseStockTransaction(supply.stockTransactionId, "bypass claimed supply", adminId)
    ).rejects.toMatchObject({ status: 409 });

    const [txn, balance, supplyRow, settlementRow, claimAfter, deductionCount] =
      await Promise.all([
        db.stockTransaction.findUniqueOrThrow({ where: { id: supply.stockTransactionId } }),
        db.inventoryBalance.findUniqueOrThrow({
          where: { itemId_warehouseId: { itemId, warehouseId } },
        }),
        db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } }),
        db.supplySettlement.findUniqueOrThrow({ where: { id: settlement.id } }),
        db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } }),
        db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } }),
      ]);
    expect(txn.status).toBe("POSTED");
    expect(balance.quantity).toBe(balanceAfterApply.quantity);
    expect(supplyRow.status).toBe("ACTIVE");
    expect(settlementRow.status).toBe("APPLIED");
    expect(claimAfter.deductionsTotal).toBe(claimBefore.deductionsTotal);
    expect(claimAfter.netAmount).toBe(claimBefore.netAmount);
    expect(deductionCount).toBe(1);
  });

  it("reverses a free company supply without settlement accounting", async () => {
    const balanceBefore = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    const supply = await issueMachinerySupply(
      {
        itemId,
        warehouseId,
        machineryId: companyMachineId,
        quantity: 3,
        supplyType: "FILTER",
        purpose: "SCHEDULED_REPLACEMENT",
        settlementMethod: "FREE_COMPANY_SUPPLIED",
      },
      adminActor
    );

    const result = await reverseMachinerySupply(supply.id, "Wrong company machine", adminActor);
    expect(result.original.status).toBe("REVERSED");
    expect(result.original.settlementStatus).toBe("NOT_APPLICABLE");

    const restored = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(restored.quantity).toBe(balanceBefore.quantity);
    expect(await db.supplySettlement.count({ where: { machinerySupplyId: supply.id } })).toBe(0);
  });

  it("rejects a repeated reversal and restores stock only once", async () => {
    const balanceBefore = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    const supply = await issue(4);
    await reverseMachinerySupply(supply.id, "first reversal", adminActor);
    const restored = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(restored.quantity).toBe(balanceBefore.quantity);

    await expect(
      reverseMachinerySupply(supply.id, "second reversal", adminActor)
    ).rejects.toMatchObject({ status: 409 });

    const [afterRepeat, twinCount, reversalCount, settlement] = await Promise.all([
      db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId, warehouseId } },
      }),
      db.machinerySupply.count({ where: { reversalOfId: supply.id } }),
      db.stockTransaction.count({ where: { reversalOfId: supply.stockTransactionId } }),
      db.supplySettlement.findUniqueOrThrow({ where: { machinerySupplyId: supply.id } }),
    ]);
    expect(afterRepeat.quantity).toBe(balanceBefore.quantity);
    expect(twinCount).toBe(1);
    expect(reversalCount).toBe(1);
    expect(settlement.status).toBe("REVERSED");
  });

  it("serializes concurrent reversal requests so stock is restored exactly once", async () => {
    const balanceBefore = await db.inventoryBalance.findUniqueOrThrow({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    const supply = await issue(5);

    const outcomes = await Promise.allSettled([
      reverseMachinerySupply(supply.id, "concurrent first", adminActor),
      reverseMachinerySupply(supply.id, "concurrent second", adminActor),
    ]);

    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    expect(rejected?.reason).toMatchObject({ status: 409 });

    const [balanceAfter, twinCount, reversalCount, settlement] = await Promise.all([
      db.inventoryBalance.findUniqueOrThrow({
        where: { itemId_warehouseId: { itemId, warehouseId } },
      }),
      db.machinerySupply.count({ where: { reversalOfId: supply.id } }),
      db.stockTransaction.count({ where: { reversalOfId: supply.stockTransactionId } }),
      db.supplySettlement.findUniqueOrThrow({ where: { machinerySupplyId: supply.id } }),
    ]);
    expect(balanceAfter.quantity).toBe(balanceBefore.quantity);
    expect(twinCount).toBe(1);
    expect(reversalCount).toBe(1);
    expect(settlement.status).toBe("REVERSED");
  });
});

describe("machinery supply settlement lifecycle with claim workflow", () => {
  it("marks applied settlements POSTED when the claim posts", async () => {
    const supply = await issue(4);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await applySettlementToClaim(settlement.id, claim.id, adminActor);
    await db.contractorClaim.update({ where: { id: claim.id }, data: { status: "SUBMITTED" } });

    await approveAndPostClaim(claim.id, adminId, "Approved");

    const settled = await db.supplySettlement.findUniqueOrThrow({ where: { id: settlement.id } });
    expect(settled.status).toBe("POSTED");
    expect(settled.postedAt).not.toBeNull();

    const postedSupply = await db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } });
    expect(postedSupply.settlementStatus).toBe("POSTED");
  });

  it("returns a posted settlement to PENDING when the claim is reversed, and it can be re-applied", async () => {
    const supply = await issue(4);
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await makeClaim(500);
    await applySettlementToClaim(settlement.id, claim.id, adminActor);
    await db.contractorClaim.update({ where: { id: claim.id }, data: { status: "SUBMITTED" } });
    await approveAndPostClaim(claim.id, adminId, "Approved");

    await reverseClaim(claim.id, adminId, "Correction needed");

    const released = await db.supplySettlement.findUniqueOrThrow({ where: { id: settlement.id } });
    expect(released.status).toBe("PENDING");
    expect(released.claimId).toBeNull();
    expect(released.postedAt).toBeNull();

    const releasedSupply = await db.machinerySupply.findUniqueOrThrow({ where: { id: supply.id } });
    expect(releasedSupply.settlementStatus).toBe("PENDING");

    // The settlement must be reusable on a corrected claim (the old claim's
    // deduction may not keep the unique settlement link).
    const corrected = await makeClaim(500);
    const updated = await applySettlementToClaim(settlement.id, corrected.id, adminActor);
    expect(updated.deductionsTotal).toBe(round2(fromMinor(settlement.amountMinor)));
    expect(updated.netAmount).toBe(round2(500 - fromMinor(settlement.amountMinor)));
  });
});

describe("machinery supply queries", () => {
  it("lists supplies with per-settlement-method aggregates", async () => {
    const { data, total, aggregates } = await listSupplies({ contractorId }, adminActor);
    expect(total).toBeGreaterThan(0);
    expect(data.length).toBe(total);
    expect(aggregates.length).toBeGreaterThan(0);
    for (const agg of aggregates) {
      expect(agg.settlementMethod).toBe("DEDUCT_FROM_CONTRACTOR");
    }
  });

  it("lists pending settlements for a contractor", async () => {
    const { data: pending } = await listPendingSettlements(contractorId, adminActor);
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every((p) => p.status === "PENDING")).toBe(true);
    expect(pending.every((p) => p.contractorId === contractorId)).toBe(true);
    for (const p of pending) {
      // Pending settlements are returned source-agnostic and pre-labelled.
      expect(p.sourceType).toBe("SUPPLY");
      expect(p.label).toContain("Truck T300");
      expect(p.amountMinor).toBeGreaterThan(0);
    }
  });

  it("aggregates consumption by machinery", async () => {
    const rows = await supplyConsumptionReport({}, adminActor);
    const truck = rows.find((r) => r.machineryId === contractorMachineId);
    expect(truck).toBeTruthy();
    expect(truck!.totalCostMinor).toBeGreaterThan(0);
    expect(truck!.totalQuantity).toBeGreaterThan(0);
    expect(truck!.suppliesCount).toBeGreaterThan(0);
    expect(truck!.machineryName).toBe("Truck T300");
  });

  it("returns supply detail with settlements and installations", async () => {
    const supply = await issue(2);
    const detail = await getSupply(supply.id, adminActor);
    expect(detail.settlements).toHaveLength(1);
    expect(detail.installations).toHaveLength(0);
    expect(mustExist(detail.machinery).machineryName).toBe("Truck T300");
  });
});

describe("machinery supply installation", () => {
  it("records an installation with a computed next-due meter", async () => {
    const supply = await issue(5, { purpose: "SCHEDULED_REPLACEMENT" });
    const record = await recordInstallation(
      {
        machinerySupplyId: supply.id,
        installDate: new Date().toISOString(),
        meterReading: 1200,
        meterType: "HOURS",
        expectedIntervalValue: 250,
        expectedIntervalUnit: "HOURS",
        technician: "Rahim",
      },
      adminActor
    );

    expect(record.machinerySupplyId).toBe(supply.id);
    expect(record.meterReading).toBe(1200);
    expect(record.nextDueMeter).toBe(1450);

    const { data: list } = await listInstallations({ machineryId: contractorMachineId }, adminActor);
    expect(list.some((r) => r.id === record.id)).toBe(true);
    expect(list.find((r) => r.id === record.id)?.machinery.machineryName).toBe("Truck T300");

    const detail = await getSupply(supply.id, adminActor);
    expect(detail.installations).toHaveLength(1);
  });

  it("is 1:1 per supply", async () => {
    const supply = await issue(2, { purpose: "SCHEDULED_REPLACEMENT" });
    await recordInstallation(
      {
        machinerySupplyId: supply.id,
        installDate: new Date().toISOString(),
        meterReading: 100,
        meterType: "HOURS",
      },
      adminActor
    );

    await expect(
      recordInstallation(
        {
          machinerySupplyId: supply.id,
          installDate: new Date().toISOString(),
          meterReading: 200,
          meterType: "HOURS",
        },
        adminActor
      )
    ).rejects.toThrow();
  });
});

describe("machinery supply direct-to-contractor sale", () => {
  // A billable item sold straight to a contractor (no recipient machine).
  let directItemId: string;
  let otherContractorId: string;
  let otherContractId: string;

  beforeAll(async () => {
    const uom = await db.unitOfMeasure.findFirstOrThrow({ where: { code: "UOM-L" } });
    const category = await db.inventoryCategory.findFirstOrThrow({ where: { code: "CAT-P3-OILS" } });
    const item = await db.inventoryItem.create({
      data: {
        itemCode: "ITM-P3-DIRECT",
        name: "Hydraulic Filter (P3 direct)",
        categoryId: category.id,
        nature: "SPARE_PART",
        trackingMethod: "QUANTITY",
        accountingTreatment: "INVENTORY",
        baseUomId: uom.id,
        useArea: "MACHINERY",
        isBillable: true,
        purchasePriceMinor: UNIT_COST_MINOR,
        salePriceMinor: toMinor(20), // charged above cost
        defaultSettlementMethod: "DEDUCT_FROM_CONTRACTOR",
        createdBy: adminId,
      },
    });
    const other = await db.contractor.create({
      data: {
        contractorName: "P3 Direct Buyer Co",
        fatherName: "Test",
        phoneNumber: "0700000009",
        contractorType: "LABOR_CONTRACTOR",
        createdBy: adminId,
      },
    });
    const otherContract = await db.contractorContract.create({
      data: {
        contractNumber: "CON-P3-DIRECT",
        contractorId: other.id,
        title: "P3 direct hire",
        startDate: new Date(),
        createdBy: adminId,
      },
    });
    directItemId = item.id;
    otherContractorId = other.id;
    otherContractId = otherContract.id;

    await postReceipt(
      {
        itemId: item.id,
        warehouseId,
        quantity: 100,
        unitCostMinor: UNIT_COST_MINOR,
        remarks: "P3 direct-sale opening stock",
      },
      adminId
    );
  });

  it("issues a direct sale with no machinery and one PENDING settlement at the sale price", async () => {
    const supply = await issueMachinerySupply(
      {
        itemId: directItemId,
        warehouseId,
        contractorId: otherContractorId,
        quantity: 3,
        supplyType: "SPARE_PART",
        purpose: "OTHER",
        settlementMethod: "DEDUCT_FROM_CONTRACTOR",
      },
      adminActor
    );

    expect(supply.machineryId).toBeNull();
    expect(supply.contractorId).toBe(otherContractorId);
    expect(supply.settlementStatus).toBe("PENDING");
    // Charge frozen at the sale price (20 AFN × 3), company cost at moving avg.
    expect(supply.billingAmountMinor).toBe(3 * toMinor(20));

    const settlement = await db.supplySettlement.findUnique({
      where: { machinerySupplyId: supply.id },
    });
    expect(settlement?.machineryId).toBeNull();
    expect(settlement?.contractorId).toBe(otherContractorId);
    expect(settlement?.amountMinor).toBe(3 * toMinor(20));
    expect(settlement?.status).toBe("PENDING");
  });

  it("applies a direct-sale settlement to that contractor's draft claim", async () => {
    const supply = await issueMachinerySupply(
      {
        itemId: directItemId,
        warehouseId,
        contractorId: otherContractorId,
        quantity: 2,
        supplyType: "SPARE_PART",
        purpose: "OTHER",
        settlementMethod: "DEDUCT_FROM_CONTRACTOR",
      },
      adminActor
    );
    const settlement = await db.supplySettlement.findUniqueOrThrow({
      where: { machinerySupplyId: supply.id },
    });
    const claim = await db.contractorClaim.create({
      data: {
        claimNumber: `CLM-P3D-${Date.now()}`,
        contractorId: otherContractorId,
        contractId: otherContractId,
        title: "Direct sale claim",
        periodStart: new Date(),
        periodEnd: new Date(),
        grossAmount: 40,
        netAmount: 40,
        status: "DRAFT",
        createdBy: adminId,
      },
    });
    await db.contractorClaimLine.create({
      data: { claimId: claim.id, description: "line", quantity: 1, rateAmount: 40, amount: 40 },
    });

    const updated = await applySettlementToClaim(settlement.id, claim.id, adminActor);
    const expected = round2(fromMinor(settlement.amountMinor));
    expect(updated.deductionsTotal).toBe(expected);

    const deduction = await db.contractorDeduction.findFirst({
      where: { supplySettlementId: settlement.id },
    });
    expect(deduction?.type).toBe("MATERIALS");
    expect(deduction?.description).toContain("Supply sale");
  });

  it("rejects an issue with neither machinery nor contractor", async () => {
    await expect(
      issueMachinerySupply(
        {
          itemId: directItemId,
          warehouseId,
          quantity: 1,
          supplyType: "SPARE_PART",
          purpose: "OTHER",
        } as never,
        adminActor
      )
    ).rejects.toBeTruthy();
  });

  it("rolls up direct sales into a single consumption-report row", async () => {
    const rows = await supplyConsumptionReport({}, adminActor);
    const direct = rows.find((r) => r.machineryId === "");
    expect(direct).toBeTruthy();
    expect(direct!.suppliesCount).toBeGreaterThan(0);
    expect(direct!.machineryName).toBe("Direct contractor sales");
  });
});

describe("machinery supply idempotency", () => {
  it("replays the same idempotency key instead of double-issuing", async () => {
    const key = "p3-idem-supply-0001";
    const before = await db.inventoryBalance.findUnique({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });

    const first = await issue(2, { idempotencyKey: key });
    const second = await issue(2, { idempotencyKey: key });

    // The retried request returns the original supply, it does not post again.
    expect(second.id).toBe(first.id);
    expect(second.supplyNumber).toBe(first.supplyNumber);

    expect(await db.stockTransaction.count({ where: { idempotencyKey: key } })).toBe(1);

    const after = await db.inventoryBalance.findUnique({
      where: { itemId_warehouseId: { itemId, warehouseId } },
    });
    expect(after?.quantity).toBe(round2((before?.quantity ?? 0) - 2));
  });

  it("creates exactly one settlement even when the issue is replayed", async () => {
    const key = "p3-idem-supply-0002";
    const first = await issue(1, { idempotencyKey: key });
    await issue(1, { idempotencyKey: key });

    expect(await db.supplySettlement.count({ where: { machinerySupplyId: first.id } })).toBe(1);
  });
});
