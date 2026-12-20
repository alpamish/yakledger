/**
 * Reconcile inventory balances from the stock ledger (ops tool, Phase 2).
 *
 * Rebuilds InventoryBalance rows from StockTransaction history — use it after
 * manual DB surgeries, version upgrades, or when the "Reconcile from ledger"
 * button in the UI reports drift. Filters are optional; run scoped when you
 * suspect one item/warehouse, run unscoped for a full pass.
 *
 *   DATABASE_URL="file:./db/custom.db" bunx tsx scripts/reconcile-inventory.ts [--item=ITM-00001] [--warehouse=WH-00001] [--apply --actor=USER_ID]
 *
 * Read-only unless you pass --apply; by default it DRY-RUNs, comparing the
 * ledger-derived balances against the stored derived rows and printing diffs.
 */
import "dotenv/config";
import { db } from "../src/lib/db";
import { PrismaClient } from "@prisma/client";
import { recomputeBalances } from "../src/services/stock-transaction.service";
import { movingAverageUnitCost, movingAverageUnitCostAfterRemoval } from "../src/lib/stock-math";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const itemArg = args.find((a) => a.startsWith("--item="))?.slice(7);
const whArg = args.find((a) => a.startsWith("--warehouse="))?.slice(12);
const actorArg = args.find((a) => a.startsWith("--actor="))?.slice(8);

const readOnly = new PrismaClient();

async function main() {
  const selectedItem = itemArg
    ? await db.inventoryItem.findUnique({ where: { itemCode: itemArg }, select: { id: true } })
    : null;
  if (itemArg && !selectedItem) throw new Error(`Unknown inventory item code: ${itemArg}`);

  const selectedWarehouse = whArg
    ? await db.warehouse.findUnique({ where: { code: whArg }, select: { id: true } })
    : null;
  if (whArg && !selectedWarehouse) throw new Error(`Unknown warehouse code: ${whArg}`);

  const where = {
    ...(itemArg ? { item: { itemCode: itemArg } } : {}),
    ...(whArg ? { warehouse: { code: whArg } } : {}),
  };

  const stored = await readOnly.inventoryBalance.findMany({
    where,
    include: {
      item: { select: { itemCode: true, name: true } },
      warehouse: { select: { code: true } },
    },
  });
  await readOnly.$disconnect();

  // Derive the expected balances in memory (dry-run replay).
  const rows = await db.stockTransaction.findMany({
    where: {
      status: { in: ["POSTED", "REVERSED"] },
      ...(itemArg ? { item: { itemCode: itemArg } } : {}),
      ...(whArg ? { warehouse: { code: whArg } } : {}),
    },
    orderBy: [{ postedAt: "asc" }, { txnNumber: "asc" }],
    include: {
      item: { select: { itemCode: true, name: true } },
      warehouse: { select: { code: true } },
    },
  });

  const derived = new Map<string, { quantity: number; avgUnitCostMinor: number; key: string }>();
  for (const r of rows) {
    const key = `${r.itemId}|${r.warehouseId}`;
    const b = derived.get(key) ?? { quantity: 0, avgUnitCostMinor: 0, key };
    if (r.direction === 1) {
      if (r.unitCostMinor != null) {
        b.avgUnitCostMinor = movingAverageUnitCost(
          b.quantity,
          b.avgUnitCostMinor,
          r.quantity,
          r.unitCostMinor
        );
      }
      b.quantity += r.quantity;
    } else {
      if (r.type === "REVERSAL" && r.unitCostMinor != null) {
        b.avgUnitCostMinor = movingAverageUnitCostAfterRemoval(
          b.quantity,
          b.avgUnitCostMinor,
          r.quantity,
          r.unitCostMinor
        );
      }
      b.quantity -= r.quantity;
    }
    if (b.quantity < 0) {
      throw new Error(`Ledger replays to a negative balance for ${r.itemId}/${r.warehouseId} at ${r.txnNumber}`);
    }
    derived.set(key, b);
  }

  const storedMap = new Map(stored.map((s) => [`${s.itemId}|${s.warehouseId}`, s]));
  const drifts: string[] = [];
  for (const [key, b] of derived) {
    const s = storedMap.get(key);
    const storedQty = s?.quantity ?? 0;
    const storedAvg = s?.avgUnitCostMinor ?? 0;
    if (Math.abs(storedQty - b.quantity) > 1e-9 || storedAvg !== Math.round(b.avgUnitCostMinor)) {
      const [itemId, warehouseId] = key.split("|");
      const item = rows.find((r) => r.itemId === itemId)?.item.itemCode ?? itemId;
      const wh = rows.find((r) => r.warehouseId === warehouseId)?.warehouse.code ?? warehouseId;
      drifts.push(
        `${item} @ ${wh}: stored ${storedQty} (avg ${storedAvg}) vs ledger ${b.quantity} (avg ${Math.round(b.avgUnitCostMinor)})`
      );
    }
  }
  for (const s of stored) {
    const key = `${s.itemId}|${s.warehouseId}`;
    if (!derived.has(key) && storedMap.get(key)?.quantity !== 0) {
      drifts.push(`${s.item.itemCode} @ ${s.warehouse.code}: stored ${s.quantity} but no ledger rows (should be empty/0)`);
    }
  }

  if (drifts.length === 0) {
    console.log("No drift — balances match the ledger.");
    await db.$disconnect();
    return;
  }
  console.log(`Drift detected in ${drifts.length} balance row(s):`);
  for (const d of drifts) console.log("  -", d);

  if (!apply) {
    console.log("DRY-RUN only. Re-run with --apply to rebuild the drifted rows from the ledger.");
    await db.$disconnect();
    return;
  }

  if (!actorArg) {
    console.error("Applying reconciliation requires --actor=<existing user ID> for the audit entry.");
    await db.$disconnect();
    process.exit(1);
  }
  const actor = await db.user.findUnique({ where: { id: actorArg }, select: { id: true } });
  if (!actor) {
    console.error(`Actor ${actorArg} does not exist. Supply an existing user ID with --actor.`);
    await db.$disconnect();
    process.exit(1);
  }
  const result = await recomputeBalances(
    { itemId: selectedItem?.id, warehouseId: selectedWarehouse?.id },
    actor.id
  );
  console.log(`Recomputed ${result.length} balance row(s) from the ledger.`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error("Reconcile failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
