/**
 * Inventory valuation (server-aggregated, minor units — no money math in UI).
 *
 * Stock value is always stated at COST — never at the sale price. Current
 * reports use derived balances; dated snapshots replay posted ledger events.
 *
 * The recoverable side comes from machinery charge settlements (supplies only;
 * fuel is deliberately excluded — it has its own reports):
 *   recoverableMinor  = PENDING + APPLIED charges (still to be deducted)
 *   recoveredMinor    = POSTED charges (already deducted on approved claims)
 *   companyBorneMinor = cost of FREE supply issues (company absorbs it)
 *   billedMinor       = total charge of every deductible supply issue
 *   billedCostMinor   = the cost backing those charges, so the margin is real
 */
import { db } from "@/lib/db";
import { Prisma, InventoryUseArea } from "@prisma/client";
import { movingAverageUnitCost, movingAverageUnitCostAfterRemoval } from "@/lib/stock-math";

export interface ValuationGroupBy {
  warehouseId?: string;
  categoryId?: string;
  useArea?: InventoryUseArea;
  /** YYYY-MM-DD; snapshot includes movements posted through the end of this day. */
  asOf?: string;
}

export interface ValuationItemRow {
  itemId: string;
  itemCode: string;
  itemName: string;
  categoryId: string;
  categoryName: string;
  useArea: string | null;
  nature: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  quantity: number;
  avgUnitCostMinor: number;
  valueMinor: number;
  purchasePriceMinor: number | null;
  salePriceMinor: number | null;
}

export interface ValuationResult {
  totals: {
    stockValueMinor: number;
    itemCount: number;
    recoverableMinor: number;
    recoveredMinor: number;
    companyBorneMinor: number;
    billedMinor: number;
    billedCostMinor: number;
    marginMinor: number;
  };
  byWarehouse: Array<{
    warehouseId: string;
    warehouseCode: string;
    warehouseName: string;
    warehouseType: string;
    valueMinor: number;
    itemCount: number;
  }>;
  byCategory: Array<{
    categoryId: string;
    categoryCode: string;
    categoryName: string;
    valueMinor: number;
    itemCount: number;
  }>;
  items: ValuationItemRow[];
}

/** Build current-balance filters; historical snapshots replay the ledger separately. */
function buildWhere(params: ValuationGroupBy): Prisma.InventoryBalanceWhereInput {
  const where: Prisma.InventoryBalanceWhereInput = {};
  if (params.warehouseId) where.warehouseId = params.warehouseId;
  const itemWhere: Prisma.InventoryItemWhereInput = {};
  if (params.categoryId) itemWhere.categoryId = params.categoryId;
  if (params.useArea) itemWhere.useArea = params.useArea;
  if (Object.keys(itemWhere).length > 0) where.item = itemWhere;
  return where;
}

/**
 * Rebuild a point-in-time moving-average snapshot from immutable ledger events.
 * Reversed originals remain in the replay; compensating REVERSAL rows are
 * included only from their own posting time.
 */
async function loadHistoricalItemRows(params: ValuationGroupBy): Promise<ValuationItemRow[]> {
  const asOf = params.asOf!;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error("Invalid valuation as-of date");
  const cutoff = new Date(`${asOf}T00:00:00.000Z`);
  if (Number.isNaN(cutoff.getTime()) || cutoff.toISOString().slice(0, 10) !== asOf) throw new Error("Invalid valuation as-of date");
  cutoff.setUTCHours(23, 59, 59, 999);
  const itemWhere: Prisma.InventoryItemWhereInput = {};
  if (params.categoryId) itemWhere.categoryId = params.categoryId;
  if (params.useArea) itemWhere.useArea = params.useArea;
  const movements = await db.stockTransaction.findMany({
    where: {
      postedAt: { lte: cutoff },
      status: { in: ["POSTED", "REVERSED"] },
      ...(params.warehouseId ? { warehouseId: params.warehouseId } : {}),
      item: itemWhere,
    },
    select: {
      itemId: true, warehouseId: true, quantity: true, direction: true, type: true,
      unitCostMinor: true, txnNumber: true,
      item: { select: {
        id: true, itemCode: true, name: true, categoryId: true, useArea: true,
        nature: true, purchasePriceMinor: true, salePriceMinor: true,
        category: { select: { name: true } },
      } },
      warehouse: { select: { id: true, code: true, name: true } },
    },
    orderBy: [{ postedAt: "asc" }, { txnNumber: "asc" }],
  });
  type Bucket = { quantity: number; avgUnitCostMinor: number; item: typeof movements[number]["item"]; warehouse: typeof movements[number]["warehouse"] };
  const buckets = new Map<string, Bucket>();
  for (const movement of movements) {
    const key = `${movement.itemId}::${movement.warehouseId}`;
    const bucket = buckets.get(key) ?? { quantity: 0, avgUnitCostMinor: 0, item: movement.item, warehouse: movement.warehouse };
    if (movement.direction === 1) {
      if (movement.unitCostMinor != null) bucket.avgUnitCostMinor = movingAverageUnitCost(bucket.quantity, bucket.avgUnitCostMinor, movement.quantity, movement.unitCostMinor);
      bucket.quantity += movement.quantity;
    } else {
      if (movement.type === "REVERSAL" && movement.unitCostMinor != null) {
        try {
          bucket.avgUnitCostMinor = movingAverageUnitCostAfterRemoval(
            bucket.quantity,
            bucket.avgUnitCostMinor,
            movement.quantity,
            movement.unitCostMinor
          );
        } catch (error) {
          throw new Error(
            `Historical reversal valuation failed at ${movement.txnNumber}: ${error instanceof Error ? error.message : "invalid cost"}`
          );
        }
      }
      bucket.quantity -= movement.quantity;
    }
    if (bucket.quantity < -0.000001) throw new Error(`Historical stock became negative at ${movement.txnNumber}`);
    buckets.set(key, bucket);
  }
  return Array.from(buckets.values())
    .filter((bucket) => Math.abs(bucket.quantity) >= 0.000001)
    .map((bucket) => ({
      itemId: bucket.item.id, itemCode: bucket.item.itemCode, itemName: bucket.item.name,
      categoryId: bucket.item.categoryId, categoryName: bucket.item.category.name,
      useArea: bucket.item.useArea, nature: bucket.item.nature,
      warehouseId: bucket.warehouse.id, warehouseCode: bucket.warehouse.code, warehouseName: bucket.warehouse.name,
      quantity: bucket.quantity, avgUnitCostMinor: bucket.avgUnitCostMinor,
      valueMinor: Math.round(bucket.quantity * bucket.avgUnitCostMinor),
      purchasePriceMinor: bucket.item.purchasePriceMinor, salePriceMinor: bucket.item.salePriceMinor,
    }))
    .sort((left, right) => left.warehouseId.localeCompare(right.warehouseId) || left.itemId.localeCompare(right.itemId));
}

/** Item-level rows at moving-average cost, for current or historical valuation. */
async function loadItemRows(params: ValuationGroupBy): Promise<ValuationItemRow[]> {
  if (params.asOf) return loadHistoricalItemRows(params);
  const rows = await db.inventoryBalance.findMany({
    where: buildWhere(params),
    select: {
      warehouseId: true, quantity: true, avgUnitCostMinor: true,
      warehouse: { select: { code: true, name: true } },
      item: { select: {
        id: true, itemCode: true, name: true, categoryId: true, useArea: true,
        nature: true, purchasePriceMinor: true, salePriceMinor: true,
        category: { select: { name: true } },
      } },
    },
    orderBy: [{ warehouseId: "asc" }, { itemId: "asc" }],
  });
  return rows.map((r) => ({
    itemId: r.item.id, itemCode: r.item.itemCode, itemName: r.item.name,
    categoryId: r.item.categoryId, categoryName: r.item.category.name,
    useArea: r.item.useArea, nature: r.item.nature,
    warehouseId: r.warehouseId, warehouseCode: r.warehouse.code, warehouseName: r.warehouse.name,
    quantity: r.quantity, avgUnitCostMinor: r.avgUnitCostMinor,
    valueMinor: Math.round(r.quantity * r.avgUnitCostMinor),
    purchasePriceMinor: r.item.purchasePriceMinor, salePriceMinor: r.item.salePriceMinor,
  })).filter((r) => r.quantity !== 0);
}
/**
 * Aggregate valuation by warehouse and category. Everything is computed from
 * the same item rows so the parts always sum back to the total.
 */
export async function aggregateValuation(params: ValuationGroupBy): Promise<{
  stockValueMinor: number;
  itemCount: number;
  warehouses: Array<{
    warehouseId: string;
    warehouseCode: string;
    warehouseName: string;
    warehouseType: string;
    valueMinor: number;
    itemCount: number;
  }>;
  categories: Array<{
    categoryId: string;
    categoryCode: string;
    categoryName: string;
    valueMinor: number;
    itemCount: number;
  }>;
  items: ValuationItemRow[];
}> {
  const items = await loadItemRows(params);

  const warehouseAgg = new Map<string, { valueMinor: number; itemCount: number }>();
  const categoryAgg = new Map<string, { valueMinor: number; itemCount: number }>();
  let stockValueMinor = 0;

  for (const it of items) {
    stockValueMinor += it.valueMinor;

    const w = warehouseAgg.get(it.warehouseId) ?? { valueMinor: 0, itemCount: 0 };
    w.valueMinor += it.valueMinor;
    w.itemCount += 1;
    warehouseAgg.set(it.warehouseId, w);

    const c = categoryAgg.get(it.categoryId) ?? { valueMinor: 0, itemCount: 0 };
    c.valueMinor += it.valueMinor;
    c.itemCount += 1;
    categoryAgg.set(it.categoryId, c);
  }

  const warehouseIds = Array.from(warehouseAgg.keys());
  const categoryIds = Array.from(categoryAgg.keys());

  type WarehouseRow = { id: string; code: string; name: string; warehouseType: string };
  type CategoryRow = { id: string; code: string; name: string };

  const [warehouseRows, categoryRows] = await Promise.all([
    (warehouseIds.length
      ? db.warehouse.findMany({
          where: { id: { in: warehouseIds } },
          select: { id: true, code: true, name: true, warehouseType: true },
        })
      : Promise.resolve([])) as Promise<WarehouseRow[]>,
    (categoryIds.length
      ? db.inventoryCategory.findMany({
          where: { id: { in: categoryIds } },
          select: { id: true, code: true, name: true },
        })
      : Promise.resolve([])) as Promise<CategoryRow[]>,
  ]);

  const warehouseById = new Map(warehouseRows.map((w) => [w.id, w]));
  const categoryById = new Map(categoryRows.map((c) => [c.id, c]));

  return {
    stockValueMinor,
    itemCount: items.length,
    warehouses: Array.from(warehouseAgg.entries())
      .map(([warehouseId, agg]) => {
        const row = warehouseById.get(warehouseId);
        return {
          warehouseId,
          warehouseCode: row?.code ?? "",
          warehouseName: row?.name ?? "",
          warehouseType: row?.warehouseType ?? "",
          valueMinor: agg.valueMinor,
          itemCount: agg.itemCount,
        };
      })
      .sort((a, b) => b.valueMinor - a.valueMinor),
    categories: Array.from(categoryAgg.entries())
      .map(([categoryId, agg]) => {
        const row = categoryById.get(categoryId);
        return {
          categoryId,
          categoryCode: row?.code ?? "",
          categoryName: row?.name ?? "",
          valueMinor: agg.valueMinor,
          itemCount: agg.itemCount,
        };
      })
      .sort((a, b) => b.valueMinor - a.valueMinor),
    items,
  };
}

/** Paginated item drill-down (used by the items grid / exports). */
export async function listValuationItems(
  params: ValuationGroupBy & { page?: number; pageSize?: number }
): Promise<{ data: ValuationItemRow[]; total: number }> {
  const rows = await loadItemRows(params);
  const pageSize = Math.min(200, Math.max(1, params.pageSize ?? 50));
  const page = Math.max(1, params.page ?? 1);
  return {
    data: rows.slice((page - 1) * pageSize, page * pageSize),
    total: rows.length,
  };
}

/**
 * Recoverability & billed-vs-cost summary (settlement-driven, supplies only).
 */
export async function settlementRecoverability(): Promise<{
  pendingMinor: number;
  appliedMinor: number;
  postedMinor: number;
  totalRecoverable: number;
  totalRecovered: number;
  totalBilled: number;
  billedCostMinor: number;
  marginMinor: number;
  companyBorneFreeIssuesMinor: number;
}> {
  const [settled, freeIssues, deductibleIssues] = await Promise.all([
    db.supplySettlement.groupBy({
      by: ["status"],
      where: { sourceType: "SUPPLY" },
      _sum: { amountMinor: true },
    }),
    db.machinerySupply.aggregate({
      where: { settlementMethod: "FREE_COMPANY_SUPPLIED", status: "ACTIVE" },
      _sum: { totalCostMinor: true },
    }),
    db.machinerySupply.aggregate({
      where: { settlementMethod: "DEDUCT_FROM_CONTRACTOR", status: "ACTIVE" },
      _sum: { totalCostMinor: true },
    }),
  ]);

  const byStatus = new Map<string, number>();
  for (const s of settled) {
    byStatus.set(s.status, s._sum?.amountMinor ?? 0);
  }

  const pendingMinor = byStatus.get("PENDING") ?? 0;
  const appliedMinor = byStatus.get("APPLIED") ?? 0;
  const postedMinor = byStatus.get("POSTED") ?? 0;
  const totalBilled = pendingMinor + appliedMinor + postedMinor;
  const billedCostMinor = deductibleIssues._sum?.totalCostMinor ?? 0;

  return {
    pendingMinor,
    appliedMinor,
    postedMinor,
    // Not yet deducted from the contractor.
    totalRecoverable: pendingMinor + appliedMinor,
    totalRecovered: postedMinor,
    totalBilled,
    billedCostMinor,
    marginMinor: totalBilled - billedCostMinor,
    companyBorneFreeIssuesMinor: freeIssues._sum?.totalCostMinor ?? 0,
  };
}

export async function getValuation(params: ValuationGroupBy): Promise<ValuationResult> {
  const [agg, recover] = await Promise.all([
    aggregateValuation(params),
    settlementRecoverability(),
  ]);

  return {
    totals: {
      stockValueMinor: agg.stockValueMinor,
      itemCount: agg.itemCount,
      recoverableMinor: recover.totalRecoverable,
      recoveredMinor: recover.totalRecovered,
      companyBorneMinor: recover.companyBorneFreeIssuesMinor,
      billedMinor: recover.totalBilled,
      billedCostMinor: recover.billedCostMinor,
      marginMinor: recover.marginMinor,
    },
    byWarehouse: agg.warehouses,
    byCategory: agg.categories,
    items: agg.items,
  };
}
