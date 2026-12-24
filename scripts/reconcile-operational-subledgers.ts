import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { assertSelectOnlyRole, getReadOnlyDatabaseUrl } from "../src/lib/postgres-read-only";
import { reconcileOperationalSubledgers } from "../src/services/operational-reconciliation.service";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.includes("--apply")) {
  throw new Error("This diagnostic is read-only and does not support --apply.");
}
const employeeId = args.find((arg) => arg.startsWith("--employee="))?.slice("--employee=".length);
const contractorId = args.find((arg) => arg.startsWith("--contractor="))?.slice("--contractor=".length);
const unknownArgs = args.filter(
  (arg) => !arg.startsWith("--employee=") && !arg.startsWith("--contractor=")
);
if (unknownArgs.length) {
  throw new Error(`Unknown arguments: ${unknownArgs.join(", ")}`);
}

const databaseUrl = getReadOnlyDatabaseUrl();
const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

async function main() {
  const findings = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
    await assertSelectOnlyRole(tx);
    return reconcileOperationalSubledgers(tx, { employeeId, contractorId });
  }, { maxWait: 10_000, timeout: 300_000 });

  console.log(
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        scope: { employeeId: employeeId ?? "all", contractorId: contractorId ?? "all" },
        findingCount: findings.length,
        findings,
      },
      null,
      2
    )
  );
  if (findings.length) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
