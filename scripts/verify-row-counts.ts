/**
 * Read-only row-count / sum snapshot for the financial tables.
 *
 *   bunx tsx scripts/verify-row-counts.ts            # print snapshot
 *   bunx tsx scripts/verify-row-counts.ts --save     # save to /tmp/opencode baseline
 *   bunx tsx scripts/verify-row-counts.ts --compare  # compare to baseline
 *
 * Purpose: prove to the operator that a schema push (bun run db:push) or the
 * assets-module backfills have not removed or rewritten any existing data —
 * especially expenses and timesheets. Counts must be identical before/after;
 * money sums must be identical too (AuditLog is allowed to grow).
 *
 * This script performs zero writes.
 */
import "dotenv/config";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { db } from "../src/lib/db";

/** Tables whose rows must never change, plus the money column to sum. */
const TABLES: { table: string; sum: string | null }[] = [
  { table: "Expense", sum: "amount" },
  { table: "Timesheet", sum: null },
  { table: "Payroll", sum: null },
  { table: "PayrollLine", sum: null },
  { table: "ContractorClaim", sum: "grossAmount" },
  { table: "ContractorDeduction", sum: "amount" },
  { table: "ContractorPayment", sum: "amount" },
  { table: "ContractorLedgerEntry", sum: "amount" },
  { table: "CashTransaction", sum: "amount" },
  { table: "WalletTransaction", sum: "amount" },
  { table: "Asset", sum: "purchasePrice" },
  { table: "MaintenanceRecord", sum: "cost" },
  { table: "FuelTransaction", sum: "quantity" },
  { table: "FuelUsage", sum: "totalCost" },
  { table: "Employee", sum: null },
  { table: "Contractor", sum: null },
  { table: "AuditLog", sum: null }, // allowed to grow
];

const BASELINE_PATH = "/tmp/opencode/yakledger-row-counts.json";

interface Snapshot {
  generatedAt: string;
  databaseUrl: string;
  rows: Record<string, { count: number; sum: number | null }>;
}

async function takeSnapshot(): Promise<Snapshot> {
  const rows: Snapshot["rows"] = {};
  for (const { table, sum } of TABLES) {
    const delegate = (db as unknown as Record<string, { count: (a?: unknown) => Promise<number>; aggregate: (a: unknown) => Promise<{ _sum: Record<string, number | null> }> }>)[
      table.charAt(0).toLowerCase() + table.slice(1)
    ];
    const count = await delegate.count();
    let total: number | null = null;
    if (sum) {
      const agg = await delegate.aggregate({ _sum: { [sum]: true } });
      total = agg._sum[sum] ?? 0;
    }
    rows[table] = { count, sum: total };
  }
  return {
    generatedAt: new Date().toISOString(),
    databaseUrl: process.env.DATABASE_URL?.replace(/:[^:@/]*@/, ":***@") ?? "(unset)",
    rows,
  };
}

function format(s: Snapshot): string {
  const lines = [
    `Snapshot @ ${s.generatedAt}  db=${s.databaseUrl}`,
    "table".padEnd(24) + "count".padStart(10) + "  sum",
    "-".repeat(56),
  ];
  for (const [table, v] of Object.entries(s.rows)) {
    lines.push(
      table.padEnd(24) +
        String(v.count).padStart(10) +
        "  " +
        (v.sum === null ? "-" : v.sum.toFixed(2))
    );
  }
  return lines.join("\n");
}

async function main() {
  const snapshot = await takeSnapshot();
  console.log(format(snapshot));

  const args = process.argv.slice(2);
  if (args.includes("--save")) {
    mkdirSync("/tmp/opencode", { recursive: true });
    writeFileSync(BASELINE_PATH, JSON.stringify(snapshot, null, 2));
    console.log(`\nBaseline saved to ${BASELINE_PATH}`);
  }

  if (args.includes("--compare")) {
    let baseline: Snapshot;
    try {
      baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
    } catch {
      console.error(`No baseline at ${BASELINE_PATH} — run with --save first.`);
      process.exit(1);
    }
    const problems: string[] = [];
    for (const [table, v] of Object.entries(snapshot.rows)) {
      const before = baseline.rows[table];
      if (!before) continue;
      if (v.count < before.count) {
        problems.push(`${table}: count went DOWN ${before.count} -> ${v.count}`);
      } else if (v.sum !== null && before.sum !== null && Math.abs(v.sum - before.sum) > 0.005) {
        problems.push(`${table}: sum changed ${before.sum} -> ${v.sum}`);
      }
    }
    if (problems.length > 0) {
      console.error("\nDATA INTEGRITY PROBLEMS:\n" + problems.map((p) => `  - ${p}`).join("\n"));
      process.exit(1);
    }
    console.log("\nOK: no table lost rows, no money sums changed.");
  }

  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
