/**
 * Inventory master-data service (Phase 1).
 *
 * All InventoryItem / InventoryCategory / Warehouse / UnitOfMeasure mutations
 * and business-rule checks live here — API routes stay thin wrappers.
 *
 * Business rules:
 * - Business numbers (ITM-#####, WH-#####, CAT-#####, or caller codes) come
 *   from the shared `Sequence` table, computed inside the caller's transaction.
 * - A new item inherits its category's nature/tracking/treatment defaults but
 *   may override them (independent dimensions — plan §3).
 * - Master data is never hard-deleted once referenced by items: categories,
 *   warehouses, and units are deactivated instead.
 * - Audit reporting joins through AuditLog.
 */
import { Prisma } from "@prisma/client";
import { prismaErrorCode } from "@/lib/prisma-errors";
import { db } from "@/lib/db";
import type {
  InventoryCategoryInput,
  InventoryItemInput,
  UnitOfMeasureInput,
  WarehouseInput,
} from "@/lib/validation/inventory";
import {
  INVENTORY_NATURES,
  INVENTORY_TRACKING_METHODS,
  ACCOUNTING_TREATMENTS,
} from "@/lib/inventory-constants";
import { generateBusinessNumber } from "@/lib/business-number";
import {
  ITEM_NUMBER,
  WAREHOUSE_NUMBER,
  CATEGORY_NUMBER,
} from "@/lib/inventory-number";


export class InventoryError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400
  ) {
    super(message);
    this.name = "InventoryError";
  }
}

/**
 * A billable item must carry BOTH a purchase price and a sale price (> 0).
 * Shared by create/update so direct service calls enforce the same rule as the
 * Zod schema.
 */
function assertBillingPrices(
  isBillable: boolean,
  purchasePriceMinor: number | null | undefined,
  salePriceMinor: number | null | undefined
): void {
  if (!isBillable) return;
  if (!purchasePriceMinor || purchasePriceMinor <= 0) {
    throw new InventoryError("Purchase price is required for a billable item", 400);
  }
  if (!salePriceMinor || salePriceMinor <= 0) {
    throw new InventoryError("Sale price is required for a billable item", 400);
  }
}

/** Classify unexpected Prisma errors (unique constraints, FK violations). */
function rethrowKnownPrismaErrors(error: unknown, fallbackMessage: string): never {
  if (error instanceof InventoryError) throw error;
  const code = prismaErrorCode(error);
  if (code === "P2002") {
    throw new InventoryError(`${fallbackMessage}: value already exists`, 409);
  }
  if (code === "P2003") {
    throw new InventoryError(`${fallbackMessage}: referenced record is still in use`, 409);
  }
  throw error instanceof Error ? error : new Error(String(error));
}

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

// ── Units of measure ─────────────────────────────────────────────────────────

export async function createUnit(input: UnitOfMeasureInput, code: string | undefined, userId: string) {
  return db.$transaction(async (tx) => {
    const created = await tx.unitOfMeasure.create({
      data: {
        code: code ?? (await generateBusinessNumber(tx, {
          prefix: "UOM",
          sequenceName: "unitOfMeasureNumber",
          modelKey: "unitOfMeasure",
          column: "code",
        })),
        name: input.name,
        precision: input.precision,
        isActive: input.isActive,
        createdBy: userId,
      },
    });
    await audit(tx, userId, "CREATE", "UnitOfMeasure", created.id, `Created unit ${created.code} (${created.name})`);
    return created;
  }).catch((e) => rethrowKnownPrismaErrors(e, "Unit code conflict"));
}

export async function updateUnit(id: string, input: Partial<UnitOfMeasureInput>, userId: string) {
  return db.$transaction(async (tx) => {
    const existing = await tx.unitOfMeasure.findUnique({ where: { id } });
    if (!existing) throw new InventoryError("Unit of measure not found", 404);
    if (existing.code !== input.code && input.code !== undefined) {
      throw new InventoryError("Unit code cannot be changed", 400);
    }
    const updated = await tx.unitOfMeasure.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.precision !== undefined ? { precision: input.precision } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    });
    await audit(tx, userId, "UPDATE", "UnitOfMeasure", id, `Updated unit ${updated.code}`);
    return updated;
  }).catch((e) => rethrowKnownPrismaErrors(e, "Unit update failed"));
}

// ── Categories ───────────────────────────────────────────────────────────────

export async function createCategory(input: InventoryCategoryInput, code: string | undefined, userId: string) {
  return db.$transaction(async (tx) => {
    if (input.parentId) {
      const parent = await tx.inventoryCategory.findUnique({ where: { id: input.parentId } });
      if (!parent) throw new InventoryError("Parent category not found", 404);
    }
    const created = await tx.inventoryCategory.create({
      data: {
        code: code ?? (await generateBusinessNumber(tx, CATEGORY_NUMBER)),
        name: input.name,
        parentId: input.parentId ?? null,
        defaultNature: input.defaultNature ?? null,
        defaultTrackingMethod: input.defaultTrackingMethod ?? null,
        defaultAccountingTreatment: input.defaultAccountingTreatment ?? null,
        sortOrder: input.sortOrder,
        isActive: input.isActive,
        createdBy: userId,
      },
    });
    await audit(tx, userId, "CREATE", "InventoryCategory", created.id, `Created category ${created.code} (${created.name})`);
    return created;
  }).catch((e) => rethrowKnownPrismaErrors(e, "Category creation failed"));
}

export async function updateCategory(id: string, input: Partial<InventoryCategoryInput>, userId: string) {
  return db.$transaction(async (tx) => {
    const existing = await tx.inventoryCategory.findUnique({ where: { id } });
    if (!existing) throw new InventoryError("Category not found", 404);
    if (input.parentId) {
      if (input.parentId === id) throw new InventoryError("A category cannot be its own parent", 400);
      // Guard against cycles by walking up the tree from the new parent.
      let cursorId: string | null = input.parentId;
      while (cursorId) {
        if (cursorId === id) throw new InventoryError("Moving this category would create a cycle", 400);
        const cursor = await tx.inventoryCategory.findUnique({ where: { id: cursorId }, select: { parentId: true } });
        cursorId = cursor?.parentId ?? null;
      }
    }
    const updated = await tx.inventoryCategory.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.parentId !== undefined ? { parentId: input.parentId ?? null } : {}),
        ...(input.defaultNature !== undefined ? { defaultNature: input.defaultNature } : {}),
        ...(input.defaultTrackingMethod !== undefined ? { defaultTrackingMethod: input.defaultTrackingMethod } : {}),
        ...(input.defaultAccountingTreatment !== undefined ? { defaultAccountingTreatment: input.defaultAccountingTreatment } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    });
    await audit(tx, userId, "UPDATE", "InventoryCategory", id, `Updated category ${updated.code}`);
    return updated;
  }).catch((e) => rethrowKnownPrismaErrors(e, "Category update failed"));
}

// ── Warehouses ───────────────────────────────────────────────────────────────

export async function createWarehouse(input: WarehouseInput, code: string | undefined, userId: string) {
  return db.$transaction(async (tx) => {
    const created = await tx.warehouse.create({
      data: {
        code: code ?? (await generateBusinessNumber(tx, WAREHOUSE_NUMBER)),
        name: input.name,
        warehouseType: input.warehouseType,
        location: input.location ?? null,
        projectName: input.projectName ?? null,
        isActive: input.isActive,
        createdBy: userId,
      },
    });
    await audit(tx, userId, "CREATE", "Warehouse", created.id, `Created warehouse ${created.code} (${created.name})`);
    return created;
  }).catch((e) => rethrowKnownPrismaErrors(e, "Warehouse creation failed"));
}

export async function updateWarehouse(id: string, input: Partial<WarehouseInput>, userId: string) {
  return db.$transaction(async (tx) => {
    const existing = await tx.warehouse.findUnique({ where: { id } });
    if (!existing) throw new InventoryError("Warehouse not found", 404);
    if (input.warehouseType && input.warehouseType !== existing.warehouseType) {
      throw new InventoryError("Warehouse type cannot be changed after creation", 400);
    }
    const updated = await tx.warehouse.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.location !== undefined ? { location: input.location ?? null } : {}),
        ...(input.projectName !== undefined ? { projectName: input.projectName ?? null } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    });
    await audit(tx, userId, "UPDATE", "Warehouse", id, `Updated warehouse ${updated.code}`);
    return updated;
  }).catch((e) => rethrowKnownPrismaErrors(e, "Warehouse update failed"));
}

// ── Items ────────────────────────────────────────────────────────────────────

export async function createItem(input: InventoryItemInput, itemCode: string | undefined, userId: string) {
  const invalidNature = !INVENTORY_NATURES.includes(input.nature as never);
  const invalidTracking = !INVENTORY_TRACKING_METHODS.includes(input.trackingMethod as never);
  const invalidTreatment = !ACCOUNTING_TREATMENTS.includes(input.accountingTreatment as never);
  if (invalidNature || invalidTracking || invalidTreatment) {
    throw new InventoryError("Invalid nature, tracking method, or accounting treatment", 400);
  }
  assertBillingPrices(input.isBillable, input.purchasePriceMinor ?? null, input.salePriceMinor ?? null);

  return db.$transaction(async (tx) => {
    const category = await tx.inventoryCategory.findUnique({ where: { id: input.categoryId } });
    if (!category) throw new InventoryError("Category not found", 404);
    if (!category.isActive) throw new InventoryError("Category is inactive", 400);
    const uom = await tx.unitOfMeasure.findUnique({ where: { id: input.baseUomId } });
    if (!uom) throw new InventoryError("Unit of measure not found", 404);
    if (!uom.isActive) throw new InventoryError("Unit of measure is inactive", 400);

    const created = await tx.inventoryItem.create({
      data: {
        itemCode: itemCode ?? (await generateBusinessNumber(tx, ITEM_NUMBER)),
        name: input.name,
        description: input.description ?? null,
        categoryId: input.categoryId,
        nature: input.nature,
        trackingMethod: input.trackingMethod,
        accountingTreatment: input.accountingTreatment,
        baseUomId: input.baseUomId,
        useArea: input.useArea ?? null,
        brand: input.brand ?? null,
        partNumber: input.partNumber ?? null,
        oilSpec: input.oilSpec ?? null,
        filterType: input.filterType ?? null,
        reorderLevel: input.reorderLevel ?? null,
        isBillable: input.isBillable,
        purchasePriceMinor: input.purchasePriceMinor ?? null,
        salePriceMinor: input.salePriceMinor ?? null,
        defaultSettlementMethod: input.defaultSettlementMethod,
        isActive: input.isActive,
        createdBy: userId,
      },
      include: {
        category: true,
        baseUom: true,
      },
    });
    await audit(tx, userId, "CREATE", "InventoryItem", created.id, `Created item ${created.itemCode} (${created.name})`);
    return created;
  }).catch((e) => rethrowKnownPrismaErrors(e, "Item creation failed"));
}

export async function updateItem(id: string, input: Partial<InventoryItemInput>, userId: string) {
  return db.$transaction(async (tx) => {
    const existing = await tx.inventoryItem.findUnique({ where: { id } });
    if (!existing) throw new InventoryError("Item not found", 404);

    assertBillingPrices(
      input.isBillable ?? existing.isBillable,
      input.purchasePriceMinor !== undefined ? input.purchasePriceMinor : existing.purchasePriceMinor,
      input.salePriceMinor !== undefined ? input.salePriceMinor : existing.salePriceMinor
    );

    if (input.categoryId && input.categoryId !== existing.categoryId) {
      const category = await tx.inventoryCategory.findUnique({ where: { id: input.categoryId } });
      if (!category) throw new InventoryError("Category not found", 404);
    }
    if (input.baseUomId && input.baseUomId !== existing.baseUomId) {
      // Changing the base unit after the item has stock would mix quantities
      // measured in different units — forbid it. The stock ledger (Phase 2)
      // adds `tx.stockTransaction`; while it does not exist on the client yet
      // this is a no-op, and the guard activates automatically afterwards.
      const txWithLedger = tx as unknown as {
        stockTransaction?: { count: (a: { where: { itemId: string } }) => Promise<number> };
      };
      const transactionCount = (await txWithLedger.stockTransaction?.count({ where: { itemId: id } }).catch(() => 0)) ?? 0;
      if (transactionCount > 0) {
        throw new InventoryError("Base unit cannot be changed after transactions exist", 409);
      }
    }

    const updated = await tx.inventoryItem.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description ?? null } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.nature !== undefined ? { nature: input.nature } : {}),
        ...(input.trackingMethod !== undefined ? { trackingMethod: input.trackingMethod } : {}),
        ...(input.accountingTreatment !== undefined ? { accountingTreatment: input.accountingTreatment } : {}),
        ...(input.baseUomId !== undefined ? { baseUomId: input.baseUomId } : {}),
        ...(input.useArea !== undefined ? { useArea: input.useArea ?? null } : {}),
        ...(input.brand !== undefined ? { brand: input.brand ?? null } : {}),
        ...(input.partNumber !== undefined ? { partNumber: input.partNumber ?? null } : {}),
        ...(input.oilSpec !== undefined ? { oilSpec: input.oilSpec ?? null } : {}),
        ...(input.filterType !== undefined ? { filterType: input.filterType ?? null } : {}),
        ...(input.reorderLevel !== undefined ? { reorderLevel: input.reorderLevel ?? null } : {}),
        ...(input.isBillable !== undefined ? { isBillable: input.isBillable } : {}),
        ...(input.purchasePriceMinor !== undefined ? { purchasePriceMinor: input.purchasePriceMinor ?? null } : {}),
        ...(input.salePriceMinor !== undefined ? { salePriceMinor: input.salePriceMinor ?? null } : {}),
        ...(input.defaultSettlementMethod !== undefined
          ? { defaultSettlementMethod: input.defaultSettlementMethod }
          : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
      include: { category: true, baseUom: true },
    });
    await audit(tx, userId, "UPDATE", "InventoryItem", id, `Updated item ${updated.itemCode}`);
    return updated;
  }).catch((e) => rethrowKnownPrismaErrors(e, "Item update failed"));
}
