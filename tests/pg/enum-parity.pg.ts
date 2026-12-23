// Every Prisma enum must match the PostgreSQL enum generated from the canonical schema.
// This catches client/schema drift across API writes, seeds, fixtures and CI before deployment.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";

const schema = readFileSync(resolve(process.cwd(), "prisma/schema.prisma"), "utf8");
const prismaEnums = [...schema.matchAll(/\benum\s+(\w+)\s*\{([\s\S]*?)\}/g)].map(
  ([, name, body]) => ({
    name,
    values: body
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, "").trim())
      .filter((line) => /^[A-Za-z_]\w*$/.test(line)),
  })
);

async function postgresEnumValues(enumName: string): Promise<string[]> {
  const rows = await db.$queryRawUnsafe<{ label: string }[]>(
    "SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY e.enumsortorder",
    enumName
  );
  return rows.map((row) => row.label);
}

describe("PostgreSQL enum parity with the canonical Prisma schema", () => {
  it("covers every PostgreSQL enum in the Prisma-owned public schema", async () => {
    const rows = await db.$queryRawUnsafe<{ name: string }[]>(
      "SELECT t.typname AS name FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1 AND t.typtype = $2 ORDER BY t.typname",
      "public",
      "e"
    );
    const schemaNames = prismaEnums.map((item) => item.name).sort();
    expect(new Set(schemaNames).size).toBe(schemaNames.length);
    expect(rows.map((row) => row.name)).toEqual(schemaNames);
  });

  it.each(prismaEnums)("$name matches its canonical PostgreSQL values", async ({ name, values }) => {
    expect(await postgresEnumValues(name)).toEqual(values);
  });
});
