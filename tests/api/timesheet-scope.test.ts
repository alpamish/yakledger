import { POST as POST_TIMESHEET } from "@/app/api/timesheets/route";
import { POST as POST_BULK_TIMESHEETS } from "@/app/api/timesheets/bulk/route";
import { PUT as PUT_TIMESHEET } from "@/app/api/timesheets/[id]/route";
import { POST as POST_APPROVE_TIMESHEET } from "@/app/api/timesheets/[id]/approve/route";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { POST as POST_CONTRACT } from "@/app/api/contracts/route";
import { POST as POST_RATE } from "@/app/api/contracts/[id]/rates/route";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, grantRecordAccess } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let fixtureCounter = 0;

interface Group {
  contractorId: string;
  machineryId: string;
  machineryRateId: string;
  contractId: string;
}

async function makeGroup(
  label: string,
  options: { machineryHourly?: number; contractRate?: number } = {}
): Promise<Group> {
  fixtureCounter += 1;
  const name = `${label} ${fixtureCounter}`;
  const conRes = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: name,
        fatherName: "Father",
        phoneNumber: `0700000${String(fixtureCounter).padStart(4, "0")}`,
        contractorType: "MACHINERY_CONTRACTOR",
        machinery: [
          {
            machineryName: `${name} Machine`,
            machineryType: "EXCAVATOR",
            hourlyRate: options.machineryHourly ?? 100,
            dailyRate: 0,
            monthlyRate: 0,
            workHoursPerDay: 8,
          },
        ],
      },
    })
  );
  expect(conRes.status).toBe(201);
  const contractor = (await conRes.json()).data;
  const machinery = await db.machinery.findFirstOrThrow({
    where: { assignedContractorId: contractor.id },
  });
  const machineryRate = await db.machineryRate.findFirstOrThrow({
    where: { machineryId: machinery.id, isDefault: true },
  });

  const contractRes = await POST_CONTRACT(
    buildRequest("/api/contracts", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorId: contractor.id,
        title: `${name} Contract`,
        contractType: "MACHINERY_HIRE",
        value: 100000,
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        workHoursPerDay: 8,
        contractDaysPerMonth: 28,
      },
    })
  );
  expect(contractRes.status).toBe(201);
  const contract = (await contractRes.json()).data;

  if (options.contractRate !== undefined) {
    const rateRes = await POST_RATE(
      buildRequest(`/api/contracts/${contract.id}/rates`, {
        token: tokens.adminToken,
        method: "POST",
        body: {
          label: "HOUR",
          rateType: "HOURLY",
          amount: options.contractRate,
          effectiveFrom: "2026-01-01",
          isDefault: true,
        },
      }),
      { params: Promise.resolve({ id: contract.id }) }
    );
    expect(rateRes.status).toBe(201);
  }

  return {
    contractorId: contractor.id,
    machineryId: machinery.id,
    machineryRateId: machineryRate.id,
    contractId: contract.id,
  };
}

async function grantGroup(
  group: Group,
  userId: string,
  options: { contract?: boolean; machineryRate?: boolean } = {}
): Promise<void> {
  await grantRecordAccess("contractor", group.contractorId, userId);
  await grantRecordAccess("machinery", group.machineryId, userId);
  if (options.contract) {
    await grantRecordAccess("contract", group.contractId, userId);
  }
  if (options.machineryRate) {
    await grantRecordAccess("machineryRate", group.machineryRateId, userId);
  }
}

beforeAll(async () => {
  tokens = await seedUsers();
});

describe("Timesheet reference scoping", () => {
  it("rejects a timesheet for an ungranted contractor and writes nothing", async () => {
    const foreign = await makeGroup("Foreign contractor");
    const res = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: foreign.contractorId,
          machineryId: foreign.machineryId,
          date: "2026-11-01",
          totalHours: 8,
        },
      })
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Contractor not found");
    expect(
      await db.timesheet.count({ where: { contractorId: foreign.contractorId } })
    ).toBe(0);
  });

  it("rejects machinery outside the caller's scope even when its contractor is visible", async () => {
    const group = await makeGroup("Visible contractor only");
    await grantRecordAccess("contractor", group.contractorId, tokens.user.id);

    const res = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: group.contractorId,
          machineryId: group.machineryId,
          date: "2026-11-02",
          totalHours: 8,
        },
      })
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Machinery not found");
    expect(
      await db.timesheet.count({ where: { contractorId: group.contractorId } })
    ).toBe(0);
  });

  it("rejects a machinery/contractor mismatch", async () => {
    const a = await makeGroup("Mismatch A");
    const b = await makeGroup("Mismatch B");
    await grantGroup(a, tokens.user.id, { contract: true });
    await grantGroup(b, tokens.user.id, { contract: true });

    const res = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: a.contractorId,
          machineryId: b.machineryId,
          contractId: a.contractId,
          date: "2026-11-03",
          totalHours: 8,
        },
      })
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Machinery is not assigned to this contractor");
    expect(await db.timesheet.count({ where: { date: new Date("2026-11-03") } })).toBe(0);
  });

  it("rejects a contract belonging to a different contractor", async () => {
    const a = await makeGroup("Contract mismatch A");
    const b = await makeGroup("Contract mismatch B");
    await grantGroup(a, tokens.user.id, { contract: true });
    await grantGroup(b, tokens.user.id, { contract: true });

    const res = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: a.contractorId,
          machineryId: a.machineryId,
          contractId: b.contractId,
          date: "2026-11-04",
          totalHours: 8,
        },
      })
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Contract does not belong to this contractor");
    expect(await db.timesheet.count({ where: { date: new Date("2026-11-04") } })).toBe(0);
  });

  it("rejects an ungranted contract and preserves hostile/foreign references on update", async () => {
    const own = await makeGroup("Update own", { contractRate: 100 });
    const other = await makeGroup("Update other", { contractRate: 200 });
    const foreign = await makeGroup("Update foreign", { contractRate: 300 });
    await grantGroup(own, tokens.user.id, { contract: true });
    await grantGroup(other, tokens.user.id, { contract: true });

    const createRes = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: own.contractorId,
          machineryId: own.machineryId,
          contractId: own.contractId,
          date: "2026-11-05",
          totalHours: 8,
        },
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()).data;
    expect(created.rateAmount).toBe(100);

    const params = { params: Promise.resolve({ id: created.id }) };

    const foreignMachinery = await PUT_TIMESHEET(
      buildRequest(`/api/timesheets/${created.id}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { machineryId: foreign.machineryId },
      }),
      params
    );
    expect(foreignMachinery.status).toBe(404);
    expect((await foreignMachinery.json()).error).toBe("Machinery not found");

    const foreignContract = await PUT_TIMESHEET(
      buildRequest(`/api/timesheets/${created.id}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { contractId: foreign.contractId },
      }),
      params
    );
    expect(foreignContract.status).toBe(404);
    expect((await foreignContract.json()).error).toBe("Contract not found");

    const contractorMismatch = await PUT_TIMESHEET(
      buildRequest(`/api/timesheets/${created.id}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { contractorId: other.contractorId },
      }),
      params
    );
    expect(contractorMismatch.status).toBe(400);
    expect((await contractorMismatch.json()).error).toBe(
      "Machinery is not assigned to this contractor"
    );

    const contractMismatch = await PUT_TIMESHEET(
      buildRequest(`/api/timesheets/${created.id}`, {
        token: tokens.userToken,
        method: "PUT",
        body: { contractId: other.contractId },
      }),
      params
    );
    expect(contractMismatch.status).toBe(400);
    expect((await contractMismatch.json()).error).toBe(
      "Contract does not belong to this contractor"
    );

    const unchanged = await db.timesheet.findUniqueOrThrow({ where: { id: created.id } });
    expect(unchanged.contractorId).toBe(own.contractorId);
    expect(unchanged.machineryId).toBe(own.machineryId);
    expect(unchanged.contractId).toBe(own.contractId);
    expect(unchanged.rateAmount).toBe(100);

    const validReassign = await PUT_TIMESHEET(
      buildRequest(`/api/timesheets/${created.id}`, {
        token: tokens.userToken,
        method: "PUT",
        body: {
          contractorId: other.contractorId,
          machineryId: other.machineryId,
          contractId: other.contractId,
        },
      }),
      params
    );
    expect(validReassign.status).toBe(200);
    const updated = (await validReassign.json()).data;
    expect(updated.contractorId).toBe(other.contractorId);
    expect(updated.machineryId).toBe(other.machineryId);
    expect(updated.contractId).toBe(other.contractId);
    expect(updated.rateAmount).toBe(200);
  });

  it("rejects foreign or mismatched machinery-rate references", async () => {
    const own = await makeGroup("Rate own", { contractRate: 100 });
    const foreign = await makeGroup("Rate foreign");
    const visibleOther = await makeGroup("Rate visible other");
    await grantGroup(own, tokens.user.id, { contract: true });
    await grantRecordAccess("machineryRate", visibleOther.machineryRateId, tokens.user.id);

    const foreignRate = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: own.contractorId,
          machineryId: own.machineryId,
          contractId: own.contractId,
          machineryRateId: foreign.machineryRateId,
          date: "2026-11-06",
          totalHours: 8,
        },
      })
    );
    expect(foreignRate.status).toBe(404);
    expect((await foreignRate.json()).error).toBe("Machinery rate not found");

    const mismatchedRate = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: own.contractorId,
          machineryId: own.machineryId,
          contractId: own.contractId,
          machineryRateId: visibleOther.machineryRateId,
          date: "2026-11-06",
          totalHours: 8,
        },
      })
    );
    expect(mismatchedRate.status).toBe(400);
    expect((await mismatchedRate.json()).error).toBe(
      "Machinery rate does not belong to this machinery"
    );
    expect(await db.timesheet.count({ where: { date: new Date("2026-11-06") } })).toBe(0);
  });

  it("only auto-discovers contracts visible to the caller", async () => {
    const hidden = await makeGroup("Auto hidden", { machineryHourly: 75 });
    await grantGroup(hidden, tokens.user.id, { contract: false });

    const hiddenRes = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: hidden.contractorId,
          machineryId: hidden.machineryId,
          date: "2026-12-01",
          totalHours: 4,
        },
      })
    );
    expect(hiddenRes.status).toBe(201);
    const hiddenTs = (await hiddenRes.json()).data;
    expect(hiddenTs.contractId).toBeNull();
    expect(hiddenTs.rateAmount).toBe(75);

    const visible = await makeGroup("Auto visible", {
      machineryHourly: 50,
      contractRate: 120,
    });
    await grantGroup(visible, tokens.user.id, { contract: true });

    const visibleRes = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: visible.contractorId,
          machineryId: visible.machineryId,
          date: "2026-12-02",
          totalHours: 4,
        },
      })
    );
    expect(visibleRes.status).toBe(201);
    const visibleTs = (await visibleRes.json()).data;
    expect(visibleTs.contractId).toBe(visible.contractId);
    expect(visibleTs.rateAmount).toBe(120);
  });

  it("rejects a mixed-scope bulk payload atomically", async () => {
    const own = await makeGroup("Bulk own", { contractRate: 100 });
    const foreign = await makeGroup("Bulk foreign");
    await grantGroup(own, tokens.user.id, { contract: true });
    const day = "2026-12-03";

    const res = await POST_BULK_TIMESHEETS(
      buildRequest("/api/timesheets/bulk", {
        token: tokens.userToken,
        method: "POST",
        body: {
          records: [
            {
              contractorId: own.contractorId,
              machineryId: own.machineryId,
              contractId: own.contractId,
              date: day,
              totalHours: 8,
            },
            {
              contractorId: foreign.contractorId,
              machineryId: foreign.machineryId,
              date: day,
              totalHours: 8,
            },
          ],
        },
      })
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Contractor not found");
    expect(await db.timesheet.count({ where: { date: new Date(day) } })).toBe(0);
  });

  it("bulk creates in-scope rows and records the batch audit atomically", async () => {
    const own = await makeGroup("Bulk valid", { contractRate: 111 });
    await grantGroup(own, tokens.user.id, { contract: true });
    const day = "2026-12-04";

    const res = await POST_BULK_TIMESHEETS(
      buildRequest("/api/timesheets/bulk", {
        token: tokens.userToken,
        method: "POST",
        body: {
          records: [
            {
              contractorId: own.contractorId,
              machineryId: own.machineryId,
              contractId: own.contractId,
              date: day,
              totalHours: 8,
            },
          ],
        },
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    const created = body.data.records[0];
    expect(created.contractId).toBe(own.contractId);
    expect(created.rateAmount).toBe(111);

    const audit = await db.auditLog.findFirst({
      where: {
        entity: "Timesheet",
        entityId: `bulk-${created.id}`,
        userId: tokens.user.id,
        action: "CREATE",
      },
    });
    expect(audit).not.toBeNull();
  });
});

describe("Timesheet approval scoping", () => {
  it("requires record scope to approve a pending timesheet", async () => {
    const own = await makeGroup("Approve scope", { contractRate: 100 });
    await grantGroup(own, tokens.user.id, { contract: true });

    const createRes = await POST_TIMESHEET(
      buildRequest("/api/timesheets", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: own.contractorId,
          machineryId: own.machineryId,
          contractId: own.contractId,
          date: "2026-12-05",
          totalHours: 8,
        },
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()).data;
    expect(created.approvalStatus).toBe("PENDING");

    const params = { params: Promise.resolve({ id: created.id }) };
    const denied = await POST_APPROVE_TIMESHEET(
      buildRequest(`/api/timesheets/${created.id}`, {
        token: tokens.managerToken,
        method: "POST",
      }),
      params
    );
    expect(denied.status).toBe(404);
    expect((await denied.json()).error).toBe("Timesheet not found");

    const unchanged = await db.timesheet.findUniqueOrThrow({ where: { id: created.id } });
    expect(unchanged.approvalStatus).toBe("PENDING");
    expect(unchanged.approvedBy).toBeNull();
    expect(
      await db.auditLog.count({
        where: { entity: "Timesheet", entityId: created.id, action: "APPROVE" },
      })
    ).toBe(0);

    await grantRecordAccess("timesheet", created.id, tokens.manager.id);
    const approved = await POST_APPROVE_TIMESHEET(
      buildRequest(`/api/timesheets/${created.id}`, {
        token: tokens.managerToken,
        method: "POST",
      }),
      params
    );
    expect(approved.status).toBe(200);
    const after = await db.timesheet.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.approvalStatus).toBe("APPROVED");
    expect(after.approvedBy).toBe(tokens.manager.id);
    expect(
      await db.auditLog.count({
        where: { entity: "Timesheet", entityId: created.id, action: "APPROVE" },
      })
    ).toBe(1);
  });
});
