import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const schemaPath = path.resolve(process.cwd(), "prisma/schema.prisma");
const schema = readFileSync(schemaPath, "utf8");

describe("canonical Prisma schema", () => {
  it("uses PostgreSQL as the only datasource provider", () => {
    expect(schema).toMatch(/datasource\s+db\s*\{[^}]*provider\s*=\s*"postgresql"/s);
    expect(schema).toMatch(/url\s*=\s*env\("DATABASE_URL"\)/);
  });

  it("generates the standard Prisma client from the canonical schema", () => {
    expect(schema).toMatch(/generator\s+client\s*\{[^}]*provider\s*=\s*"prisma-client-js"/s);
    expect(schema).not.toMatch(/output\s*=/);
  });

  it("declares domain models and PostgreSQL enums", () => {
    expect([...schema.matchAll(/\bmodel\s+\w+\s*\{/g)].length).toBeGreaterThan(0);
    expect([...schema.matchAll(/\benum\s+\w+\s*\{/g)].length).toBeGreaterThan(0);
  });

  it("does not retain the retired parallel Prisma schema", () => {
    expect(existsSync(path.resolve(process.cwd(), "prisma/schema.pg.prisma"))).toBe(false);
  });
});
