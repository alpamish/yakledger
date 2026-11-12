/**
 * Inventory valuation (server-aggregated, minor units — no money math in UI).
 *
 * Stock value = Σ InventoryBalance.quantity × avgUnitCostMinor. It is a company
 * ASSET and is always stated at COST — never at the sale price.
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
import { Prisma } from "@prisma/client";

export interface ValuationGroupBy {
  warehouseId?: string;
  categoryId?: string;
  useArea?: string;
  from?: string;
  to?: string;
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

/** Build the balance filter shared by every valuation query. */
function buildWhere(params: ValuationGroupBy): Prisma.InventoryBalanceWhereInput {
  const where: Prisma.InventoryBalanceWhereInput = {};
  if (params.warehouseId) where.warehouseId = params.warehouseId;

  // Item-level filters must be merged, not overwritten.
  const itemWhere: Prisma.InventoryItemWhereInput = {};
  if (params.categoryId) itemWhere.categoryId = params.categoryId;
  if (params.useArea) itemWhere.useArea = params.useArea;
  if (params.from || params.to) {
    itemWhere.stockTransactions = {
      some: {
        postedAt: {
          ...(params.from ? { gte: new Date(params.from) } : {}),
          ...(params.to ? { lte: new Date(params.to) } : {}),
        },
      },
    };
  }
  if (Object.keys(itemWhere).length > 0) where.item = itemWhere;

  return where;
}

/** Item-level rows at moving-average cost, richest form (drill-down + totals). */
async function loadItemRows(params: ValuationGroupBy): Promise<ValuationItemRow[]> {
  const rows = await db.inventoryBalance.findMany({
    where: buildWhere(params),
    select: {
      warehouseId: true,
      quantity: true,
      avgUnitCostMinor: true,
      warehouse: { select: { code: true, name: true } },
      item: {
        select: {
          id: true,
          itemCode: true,
          name: true,
          categoryId: true,
          useArea: true,
          nature: true,
          purchasePriceMinor: true,
          salePriceMinor: true,
          category: { select: { name: true } },
        },
      },
    },
    orderBy: [{ warehouseId: "asc" }, { itemId: "asc" }],
  });

  return rows
    .map((r) => ({
      itemId: r.item.id,
      itemCode: r.item.itemCode,
      itemName: r.item.name,
      categoryId: r.item.categoryId,
      categoryName: r.item.category.name,
      useArea: r.item.useArea,
      nature: r.item.nature,
      warehouseId: r.warehouseId,
      warehouseCode: r.warehouse.code,
      warehouseName: r.warehouse.name,
      quantity: r.quantity,
      avgUnitCostMinor: r.avgUnitCostMinor,
      // Money in minor units: round once, here, and nowhere else.
      valueMinor: Math.round(r.quantity * r.avgUnitCostMinor),
      purchasePriceMinor: r.item.purchasePriceMinor,
      salePriceMinor: r.item.salePriceMinor,
    }))
    .filter((r) => r.quantity !== 0);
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
