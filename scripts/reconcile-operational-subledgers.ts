import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import type { Prisma } from "@prisma/client";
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

const databaseUrl = process.env.READ_ONLY_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("Set READ_ONLY_DATABASE_URL to a PostgreSQL connection using a SELECT-only role.");
}
if (!/^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
  throw new Error("READ_ONLY_DATABASE_URL must be a PostgreSQL URL.");
}

const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

async function assertSelectOnlyRole(tx: Prisma.TransactionClient) {
  const tableWrites = await tx.$queryRaw<
    Array<{ schemaName: string; tableName: string; privilege: string }>
  >`
    SELECT
      n.nspname AS "schemaName",
      c.relname AS "tableName",
      p.privilege AS "privilege"
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS p(privilege)
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND (
        has_table_privilege(current_user, c.oid, p.privilege)
        OR CASE WHEN p.privilege IN ('INSERT', 'UPDATE') THEN EXISTS (
          SELECT 1
          FROM pg_attribute a
          WHERE a.attrelid = c.oid
            AND a.attnum > 0
            AND NOT a.attisdropped
            AND has_column_privilege(current_user, c.oid, a.attnum, p.privilege)
        ) ELSE false END
      )
    LIMIT 1
  `;
  if (tableWrites.length) {
    const first = tableWrites[0];
    throw new Error(
      `READ_ONLY_DATABASE_URL role has ${first.privilege} privilege on ${first.schemaName}.${first.tableName}; use a SELECT-only PostgreSQL role.`
    );
  }

  const roleCapabilities = await tx.$queryRaw<
    Array<{
      isSuperuser: boolean;
      bypassRls: boolean;
      canCreateDb: boolean;
      canCreateRole: boolean;
      canReplicate: boolean;
    }>
  >`
    SELECT
      r.rolsuper AS "isSuperuser",
      r.rolbypassrls AS "bypassRls",
      r.rolcreatedb AS "canCreateDb",
      r.rolcreaterole AS "canCreateRole",
      r.rolreplication AS "canReplicate"
    FROM pg_roles r
    WHERE r.rolname = current_user
  `;
  const role = roleCapabilities[0];
  if (
    role?.isSuperuser || role?.bypassRls || role?.canCreateDb ||
    role?.canCreateRole || role?.canReplicate
  ) {
    throw new Error(
      "READ_ONLY_DATABASE_URL role has elevated PostgreSQL role attributes; use an ordinary SELECT-only role."
    );
  }

  const elevatedMemberships = await tx.$queryRaw<Array<{ roleName: string }>>`
    SELECT parent.rolname AS "roleName"
    FROM pg_auth_members m
    JOIN pg_roles member ON member.oid = m.member
    JOIN pg_roles parent ON parent.oid = m.roleid
    WHERE member.rolname = current_user
      AND m.set_option
    LIMIT 1
  `;
  if (elevatedMemberships.length) {
    throw new Error(
      `READ_ONLY_DATABASE_URL role can SET ROLE to ${elevatedMemberships[0].roleName}; use an isolated SELECT-only PostgreSQL role.`
    );
  }

  const sequenceWrites = await tx.$queryRaw<
    Array<{ schemaName: string; sequenceName: string; privilege: string }>
  >`
    SELECT
      n.nspname AS "schemaName",
      c.relname AS "sequenceName",
      p.privilege AS "privilege"
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN (VALUES ('USAGE'), ('UPDATE')) AS p(privilege)
    WHERE c.relkind = 'S'
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND has_sequence_privilege(current_user, c.oid, p.privilege)
    LIMIT 1
  `;
  if (sequenceWrites.length) {
    const first = sequenceWrites[0];
    throw new Error(
      `READ_ONLY_DATABASE_URL role has ${first.privilege} privilege on sequence ${first.schemaName}.${first.sequenceName}; use a SELECT-only PostgreSQL role.`
    );
  }

  const schemaWrites = await tx.$queryRaw<Array<{ schemaName: string }>>`
    SELECT n.nspname AS "schemaName"
    FROM pg_namespace n
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND has_schema_privilege(current_user, n.oid, 'CREATE')
    LIMIT 1
  `;
  if (schemaWrites.length) {
    throw new Error(
      `READ_ONLY_DATABASE_URL role can CREATE objects in schema ${schemaWrites[0].schemaName}; use a SELECT-only PostgreSQL role.`
    );
  }

  const databaseWrites = await tx.$queryRaw<Array<{ canCreate: boolean }>>`
    SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS "canCreate"
  `;
  if (databaseWrites[0]?.canCreate) {
    throw new Error("READ_ONLY_DATABASE_URL role can CREATE in the database; use a SELECT-only PostgreSQL role.");
  }
}

async function main() {
  const findings = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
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
