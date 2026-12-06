/**
 * Inventory stock-health alerts (server-aggregated — no money math in UI).
 *
 * Answers the four questions the Overview screen asks:
 *   1. What is below its reorder level right now?   (lowStock)
 *   2. What is sitting on the shelf doing nothing?  (deadStock, >90d unmoved)
 *   3. What is waiting for my approval?             (pendingAdjustments)
 *   4. What moved recently / what is the value?     (summary)
 *
 * A "never received" item (no balance row at all but a reorder level set) also
 * counts as low stock with quantity 0 — that is the most urgent case.
 */
import { db } from "@/lib/db";

const DEAD_STOCK_DAYS = 90;

export interface LowStockRow {
  itemId: string;
  itemCode: string;
  itemName: string;
  nature: string;
  useArea: string | null;
  uomCode: string | null;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  quantity: number;
  reorderLevel: number;
  /** reorderLevel − quantity (>0 means short). */
  shortfall: number;
  avgUnitCostMinor: number;
  lastMovementAt: string | null;
}

export interface DeadStockRow {
  itemId: string;
  itemCode: string;
  itemName: string;
  uomCode: string | null;
  warehouseId: string;
  warehouseCode: string;
  quantity: number;
  valueMinor: number;
  lastMovementAt: string;
  daysIdle: number;
}

export interface StockAlerts {
  summary: {
    stockValueMinor: number;
    itemsBelowReorder: number;
    pendingAdjustments: number;
    movementsThisMonth: number;
    totalItems: number;
    deadStockValueMinor: number;
  };
  lowStock: LowStockRow[];
  deadStock: DeadStockRow[];
}

export async function getStockAlerts(): Promise<StockAlerts> {
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const deadCutoff = new Date(Date.now() - DEAD_STOCK_DAYS * 24 * 60 * 60 * 1000);

  // Balances joined with the item's reorder level and UoM. Balance rows are few
  // (one per item×warehouse), so joining in memory beats N queries.
  const [balances, neverReceived, pendingCount, monthMovements, totalItems] = await Promise.all([
    db.inventoryBalance.findMany({
      select: {
        itemId: true,
        warehouseId: true,
        quantity: true,
        avgUnitCostMinor: true,
        lastMovementAt: true,
        warehouse: { select: { code: true, name: true, isActive: true } },
        item: {
          select: {
            itemCode: true,
            name: true,
            nature: true,
            useArea: true,
            isActive: true,
            reorderLevel: true,
            baseUom: { select: { code: true } },
          },
        },
      },
    }),
    // Items with a reorder level but zero balance rows anywhere → never received.
    db.inventoryItem.findMany({
      where: {
        isActive: true,
        reorderLevel: { not: null },
        balances: { none: {} },
      },
      select: {
        id: true,
        itemCode: true,
        name: true,
        nature: true,
        useArea: true,
        reorderLevel: true,
        baseUom: { select: { code: true } },
      },
    }),
    db.stockTransaction.count({ where: { type: "ADJUSTMENT", status: "DRAFT" } }),
    db.stockTransaction.count({ where: { postedAt: { gte: monthStart }, status: "POSTED" } }),
    db.inventoryItem.count({ where: { isActive: true } }),
  ]);

  let stockValueMinor = 0;
  const lowStock: LowStockRow[] = [];
  const deadStock: DeadStockRow[] = [];

  for (const b of balances) {
    stockValueMinor += Math.round(b.quantity * b.avgUnitCostMinor);
    const reorder = b.item.reorderLevel;
    if (b.item.isActive && b.warehouse.isActive && reorder != null && b.quantity <= reorder) {
      lowStock.push({
        itemId: b.itemId,
        itemCode: b.item.itemCode,
        itemName: b.item.name,
        nature: b.item.nature,
        useArea: b.item.useArea,
        uomCode: b.item.baseUom?.code ?? null,
        warehouseId: b.warehouseId,
        warehouseCode: b.warehouse.code,
        warehouseName: b.warehouse.name,
        quantity: b.quantity,
        reorderLevel: reorder,
        shortfall: Math.max(0, reorder - b.quantity),
        avgUnitCostMinor: b.avgUnitCostMinor,
        lastMovementAt: b.lastMovementAt ? new Date(b.lastMovementAt).toISOString() : null,
      });
    }
    // Dead stock: positive quantity, untouched for DEAD_STOCK_DAYS.
    if (b.quantity > 0 && b.lastMovementAt && new Date(b.lastMovementAt) < deadCutoff) {
      const daysIdle = Math.floor((Date.now() - new Date(b.lastMovementAt).getTime()) / 86_400_000);
      deadStock.push({
        itemId: b.itemId,
        itemCode: b.item.itemCode,
        itemName: b.item.name,
        uomCode: b.item.baseUom?.code ?? null,
        warehouseId: b.warehouseId,
        warehouseCode: b.warehouse.code,
        quantity: b.quantity,
        valueMinor: Math.round(b.quantity * b.avgUnitCostMinor),
        lastMovementAt: new Date(b.lastMovementAt).toISOString(),
        daysIdle,
      });
    }
  }

  // Never-received items appear as zero-quantity low stock against the main store.
  if (neverReceived.length > 0) {
    const main = await db.warehouse.findFirst({
      where: { warehouseType: "MAIN", isActive: true },
      select: { id: true, code: true, name: true },
    });
    for (const it of neverReceived) {
      lowStock.push({
        itemId: it.id,
        itemCode: it.itemCode,
        itemName: it.name,
        nature: it.nature,
        useArea: it.useArea,
        uomCode: it.baseUom?.code ?? null,
        warehouseId: main?.id ?? "",
        warehouseCode: main?.code ?? "—",
        warehouseName: main?.name ?? "No active main store",
        quantity: 0,
        reorderLevel: it.reorderLevel ?? 0,
        shortfall: it.reorderLevel ?? 0,
        avgUnitCostMinor: 0,
        lastMovementAt: null,
      });
    }
  }

  // Most urgent first: out-of-stock, then biggest relative shortfall.
  lowStock.sort((a, z) => {
    const aOut = a.quantity <= 0 ? 0 : 1;
    const zOut = z.quantity <= 0 ? 0 : 1;
    if (aOut !== zOut) return aOut - zOut;
    const ratioA = a.reorderLevel > 0 ? a.shortfall / a.reorderLevel : 0;
    const ratioZ = z.reorderLevel > 0 ? z.shortfall / z.reorderLevel : 0;
    return ratioZ - ratioA;
  });
  deadStock.sort((a, z) => z.valueMinor - a.valueMinor);

  return {
    summary: {
      stockValueMinor,
      itemsBelowReorder: lowStock.length,
      pendingAdjustments: pendingCount,
      movementsThisMonth: monthMovements,
      totalItems,
      deadStockValueMinor: deadStock.reduce((s, r) => s + r.valueMinor, 0),
    },
    lowStock,
    deadStock,
  };
}
