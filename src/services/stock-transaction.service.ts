/**
 * Stock ledger service (Phase 2) — append-only stock movements.
 *
 * Rules (Assets_Implementation_Plan.md §4):
 * - StockTransaction rows are immutable once POSTED — corrections go through
 *   REVERSAL (one per row, enforced by `reversalOfId` being unique).
 * - InventoryBalance is DERIVED: updated in the same transaction that appends
 *   the ledger row, recomputable from the ledger at any time.
 * - Negative stock is prohibited: outbounds use a conditional decrement that
   fails when the balance is insufficient.
 * - Valuation = moving weighted average in integer minor units. Inbound rows
 *   with a unit cost re-average; rows without a cost keep the current average.
 * - ADJUSTMENTS are two-step: created DRAFT by `inventory:adjust`, applied by
 *   `inventory:approve`. Transfers post a linked TRANSFER_OUT/TRANSFER_IN pair.
 * - `idempotencyKey` replays return the original posting (never double-post).
 * - Ledger append, balance write, and audit happen in ONE db transaction.
 */
import { Prisma } from "@prisma/client";
import { isPrismaErrorCode } from "@/lib/prisma-errors";
import { db } from "@/lib/db";
import { generateBusinessNumber } from "@/lib/business-number";
import { STOCK_NUMBER } from "@/lib/inventory-number";
import {
  movingAverageUnitCost,
  movingAverageUnitCostAfterRemoval,
  type StockTransactionType,
  type TransactionDirection,
} from "@/lib/stock-math";
import type {
  AdjustmentInput,
  ConsumptionInput,
  IssueInput,
  ReceiptInput,
  ReturnInput,
  TransferInput,
} from "@/lib/validation/stock";
import { InventoryError } from "@/services/inventory.service";

type Tx = Prisma.TransactionClient;

function audit(
  tx: Tx,
  userId: string,
  action: string,
  entity: string,
  entityId: string | null,
  details: string
) {
  return tx.auditLog.create({
    data: { action, entity, entityId, details, userId },
  });
}

export interface MovementCommon {
  itemId: string;
  warehouseId: string;
  quantity: number;
  remarks?: string | null;
  referenceDoc?: string | null;
  machineryId?: string | null;
  projectId?: string | null;
  idempotencyKey?: string | null;
}

interface ApplyOptions extends MovementCommon {
  type: StockTransactionType;
  direction: TransactionDirection;
  /** Minor units; null = no cost signal (keep the current moving average). */
  unitCostMinor?: number | null;
  createdBy: string;
  transferGroupId?: string | null;
}

/**
 * Append one ledger row and update the derived balance atomically.
 * Callers must already be inside a db transaction.
 *
 * Exported for Phase 3 (machinery supplies) which wraps an ISSUE movement
 * together with settlement records in a single transaction.
 */
export async function applyMovement(tx: Tx, opts: ApplyOptions) {
  const quantity = opts.quantity;
  let effectiveUnitCostMinor = opts.unitCostMinor ?? null;
  if (!(quantity > 0)) throw new InventoryError("Quantity must be greater than zero");

  // Serialize every movement for this item before reading its balance.
  // The no-op row update obtains a PostgreSQL row-level lock without changing
  // business fields or relying on dialect-specific SELECT ... FOR UPDATE syntax.
  // Item-scoped locking also prevents first
  // receipts racing to create the unique item+warehouse balance row, and
  // prevents issues racing a weighted-average receipt using stale quantity.
  const lockedItems = await tx.$executeRaw(
    Prisma.sql`UPDATE "InventoryItem" SET "id" = "id" WHERE "id" = ${opts.itemId}`
  );
  if (lockedItems === 0) throw new InventoryError("Item not found", 404);

  const item = await tx.inventoryItem.findUnique({
    where: { id: opts.itemId },
    select: { id: true, itemCode: true, name: true, isActive: true },
  });
  if (!item) throw new InventoryError("Item not found", 404);
  if (!item.isActive) throw new InventoryError("Item is inactive — reactivate it first", 400);

  const warehouse = await tx.warehouse.findUnique({
    where: { id: opts.warehouseId },
    select: { id: true, code: true, isActive: true },
  });
  if (!warehouse) throw new InventoryError("Warehouse not found", 404);
  if (!warehouse.isActive) throw new InventoryError("Warehouse is inactive", 400);

  const txnNumber = await generateBusinessNumber(tx, STOCK_NUMBER);

  if (opts.direction === 1) {
    // ── Inbound: create or update balance, re-average on costed receipts ──
    const balance = await tx.inventoryBalance.findUnique({
      where: { itemId_warehouseId: { itemId: opts.itemId, warehouseId: opts.warehouseId } },
    });
    if (balance) {
      if (opts.unitCostMinor != null) {
        await tx.inventoryBalance.update({
          where: { id: balance.id },
          data: {
            quantity: { increment: quantity },
            avgUnitCostMinor: movingAverageUnitCost(
              balance.quantity,
              balance.avgUnitCostMinor,
              quantity,
              opts.unitCostMinor
            ),
            lastMovementAt: new Date(),
          },
        });
      } else {
        await tx.inventoryBalance.update({
          where: { id: balance.id },
          data: { quantity: { increment: quantity }, lastMovementAt: new Date() },
        });
      }
    } else {
      await tx.inventoryBalance.create({
        data: {
          itemId: opts.itemId,
          warehouseId: opts.warehouseId,
          quantity,
          avgUnitCostMinor: opts.unitCostMinor ?? 0,
          lastMovementAt: new Date(),
          createdBy: opts.createdBy,
        },
      });
    }
  } else {
    // ── Outbound: retain the moving-average cost at the time of issue ──
    // The item lock above makes this read stable against every stock writer.
    const balanceBefore = await tx.inventoryBalance.findUnique({
      where: { itemId_warehouseId: { itemId: opts.itemId, warehouseId: opts.warehouseId } },
      select: { quantity: true, avgUnitCostMinor: true },
    });
    // Explicit cost is used by reversals to mirror the source movement;
    // ordinary issues have no supplied cost and use the locked moving average.
    effectiveUnitCostMinor = opts.unitCostMinor ?? balanceBefore?.avgUnitCostMinor ?? null;
    let reversalAverage: number | undefined;
    if (opts.type === "REVERSAL" && opts.unitCostMinor != null && balanceBefore) {
      try {
        reversalAverage = movingAverageUnitCostAfterRemoval(
          balanceBefore.quantity,
          balanceBefore.avgUnitCostMinor,
          quantity,
          opts.unitCostMinor
        );
      } catch (error) {
        throw new InventoryError(
          error instanceof Error ? error.message : "Reversal cost is incompatible with the remaining stock value",
          409
        );
      }
    }

    // Conditional decrement remains the final guard against negative stock.
    const applied = await tx.inventoryBalance.updateMany({
      where: {
        itemId: opts.itemId,
        warehouseId: opts.warehouseId,
        quantity: { gte: quantity },
      },
      data: {
        quantity: { decrement: quantity },
        ...(reversalAverage !== undefined ? { avgUnitCostMinor: reversalAverage } : {}),
        lastMovementAt: new Date(),
      },
    });
    if (applied.count === 0) {
      const existing = await tx.inventoryBalance.findUnique({
        where: { itemId_warehouseId: { itemId: opts.itemId, warehouseId: opts.warehouseId } },
        select: { quantity: true },
      });
      const available = existing?.quantity ?? 0;
      throw new InventoryError(
        `Insufficient stock for ${item.itemCode} — ${item.name} in ${warehouse.code}: ` +
          `available ${available}, requested ${quantity}`,
        400
      );
    }
  }

  const created = await tx.stockTransaction.create({
    data: {
      txnNumber,
      type: opts.type,
      status: "POSTED",
      itemId: opts.itemId,
      warehouseId: opts.warehouseId,
      quantity,
      direction: opts.direction,
      unitCostMinor: effectiveUnitCostMinor,
      totalCostMinor: effectiveUnitCostMinor != null ? Math.round(quantity * effectiveUnitCostMinor) : null,
      remarks: opts.remarks ?? null,
      referenceDoc: opts.referenceDoc ?? null,
      machineryId: opts.machineryId ?? null,
      projectId: opts.projectId ?? null,
      idempotencyKey: opts.idempotencyKey ?? null,
      transferGroupId: opts.transferGroupId ?? null,
      createdBy: opts.createdBy,
    },
  });

  await audit(
    tx,
    opts.createdBy,
    "CREATE",
    "StockTransaction",
    created.id,
    `Posted ${opts.type} ${txnNumber}: ${opts.direction === 1 ? "+" : "-"}${quantity} × ${item.itemCode} @ ${warehouse.code}`
  );

  return created;
}

function normalized(value: string | null | undefined) {
  return value ?? null;
}

function assertMovementReplayMatches(
  existing: {
    type: string; itemId: string; warehouseId: string; quantity: number; direction: number;
    unitCostMinor: number | null; remarks: string | null; referenceDoc: string | null;
    machineryId: string | null; projectId: string | null; createdBy: string;
  },
  expected: {
    type: string; itemId: string; warehouseId: string; quantity: number; direction: number;
    unitCostMinor?: number | null; remarks?: string | null; referenceDoc?: string | null;
    machineryId?: string | null; projectId?: string | null; createdBy: string;
  }
) {
  const matches =
    existing.type === expected.type &&
    existing.itemId === expected.itemId &&
    existing.warehouseId === expected.warehouseId &&
    existing.quantity === expected.quantity &&
    existing.direction === expected.direction &&
    // Some movement costs (notably issues and transfers) are derived from
    // the locked moving-average balance, not supplied by the retrying caller.
    // Compare cost only when the caller supplied an explicit expected cost.
    (expected.unitCostMinor === undefined || existing.unitCostMinor === expected.unitCostMinor) &&
    existing.remarks === normalized(expected.remarks) &&
    existing.referenceDoc === normalized(expected.referenceDoc) &&
    existing.machineryId === normalized(expected.machineryId) &&
    existing.projectId === normalized(expected.projectId) &&
    existing.createdBy === expected.createdBy;
  if (!matches) {
    throw new InventoryError("This idempotency key was already used for a different stock movement", 409);
  }
}

async function findMovementReplay(
  idempotencyKey: string | null | undefined,
  expected: Parameters<typeof assertMovementReplayMatches>[1]
) {
  if (!idempotencyKey) return null;
  const existing = await db.stockTransaction.findUnique({ where: { idempotencyKey } });
  if (!existing) return null;
  assertMovementReplayMatches(existing, expected);
  return existing;
}

async function replayAfterUniqueConflict(
  error: unknown,
  idempotencyKey: string | null | undefined,
  expected: Parameters<typeof assertMovementReplayMatches>[1]
) {
  if (!idempotencyKey || !isPrismaErrorCode(error, "P2002")) throw error;
  const replay = await findMovementReplay(idempotencyKey, expected);
  if (replay) return replay;
  throw error;
}

/** Return both halves of a previously posted transfer, or fail on key reuse. */
async function findTransferReplay(
  idempotencyKey: string,
  expected: {
    itemId: string; fromWarehouseId: string; toWarehouseId: string; quantity: number;
    remarks?: string | null; referenceDoc?: string | null; createdBy: string;
  }
) {
  const out = await db.stockTransaction.findUnique({ where: { idempotencyKey } });
  if (!out) return null;
  if (out.type !== "TRANSFER_OUT" || !out.transferGroupId) {
    throw new InventoryError("This idempotency key belongs to a different stock movement", 409);
  }
  assertMovementReplayMatches(out, {
    type: "TRANSFER_OUT", itemId: expected.itemId, warehouseId: expected.fromWarehouseId,
    quantity: expected.quantity, direction: -1,
    // Issue-time cost is calculated from the source warehouse balance.
    remarks: expected.remarks, referenceDoc: expected.referenceDoc,
    machineryId: null, projectId: null, createdBy: expected.createdBy,
  });
  const back = await db.stockTransaction.findFirst({
    where: { transferGroupId: out.transferGroupId, type: "TRANSFER_IN" },
  });
  if (!back) {
    throw new InventoryError("The original transfer is incomplete; contact an administrator", 409);
  }
  if (
    back.itemId !== expected.itemId || back.warehouseId !== expected.toWarehouseId ||
    back.quantity !== expected.quantity || back.direction !== 1 || back.createdBy !== expected.createdBy
  ) {
    throw new InventoryError("The original transfer pair does not match this request", 409);
  }
  return { out, back };
}

// ── singular movements ───────────────────────────────────────────────────────

export async function postReceipt(input: ReceiptInput, userId: string) {
  const expected: ApplyOptions = { ...input, type: "RECEIPT", direction: 1, unitCostMinor: input.unitCostMinor ?? null, createdBy: userId };
  const replay = await findMovementReplay(input.idempotencyKey, expected);
  if (replay) return replay;
  try {
    return await db.$transaction((tx) => applyMovement(tx, expected));
  } catch (error) {
    return replayAfterUniqueConflict(error, input.idempotencyKey, expected);
  }
}

export async function postIssue(input: IssueInput, userId: string) {
  const expected: ApplyOptions = { ...input, type: "ISSUE", direction: -1, createdBy: userId };
  const replay = await findMovementReplay(input.idempotencyKey, expected);
  if (replay) return replay;
  try {
    return await db.$transaction((tx) => applyMovement(tx, expected));
  } catch (error) {
    return replayAfterUniqueConflict(error, input.idempotencyKey, expected);
  }
}

export async function postReturn(input: ReturnInput, userId: string) {
  const expected: ApplyOptions = { ...input, type: "RETURN", direction: 1, createdBy: userId };
  const replay = await findMovementReplay(input.idempotencyKey, expected);
  if (replay) return replay;
  try {
    return await db.$transaction((tx) => applyMovement(tx, expected));
  } catch (error) {
    return replayAfterUniqueConflict(error, input.idempotencyKey, expected);
  }
}

export async function postConsumption(input: ConsumptionInput, userId: string) {
  const expected: ApplyOptions = { ...input, type: "CONSUMPTION", direction: -1, createdBy: userId };
  const replay = await findMovementReplay(input.idempotencyKey, expected);
  if (replay) return replay;
  try {
    return await db.$transaction((tx) => applyMovement(tx, expected));
  } catch (error) {
    return replayAfterUniqueConflict(error, input.idempotencyKey, expected);
  }
}

export async function postTransfer(input: TransferInput, userId: string) {
  if (input.fromWarehouseId === input.toWarehouseId) {
    throw new InventoryError("Source and destination warehouses must differ", 400);
  }
  const replayInput = {
    itemId: input.itemId, fromWarehouseId: input.fromWarehouseId, toWarehouseId: input.toWarehouseId,
    quantity: input.quantity, remarks: input.remarks, referenceDoc: input.referenceDoc, createdBy: userId,
  };
  if (input.idempotencyKey) {
    const replay = await findTransferReplay(input.idempotencyKey, replayInput);
    if (replay) return replay;
  }
  const transferGroupId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  try {
    return await db.$transaction(async (tx) => {
      const out = await applyMovement(tx, {
        itemId: input.itemId,
        warehouseId: input.fromWarehouseId,
        quantity: input.quantity,
        remarks: input.remarks ?? null,
        referenceDoc: input.referenceDoc ?? null,
        // The unique idempotency key is stored on exactly one half of the pair.
        idempotencyKey: input.idempotencyKey ?? null,
        type: "TRANSFER_OUT",
        direction: -1,
        createdBy: userId,
        transferGroupId,
      });
      const back = await applyMovement(tx, {
        itemId: input.itemId,
        warehouseId: input.toWarehouseId,
        quantity: input.quantity,
        remarks: input.remarks ?? null,
        referenceDoc: input.referenceDoc ?? null,
        idempotencyKey: null,
        type: "TRANSFER_IN",
        direction: 1,
        // Carry the source warehouse's moving-average cost into the destination.
        unitCostMinor: out.unitCostMinor,
        createdBy: userId,
        transferGroupId,
      });
      return { out, back };
    });
  } catch (error) {
    // A concurrent retry can pass the preflight lookup before the first
    // transaction commits. The unique key on TRANSFER_OUT serializes it;
    // after its transaction rolls back, return the committed transfer pair.
    if (
      input.idempotencyKey &&
      isPrismaErrorCode(error, "P2002")
    ) {
      const replay = await findTransferReplay(input.idempotencyKey, replayInput);
      if (replay) return replay;
    }
    throw error;
  }
}

// ── adjustments (DRAFT → approval → POSTED) ──────────────────────────────────

/** Creates the DRAFT row only — nothing touches stock until approval. */
export async function requestAdjustment(input: AdjustmentInput, userId: string) {
  const item = await db.inventoryItem.findUnique({
    where: { id: input.itemId },
    select: { itemCode: true, name: true },
  });
  if (!item) throw new InventoryError("Item not found", 404);
  const warehouse = await db.warehouse.findUnique({
    where: { id: input.warehouseId },
    select: { code: true },
  });
  if (!warehouse) throw new InventoryError("Warehouse not found", 404);

  return db.$transaction(async (tx) => {
    const txnNumber = await generateBusinessNumber(tx, STOCK_NUMBER);
    const created = await tx.stockTransaction.create({
      data: {
        txnNumber,
        type: "ADJUSTMENT",
        status: "DRAFT",
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        quantity: input.quantity,
        direction: input.direction,
        remarks: input.remarks ?? null,
        referenceDoc: input.referenceDoc ?? null,
        machineryId: input.machineryId ?? null,
        projectId: input.projectId ?? null,
        createdBy: userId,
      },
    });
    await audit(
      tx,
      userId,
      "CREATE",
      "StockTransaction",
      created.id,
      `Requested stock adjustment ${txnNumber}: ${input.direction === 1 ? "+" : "-"}${input.quantity} × ${item.itemCode} @ ${warehouse.code}`
    );
    return created;
  });
}

/** Applies a DRAFT adjustment — requires inventory:approve (route-gated). */
export async function approveAdjustment(txnId: string, userId: string) {
  return db.$transaction(async (tx) => {
    const initial = await tx.stockTransaction.findUnique({ where: { id: txnId } });
    if (!initial) throw new InventoryError("Adjustment not found", 404);
    if (initial.type !== "ADJUSTMENT") {
      throw new InventoryError("Only adjustments require approval", 400);
    }

    // Use the same item lock as stock posting. A concurrent approver must
    // re-read the request after acquiring this lock before posting anything.
    const locked = await tx.$executeRaw(
      Prisma.sql`UPDATE "InventoryItem" SET "id" = "id" WHERE "id" = ${initial.itemId}`
    );
    if (locked === 0) throw new InventoryError("Item not found", 404);

    const draft = await tx.stockTransaction.findUnique({ where: { id: txnId } });
    if (!draft) throw new InventoryError("Adjustment not found", 404);
    if (draft.type !== "ADJUSTMENT") {
      throw new InventoryError("Only adjustments require approval", 400);
    }
    if (draft.status !== "DRAFT") {
      throw new InventoryError(`${draft.txnNumber} is not pending approval`, 409);
    }

    const posted = await applyMovement(tx, {
      itemId: draft.itemId,
      warehouseId: draft.warehouseId,
      quantity: draft.quantity,
      remarks: draft.remarks,
      referenceDoc: draft.referenceDoc,
      machineryId: draft.machineryId,
      projectId: draft.projectId,
      type: "ADJUSTMENT",
      direction: draft.direction === 1 ? 1 : -1,
      createdBy: userId,
    });

    const approvedAt = new Date();
    await tx.stockTransaction.update({
      where: { id: draft.id },
      data: { status: "APPROVED", approvedPostingId: posted.id, approvedBy: userId, approvedAt },
    });
    await audit(
      tx,
      userId,
      "APPROVE",
      "StockTransaction",
      draft.id,
      `Approved adjustment ${draft.txnNumber}; posted ledger movement ${posted.txnNumber}`
    );
    return posted;
  });
}

/**
 * Reject a pending adjustment without changing stock. The request remains
 * queryable as immutable decision history; approval and rejection serialize
 * on the same inventory-item lock.
 */
export async function rejectAdjustment(txnId: string, reason: string, userId: string) {
  const normalizedReason = reason.trim();
  if (!normalizedReason) throw new InventoryError("A rejection reason is required", 400);
  if (normalizedReason.length > 500) throw new InventoryError("Rejection reason must be 500 characters or fewer", 400);
  return db.$transaction(async (tx) => {
    const initial = await tx.stockTransaction.findUnique({ where: { id: txnId } });
    if (!initial) throw new InventoryError("Adjustment not found", 404);
    if (initial.type !== "ADJUSTMENT") throw new InventoryError("Only adjustments can be rejected", 400);
    const locked = await tx.$executeRaw(Prisma.sql`UPDATE "InventoryItem" SET "id" = "id" WHERE "id" = ${initial.itemId}`);
    if (locked === 0) throw new InventoryError("Item not found", 404);
    const request = await tx.stockTransaction.findUnique({ where: { id: txnId } });
    if (!request) throw new InventoryError("Adjustment not found", 404);
    if (request.type !== "ADJUSTMENT") throw new InventoryError("Only adjustments can be rejected", 400);
    if (request.status !== "DRAFT") throw new InventoryError(`${request.txnNumber} is not pending a decision`, 409);
    const rejectedAt = new Date();
    const rejected = await tx.stockTransaction.update({
      where: { id: request.id },
      data: { status: "REJECTED", rejectedBy: userId, rejectedAt, rejectionReason: normalizedReason },
    });
    await audit(tx, userId, "REJECT", "StockTransaction", request.id, `Rejected adjustment ${request.txnNumber}: ${normalizedReason}`);
    return rejected;
  });
}
// ── reversals ────────────────────────────────────────────────────────────────

type ReversalAuthorization =
  | { kind: "generic" }
  | { kind: "machinery-supply"; supplyId: string };

async function reversePostedMovementInTransaction(
  tx: Prisma.TransactionClient,
  txnId: string,
  reason: string,
  userId: string,
  authorization: ReversalAuthorization
) {
  // Resolve item, acquire the stock-posting lock, then re-read under lock.
  const initial = await tx.stockTransaction.findUnique({ where: { id: txnId } });
  if (!initial) throw new InventoryError("Transaction not found", 404);
  const locked = await tx.$executeRaw(
    Prisma.sql`UPDATE "InventoryItem" SET "id" = "id" WHERE "id" = ${initial.itemId}`
  );
  if (locked === 0) throw new InventoryError("Item not found", 404);

  const original = await tx.stockTransaction.findUnique({ where: { id: txnId } });
  if (!original) throw new InventoryError("Transaction not found", 404);

  // Source documents must own their reversal lifecycle. A generic inventory
  // reversal would restore stock but leave machinery-supply settlement,
  // contractor-claim deductions, and the supply status untouched.
  const machinerySupply = await tx.machinerySupply.findUnique({
    where: { stockTransactionId: original.id },
    select: { id: true, supplyNumber: true },
  });
  if (authorization.kind === "generic") {
    if (machinerySupply) {
      throw new InventoryError(
        `This movement belongs to machinery supply ${machinerySupply.supplyNumber}; reverse the supply through its dedicated action so settlement and claim accounting are updated together`,
        409
      );
    }
  } else if (!machinerySupply || machinerySupply.id !== authorization.supplyId) {
    // Only the orchestrator for the owning supply may reverse this row, and it
    // must pass the exact supply ID so a mismatched link cannot be bypassed.
    throw new InventoryError(
      `This movement is not the source of machinery supply ${authorization.supplyId}; reverse it through the supply workflow`,
      409
    );
  }

  if (original.status !== "POSTED") {
    throw new InventoryError(`Only POSTED movements can be reversed (${original.txnNumber} is ${original.status})`, 409);
  }
  if (original.type === "REVERSAL") {
    throw new InventoryError("Reversals cannot be reversed — post a corrective movement instead", 400);
  }

  // A transfer is one business event represented by two ledger rows.
  const originals = original.transferGroupId
    ? await tx.stockTransaction.findMany({
        where: { transferGroupId: original.transferGroupId },
        orderBy: [{ warehouseId: "asc" }, { txnNumber: "asc" }],
      })
    : [original];
  if (
    original.transferGroupId &&
    (originals.length !== 2 ||
      originals.some((row) => row.status !== "POSTED") ||
      originals.filter((row) => row.type === "TRANSFER_OUT").length !== 1 ||
      originals.filter((row) => row.type === "TRANSFER_IN").length !== 1 ||
      originals.some((row) => row.itemId !== original.itemId) ||
      originals.some((row) => row.type === "TRANSFER_OUT" && row.direction !== -1) ||
      originals.some((row) => row.type === "TRANSFER_IN" && row.direction !== 1) ||
      originals[0]?.warehouseId === originals[1]?.warehouseId)
  ) {
    throw new InventoryError("The original transfer pair is incomplete or no longer reversible", 409);
  }

  const reversed: Array<{ original: typeof original; reversal: Awaited<ReturnType<typeof applyMovement>> }> = [];
  for (const source of originals) {
    if (source.status !== "POSTED") {
      throw new InventoryError(`${source.txnNumber} is no longer POSTED`, 409);
    }
    const reversal = await applyMovement(tx, {
      itemId: source.itemId,
      warehouseId: source.warehouseId,
      quantity: source.quantity,
      remarks: `Reversal of ${source.txnNumber}: ${reason}`,
      referenceDoc: source.txnNumber,
      machineryId: source.machineryId,
      projectId: source.projectId,
      idempotencyKey: null,
      type: "REVERSAL",
      direction: source.direction === 1 ? -1 : 1,
      // Restore outbound movements at their originally recorded issue cost.
      unitCostMinor: source.unitCostMinor,
      createdBy: userId,
    });

    const updated = await tx.stockTransaction.update({
      where: { id: source.id },
      data: { status: "REVERSED" },
    });
    await tx.stockTransaction.update({
      where: { id: reversal.id },
      data: { reversalOfId: source.id },
    });
    await audit(
      tx,
      userId,
      "REVERSE",
      "StockTransaction",
      source.id,
      `Reversed ${source.txnNumber} with ${reversal.txnNumber}: ${reason}`
    );
    reversed.push({ original: updated, reversal: { ...reversal, reversalOfId: source.id } });
  }

  const primary = reversed[0];
  if (!primary) throw new InventoryError("No stock movement was reversed", 409);
  return {
    ...primary,
    ...(reversed.length > 1 ? { paired: reversed.slice(1) } : {}),
  };
}

async function mapReversalErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (isPrismaErrorCode(e, "P2002")) {
      throw new InventoryError("This transaction or transfer has already been reversed", 409);
    }
    if (e instanceof InventoryError && e.status === 400 && /Insufficient stock/.test(e.message)) {
      throw new InventoryError(
        `Cannot reverse: the stock has already been consumed further (${e.message})`,
        409
      );
    }
    throw e;
  }
}

/**
 * Reverses a POSTED movement (requires inventory:approve at the route).
 * The reversal is the mirrored movement; the original flips to REVERSED and
 * can never be reversed again (unique reversalOfId).
 *
 * Generic reversals unconditionally reject movements owned by a source
 * document (machinery supply) — even when a transaction client is supplied.
 * Dedicated orchestrators must use their explicit source-document entry point.
 */
export async function reverseStockTransaction(
  txnId: string,
  reason: string,
  userId: string,
  client?: Prisma.TransactionClient
) {
  if (!reason.trim()) throw new InventoryError("A reversal reason is required", 400);

  return mapReversalErrors(() =>
    client
      ? reversePostedMovementInTransaction(client, txnId, reason, userId, { kind: "generic" })
      : db.$transaction((tx) =>
          reversePostedMovementInTransaction(tx, txnId, reason, userId, { kind: "generic" })
        )
  );
}

/**
 * Orchestrated entry point used only by the machinery-supply reversal flow.
 * It performs the stock movement reversal inside the caller's transaction
 * after verifying that the target row belongs to `supplyId`. The caller must
 * finalize the supply and settlement records in the same transaction.
 */
export async function reverseMachinerySupplyStockTransaction(
  tx: Prisma.TransactionClient,
  supplyId: string,
  txnId: string,
  reason: string,
  userId: string
) {
  if (!reason.trim()) throw new InventoryError("A reversal reason is required", 400);

  return mapReversalErrors(() =>
    reversePostedMovementInTransaction(tx, txnId, reason, userId, {
      kind: "machinery-supply",
      supplyId,
    })
  );
}

// ── reading balances / stock card ────────────────────────────────────────────

export async function getBalances(params: { itemId?: string; warehouseId?: string } = {}) {
  const where: Prisma.InventoryBalanceWhereInput = {};
  if (params.itemId) where.itemId = params.itemId;
  if (params.warehouseId) where.warehouseId = params.warehouseId;
  return db.inventoryBalance.findMany({
    where,
    include: {
      item: { select: { itemCode: true, name: true, nature: true, baseUom: { select: { code: true } } } },
      warehouse: { select: { code: true, name: true, warehouseType: true } },
    },
    orderBy: [{ item: { itemCode: "asc" } }, { warehouse: { code: "asc" } }],
  });
}

export interface StockCardRow {
  txnNumber: string;
  type: string;
  status: string;
  postedAt: Date;
  warehouseCode: string;
  warehouseName: string;
  inQuantity: number;
  outQuantity: number;
  runningQuantity: number;
  unitCostMinor: number | null;
  totalCostMinor: number | null;
  remarks: string | null;
  referenceDoc: string | null;
  transferGroupId: string | null;
  reversalOfTxnNumber: string | null;
}

/**
 * Stock card for one item: chronological movements with a running balance.
 * When warehouseId is given the card is warehouse-scoped; otherwise the
 * running balance aggregates across all warehouses (site-level card).
 */
export async function getStockCard(itemId: string, warehouseId?: string) {
  const item = await db.inventoryItem.findUnique({
    where: { id: itemId },
    include: {
      baseUom: { select: { code: true, name: true } },
      category: { select: { name: true, code: true } },
    },
  });
  if (!item) throw new InventoryError("Item not found", 404);

  const rows = await db.stockTransaction.findMany({
    where: {
      itemId,
      status: { in: ["POSTED", "REVERSED"] },
      ...(warehouseId ? { warehouseId } : {}),
    },
    include: {
      warehouse: { select: { code: true, name: true } },
      reversalOf: { select: { txnNumber: true } },
    },
    orderBy: [{ postedAt: "asc" }, { txnNumber: "asc" }],
  });

  let running = 0;
  const card: StockCardRow[] = rows.map((r) => {
    const signed = r.quantity * r.direction;
    // The running balance replays the exact physical history: every posted
    // event counts, including REVERSED rows and their REVERSAL twins (the
    // stock went down and back up in reality) — so the last row's running
    // always matches InventoryBalance.
    running += signed;
    return {
      txnNumber: r.txnNumber,
      type: r.type,
      status: r.status,
      postedAt: r.postedAt,
      warehouseCode: r.warehouse.code,
      warehouseName: r.warehouse.name,
      inQuantity: signed > 0 ? r.quantity : 0,
      outQuantity: signed < 0 ? r.quantity : 0,
      runningQuantity: running,
      unitCostMinor: r.unitCostMinor,
      totalCostMinor: r.totalCostMinor,
      remarks: r.remarks,
      referenceDoc: r.referenceDoc,
      transferGroupId: r.transferGroupId,
      reversalOfTxnNumber: r.reversalOf?.txnNumber ?? null,
    };
  });

  return { item, warehouseId: warehouseId ?? null, card };
}

/**
 * Recompute InventoryBalance rows from the ledger — the reconcile path.
 * Pass no filters to rebuild everything. Returns per-balance snapshots.
 */
export async function recomputeBalances(
  params: { itemId?: string; warehouseId?: string } = {},
  sourceUserId?: string
) {
  return db.$transaction(async (tx) => {
    // Movement posting takes the same InventoryItem row lock before reading or
    // writing a balance. Lock items in a stable order, then read the ledger
    // only after all locks are held so reconciliation cannot overwrite a
    // movement that commits while the ledger snapshot is being rebuilt.
    const items = await tx.inventoryItem.findMany({
      where: params.itemId ? { id: params.itemId } : {},
      select: { id: true },
      orderBy: { id: "asc" },
    });
    for (const item of items) {
      const locked = await tx.$executeRaw(
        Prisma.sql`UPDATE "InventoryItem" SET "id" = "id" WHERE "id" = ${item.id}`
      );
      if (locked === 0) throw new InventoryError("Item not found during stock reconciliation", 404);
    }

    const rows = await tx.stockTransaction.findMany({
      where: {
        status: { in: ["POSTED", "REVERSED"] },
        ...(params.itemId ? { itemId: params.itemId } : {}),
        ...(params.warehouseId ? { warehouseId: params.warehouseId } : {}),
      },
      orderBy: [{ postedAt: "asc" }, { txnNumber: "asc" }],
    });

    // Replay the physical history in deterministic order. REVERSED originals
    // and their REVERSAL twins both remain in the ledger and cancel naturally.
    interface Bucket {
      quantity: number;
      avgUnitCostMinor: number;
      lastMovementAt: Date | null;
    }
    const buckets = new Map<string, Bucket>();
    for (const row of rows) {
      const key = `${row.itemId}__${row.warehouseId}`;
      const bucket = buckets.get(key) ?? {
        quantity: 0,
        avgUnitCostMinor: 0,
        lastMovementAt: null,
      };
      if (row.direction === 1) {
        if (row.unitCostMinor != null) {
          bucket.avgUnitCostMinor = movingAverageUnitCost(
            bucket.quantity,
            bucket.avgUnitCostMinor,
            row.quantity,
            row.unitCostMinor
          );
        }
        bucket.quantity += row.quantity;
      } else {
        if (row.type === "REVERSAL" && row.unitCostMinor != null) {
          try {
            bucket.avgUnitCostMinor = movingAverageUnitCostAfterRemoval(
              bucket.quantity,
              bucket.avgUnitCostMinor,
              row.quantity,
              row.unitCostMinor
            );
          } catch (error) {
            throw new InventoryError(
              `Reconcile failed at reversal ${row.txnNumber}: ${error instanceof Error ? error.message : "invalid reversal cost"}`,
              500
            );
          }
        }
        bucket.quantity -= row.quantity;
      }
      bucket.lastMovementAt = row.postedAt;
      if (bucket.quantity < 0) {
        throw new InventoryError(
          `Reconcile failed for ${row.itemId}/${row.warehouseId}: ledger replays to a negative balance at ${row.txnNumber}`,
          500
        );
      }
      buckets.set(key, bucket);
    }

    const existing = await tx.inventoryBalance.findMany({
      where: {
        ...(params.itemId ? { itemId: params.itemId } : {}),
        ...(params.warehouseId ? { warehouseId: params.warehouseId } : {}),
      },
    });
    const snapshots: Array<{ id: string; quantity: number; avgUnitCostMinor: number }> = [];

    for (const balance of existing) {
      const key = `${balance.itemId}__${balance.warehouseId}`;
      const bucket = buckets.get(key);
      if (bucket) {
        const updated = await tx.inventoryBalance.update({
          where: { id: balance.id },
          data: {
            quantity: bucket.quantity,
            avgUnitCostMinor: bucket.avgUnitCostMinor,
            lastMovementAt: bucket.lastMovementAt,
          },
        });
        snapshots.push({
          id: updated.id,
          quantity: updated.quantity,
          avgUnitCostMinor: updated.avgUnitCostMinor,
        });
        buckets.delete(key);
      } else {
        await tx.inventoryBalance.delete({ where: { id: balance.id } });
      }
    }

    for (const [key, bucket] of buckets) {
      const [itemId, warehouseId] = key.split("__");
      const created = await tx.inventoryBalance.create({
        data: {
          itemId,
          warehouseId,
          quantity: bucket.quantity,
          avgUnitCostMinor: bucket.avgUnitCostMinor,
          lastMovementAt: bucket.lastMovementAt,
          createdBy: sourceUserId ?? "reconcile",
        },
      });
      snapshots.push({
        id: created.id,
        quantity: created.quantity,
        avgUnitCostMinor: created.avgUnitCostMinor,
      });
    }

    if (sourceUserId) {
      await audit(
        tx,
        sourceUserId,
        "RECONCILE",
        "InventoryBalance",
        null,
        `Recomputed ${snapshots.length} balance row(s) from ledger`
      );
    }
    return snapshots;
  });
}