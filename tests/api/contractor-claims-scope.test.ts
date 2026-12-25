import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@/lib/db";
import { seedUsers, buildRequest } from "../helpers";
import { POST as POST_CLAIM } from "@/app/api/contractor-claims/route";
import { POST as APPROVAL_ACTION } from "@/app/api/approvals/[entity]/[id]/route";
import { DELETE as DELETE_SETTLEMENT } from "@/app/api/contractor-claims/[id]/supply-settlements/route";
import {
  createClaimFromTimesheets,
  createManualClaim,
  updateClaimDraft,
  addDeduction,
  removeDeduction,
  submitClaim,
  verifyClaim,
  financeReviewClaim,
  rejectClaim,
  voidClaim,
  approveAndPostClaim,
  reverseClaim,
  releaseRetention,
} from "@/services/contractor-claim.service";
import {
  applySettlementToClaim,
  removeSettlementFromClaim,
} from "@/services/machinery-supply.service";
import type { AuthUser } from "@/lib/permissions";

let users: Awaited<ReturnType<typeof seedUsers>>;
let adminActor: AuthUser;
let managerActor: AuthUser;
let seq = 0;

function makeActor(
  user: { id: string; email: string; role: AuthUser["role"] },
  name: string
): AuthUser {
  return {
    id: user.id,
    email: user.email,
    name,
    role: user.role,
    avatar: null,
  };
}

async function makeContractor(createdBy: string, overrides: Record<string, unknown> = {}) {
  seq += 1;
  return db.contractor.create({
    data: {
      contractorName: "Claim Scope Contractor " + seq,
      fatherName: "Father",
      phoneNumber: "0700000000",
      contractorType: "MACHINERY_CONTRACTOR",
      createdBy,
      ...overrides,
    },
  });
}

async function makeContract(
  contractorId: string,
  createdBy: string,
  overrides: Record<string, unknown> = {}
) {
  seq += 1;
  return db.contractorContract.create({
    data: {
      contractNumber: "CON-SCOPE-" + seq,
      contractorId,
      title: "Claim scope contract " + seq,
      startDate: new Date("2026-01-01"),
      endDate: new Date("2026-12-31"),
      createdBy,
      ...overrides,
    },
  });
}

async function makeDraftClaim(
  contractorId: string,
  contractId: string,
  createdBy: string,
  amount = 500,
  status: "DRAFT" | "SUBMITTED" = "DRAFT"
) {
  seq += 1;
  const claim = await db.contractorClaim.create({
    data: {
      claimNumber: "CLM-SCOPE-" + seq,
      contractorId,
      contractId,
      title: "Claim scope " + seq,
      periodStart: new Date("2026-02-01"),
      periodEnd: new Date("2026-02-28"),
      grossAmount: amount,
      netAmount: amount,
      status,
      createdBy,
    },
  });
  await db.contractorClaimLine.create({
    data: {
      claimId: claim.id,
      description: "Scope line",
      quantity: 1,
      rateAmount: amount,
      amount,
    },
  });
  return claim;
}

async function makeApprovedTimesheet(
  contractorId: string,
  contractId: string,
  createdBy: string,
  date = new Date("2026-03-01")
) {
  return db.timesheet.create({
    data: {
      contractorId,
      contractId,
      date,
      totalHours: 8,
      rateLabel: "HOUR",
      rateAmount: 100,
      approvalStatus: "APPROVED",
      createdBy,
    },
  });
}

async function makeMachine(contractorId: string, createdBy: string) {
  seq += 1;
  return db.machinery.create({
    data: {
      machineryName: "Scope Machine " + seq,
      machineryType: "EXCAVATOR",
      assignedContractorId: contractorId,
      ownershipType: "CONTRACTOR_OWNED",
      createdBy,
    },
  });
}

async function makeSupplySettlement(
  contractorId: string,
  machineryId: string | null,
  createdBy: string,
  overrides: { projectId?: string | null } = {}
) {
  seq += 1;
  const supply = await db.machinerySupply.create({
    data: {
      supplyNumber: "SUP-SCOPE-" + seq,
      stockTransactionId: "stk-scope-" + seq,
      machineryId,
      contractorId,
      itemId: "item-scope",
      warehouseId: "wh-scope",
      quantity: 1,
      unitCostMinor: 100,
      totalCostMinor: 100,
      billingUnitPriceMinor: 100,
      billingAmountMinor: 100,
      supplyType: "OIL",
      purpose: "TOPUP",
      settlementMethod: "DEDUCT_FROM_CONTRACTOR",
      settlementStatus: "PENDING",
      issueDate: new Date("2026-03-01"),
      projectId: overrides.projectId ?? null,
      createdBy,
    },
  });
  const settlement = await db.supplySettlement.create({
    data: {
      sourceType: "SUPPLY",
      machinerySupplyId: supply.id,
      machineryId,
      contractorId,
      amountMinor: 100,
      status: "PENDING",
      createdBy,
    },
  });
  return { supply, settlement };
}

async function makeFuelSettlement(
  contractorId: string,
  machineryId: string | null,
  createdBy: string
) {
  seq += 1;
  const fuelTransaction = await db.fuelTransaction.create({
    data: {
      type: "ISSUE",
      fuelType: "DIESEL",
      quantity: 10,
      unitPrice: 1,
      totalCost: 10,
      contractorId,
      machineryId,
      date: new Date("2026-03-01"),
      createdBy,
    },
  });
  const settlement = await db.supplySettlement.create({
    data: {
      sourceType: "FUEL",
      fuelTransactionId: fuelTransaction.id,
      machineryId,
      contractorId,
      amountMinor: 100,
      status: "PENDING",
      createdBy,
    },
  });
  return { fuelTransaction, settlement };
}

beforeAll(async () => {
  users = await seedUsers();
  adminActor = makeActor(users.admin, "Admin API");
  managerActor = makeActor(users.manager, "Manager API");
});

describe("Claim creation and lifecycle enforce contractor scope", () => {
  it("rejects route claim creation for a contract outside the caller's contractor scope", async () => {
    const adminContractor = await makeContractor(users.admin.id);
    const adminContract = await makeContract(adminContractor.id, users.admin.id);
    const adminTs = await makeApprovedTimesheet(
      adminContractor.id,
      adminContract.id,
      users.admin.id
    );

    const timesheetRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: users.managerToken,
        method: "POST",
        body: { contractId: adminContract.id, timesheetIds: [adminTs.id] },
      })
    );
    expect(timesheetRes.status).toBe(404);

    const manualRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: users.managerToken,
        method: "POST",
        body: {
          contractId: adminContract.id,
          lines: [{ description: "Manual line", quantity: 1, unitPrice: 10 }],
        },
      })
    );
    expect(manualRes.status).toBe(404);
    expect(await db.contractorClaim.count({ where: { contractId: adminContract.id } })).toBe(0);
  });

  it("allows an owned contract and rejects foreign or cross-contract timesheets and schedule periods", async () => {
    const managerContractor = await makeContractor(users.manager.id);
    const managerContract = await makeContract(managerContractor.id, users.manager.id, {
      contractType: "BUILDING",
    });
    const managerTs = await makeApprovedTimesheet(
      managerContractor.id,
      managerContract.id,
      users.manager.id
    );

    const okRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: users.managerToken,
        method: "POST",
        body: { contractId: managerContract.id, timesheetIds: [managerTs.id] },
      })
    );
    expect(okRes.status).toBe(201);
    expect((await okRes.json()).data.contractorId).toBe(managerContractor.id);

    const otherContract = await makeContract(managerContractor.id, users.manager.id);
    const otherTs = await makeApprovedTimesheet(
      managerContractor.id,
      otherContract.id,
      users.manager.id
    );
    const crossRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: users.managerToken,
        method: "POST",
        body: { contractId: managerContract.id, timesheetIds: [otherTs.id] },
      })
    );
    expect(crossRes.status).toBe(400);
    expect((await crossRes.json()).error).toContain("different contract");

    const adminContractor = await makeContractor(users.admin.id);
    const adminContract = await makeContract(adminContractor.id, users.admin.id);
    const foreignTs = await makeApprovedTimesheet(
      adminContractor.id,
      adminContract.id,
      users.admin.id
    );
    const foreignRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: users.managerToken,
        method: "POST",
        body: { contractId: managerContract.id, timesheetIds: [foreignTs.id] },
      })
    );
    expect(foreignRes.status).toBe(404);

    const scheduleOther = await db.contractScheduleItem.create({
      data: {
        contractId: otherContract.id,
        dueDate: new Date("2026-04-01"),
        periodLabel: "2026-04",
        amount: 100,
      },
    });
    const scheduleRes = await POST_CLAIM(
      buildRequest("/api/contractor-claims", {
        token: users.managerToken,
        method: "POST",
        body: { contractId: managerContract.id, scheduleItemIds: [scheduleOther.id] },
      })
    );
    expect(scheduleRes.status).toBe(404);
    expect(await db.contractorClaim.count({ where: { contractId: managerContract.id } })).toBe(1);
  });

  it("rejects direct claim lifecycle and creation service calls for a foreign or unknown actor", async () => {
    const adminContractor = await makeContractor(users.admin.id);
    const adminContract = await makeContract(adminContractor.id, users.admin.id);
    const claim = await makeDraftClaim(adminContractor.id, adminContract.id, users.admin.id);
    const managerId = users.manager.id;
    const notFound = { status: 404 };

    await expect(updateClaimDraft(claim.id, { title: "Hacked" }, managerId)).rejects.toMatchObject(notFound);
    await expect(
      addDeduction({
        claimId: claim.id,
        type: "PENALTY",
        description: "Unauthorized",
        amount: 1,
        userId: managerId,
      })
    ).rejects.toMatchObject(notFound);
    await expect(
      removeDeduction({ claimId: claim.id, deductionId: "missing", userId: managerId })
    ).rejects.toMatchObject(notFound);
    await expect(submitClaim(claim.id, managerId)).rejects.toMatchObject(notFound);
    await expect(verifyClaim(claim.id, managerId)).rejects.toMatchObject(notFound);
    await expect(financeReviewClaim(claim.id, managerId)).rejects.toMatchObject(notFound);
    await expect(rejectClaim(claim.id, managerId, "No")).rejects.toMatchObject(notFound);
    await expect(voidClaim(claim.id, managerId)).rejects.toMatchObject(notFound);
    await expect(approveAndPostClaim(claim.id, managerId)).rejects.toMatchObject(notFound);
    await expect(reverseClaim(claim.id, managerId, "No")).rejects.toMatchObject(notFound);
    await expect(
      releaseRetention({
        claimId: claim.id,
        amount: 1,
        date: new Date(),
        reason: "No",
        userId: managerId,
      })
    ).rejects.toMatchObject(notFound);

    const ts = await makeApprovedTimesheet(adminContractor.id, adminContract.id, users.admin.id);
    await expect(
      createClaimFromTimesheets({
        contractId: adminContract.id,
        timesheetIds: [ts.id],
        userId: managerId,
      })
    ).rejects.toMatchObject(notFound);
    await expect(
      createManualClaim({
        contractId: adminContract.id,
        lines: [{ description: "Unauthorized", quantity: 1, unitPrice: 5 }],
        userId: managerId,
      })
    ).rejects.toMatchObject(notFound);

    await expect(approveAndPostClaim(claim.id, "u_missing_actor")).rejects.toMatchObject({
      status: 403,
    });
    await expect(submitClaim(claim.id, "u_missing_actor")).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      approveAndPostClaim(claim.id, { id: "u_missing_actor", role: "ADMIN" } as AuthUser)
    ).rejects.toMatchObject({ status: 403 });

    await db.user.create({
      data: {
        id: "u_inactive_scope",
        email: "inactive-scope@api.test",
        name: "Inactive Scope",
        password: "not-used",
        role: "ADMIN",
        status: "INACTIVE",
      },
    });
    await expect(approveAndPostClaim(claim.id, "u_inactive_scope")).rejects.toMatchObject({
      status: 403,
    });

    const after = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.status).toBe("DRAFT");
    expect(after.title).toBe(claim.title);
    expect(await db.contractorDeduction.count({ where: { claimId: claim.id } })).toBe(0);
    expect(await db.contractorLedgerEntry.count({ where: { claimId: claim.id } })).toBe(0);
  });

  it("approvals route cannot approve a claim outside the caller's contractor scope", async () => {
    const adminContractor = await makeContractor(users.admin.id);
    const adminContract = await makeContract(adminContractor.id, users.admin.id);
    const claim = await makeDraftClaim(
      adminContractor.id,
      adminContract.id,
      users.admin.id,
      500,
      "SUBMITTED"
    );

    const res = await APPROVAL_ACTION(
      buildRequest("/api/approvals/contractorClaim/" + claim.id, {
        token: users.managerToken,
        method: "POST",
        body: { action: "approve" },
      }),
      { params: Promise.resolve({ entity: "contractorClaim", id: claim.id }) }
    );
    expect(res.status).toBe(404);
    const fresh = await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(fresh.status).toBe("SUBMITTED");
    expect(fresh.postedAt).toBeNull();
    expect(await db.contractorLedgerEntry.count({ where: { claimId: claim.id } })).toBe(0);
  });
});

describe("Supply settlement relationships and claim binding", () => {
  it("binds detach to the settlement's own claim and refuses a mismatched draft claim URL binding", async () => {
    const contractor = await makeContractor(users.admin.id);
    const contract = await makeContract(contractor.id, users.admin.id);
    const machine = await makeMachine(contractor.id, users.admin.id);
    const claim1 = await makeDraftClaim(contractor.id, contract.id, users.admin.id);
    const claim2 = await makeDraftClaim(contractor.id, contract.id, users.admin.id);
    const { settlement } = await makeSupplySettlement(
      contractor.id,
      machine.id,
      users.admin.id
    );

    const updated = await applySettlementToClaim(settlement.id, claim1.id, adminActor);
    expect(updated.deductionsTotal).toBe(1);

    await expect(
      removeSettlementFromClaim(settlement.id, claim2.id, adminActor)
    ).rejects.toMatchObject({ status: 404 });

    const routeRes = await DELETE_SETTLEMENT(
      buildRequest(
        "/api/contractor-claims/" +
          claim2.id +
          "/supply-settlements?settlementId=" +
          settlement.id,
        { token: users.adminToken, method: "DELETE" }
      ),
      { params: Promise.resolve({ id: claim2.id }) }
    );
    expect(routeRes.status).toBe(404);

    const freshSettlement = await db.supplySettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    expect(freshSettlement.status).toBe("APPLIED");
    expect(freshSettlement.claimId).toBe(claim1.id);
    expect(await db.contractorDeduction.count({ where: { claimId: claim1.id } })).toBe(1);
    expect(await db.contractorDeduction.count({ where: { claimId: claim2.id } })).toBe(0);
    expect(
      (await db.contractorClaim.findUniqueOrThrow({ where: { id: claim1.id } })).netAmount
    ).toBe(499);
    expect(
      (await db.contractorClaim.findUniqueOrThrow({ where: { id: claim2.id } })).netAmount
    ).toBe(500);
  });

  it("rejects a same-contractor settlement whose source machine relationship was altered", async () => {
    const contractor = await makeContractor(users.admin.id);
    const contract = await makeContract(contractor.id, users.admin.id);
    const machineA = await makeMachine(contractor.id, users.admin.id);
    const machineB = await makeMachine(contractor.id, users.admin.id);
    const claim = await makeDraftClaim(contractor.id, contract.id, users.admin.id);
    const { settlement } = await makeSupplySettlement(
      contractor.id,
      machineA.id,
      users.admin.id
    );
    await db.supplySettlement.update({
      where: { id: settlement.id },
      data: { machineryId: machineB.id },
    });

    await expect(
      applySettlementToClaim(settlement.id, claim.id, adminActor)
    ).rejects.toMatchObject({ status: 409 });

    const fresh = await db.supplySettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    expect(fresh.status).toBe("PENDING");
    expect(fresh.claimId).toBeNull();
    expect(await db.contractorDeduction.count({ where: { claimId: claim.id } })).toBe(0);
    expect(
      (await db.contractorClaim.findUniqueOrThrow({ where: { id: claim.id } })).netAmount
    ).toBe(500);
  });

  it("rejects a same-contractor supply settlement from a different project", async () => {
    const contractor = await makeContractor(users.admin.id);
    const contract = await makeContract(contractor.id, users.admin.id, {
      projectName: "Project Alpha",
    });
    const machine = await makeMachine(contractor.id, users.admin.id);
    const claim = await makeDraftClaim(contractor.id, contract.id, users.admin.id);
    const { settlement } = await makeSupplySettlement(
      contractor.id,
      machine.id,
      users.admin.id,
      { projectId: "Project Beta" }
    );

    await expect(
      applySettlementToClaim(settlement.id, claim.id, adminActor)
    ).rejects.toMatchObject({ status: 409 });

    const fresh = await db.supplySettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    expect(fresh.status).toBe("PENDING");
    expect(fresh.claimId).toBeNull();
    expect(await db.contractorDeduction.count({ where: { claimId: claim.id } })).toBe(0);
  });

  it("rejects a claim whose contract belongs to a different contractor", async () => {
    const contractor = await makeContractor(users.admin.id);
    const contract = await makeContract(contractor.id, users.admin.id);
    const other = await makeContractor(users.admin.id);
    const otherContract = await makeContract(other.id, users.admin.id);
    const machine = await makeMachine(contractor.id, users.admin.id);
    const malformedClaim = await makeDraftClaim(
      contractor.id,
      otherContract.id,
      users.admin.id
    );
    const { settlement } = await makeSupplySettlement(
      contractor.id,
      machine.id,
      users.admin.id
    );

    await expect(
      applySettlementToClaim(settlement.id, malformedClaim.id, adminActor)
    ).rejects.toMatchObject({ status: 409 });

    const fresh = await db.supplySettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    expect(fresh.status).toBe("PENDING");
    expect(fresh.claimId).toBeNull();
    expect(
      await db.contractorDeduction.count({ where: { claimId: malformedClaim.id } })
    ).toBe(0);
  });

  it("refuses detach after the bound claim's contractor relationship is altered", async () => {
    const contractor = await makeContractor(users.admin.id);
    const contract = await makeContract(contractor.id, users.admin.id);
    const other = await makeContractor(users.admin.id);
    const machine = await makeMachine(contractor.id, users.admin.id);
    const claim = await makeDraftClaim(contractor.id, contract.id, users.admin.id);
    const { settlement } = await makeSupplySettlement(
      contractor.id,
      machine.id,
      users.admin.id
    );
    await applySettlementToClaim(settlement.id, claim.id, adminActor);
    await db.contractorClaim.update({
      where: { id: claim.id },
      data: { contractorId: other.id },
    });

    await expect(
      removeSettlementFromClaim(settlement.id, claim.id, adminActor)
    ).rejects.toMatchObject({ status: 400 });

    const fresh = await db.supplySettlement.findUniqueOrThrow({
      where: { id: settlement.id },
    });
    expect(fresh.status).toBe("APPLIED");
    expect(fresh.claimId).toBe(claim.id);
    expect(
      await db.contractorDeduction.count({ where: { supplySettlementId: settlement.id } })
    ).toBe(1);
  });

  it("validates fuel settlement source contractor and machinery relationships", async () => {
    const contractor = await makeContractor(users.admin.id);
    const contract = await makeContract(contractor.id, users.admin.id);
    const machineA = await makeMachine(contractor.id, users.admin.id);
    const machineB = await makeMachine(contractor.id, users.admin.id);
    const claim1 = await makeDraftClaim(contractor.id, contract.id, users.admin.id);
    const claim2 = await makeDraftClaim(contractor.id, contract.id, users.admin.id);

    const valid = await makeFuelSettlement(contractor.id, machineA.id, users.admin.id);
    const updated = await applySettlementToClaim(valid.settlement.id, claim1.id, adminActor);
    expect(updated.deductionsTotal).toBe(1);
    const deduction = await db.contractorDeduction.findFirstOrThrow({
      where: { supplySettlementId: valid.settlement.id },
    });
    expect(deduction.type).toBe("FUEL");

    const mismatchMachine = await makeFuelSettlement(
      contractor.id,
      machineA.id,
      users.admin.id
    );
    await db.fuelTransaction.update({
      where: { id: mismatchMachine.fuelTransaction.id },
      data: { machineryId: machineB.id },
    });
    await expect(
      applySettlementToClaim(mismatchMachine.settlement.id, claim2.id, adminActor)
    ).rejects.toMatchObject({ status: 409 });

    const other = await makeContractor(users.admin.id);
    const mismatchContractor = await makeFuelSettlement(
      contractor.id,
      machineA.id,
      users.admin.id
    );
    await db.fuelTransaction.update({
      where: { id: mismatchContractor.fuelTransaction.id },
      data: { contractorId: other.id },
    });
    await expect(
      applySettlementToClaim(mismatchContractor.settlement.id, claim2.id, adminActor)
    ).rejects.toMatchObject({ status: 409 });

    const untouched = await db.supplySettlement.findUniqueOrThrow({
      where: { id: mismatchMachine.settlement.id },
    });
    expect(untouched.status).toBe("PENDING");
    expect(untouched.claimId).toBeNull();
    const untouched2 = await db.supplySettlement.findUniqueOrThrow({
      where: { id: mismatchContractor.settlement.id },
    });
    expect(untouched2.status).toBe("PENDING");
    expect(untouched2.claimId).toBeNull();
    expect(await db.contractorDeduction.count({ where: { claimId: claim2.id } })).toBe(0);
  });

  it("scopes direct settlement application to a claim and source visible to the actor", async () => {
    const managerContractor = await makeContractor(users.manager.id);
    const managerContract = await makeContract(
      managerContractor.id,
      users.manager.id
    );
    const managerMachine = await makeMachine(managerContractor.id, users.manager.id);
    const managerClaim = await makeDraftClaim(
      managerContractor.id,
      managerContract.id,
      users.manager.id
    );
    const managerSupply = await makeSupplySettlement(
      managerContractor.id,
      managerMachine.id,
      users.manager.id
    );

    const adminContractor = await makeContractor(users.admin.id);
    const adminContract = await makeContract(adminContractor.id, users.admin.id);
    const adminMachine = await makeMachine(adminContractor.id, users.admin.id);
    const adminClaim = await makeDraftClaim(
      adminContractor.id,
      adminContract.id,
      users.admin.id
    );
    const adminSupply = await makeSupplySettlement(
      adminContractor.id,
      adminMachine.id,
      users.admin.id
    );

    await expect(
      applySettlementToClaim(managerSupply.settlement.id, adminClaim.id, managerActor)
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      applySettlementToClaim(adminSupply.settlement.id, managerClaim.id, managerActor)
    ).rejects.toMatchObject({ status: 404 });

    const untouched = await db.supplySettlement.findUniqueOrThrow({
      where: { id: managerSupply.settlement.id },
    });
    expect(untouched.status).toBe("PENDING");
    expect(untouched.claimId).toBeNull();
    expect(await db.contractorDeduction.count({ where: { claimId: adminClaim.id } })).toBe(0);
    expect(await db.contractorDeduction.count({ where: { claimId: managerClaim.id } })).toBe(0);
  });
});
