import { describe, expect, it } from "vitest";
import { validatePrismaPushTarget } from "../../scripts/prisma-db-push-safety";

describe("Prisma db push target safety", () => {
  it.each([
    "postgresql://postgres:postgres@127.0.0.1:5432/yakledger_pgtest",
    "postgres://postgres:postgres@localhost:55433/yakledger_test",
    "postgresql://postgres:postgres@[::1]:5432/yakledger_e2e",
  ])("accepts an isolated loopback PostgreSQL test database: %s", (url) => {
    expect(["postgres:", "postgresql:"]).toContain(validatePrismaPushTarget(url).protocol);
  });

  it("rejects a missing DATABASE_URL", () => {
    expect(() => validatePrismaPushTarget(undefined)).toThrow(/DATABASE_URL is required/);
  });

  it("rejects non-PostgreSQL database URLs", () => {
    expect(() => validatePrismaPushTarget("file:./custom.db")).toThrow(/PostgreSQL-only/);
  });

  it("rejects remote PostgreSQL hosts", () => {
    expect(() =>
      validatePrismaPushTarget("postgresql://user:pass@db.example.com:5432/yakledger_test")
    ).toThrow(/loopback/);
  });

  it.each(["yl", "yakledger", "yakledger_dev", "yakassist_test"])(
    "rejects non-test database names: %s",
    (databaseName) => {
      expect(() =>
        validatePrismaPushTarget(`postgresql://postgres:postgres@127.0.0.1:5432/${databaseName}`)
      ).toThrow(/disposable test databases/);
    }
  );
});
