/**
 * Machinery supplies service (Phase 3).
 *
 * Supply issue workflow: an ISSUE StockTransaction (stock leaves the store)
 * + a MachinerySupply record (machine, purpose, settlement treatment),
 * atomically. A deductible supply creates exactly ONE SupplySettlement
 * (machinerySupplyId unique); free supplies never reduce contractor payable
 * but keep their company cost. Reversal restores stock, flips the supply,
 * and reverses the settlement — blocked while a claim still depends on it.
 *
 * Money: InventoryBalance stores minor units; settlements stay minor
 * (`amountMinor`); ContractorDeduction remains legacy Float — conversion
 * happens exactly once at claim-application time, via fromMinor + round2.
 */
import { Prisma, SupplyType as PrismaSupplyType, SupplyPurpose as PrismaSupplyPurpose, SupplySettlementMethod, SupplySettlementState, SupplyStatusEnum, MeterTypeEnum, IntervalUnitEnum } from "@prisma/client";
import { isPrismaErrorCode } from "@/lib/prisma-errors";
import { db } from "@/lib/db";
import { buildAccessScope, withScope } from "@/lib/access-control";
import { checkUserPermission, type AuthUser } from "@/lib/permissions";
import { resolveActiveActor, type ActorInput } from "@/lib/access-actor";
import { generateBusinessNumber } from "@/lib/business-number";
import { SUPPLY_NUMBER, STOCK_NUMBER } from "@/lib/inventory-number";
import {
  applyMovement,
  reverseMachinerySupplyStockTransaction,
} from "@/services/stock-transaction.service";
import { InventoryError } from "@/services/inventory.service";
import { fromMinor, round2 } from "@/lib/money";
import { SETTLEMENT_METHODS } from "@/lib/inventory-constants";
import { lockContractor } from "@/services/contractor-ledger.service";
import z from "zod";

export { InventoryError };

type Tx = Prisma.TransactionClient;

export const SUPPLY_TYPES = ["OIL", "FILTER", "SPARE_PART", "OTHER"] as const;
export type SupplyType = PrismaSupplyType;

export const SUPPLY_PURPOSES = ["TOPUP", "SCHEDULED_REPLACEMENT", "REPAIR", "OTHER"] as const;
export type SupplyPurpose = PrismaSupplyPurpose;

export { SETTLEMENT_METHODS };
export type SettlementMethod = SupplySettlementMethod;


function audit(
  tx: Tx,
  userId: string,
  action: string,
  entity: string,
  entityId: string | null,
  details: string
) {
  return tx.auditLog.create({ data: { action, entity, entityId, details, userId } });
}

// ── validation ───────────────────────────────────────────────────────────────

export const supplyIssueSchema = z
  .object({
    itemId: z.string().min(1, "Item is required"),
    warehouseId: z.string().min(1, "Warehouse is required"),
    // Recipient: exactly one of machineryId (issue to a machine) or contractorId
    // (direct sale/issue to a contractor) must be provided.
    machineryId: z.string().min(1).nullish(),
    contractorId: z.string().min(1).nullish(),
    quantity: z.number().positive("Quantity must be greater than zero").max(1_000_000_000),
    supplyType: z.nativeEnum(PrismaSupplyType),
    purpose: z.nativeEnum(PrismaSupplyPurpose).default(PrismaSupplyPurpose.TOPUP),
    // Optional: defaults to the item's configured settlement policy.
    settlementMethod: z.nativeEnum(SupplySettlementMethod).optional(),
    idempotencyKey: z.string().min(8).max(120).nullish(),
    issueDate: z.string().nullish(), // ISO date; defaults to now
    projectId: z.string().max(120).nullish(),
    workOrderRef: z.string().max(120).nullish(),
    notes: z.string().max(1000).nullish(),
  })
  .refine((d) => Boolean(d.machineryId) !== Boolean(d.contractorId), {
    message: "Provide either a machinery or a contractor recipient (exactly one)",
    path: ["machineryId"],
  });
export type SupplyIssueInput = z.infer<typeof supplyIssueSchema>;

export const installationSchema = z.object({
  machinerySupplyId: z.string().min(1, "Supply is required"),
  installDate: z.string(),
  meterReading: z.number().min(0, "Meter reading cannot be negative"),
  meterType: z.nativeEnum(MeterTypeEnum).default(MeterTypeEnum.HOURS),
  expectedIntervalValue: z.number().min(0).max(1_000_000).nullish(),
  expectedIntervalUnit: z.nativeEnum(IntervalUnitEnum).nullish(),
  technician: z.string().max(120).nullish(),
  workOrderRef: z.string().max(120).nullish(),
  notes: z.string().max(1000).nullish(),
});
export type InstallationInput = z.infer<typeof installationSchema>;

// A supply is visible only when its recipient resources are visible.
// Company-owned machinery supplies have no contractor snapshot; direct issues
// have no machinery relation and are scoped through their contractor.
async function resolveSupplyActor(
  tx: Tx,
  actor: ActorInput,
  requiredPermissions: string[] = []
): Promise<AuthUser> {
  const user = await resolveActiveActor(tx, actor);
  if (!user) throw new InventoryError("Actor is not authorized", 403);
  for (const permission of requiredPermissions) {
    if (!(await checkUserPermission(user.id, user.role, permission, tx))) {
      throw new InventoryError("Required machinery-supply permission is no longer active", 403);
    }
  }
  return user;
}

async function machinerySupplyAccessWhere(
  user: AuthUser,
  client: typeof db | Tx = db
): Promise<Prisma.MachinerySupplyWhereInput> {
  const machineryScope = await buildAccessScope(user, "machinery", client);
  const contractorScope = await buildAccessScope(user, "contractor", client);
  return {
    OR: [
      { machinery: { is: withScope({}, machineryScope) }, contractorId: null },
      { machinery: { is: machineryScope }, contractor: { is: withScope({}, contractorScope) } },
      { machineryId: null, contractor: { is: contractorScope } },
    ],
  };
}

async function assertSettlementResourceAccess(
  tx: Tx,
  settlement: { sourceType: string; machinerySupplyId: string | null; machineryId: string | null; contractorId: string },
  user: AuthUser
) {
  if (settlement.sourceType === "SUPPLY") {
    if (!settlement.machinerySupplyId) throw new InventoryError("Settlement source is missing", 404);
    const supply = await tx.machinerySupply.findFirst({
      where: withScope({ id: settlement.machinerySupplyId }, await machinerySupplyAccessWhere(user, tx)),
      select: { id: true },
    });
    if (!supply) throw new InventoryError("Settlement not found", 404);
    return;
  }
  const contractorScope = await buildAccessScope(user, "contractor", tx);
  const contractor = await tx.contractor.findFirst({
    where: withScope({ id: settlement.contractorId }, contractorScope),
    select: { id: true },
  });
  if (!contractor) throw new InventoryError("Settlement not found", 404);
  if (settlement.machineryId) {
    const machineryScope = await buildAccessScope(user, "machinery", tx);
    const machinery = await tx.machinery.findFirst({
      where: withScope({ id: settlement.machineryId }, machineryScope),
      select: { id: true },
    });
    if (!machinery) throw new InventoryError("Settlement not found", 404);
  }
}

function loadSettlementWithSource(tx: Tx, settlementId: string) {
  return tx.supplySettlement.findUnique({
    where: { id: settlementId },
    include: {
      supply: { include: { machinery: { select: { machineryName: true } } } },
      fuelTransaction: {
        select: {
          id: true,
          fuelType: true,
          date: true,
          quantity: true,
          contractorId: true,
          machineryId: true,
        },
      },
    },
  });
}

function normalizedProjectRef(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Validate that a settlement's source rows still agree with the settlement and
 * with the draft claim's own contractor/contract. This closes cross-contractor,
 * cross-machine and cross-project settlement paths that contractor equality
 * alone did not cover.
 */
async function assertSettlementRelationships(
  tx: Tx,
  settlement: {
    id: string;
    sourceType: string;
    machinerySupplyId: string | null;
    fuelTransactionId: string | null;
    machineryId: string | null;
    contractorId: string;
    supply: {
      id: string;
      contractorId: string | null;
      machineryId: string | null;
      projectId: string | null;
    } | null;
    fuelTransaction: {
      id: string;
      contractorId: string | null;
      machineryId: string | null;
    } | null;
  },
  claim: { id: string; contractId: string; contractorId: string }
) {
  const contract = await tx.contractorContract.findUnique({
    where: { id: claim.contractId },
    select: { contractorId: true, projectName: true },
  });
  if (!contract || contract.contractorId !== claim.contractorId) {
    throw new InventoryError(
      "Claim contract does not belong to the claim's contractor",
      409
    );
  }

  if (settlement.sourceType === "SUPPLY") {
    const supply = settlement.supply;
    if (
      !supply ||
      !settlement.machinerySupplyId ||
      supply.id !== settlement.machinerySupplyId
    ) {
      throw new InventoryError("Supply settlement has no matching source", 400);
    }
    if (supply.contractorId !== settlement.contractorId) {
      throw new InventoryError(
        "Settlement supply belongs to a different contractor",
        409
      );
    }
    if ((supply.machineryId ?? null) !== (settlement.machineryId ?? null)) {
      throw new InventoryError(
        "Settlement machinery does not match its supply source",
        409
      );
    }
    if (supply.machineryId) {
      const machine = await tx.machinery.findUnique({
        where: { id: supply.machineryId },
        select: { assignedContractorId: true },
      });
      if (!machine || machine.assignedContractorId !== supply.contractorId) {
        throw new InventoryError(
          "Supply machinery belongs to a different contractor",
          409
        );
      }
    }
    const supplyProject = normalizedProjectRef(supply.projectId);
    const contractProject = normalizedProjectRef(contract.projectName);
    if (supplyProject && contractProject && supplyProject !== contractProject) {
      throw new InventoryError(
        "Settlement supply project does not match the claim contract project",
        409
      );
    }
    return;
  }

  if (settlement.sourceType === "FUEL") {
    const fuel = settlement.fuelTransaction;
    if (
      !fuel ||
      !settlement.fuelTransactionId ||
      fuel.id !== settlement.fuelTransactionId
    ) {
      throw new InventoryError("Fuel settlement has no matching source", 400);
    }
    if (!fuel.contractorId || fuel.contractorId !== settlement.contractorId) {
      throw new InventoryError(
        "Settlement fuel source belongs to a different contractor",
        409
      );
    }
    if ((fuel.machineryId ?? null) !== (settlement.machineryId ?? null)) {
      throw new InventoryError(
        "Settlement machinery does not match its fuel source",
        409
      );
    }
    if (fuel.machineryId) {
      const machine = await tx.machinery.findUnique({
        where: { id: fuel.machineryId },
        select: { assignedContractorId: true },
      });
      if (
        !machine ||
        machine.assignedContractorId !== settlement.contractorId
      ) {
        throw new InventoryError(
          "Fuel source machinery belongs to a different contractor",
          409
        );
      }
    }
    return;
  }

  throw new InventoryError("Unknown settlement source type", 400);
}


// ── supply issue ─────────────────────────────────────────────────────────────

export interface SupplyIssueRow extends Record<string, unknown> {
  supplyNumber: string;
  machineryId: string;
  itemId: string;
  quantity: number;
  settlementStatus: string;
}

/**
 * Issue stock to a machine. Stock leaves the warehouse at the moving-average
 * cost; a deductible supply gets a PENDING settlement at that snapshot cost.
 */
export async function issueMachinerySupply(input: SupplyIssueInput, actor: ActorInput) {
  // Idempotent replay is read-only, but it still requires an active actor and
  // the same permissions as a new issue. Hold the actor lock while resolving it.
  if (input.idempotencyKey) {
    const replayedSupply = await db.$transaction(async (tx) => {
      const user = await resolveSupplyActor(tx, actor, [
        "machinerySupplies:create",
        "inventory:view",
        "inventory:issue",
      ]);
      const userId = user.id;
      const replayed = await tx.stockTransaction.findUnique({
        where: { idempotencyKey: input.idempotencyKey ?? undefined },
        select: { id: true },
      });
      if (!replayed) return null;
      const originalTxn = await tx.stockTransaction.findUnique({
        where: { id: replayed.id },
        select: { createdBy: true },
      });
      if (originalTxn?.createdBy !== userId) {
        throw new InventoryError("Idempotency key is already used", 409);
      }
      const supply = await tx.machinerySupply.findFirst({
        where: withScope(
          { stockTransactionId: replayed.id, createdBy: userId },
          await machinerySupplyAccessWhere(user, tx)
        ),
      });
      if (supply) return supply;
      throw new InventoryError(
        "A stock transaction with this idempotency key already exists",
        409
      );
    });
    if (replayedSupply) return replayedSupply;
  }

  return db.$transaction(async (tx) => {
    const user = await resolveSupplyActor(tx, actor, [
      "machinerySupplies:create",
      "inventory:view",
      "inventory:issue",
    ]);
    const userId = user.id;
    // Recipient resolution: a machinery issue OR a direct-to-contractor sale.
    let machine: { id: string; machineryName: string } | null = null;
    let contractorId: string | null = null;
    let isDirectSale = false;

    if (input.machineryId) {
      const machineryScope = await buildAccessScope(user, "machinery", tx);
      const m = await tx.machinery.findFirst({
        where: withScope({ id: input.machineryId }, machineryScope),
        select: { id: true, machineryName: true, ownershipType: true, assignedContractorId: true, status: true },
      });
      if (!m) throw new InventoryError("Machinery not found", 404);
      if (m.status === "ARCHIVED") throw new InventoryError("Machinery is archived", 400);
      machine = { id: m.id, machineryName: m.machineryName };

      // Verify the assigned contractor is also within the actor's scope before
      // creating a contractor-linked settlement or exposing its identity.
      const isCompanyMachine = m.ownershipType === "COMPANY";
      if (!isCompanyMachine && m.assignedContractorId) {
        const contractorScope = await buildAccessScope(user, "contractor", tx);
        const assignedContractor = await tx.contractor.findFirst({
          where: withScope({ id: m.assignedContractorId }, contractorScope),
          select: { id: true },
        });
        if (!assignedContractor) throw new InventoryError("Contractor not found", 404);
      }
      contractorId = m.assignedContractorId;

      if (isCompanyMachine) {
        if (input.settlementMethod === "DEDUCT_FROM_CONTRACTOR") {
          throw new InventoryError(
            "Deduct-from-contractor is not applicable to company-owned machinery — record it as free company supplied",
            400
          );
        }
        contractorId = null;
      } else if (!m.assignedContractorId) {
        throw new InventoryError("Machinery has no assigned contractor", 400);
      }
    } else if (input.contractorId) {
      const contractorScope = await buildAccessScope(user, "contractor", tx);
      const c = await tx.contractor.findFirst({
        where: withScope({ id: input.contractorId }, contractorScope),
        select: { id: true, contractorName: true, status: true },
      });
      if (!c) throw new InventoryError("Contractor not found", 404);
      if (c.status === "ARCHIVED") throw new InventoryError("Contractor is archived", 400);
      contractorId = c.id;
      isDirectSale = true;
    } else {
      throw new InventoryError("Provide either a machinery or a contractor recipient", 400);
    }

    const item = await tx.inventoryItem.findUnique({
      where: { id: input.itemId },
      select: {
        itemCode: true,
        name: true,
        isBillable: true,
        isActive: true,
        salePriceMinor: true,
        defaultSettlementMethod: true,
      },
    });
    if (!item) throw new InventoryError("Item not found", 404);
    if (!item.isActive) throw new InventoryError("Inventory item is inactive", 400);

    const warehouse = await tx.warehouse.findUnique({
      where: { id: input.warehouseId },
      select: { id: true, isActive: true },
    });
    if (!warehouse) throw new InventoryError("Warehouse not found", 404);
    if (!warehouse.isActive) throw new InventoryError("Warehouse is inactive", 400);

    // Settlement resolution: explicit choice → item default. A machinery issue
    // with no chargeable contractor (company-owned) stays free.
    let settlementMethod: SettlementMethod =
      input.settlementMethod ??
      (item.isBillable
        ? (item.defaultSettlementMethod as SettlementMethod)
        : "FREE_COMPANY_SUPPLIED");

    // Only billable items may be charged to a contractor.
    if (settlementMethod === "DEDUCT_FROM_CONTRACTOR" && !item.isBillable) {
      throw new InventoryError(
        `${item.itemCode} is not marked billable — record this issue as free company supplied`,
        400
      );
    }
    // A deductible issue must have a contractor to charge.
    if (settlementMethod === "DEDUCT_FROM_CONTRACTOR" && !contractorId) {
      throw new InventoryError(
        "No contractor to charge — assign the machinery to a contractor or record this issue as free company supplied",
        400
      );
    }

    const balance = await tx.inventoryBalance.findUnique({
      where: { itemId_warehouseId: { itemId: input.itemId, warehouseId: input.warehouseId } },
      select: { avgUnitCostMinor: true },
    });
    const issueDate = input.issueDate ? new Date(input.issueDate) : new Date();

    const recipientLabel = machine ? `for ${machine.machineryName}` : "direct to contractor";
    // 1. Stock leaves the store (no cost signal — moving average preserved).
    const txnNumber = await generateBusinessNumber(tx, STOCK_NUMBER);
    const stockTxn = await applyMovement(tx, {
      itemId: input.itemId,
      warehouseId: input.warehouseId,
      quantity: input.quantity,
      remarks: `Machinery supply ${recipientLabel}: ${input.notes ?? ""}`.trim(),
      referenceDoc: input.workOrderRef ?? null,
      // Keep the ledger row linked to the machine/project it was issued against.
      machineryId: machine?.id ?? null,
      projectId: input.projectId ?? null,
      type: "ISSUE",
      direction: -1,
      createdBy: userId,
      idempotencyKey: input.idempotencyKey ?? undefined ?? null,
    });

    // 2. The supply record freezes the value at the issue-time average; a
    // billable issue additionally freezes the sale-price charge.
    const unitCostMinor = balance?.avgUnitCostMinor ?? 0;
    const totalCostMinor = Math.round(input.quantity * unitCostMinor);
    const chargeable = settlementMethod === "DEDUCT_FROM_CONTRACTOR" && Boolean(contractorId);
    const billingUnitPriceMinor = chargeable ? item.salePriceMinor ?? unitCostMinor : null;
    const billingAmountMinor =
      billingUnitPriceMinor != null ? Math.round(input.quantity * billingUnitPriceMinor) : null;
    const supplyNumber = await generateBusinessNumber(tx, SUPPLY_NUMBER);
    const settlementStatus: SupplySettlementState = chargeable ? SupplySettlementState.PENDING : SupplySettlementState.NOT_APPLICABLE;

    const supply = await tx.machinerySupply.create({
      data: {
        supplyNumber,
        stockTransactionId: stockTxn.id,
        machineryId: machine?.id ?? null,
        contractorId,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        quantity: input.quantity,
        unitCostMinor,
        totalCostMinor,
        billingUnitPriceMinor,
        billingAmountMinor,
        supplyType: input.supplyType,
        purpose: input.purpose,
        settlementMethod,
        settlementStatus,
        issueDate,
        projectId: input.projectId ?? null,
        workOrderRef: input.workOrderRef ?? null,
        notes: input.notes ?? null,
        createdBy: userId,
      },
    });

    // 3. Deductable ⇒ exactly one pending settlement at the charge amount.
    if (chargeable && contractorId) {
      await tx.supplySettlement.create({
        data: {
          sourceType: "SUPPLY",
          machinerySupplyId: supply.id,
          machineryId: machine?.id ?? null,
          contractorId,
          amountMinor: supply.billingAmountMinor ?? supply.totalCostMinor,
          status: "PENDING",
          createdBy: userId,
        },
      });
    }

    await audit(
      tx,
      userId,
      "CREATE",
      "MachinerySupply",
      supply.id,
      `Issued ${supply.supplyNumber}: ${input.quantity} × ${item.itemCode} → ${recipientLabel}` +
        ` (${settlementMethod}); stock ${txnNumber}`
    );

    return supply;
  }).catch((e) => {
    if (isPrismaErrorCode(e, "P2002")) {
      throw new InventoryError("Duplicate supply submission (idempotency conflict)", 409);
    }
    throw e;
  });
}

/**
 * Reverse a machinery supply (orchestrator — see the phase comments):
 *   1. Guards: ACTIVE supply, no locked deduction on a non-draft claim.
 *   2. Ledger reversal (own transaction) restores the stock and flips the
 *      source ISSUE StockTransaction to REVERSED.
 *   3. finalize creates the reversing MachinerySupply row, flips the supply
 *      and settlement statuses, and retires the draft-claim deduction.
 * Deduction-integrity rule (plan §7.10-11): applied deductions on claims past
 * DRAFT block the reversal; the claim must be corrected first.
 */
export async function reverseMachinerySupply(supplyId: string, reason: string, actor: ActorInput) {
  if (!reason.trim()) throw new InventoryError("A reversal reason is required", 400);

  // Stock, supply, settlement, claim deduction and audit changes share one
  // transaction. A failure in any stage rolls the entire reversal back.
  return db.$transaction(async (tx) => {
    const user = await resolveSupplyActor(tx, actor, ["machinerySupplies:approve"]);
    const userId = user.id;
    let supply = await tx.machinerySupply.findFirst({
      where: withScope({ id: supplyId }, await machinerySupplyAccessWhere(user, tx)),
      include: { settlements: true },
    });
    if (!supply) throw new InventoryError("Supply not found", 404);
    if (supply.status !== "ACTIVE") {
      throw new InventoryError(`${supply.supplyNumber} is already reversed`, 409);
    }

    // Serialize with the contractor's financial mutations, then re-read the
    // supply, status and settlement state under the lock so two concurrent
    // reversals (or a concurrent claim application/posting) cannot both pass
    // stale pre-lock checks.
    if (supply.contractorId) {
      await lockContractor(tx, supply.contractorId);
      const fresh = await tx.machinerySupply.findFirst({
        where: withScope({ id: supplyId }, await machinerySupplyAccessWhere(user, tx)),
        include: { settlements: true },
      });
      if (!fresh || fresh.status !== "ACTIVE") {
        throw new InventoryError(`${supply.supplyNumber} was reversed concurrently`, 409);
      }
      supply = fresh;
    }

    const settlement = supply.settlements[0];
    if (settlement?.status === "POSTED") {
      throw new InventoryError(
        `Cannot reverse: the settlement for ${supply.supplyNumber} is already posted on a contractor claim`,
        409
      );
    }
    if (settlement?.claimId && settlement.status === "APPLIED") {
      const claim = await tx.contractorClaim.findUnique({
        where: { id: settlement.claimId },
        select: { claimNumber: true, status: true },
      });
      if (claim && claim.status !== "DRAFT") {
        throw new InventoryError(
          `Cannot reverse: this supply is deducted on claim ${claim.claimNumber} (${claim.status}). Remove the deduction from the draft claim first.`,
          409
        );
      }
    }

    const { original: reversedTxn, reversal: stockReversal } =
      await reverseMachinerySupplyStockTransaction(
        tx,
        supply.id,
        supply.stockTransactionId,
        `Machinery supply reversal: ${reason}`,
        userId
      );
    const finalized = await finalizeMachinerySupplyReversal(
      tx,
      supplyId,
      reason,
      userId,
      stockReversal.id
    );
    return {
      ...finalized,
      stockTxnReversed: reversedTxn.txnNumber,
      stockReversal: stockReversal.txnNumber,
    };
  }).catch((e) => {
    if (isPrismaErrorCode(e, "P2002")) {
      throw new InventoryError("This supply has already been reversed", 409);
    }
    throw e;
  });
}

async function finalizeMachinerySupplyReversal(
  tx: Tx,
  supplyId: string,
  reason: string,
  userId: string,
  stockReversalTxnId: string
) {
  const supply = await tx.machinerySupply.findUnique({
    where: { id: supplyId },
    include: { settlements: true },
  });
  if (!supply) throw new InventoryError("Supply not found", 404);
  if (supply.status !== "ACTIVE") {
    throw new InventoryError(`${supply.supplyNumber} was reversed concurrently`, 409);
  }

  const settlement = supply.settlements[0];
  const reversalNumber = await generateBusinessNumber(tx, SUPPLY_NUMBER);
  const reversed = await tx.machinerySupply.create({
    data: {
      supplyNumber: reversalNumber,
      stockTransactionId: stockReversalTxnId,
      machineryId: supply.machineryId,
      contractorId: supply.contractorId,
      itemId: supply.itemId,
      warehouseId: supply.warehouseId,
      quantity: supply.quantity,
      unitCostMinor: supply.unitCostMinor,
      totalCostMinor: supply.totalCostMinor,
      billingUnitPriceMinor: supply.billingUnitPriceMinor,
      billingAmountMinor: supply.billingAmountMinor,
      supplyType: supply.supplyType,
      purpose: supply.purpose,
      settlementMethod: supply.settlementMethod,
      settlementStatus: supply.settlementStatus === "NOT_APPLICABLE" ? "NOT_APPLICABLE" : "REVERSED",
      issueDate: new Date(),
      projectId: supply.projectId,
      workOrderRef: supply.workOrderRef,
      notes: `Reversal of ${supply.supplyNumber}: ${reason}`,
      status: "REVERSED",
      reversalOfId: supply.id,
      createdBy: userId,
    },
  });

  await tx.machinerySupply.update({
    where: { id: supply.id },
    data: {
      status: "REVERSED",
      settlementStatus: supply.settlementStatus === "NOT_APPLICABLE" ? "NOT_APPLICABLE" : "REVERSED",
    },
  });

  if (settlement) {
    await tx.supplySettlement.update({
      where: { id: settlement.id },
      data: { status: "REVERSED" },
    });
    if (settlement.claimId) {
      const deduction = await tx.contractorDeduction.findFirst({
        where: { supplySettlementId: settlement.id, claimId: settlement.claimId },
      });
      if (deduction) {
        const claim = await tx.contractorClaim.findUnique({
          where: { id: settlement.claimId },
          select: { status: true, claimNumber: true },
        });
        if (claim?.status !== "DRAFT") {
          throw new InventoryError(
            `Cannot reverse: the deduction is locked on claim ${claim?.claimNumber} (${claim?.status})`,
            409
          );
        }
        await tx.contractorDeduction.delete({ where: { id: deduction.id } });
        const { recomputeClaimTotals } = await import("@/services/contractor-claim.service");
        await recomputeClaimTotals(settlement.claimId, tx);
      }
    }
  }

  await audit(
    tx,
    userId,
    "REVERSE",
    "MachinerySupply",
    supply.id,
    `Reversed ${supply.supplyNumber} with ${reversed.supplyNumber}: ${reason} (ledger reversal ${stockReversalTxnId})`
  );

  return {
    original: {
      ...supply,
      status: "REVERSED",
      settlementStatus: supply.settlementStatus === "NOT_APPLICABLE" ? "NOT_APPLICABLE" : "REVERSED",
    },
    reversal: reversed,
  };
}

// ── settlement lifecycle ─────────────────────────────────────────────────────

/** True for a direct-to-contractor supply (no recipient machine). */
function isDirect(machineryId: string | null): boolean {
  return machineryId == null;
}

/**
 * Settlement flow per plan §13(5): the PENDING adjustment exists from the
 * moment of issue; a single act — applying it to a DRAFT claim — is the
 * approval/materialization step (PENDING → APPLIED). The claim's approval
 * and posting flips applied settlements to POSTED (hooked in
 * contractor-claim.service.approveAndPostClaim).
 */

/**
 * Materialize a PENDING settlement as a deduction on a DRAFT claim.
 * Supports a supply (MATERIALS) or a fuel issue (FUEL). Null-safe for the
 * widened SupplySettlement model (exactly one source is set).
 */
export async function applySettlementToClaim(
  settlementId: string,
  claimId: string,
  actor: ActorInput
) {
  return db.$transaction(async (tx) => {
    const user = await resolveSupplyActor(tx, actor, [
      "machinerySupplies:settlement",
      "contractors:claims:edit",
    ]);
    const userId = user.id;

    let settlement = await loadSettlementWithSource(tx, settlementId);
    if (!settlement) throw new InventoryError("Settlement not found", 404);
    await assertSettlementResourceAccess(tx, settlement, user);

    // Serialize with the contractor's other financial mutations, then re-read
    // so status/amount reflect anything committed while we waited. This also
    // keeps two concurrent applies from lost-updating the claim's net total.
    const initialContractorId = settlement.contractorId;
    await lockContractor(tx, initialContractorId);
    settlement = await loadSettlementWithSource(tx, settlementId);
    if (!settlement) throw new InventoryError("Settlement not found", 404);
    if (settlement.contractorId !== initialContractorId) {
      throw new InventoryError(
        "Settlement contractor changed concurrently; reload and retry",
        409
      );
    }
    await assertSettlementResourceAccess(tx, settlement, user);
    if (settlement.status !== "PENDING") {
      throw new InventoryError(`Settlement is ${settlement.status}, not pending`, 409);
    }

    const contractorScope = await buildAccessScope(user, "contractor", tx);
    const claim = await tx.contractorClaim.findFirst({
      where: withScope({ id: claimId }, { contractor: contractorScope }),
      select: {
        id: true,
        claimNumber: true,
        contractId: true,
        contractorId: true,
        status: true,
      },
    });
    if (!claim) throw new InventoryError("Claim not found", 404);
    if (claim.status !== "DRAFT") {
      throw new InventoryError("Machinery charge deductions can only be added while the claim is a draft", 409);
    }
    if (claim.contractorId !== settlement.contractorId) {
      throw new InventoryError(
        "This charge belongs to a different contractor than the claim",
        400
      );
    }
    await assertSettlementRelationships(tx, settlement, claim);

    const amount = round2(fromMinor(settlement.amountMinor));

    let type: "MATERIALS" | "FUEL";
    let description: string;

    if (settlement.sourceType === "FUEL") {
      const ft = settlement.fuelTransaction;
      if (!ft) throw new InventoryError("Fuel settlement has no source transaction", 400);
      type = "FUEL";
      const machineryName = settlement.machineryId
        ? (await tx.machinery.findUnique({
            where: { id: settlement.machineryId },
            select: { machineryName: true },
          }))?.machineryName ?? "unknown"
        : "direct";
      description = `Fuel ${ft.fuelType}: ${ft.quantity}L → ${machineryName} (${ft.date.toDateString()})`;
    } else {
      const supply = settlement.supply;
      if (!supply) throw new InventoryError("Supply settlement has no source", 400);
      type = "MATERIALS";
      const recipient = supply.machinery?.machineryName ?? "contractor";
      description = `${isDirect(supply.machineryId) ? "Supply sale" : "Machinery supply"} ${supply.supplyNumber}: ${supply.quantity} × ${supply.itemId} → ${recipient}`;
    }

    await tx.contractorDeduction.create({
      data: {
        claimId,
        type,
        description,
        amount,
        appliedBy: userId,
        supplySettlementId: settlement.id,
      },
    });
    await tx.supplySettlement.update({
      where: { id: settlement.id },
      data: { status: "APPLIED", claimId, appliedAt: new Date() },
    });
    if (settlement.sourceType === "FUEL") {
      // Fuel settlements do not tie a MachinerySupply row; nothing else flips.
    } else if (settlement.machinerySupplyId) {
      await tx.machinerySupply.update({
        where: { id: settlement.machinerySupplyId },
        data: { settlementStatus: "APPLIED" },
      });
    } else {
      throw new InventoryError("Supply settlement has no linked machinery supply", 400);
    }

    const { recomputeClaimTotals } = await import("@/services/contractor-claim.service");
    const updated = await recomputeClaimTotals(claimId, tx);

    await audit(
      tx,
      userId,
      "APPLY",
      "SupplySettlement",
      settlement.id,
      `Applied ${settlement.sourceType.toLowerCase()} charge ${description} (AFN ${amount}) to claim ${claim.claimNumber}`
    );

    return updated;
  });
}

/** Detach an APPLIED settlement from its draft claim (both draft-only). */
export async function removeSettlementFromClaim(
  settlementId: string,
  expectedClaimId: string,
  actor: ActorInput
) {
  return db.$transaction(async (tx) => {
    const user = await resolveSupplyActor(tx, actor, [
      "machinerySupplies:settlement",
      "contractors:claims:edit",
    ]);
    const userId = user.id;

    let settlement = await loadSettlementWithSource(tx, settlementId);
    if (!settlement) throw new InventoryError("Settlement not found", 404);
    await assertSettlementResourceAccess(tx, settlement, user);
    if (settlement.status !== "APPLIED" || !settlement.claimId) {
      throw new InventoryError("Settlement is not applied to a claim", 409);
    }

    // Serialize with other financial mutations, then re-read so a concurrent
    // apply/remove cannot leave the claim total recomputed from stale rows.
    const initialContractorId = settlement.contractorId;
    await lockContractor(tx, initialContractorId);
    settlement = await loadSettlementWithSource(tx, settlementId);
    if (!settlement) throw new InventoryError("Settlement not found", 404);
    if (settlement.contractorId !== initialContractorId) {
      throw new InventoryError(
        "Settlement contractor changed concurrently; reload and retry",
        409
      );
    }
    await assertSettlementResourceAccess(tx, settlement, user);
    if (settlement.status !== "APPLIED" || !settlement.claimId) {
      throw new InventoryError("Settlement is not applied to a claim", 409);
    }
    // Bind the mutation to the claim named by the route. This prevents a caller
    // with access to one claim from detaching a settlement on another claim.
    if (settlement.claimId !== expectedClaimId) {
      throw new InventoryError("Settlement does not belong to this claim", 404);
    }

    const contractorScope = await buildAccessScope(user, "contractor", tx);
    const claim = await tx.contractorClaim.findFirst({
      where: withScope({ id: expectedClaimId }, { contractor: contractorScope }),
      select: {
        id: true,
        claimNumber: true,
        contractId: true,
        contractorId: true,
        status: true,
      },
    });
    if (!claim) throw new InventoryError("Claim not found", 404);
    if (claim.status !== "DRAFT") {
      throw new InventoryError("Machinery charge deductions can only be changed while the claim is a draft", 409);
    }
    if (claim.contractorId !== settlement.contractorId) {
      throw new InventoryError(
        "This charge belongs to a different contractor than the claim",
        400
      );
    }
    await assertSettlementRelationships(tx, settlement, claim);

    const deduction = await tx.contractorDeduction.findFirst({
      where: { supplySettlementId: settlement.id },
    });
    if (deduction) await tx.contractorDeduction.delete({ where: { id: deduction.id } });
    await tx.supplySettlement.update({
      where: { id: settlement.id },
      data: { status: "PENDING", claimId: null, appliedAt: null },
    });
    if (settlement.machinerySupplyId) {
      await tx.machinerySupply.update({
        where: { id: settlement.machinerySupplyId },
        data: { settlementStatus: "PENDING" },
      });
    }
    const { recomputeClaimTotals } = await import("@/services/contractor-claim.service");
    const updated = await recomputeClaimTotals(claim.id, tx);

    await audit(
      tx,
      userId,
      "UNAPPLY",
      "SupplySettlement",
      settlement.id,
      `Detached machinery supply deduction from claim ${claim.claimNumber}`
    );
    return updated;
  });
}

// ── installation ─────────────────────────────────────────────────────────────

const MILLISECONDS_PER_DAY = 86_400_000;

/** Record the installation of an issued supply (1:1) with interval tracking. */
export async function recordInstallation(input: InstallationInput, actor: ActorInput) {
  return db.$transaction(async (tx) => {
    const user = await resolveSupplyActor(tx, actor, ["machinerySupplies:create"]);
    const userId = user.id;
    const supply = await tx.machinerySupply.findFirst({
      where: withScope({ id: input.machinerySupplyId }, await machinerySupplyAccessWhere(user, tx)),
    });
    if (!supply) throw new InventoryError("Supply not found", 404);
    if (supply.status !== "ACTIVE") {
      throw new InventoryError(`${supply.supplyNumber} is reversed — installable supplies must be active`, 409);
    }
    const existing = await tx.installationRecord.findUnique({
      where: { machinerySupplyId: supply.id },
    });
    if (existing) {
      throw new InventoryError(`Supply ${supply.supplyNumber} already has an installation record (${existing.id})`, 409);
    }

    const expectedIntervalValue = input.expectedIntervalValue ?? null;
    const expectedIntervalUnit = input.expectedIntervalUnit ?? null;
    let nextDueMeter: number | null = null;
    let nextDueDate: Date | null = null;
    const installDate = new Date(input.installDate);
    if (expectedIntervalValue != null && expectedIntervalUnit) {
      if (expectedIntervalUnit === "DAYS") {
        nextDueDate = new Date(installDate.getTime() + expectedIntervalValue * MILLISECONDS_PER_DAY);
      } else {
        nextDueMeter = input.meterReading + expectedIntervalValue;
      }
    }

    if (!supply.machineryId) {
      throw new InventoryError("Installation records require a machinery-linked supply", 400);
    }

    const record = await tx.installationRecord.create({
      data: {
        machinerySupplyId: supply.id,
        machineryId: supply.machineryId,
        itemId: supply.itemId,
        quantity: supply.quantity,
        installDate,
        meterReading: input.meterReading,
        meterType: input.meterType,
        expectedIntervalValue,
        expectedIntervalUnit,
        nextDueMeter,
        nextDueDate,
        technician: input.technician ?? null,
        workOrderRef: input.workOrderRef ?? null,
        notes: input.notes ?? null,
        createdBy: userId,
      },
    });

    await audit(
      tx,
      userId,
      "CREATE",
      "InstallationRecord",
      record.id,
      `Installed ${supply.supplyNumber} @ ${input.meterReading} ${input.meterType}` +
        (nextDueMeter != null ? `, next due @ ${nextDueMeter} ${input.meterType}` : "") +
        (nextDueDate ? `, next due ${nextDueDate.toDateString()}` : "")
    );

    return record;
  });
}

export interface SupplyFilters {
  machineryId?: string;
  contractorId?: string;
  supplyType?: string;
  settlementStatus?: string;
  status?: string;
  search?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export async function listSupplies(filters: SupplyFilters, user: AuthUser) {
  const where: Prisma.MachinerySupplyWhereInput = {};
  if (filters.machineryId) where.machineryId = filters.machineryId;
  if (filters.contractorId) where.contractorId = filters.contractorId;
  if (filters.supplyType) {
    if (!Object.values(PrismaSupplyType).includes(filters.supplyType as PrismaSupplyType)) {
      throw new InventoryError("Invalid supply type filter", 400);
    }
    where.supplyType = filters.supplyType as PrismaSupplyType;
  }
  if (filters.settlementStatus) {
    if (!Object.values(SupplySettlementState).includes(filters.settlementStatus as SupplySettlementState)) {
      throw new InventoryError("Invalid settlement status filter", 400);
    }
    where.settlementStatus = filters.settlementStatus as SupplySettlementState;
  }
  if (filters.status) {
    if (!Object.values(SupplyStatusEnum).includes(filters.status as SupplyStatusEnum)) {
      throw new InventoryError("Invalid supply status filter", 400);
    }
    where.status = filters.status as SupplyStatusEnum;
  }
  if (filters.from || filters.to) {
    where.issueDate = {
      ...(filters.from ? { gte: new Date(filters.from) } : {}),
      ...(filters.to ? { lte: new Date(filters.to) } : {}),
    };
  }
  if (filters.search) {
    where.OR = [
      { supplyNumber: { contains: filters.search } },
      { notes: { contains: filters.search } },
      { workOrderRef: { contains: filters.search } },
    ];
  }
  const scopedWhere = withScope(where, await machinerySupplyAccessWhere(user));
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, filters.pageSize ?? 25));

  const [total, rows, aggregates] = await Promise.all([
    db.machinerySupply.count({ where: scopedWhere }),
    db.machinerySupply.findMany({
      where: scopedWhere,
      include: {
        machinery: {
          select: { machineryName: true, machineryType: true, ownershipType: true, assignedContractor: { select: { id: true, contractorName: true } } },
        },
        contractor: { select: { id: true, contractorName: true } },
      },
      orderBy: { issueDate: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.machinerySupply.groupBy({
      by: ["settlementMethod"],
      _sum: { totalCostMinor: true, billingAmountMinor: true },
      _count: true,
      where: scopedWhere,
    }),
  ]);

  return {
    data: rows,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
    aggregates: aggregates.map((a) => ({
      settlementMethod: a.settlementMethod,
      totalCostMinor: a._sum.totalCostMinor ?? 0,
      billedMinor: a._sum.billingAmountMinor ?? 0,
      count: a._count,
    })),
  };
}

export async function listInstallations(
  filters: { machineryId?: string; dueBefore?: string; page?: number; pageSize?: number } = {},
  user: AuthUser
) {
  const where: Prisma.InstallationRecordWhereInput = {};
  if (filters.machineryId) where.machineryId = filters.machineryId;
  if (filters.dueBefore) {
    const due = new Date(filters.dueBefore);
    where.OR = [{ nextDueDate: { lte: due } }, { nextDueMeter: { not: null } }];
  }
  const scopedWhere = withScope(where, {
    supply: { is: await machinerySupplyAccessWhere(user) },
  } as unknown as Record<string, unknown>);
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
  const [total, data] = await Promise.all([
    db.installationRecord.count({ where: scopedWhere }),
    db.installationRecord.findMany({
      where: scopedWhere,
      include: {
        supply: { select: { supplyNumber: true, supplyType: true, unitCostMinor: true, settlementStatus: true } },
        machinery: { select: { machineryName: true, machineryType: true } },
      },
      orderBy: { installDate: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return { data, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
}

export async function listPendingSettlements(
  contractorsId: string | undefined,
  user: AuthUser,
  pagination: { page?: number; pageSize?: number } = {}
) {
  const machineryScope = await buildAccessScope(user, "machinery");
  const contractorScope = await buildAccessScope(user, "contractor");
  const [accessibleMachinery, accessibleContractors] = await Promise.all([
    db.machinery.findMany({ where: machineryScope, select: { id: true } }),
    db.contractor.findMany({ where: contractorScope, select: { id: true } }),
  ]);
  const where: Prisma.SupplySettlementWhereInput = {
    status: "PENDING",
    ...(contractorsId ? { contractorId: contractorsId } : {}),
    OR: [
      { sourceType: "SUPPLY" as const, supply: { is: await machinerySupplyAccessWhere(user) } },
      {
        sourceType: "FUEL" as const,
        contractorId: { in: accessibleContractors.map((c) => c.id) },
        OR: [
          { machineryId: null },
          { machineryId: { in: accessibleMachinery.map((m) => m.id) } },
        ],
      },
    ],
  };
  const page = Math.max(1, pagination.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, pagination.pageSize ?? 25));
  const [total, rows] = await Promise.all([
    db.supplySettlement.count({ where }),
    db.supplySettlement.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        supply: {
          select: {
            id: true, supplyNumber: true, quantity: true, itemId: true, issueDate: true, totalCostMinor: true,
            machineryId: true,
            machinery: { select: { machineryName: true, machineryType: true } },
            contractor: { select: { contractorName: true } },
            billingUnitPriceMinor: true, billingAmountMinor: true, settlementMethod: true,
          },
        },
        fuelTransaction: {
          select: { fuelType: true, date: true, quantity: true, billingTotal: true },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  // Fuel settlements have no direct machinery relation; resolve names in bulk.
  const fuelMachineIds = rows
    .filter((r) => r.sourceType === "FUEL" && r.machineryId)
    .map((r) => r.machineryId as string);
  const fuelMachines = fuelMachineIds.length
    ? await db.machinery.findMany({
        where: { id: { in: fuelMachineIds } },
        select: { id: true, machineryName: true },
      })
    : [];
  const fuelMachineName = new Map(fuelMachines.map((m) => [m.id, m.machineryName]));

  const data = rows.map((r) => {
    if (r.sourceType === "FUEL") {
      const ft = r.fuelTransaction!;
      return {
        id: r.id,
        sourceType: "FUEL" as const,
        status: r.status,
        label: `Fuel ${ft.fuelType}: ${ft.quantity}L → ${(r.machineryId && fuelMachineName.get(r.machineryId)) || "direct"} (${ft.date.toDateString()})`,
        machineryId: r.machineryId,
        contractorId: r.contractorId,
        amountMinor: r.amountMinor,
        createdAt: r.createdAt,
        fuelTransactionId: r.fuelTransactionId,
      };
    }
    const supply = r.supply!;
    return {
      id: r.id,
      sourceType: "SUPPLY" as const,
      status: r.status,
      label: `${isDirect(supply.machineryId) ? "Supply sale" : "Machinery supply"} ${supply.supplyNumber}: ${supply.quantity} × ${supply.itemId} → ${supply.machinery?.machineryName ?? supply.contractor?.contractorName ?? "contractor"}`,
      machineryId: r.machineryId,
      contractorId: r.contractorId,
      amountMinor: r.amountMinor,
      billingAmountMinor: supply.billingAmountMinor ?? supply.totalCostMinor,
      createdAt: r.createdAt,
      machinerySupplyId: supply.id,
    };
  });
  return { data, total, page, pageSize, totalPages: Math.ceil(total / pageSize) };
}

export async function getSupply(supplyId: string, user: AuthUser) {
  const supply = await db.machinerySupply.findFirst({
    where: withScope({ id: supplyId }, await machinerySupplyAccessWhere(user)),
    include: {
      machinery: {
        select: {
          machineryName: true, machineryType: true, ownershipType: true,
          assignedContractor: { select: { id: true, contractorName: true } },
        },
      },
      contractor: { select: { id: true, contractorName: true } },
      settlements: true,
      installations: true,
    },
  });
  if (!supply) throw new InventoryError("Supply not found", 404);
  return supply;
}

/**
 * Machinery-wise consumption & cost report (server-aggregated, minor units).
 */
export async function supplyConsumptionReport(filters: { machineryId?: string; from?: string; to?: string } = {}, user: AuthUser) {
  const where: Prisma.MachinerySupplyWhereInput = {};
  if (filters.machineryId) where.machineryId = filters.machineryId;
  if (filters.from || filters.to) {
    where.issueDate = {
      ...(filters.from ? { gte: new Date(filters.from) } : {}),
      ...(filters.to ? { lte: new Date(filters.to) } : {}),
    };
  }
  const rows = await db.machinerySupply.groupBy({
    by: ["machineryId"],
    where: withScope(where, await machinerySupplyAccessWhere(user)),
    _sum: { totalCostMinor: true, billingAmountMinor: true, quantity: true },
    _count: true,
  });
  const machineIds = rows.map((r) => r.machineryId).filter((id): id is string => id != null);
  const machines = await db.machinery.findMany({
    where: { id: { in: machineIds } },
    select: { id: true, machineryName: true, machineryType: true },
  });
  const nameById = new Map<string, { machineryName: string; machineryType: string }>(
    machines.map((m) => [m.id, { machineryName: m.machineryName, machineryType: m.machineryType }])
  );
  // Direct-to-contractor sales (no machine) roll up into a single labelled row.
  const machineRows = rows
    .filter((r): r is typeof r & { machineryId: string } => r.machineryId != null)
    .map((r) => ({
      machineryId: r.machineryId,
      machineryName: nameById.get(r.machineryId)?.machineryName ?? r.machineryId,
      machineryType: nameById.get(r.machineryId)?.machineryType ?? null,
      totalCostMinor: r._sum.totalCostMinor ?? 0,
      totalQuantity: r._sum.quantity ?? 0,
      billedMinor: r._sum.billingAmountMinor ?? 0,
      suppliesCount: r._count,
    }));
  const directRow = rows.find((r) => r.machineryId == null);
  if (directRow) {
    machineRows.push({
      machineryId: "",
      machineryName: "Direct contractor sales",
      machineryType: null,
      totalCostMinor: directRow._sum.totalCostMinor ?? 0,
      totalQuantity: directRow._sum.quantity ?? 0,
      billedMinor: directRow._sum.billingAmountMinor ?? 0,
      suppliesCount: directRow._count,
    });
  }
  return machineRows.sort((a, b) => b.totalCostMinor - a.totalCostMinor);
}
