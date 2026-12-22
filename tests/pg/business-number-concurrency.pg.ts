import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";
import { createAdvance } from "@/services/contractor-advance.service";
import {
  generateBusinessNumber,
  formatBusinessNumber,
  ADVANCE_NUMBER,
} from "@/lib/business-number";

/**
 * PostgreSQL regression guard for the first-use `Sequence` race.
 *
 * `generateBusinessNumber` used to do `findUnique` → `create`. Two callers that
 * do not share a row lock (e.g. advances for two different contractors) could
 * both find no sequence row and both insert; the loser died on the unique
 * constraint (P2002), which also aborts the surrounding PostgreSQL transaction.
 * The allocator is now a single atomic upsert.
 *
 * Runs against the isolated PostgreSQL test database via vitest.pg.config.ts.
 */

let adminId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}-${seq++}`;

async function makeContractor(): Promise<string> {
  const contractor = await db.contractor.create({
    data: {
      contractorNumber: `CON-SEQ-${uniq()}`,
      contractorName: "Sequence Race Contractor",
      fatherName: "F",
      phoneNumber: "0700000666",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  return contractor.id;
}

async function resetAdvanceSequence(): Promise<void> {
  await db.sequence.deleteMany({ where: { name: ADVANCE_NUMBER.sequenceName } });
}

beforeAll(async () => {
  adminId = (await seedUsers()).admin.id;
});

// Each scenario needs a genuinely empty advance table: the allocator backfills
// its first value from the highest existing advanceNumber.
beforeEach(async () => {
  await db.contractorAdvance.deleteMany({});
  await db.sequence.deleteMany({ where: { name: ADVANCE_NUMBER.sequenceName } });
});

describe("business number allocation concurrency", () => {
  it("formats numbers exactly as before", () => {
    expect(formatBusinessNumber("ADV", 1)).toBe("ADV-00001");
    expect(formatBusinessNumber("ADV", 42)).toBe("ADV-00042");
    expect(formatBusinessNumber("CLM", 123456)).toBe("CLM-123456");
  });

  it("allocates unique numbers when two contractors race the first advance number", async () => {
    await resetAdvanceSequence();
    const [firstContractor, secondContractor] = await Promise.all([
      makeContractor(),
      makeContractor(),
    ]);

    // These two advances do not share a `lockContractor` row, so they reach
    // generateBusinessNumber concurrently on an empty sequence table.
    const advances = await Promise.all([
      createAdvance({
        contractorId: firstContractor,
        amount: 100,
        date: new Date("2026-04-01"),
        userId: adminId,
      }),
      createAdvance({
        contractorId: secondContractor,
        amount: 100,
        date: new Date("2026-04-01"),
        userId: adminId,
      }),
    ]);

    const numbers = advances.map((advance) => advance.advanceNumber).sort();
    expect(numbers).toEqual(["ADV-00001", "ADV-00002"]);
    expect(new Set(numbers).size).toBe(2);

    // Both advances persisted with their own number — none lost to the race.
    expect(
      await db.contractorAdvance.count({ where: { advanceNumber: { in: numbers } } })
    ).toBe(2);

    const sequence = await db.sequence.findUnique({
      where: { name: ADVANCE_NUMBER.sequenceName },
    });
    expect(sequence?.value).toBe(2);
  });

  it("never duplicates or loses values across many concurrent first uses", async () => {
    await resetAdvanceSequence();
    const contractorIds = await Promise.all(
      Array.from({ length: 5 }, () => makeContractor())
    );

    const advances = await Promise.all(
      contractorIds.map((contractorId) =>
        createAdvance({
          contractorId,
          amount: 25,
          date: new Date("2026-04-02"),
          userId: adminId,
        })
      )
    );

    const numbers = advances.map((advance) => advance.advanceNumber).sort();
    expect(numbers).toEqual([
      "ADV-00001",
      "ADV-00002",
      "ADV-00003",
      "ADV-00004",
      "ADV-00005",
    ]);
    expect(new Set(numbers).size).toBe(numbers.length);

    const sequence = await db.sequence.findUnique({
      where: { name: ADVANCE_NUMBER.sequenceName },
    });
    // A gap or a duplicate would show up as a value that differs from the
    // number of advances issued.
    expect(sequence?.value).toBe(numbers.length);
    expect(
      await db.contractorAdvance.count({ where: { advanceNumber: { in: numbers } } })
    ).toBe(numbers.length);
  });

  it("allocates unique numbers under contention on an existing sequence", async () => {
    await resetAdvanceSequence();
    const contractorIds = await Promise.all(
      Array.from({ length: 6 }, () => makeContractor())
    );

    const seed = await createAdvance({
      contractorId: contractorIds[0],
      amount: 10,
      date: new Date("2026-04-02"),
      userId: adminId,
    });
    expect(seed.advanceNumber).toBe("ADV-00001");

    const advances = await Promise.all(
      contractorIds.slice(1).map((contractorId) =>
        createAdvance({
          contractorId,
          amount: 25,
          date: new Date("2026-04-02"),
          userId: adminId,
        })
      )
    );

    const numbers = advances.map((advance) => advance.advanceNumber).sort();
    expect(numbers).toEqual([
      "ADV-00002",
      "ADV-00003",
      "ADV-00004",
      "ADV-00005",
      "ADV-00006",
    ]);
    expect(new Set(numbers).size).toBe(numbers.length);

    const sequence = await db.sequence.findUnique({
      where: { name: ADVANCE_NUMBER.sequenceName },
    });
    expect(sequence?.value).toBe(6);
    expect(
      await db.contractorAdvance.count({
        where: { advanceNumber: { in: ["ADV-00001", ...numbers] } },
      })
    ).toBe(6);
  });

  it("rolls back a first-use allocation when the surrounding transaction fails", async () => {
    await resetAdvanceSequence();
    const contractorId = await makeContractor();

    await expect(
      db.$transaction(async (tx) => {
        const next = await generateBusinessNumber(tx, ADVANCE_NUMBER);
        expect(next).toBe("ADV-00001");
        throw new Error("force rollback");
      })
    ).rejects.toThrow("force rollback");

    expect(
      await db.sequence.findUnique({
        where: { name: ADVANCE_NUMBER.sequenceName },
      })
    ).toBeNull();

    const advance = await createAdvance({
      contractorId,
      amount: 25,
      date: new Date("2026-04-02"),
      userId: adminId,
    });
    expect(advance.advanceNumber).toBe("ADV-00001");
  });

  it("does not consume a number when a transaction fails after the sequence exists", async () => {
    await resetAdvanceSequence();
    const contractorId = await makeContractor();

    const first = await createAdvance({
      contractorId,
      amount: 10,
      date: new Date("2026-04-02"),
      userId: adminId,
    });
    expect(first.advanceNumber).toBe("ADV-00001");

    await expect(
      db.$transaction(async (tx) => {
        const next = await generateBusinessNumber(tx, ADVANCE_NUMBER);
        expect(next).toBe("ADV-00002");
        throw new Error("force rollback");
      })
    ).rejects.toThrow("force rollback");

    const sequence = await db.sequence.findUnique({
      where: { name: ADVANCE_NUMBER.sequenceName },
    });
    expect(sequence?.value).toBe(1);

    const second = await createAdvance({
      contractorId,
      amount: 25,
      date: new Date("2026-04-02"),
      userId: adminId,
    });
    expect(second.advanceNumber).toBe("ADV-00002");
  });

  it("still backfills from the highest existing number on first use", async () => {
    await resetAdvanceSequence();
    const contractorId = await makeContractor();
    await db.contractorAdvance.create({
      data: {
        advanceNumber: "ADV-00007",
        contractorId,
        amount: 10,
        date: new Date("2026-04-03"),
        createdBy: adminId,
      },
    });

    const next = await db.$transaction((tx) => generateBusinessNumber(tx, ADVANCE_NUMBER));
    expect(next).toBe("ADV-00008");

    const sequence = await db.sequence.findUnique({
      where: { name: ADVANCE_NUMBER.sequenceName },
    });
    expect(sequence?.value).toBe(8);
  });

  it("keeps incrementing an existing sequence without gaps", async () => {
    await resetAdvanceSequence();
    const contractorId = await makeContractor();
    const numbers: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const advance = await createAdvance({
        contractorId,
        amount: 5,
        date: new Date("2026-04-04"),
        userId: adminId,
      });
      numbers.push(advance.advanceNumber);
    }
    expect(numbers).toEqual(["ADV-00001", "ADV-00002", "ADV-00003"]);
    const sequence = await db.sequence.findUnique({
      where: { name: ADVANCE_NUMBER.sequenceName },
    });
    expect(sequence?.value).toBe(3);
  });
});
