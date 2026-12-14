import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { seedUsers } from "../helpers";
import {
  isPrismaKnownError,
  isPrismaErrorCode,
  prismaErrorCode,
} from "@/lib/prisma-errors";

/**
 * Regression guard for the dual-Prisma-client defect.
 *
 * `src/lib/db.ts` hands out `.prisma/pg-client` when DATABASE_URL is a
 * PostgreSQL URL, while services import `Prisma` from `@prisma/client` (the
 * SQLite client). The two generated clients expose distinct
 * `PrismaClientKnownRequestError` classes, so `instanceof` was always false on
 * PostgreSQL and every P2002/P2025 handler was dead code there.
 *
 * These tests run unchanged on both engines: on SQLite the thrown class matches
 * `@prisma/client`, on PostgreSQL it does not — recognition must work either way.
 */

let adminId: string;

beforeAll(async () => {
  adminId = (await seedUsers()).admin.id;
});

describe("client-independent Prisma error recognition", () => {
  it("recognises a unique-constraint violation from whichever client is active", async () => {
    const name = `parity-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    await db.sequence.create({ data: { name, value: 1 } });

    let caught: unknown;
    try {
      await db.sequence.create({ data: { name, value: 1 } });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect(isPrismaKnownError(caught)).toBe(true);
    expect(prismaErrorCode(caught)).toBe("P2002");
    expect(isPrismaErrorCode(caught, "P2002")).toBe(true);
    // Codes must not be confused with one another.
    expect(isPrismaErrorCode(caught, "P2025")).toBe(false);
    expect(isPrismaErrorCode(caught, "P2003")).toBe(false);

    // Deliberately no assertion on class identity: when the PostgreSQL client
    // throws, this is false and recognition must still have succeeded above.
    const sameClassAsSqliteImport =
      caught instanceof Prisma.PrismaClientKnownRequestError;
    expect(typeof sameClassAsSqliteImport).toBe("boolean");
  });

  it("recognises a missing-record (P2025) error", async () => {
    let caught: unknown;
    try {
      await db.sequence.update({
        where: { name: "definitely-not-a-sequence" },
        data: { value: 2 },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect(isPrismaErrorCode(caught, "P2025")).toBe(true);
    expect(prismaErrorCode(caught)).toBe("P2025");
  });

  it("recognises a foreign-key violation (P2003) as its own code", async () => {
    let caught: unknown;
    try {
      await db.contractorClaimLine.create({
        data: {
          claimId: "no-such-claim",
          description: "orphan line",
          quantity: 1,
          rateAmount: 10,
          amount: 10,
        },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect(isPrismaErrorCode(caught, "P2003")).toBe(true);
    expect(isPrismaErrorCode(caught, "P2002")).toBe(false);
  });

  it("classifies the PostgreSQL client's error shape without importing that client", () => {
    // Shape of an error thrown by `.prisma/pg-client`. This is exactly what the
    // SQLite client's class never matches; the helper must accept it.
    const pgShaped = Object.assign(
      new Error("Unique constraint failed on the fields: (`idempotencyKey`)"),
      {
        name: "PrismaClientKnownRequestError",
        code: "P2002",
        clientVersion: "6.19.2",
        meta: { modelName: "ContractorPayment", target: ["idempotencyKey"] },
      }
    );

    expect(isPrismaKnownError(pgShaped)).toBe(true);
    expect(prismaErrorCode(pgShaped)).toBe("P2002");
    expect(isPrismaErrorCode(pgShaped, "P2002")).toBe(true);
    expect(isPrismaErrorCode(pgShaped, "P2025")).toBe(false);
  });

  it("leaves unrelated errors untouched", () => {
    expect(isPrismaKnownError(new Error("boom"))).toBe(false);
    expect(prismaErrorCode(new Error("boom"))).toBeNull();
    expect(isPrismaErrorCode(new Error("boom"), "P2002")).toBe(false);

    // Unknown request errors carry a different name and must not be treated as
    // known-request codes.
    expect(isPrismaKnownError({ name: "PrismaClientUnknownRequestError", code: "P2002" })).toBe(false);

    // A lookalike name without a code is not a known request error.
    expect(isPrismaKnownError({ name: "PrismaClientKnownRequestError" })).toBe(false);

    expect(isPrismaKnownError(null)).toBe(false);
    expect(isPrismaKnownError(undefined)).toBe(false);
    expect(isPrismaKnownError("P2002")).toBe(false);
    expect(isPrismaKnownError(42)).toBe(false);
  });

  it("keeps generated business numbers working with the sequence table", async () => {
    // Sanity check that the error helpers did not disturb the Sequence access
    // path used by generateBusinessNumber (raw upsert).
    const { generateBusinessNumber, CLAIM_NUMBER } = await import("@/lib/business-number");
    await db.sequence.deleteMany({ where: { name: CLAIM_NUMBER.sequenceName } });
    const first = await db.$transaction((tx) => generateBusinessNumber(tx, CLAIM_NUMBER));
    const second = await db.$transaction((tx) => generateBusinessNumber(tx, CLAIM_NUMBER));
    expect(first).toBe("CLM-00001");
    expect(second).toBe("CLM-00002");
    expect(adminId).toBeTruthy();
  });
});
