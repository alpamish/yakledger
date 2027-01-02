import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { seedUsers } from "../helpers";
import { createAdvance } from "@/services/contractor-advance.service";
import { ADVANCE_NUMBER } from "@/lib/business-number";

let adminId: string;
let sequence = 0;
const unique = () => `${Date.now()}-${Math.floor(Math.random() * 1e9)}-${sequence++}`;

async function createContractor(): Promise<string> {
  const contractor = await db.contractor.create({
    data: {
      contractorNumber: `CON-PG-SEQ-${unique()}`,
      contractorName: "PostgreSQL Sequence Race",
      fatherName: "Concurrency",
      phoneNumber: `07${String(sequence).padStart(8, "0")}`,
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy: adminId,
    },
  });
  return contractor.id;
}

beforeAll(async () => {
  adminId = (await seedUsers()).admin.id;
});

beforeEach(async () => {
  await db.contractorAdvance.deleteMany({});
  await db.sequence.deleteMany({ where: { name: ADVANCE_NUMBER.sequenceName } });
});

describe("PostgreSQL business number allocation", () => {
  it("allocates a unique gap-free sequence under concurrent first use", async () => {
    const contractorIds = await Promise.all(
      Array.from({ length: 20 }, () => createContractor())
    );

    const advances = await Promise.all(
      contractorIds.map((contractorId) =>
        createAdvance({
          contractorId,
          amount: 25,
          date: new Date("2026-04-02"),
          userId: adminId,
          authorize: async () => true,
        })
      )
    );

    const numbers = advances.map((advance) => advance.advanceNumber).sort();
    expect(numbers).toEqual(
      Array.from({ length: 20 }, (_, index) => `ADV-${String(index + 1).padStart(5, "0")}`)
    );
    expect(new Set(numbers).size).toBe(20);

    const [sequenceRow, persistedCount] = await Promise.all([
      db.sequence.findUnique({ where: { name: ADVANCE_NUMBER.sequenceName } }),
      db.contractorAdvance.count({ where: { advanceNumber: { in: numbers } } }),
    ]);
    expect(sequenceRow?.value).toBe(20);
    expect(persistedCount).toBe(20);
  }, 30_000);

  it("backfills the first sequence value from existing records", async () => {
    const contractorId = await createContractor();
    await db.contractorAdvance.create({
      data: {
        advanceNumber: "ADV-00007",
        contractorId,
        amount: 10,
        date: new Date("2026-04-03"),
        createdBy: adminId,
      },
    });

    const next = await db.$transaction(async (tx) => {
      const { generateBusinessNumber } = await import("@/lib/business-number");
      return generateBusinessNumber(tx, ADVANCE_NUMBER);
    });
    expect(next).toBe("ADV-00008");
    const row = await db.sequence.findUnique({ where: { name: ADVANCE_NUMBER.sequenceName } });
    expect(row?.value).toBe(8);
  });
});
