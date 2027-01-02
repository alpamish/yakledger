import { beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/approvals/route";
import { POST as APPROVAL_ACTION } from "@/app/api/approvals/[entity]/[id]/route";
import { POST as BULK_POST } from "@/app/api/approvals/bulk/route";
import { db } from "@/lib/db";
import { companyWalletService } from "@/services/company-wallet.service";
import {
  buildRequest,
  grantRecordAccess,
  seedUsers,
  type SeedResult,
} from "../helpers";

let s: SeedResult;
let seq = 0;

beforeAll(async () => {
  s = await seedUsers();
});

async function makeEmployee(ownerId: string, label: string) {
  seq += 1;
  const employee = await db.employee.create({
    data: {
      fullName: `Approval Scope ${label} ${seq}`,
      fatherName: "Test",
      phoneNumber: `071${String(seq).padStart(7, "0")}`,
      jobTitle: "Worker",
      department: "OPERATIONS",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: ownerId,
    },
  });
  await db.employeeCashAccount.create({ data: { employeeId: employee.id } });
  return employee;
}

async function makeAdvance(
  employeeId: string,
  overrides: Record<string, unknown> = {}
) {
  return db.cashTransaction.create({
    data: {
      employeeId,
      type: "ADVANCE",
      amount: 100,
      approvalStatus: "PENDING",
      createdBy: s.admin.id,
      ...overrides,
    },
  });
}

async function makeTransfer(
  fromEmployeeId: string,
  toEmployeeId: string,
  overrides: Record<string, unknown> = {}
) {
  return db.transfer.create({
    data: {
      fromEmployeeId,
      toEmployeeId,
      amount: 50,
      approvalStatus: "PENDING",
      createdBy: s.admin.id,
      ...overrides,
    },
  });
}

function approvalCall(
  token: string,
  entity: string,
  id: string,
  action: "approve" | "reject" = "approve"
) {
  return APPROVAL_ACTION(
    buildRequest(`/api/approvals/${entity}/${id}`, {
      token,
      method: "POST",
      body: { action },
    }),
    { params: Promise.resolve({ entity, id }) }
  );
}

function bulkCall(token: string, items: Array<{ entity: string; id: string }>) {
  return BULK_POST(
    buildRequest("/api/approvals/bulk", {
      token,
      method: "POST",
      body: { items },
    })
  );
}

describe("generic approvals — cash transaction and transfer scope", () => {
  it("lists and counts only employee-scoped cash transactions and transfers, never relying on createdBy", async () => {
    const owned1 = await makeEmployee(s.manager.id, "owned-list-1");
    const owned2 = await makeEmployee(s.manager.id, "owned-list-2");
    const foreign = await makeEmployee(s.admin.id, "foreign-list");

    const visibleAdvance = await makeAdvance(owned1.id, { createdBy: s.admin.id });
    const hiddenAdvance = await makeAdvance(foreign.id, { createdBy: s.manager.id });
    // A record-level grant does not substitute for the real employee scope.
    await grantRecordAccess("cashTransaction", hiddenAdvance.id, s.manager.id);

    const visibleTransfer = await makeTransfer(owned1.id, owned2.id, {
      createdBy: s.admin.id,
    });
    const mixedTransfer = await makeTransfer(owned1.id, foreign.id, {
      createdBy: s.manager.id,
    });
    const foreignTransfer = await makeTransfer(foreign.id, owned2.id, {
      createdBy: s.manager.id,
    });

    const cashRes = await GET(
      buildRequest("/api/approvals?status=PENDING&entity=cashTransaction", {
        token: s.managerToken,
      })
    );
    expect(cashRes.status).toBe(200);
    const cashBody = await cashRes.json();
    expect(cashBody.data.items.map((item: { id: string }) => item.id)).toEqual([
      visibleAdvance.id,
    ]);
    expect(cashBody.data.counts.cashTransaction).toBe(1);
    expect(cashBody.data.counts.transfer).toBe(0);

    const transferRes = await GET(
      buildRequest("/api/approvals?status=PENDING&entity=transfer", {
        token: s.managerToken,
      })
    );
    expect(transferRes.status).toBe(200);
    const transferBody = await transferRes.json();
    expect(transferBody.data.items.map((item: { id: string }) => item.id)).toEqual([
      visibleTransfer.id,
    ]);
    expect(transferBody.data.counts.transfer).toBe(1);

    const allRes = await GET(
      buildRequest("/api/approvals?status=PENDING", { token: s.managerToken })
    );
    const allBody = await allRes.json();
    const visibleIds = allBody.data.items.map((item: { id: string }) => item.id);
    expect(visibleIds).toContain(visibleAdvance.id);
    expect(visibleIds).toContain(visibleTransfer.id);
    expect(visibleIds).not.toContain(hiddenAdvance.id);
    expect(visibleIds).not.toContain(mixedTransfer.id);
    expect(visibleIds).not.toContain(foreignTransfer.id);
    expect(allBody.data.counts.cashTransaction).toBe(1);
    expect(allBody.data.counts.transfer).toBe(1);
    expect(allBody.data.total).toBe(2);

    // Admin retains company-wide queue visibility.
    const adminRes = await GET(
      buildRequest("/api/approvals?status=PENDING", { token: s.adminToken })
    );
    const adminBody = await adminRes.json();
    expect(adminBody.data.counts.cashTransaction).toBe(2);
    expect(adminBody.data.counts.transfer).toBe(3);
  });

  it("allows an explicit employee grant to authorize list and approval", async () => {
    const foreign = await makeEmployee(s.admin.id, "granted");
    const advance = await makeAdvance(foreign.id, { createdBy: s.admin.id });

    const before = await approvalCall(s.managerToken, "cashTransaction", advance.id);
    expect(before.status).toBe(404);
    expect(
      (await db.cashTransaction.findUniqueOrThrow({ where: { id: advance.id } })).approvalStatus
    ).toBe("PENDING");

    await grantRecordAccess("employee", foreign.id, s.manager.id, "view");

    const listRes = await GET(
      buildRequest("/api/approvals?status=PENDING&entity=cashTransaction", {
        token: s.managerToken,
      })
    );
    const listBody = await listRes.json();
    expect(listBody.data.items.map((item: { id: string }) => item.id)).toContain(advance.id);

    const approved = await approvalCall(s.managerToken, "cashTransaction", advance.id);
    expect(approved.status).toBe(200);
    const stored = await db.cashTransaction.findUniqueOrThrow({ where: { id: advance.id } });
    expect(stored.approvalStatus).toBe("APPROVED");
    expect(stored.approvedById).toBe(s.manager.id);
  });

  it("returns non-disclosing 404 for out-of-scope and nonexistent cash/transfer approvals and rejects without side effects", async () => {
    const foreign = await makeEmployee(s.admin.id, "foreign-single");
    const foreignAdvance = await makeAdvance(foreign.id, { createdBy: s.manager.id });
    const foreignTransfer = await makeTransfer(s.employee.id, foreign.id, {
      createdBy: s.manager.id,
    });
    await grantRecordAccess("cashTransaction", foreignAdvance.id, s.manager.id);

    for (const action of ["approve", "reject"] as const) {
      const denied = await approvalCall(
        s.managerToken,
        "cashTransaction",
        foreignAdvance.id,
        action
      );
      const missing = await approvalCall(
        s.managerToken,
        "cashTransaction",
        "missing-cash-id",
        action
      );
      expect(denied.status).toBe(404);
      expect(missing.status).toBe(404);
      expect(await denied.json()).toEqual(await missing.json());

      const deniedTransfer = await approvalCall(
        s.managerToken,
        "transfer",
        foreignTransfer.id,
        action
      );
      const missingTransfer = await approvalCall(
        s.managerToken,
        "transfer",
        "missing-transfer-id",
        action
      );
      expect(deniedTransfer.status).toBe(404);
      expect(missingTransfer.status).toBe(404);
      expect(await deniedTransfer.json()).toEqual(await missingTransfer.json());
    }

    const unchangedAdvance = await db.cashTransaction.findUniqueOrThrow({
      where: { id: foreignAdvance.id },
    });
    expect(unchangedAdvance.approvalStatus).toBe("PENDING");
    expect(unchangedAdvance.paidAt).toBeNull();
    const unchangedTransfer = await db.transfer.findUniqueOrThrow({
      where: { id: foreignTransfer.id },
    });
    expect(unchangedTransfer.approvalStatus).toBe("PENDING");
    expect(
      await db.auditLog.count({
        where: { entityId: { in: [foreignAdvance.id, foreignTransfer.id] } },
      })
    ).toBe(0);
    expect(
      await db.accountingEntry.count({ where: { cashTransactionId: foreignAdvance.id } })
    ).toBe(0);
  });

  it("approves and rejects in-scope cash transactions and transfers with atomic audits and wallet effects", async () => {
    const owned1 = await makeEmployee(s.manager.id, "owned-action-1");
    const owned2 = await makeEmployee(s.manager.id, "owned-action-2");

    const advance = await makeAdvance(owned1.id, { createdBy: s.admin.id });
    const approvedAdvance = await approvalCall(
      s.managerToken,
      "cashTransaction",
      advance.id
    );
    expect(approvedAdvance.status).toBe(200);
    const storedAdvance = await db.cashTransaction.findUniqueOrThrow({
      where: { id: advance.id },
    });
    expect(storedAdvance.approvalStatus).toBe("APPROVED");
    expect(storedAdvance.paidAt).toBeTruthy();
    expect(storedAdvance.approvedById).toBe(s.manager.id);
    expect(
      await db.accountingEntry.count({
        where: { cashTransactionId: advance.id, type: "ADVANCE_PAYMENT" },
      })
    ).toBe(1);
    expect(
      await db.auditLog.count({
        where: {
          entity: "CashTransaction",
          entityId: advance.id,
          action: "APPROVE",
          userId: s.manager.id,
        },
      })
    ).toBe(1);

    const rejectedAdvance = await makeAdvance(owned1.id, { createdBy: s.manager.id });
    const rejectAdvanceRes = await approvalCall(
      s.managerToken,
      "cashTransaction",
      rejectedAdvance.id,
      "reject"
    );
    expect(rejectAdvanceRes.status).toBe(200);
    expect(
      (await db.cashTransaction.findUniqueOrThrow({ where: { id: rejectedAdvance.id } }))
        .approvalStatus
    ).toBe("REJECTED");
    expect(
      await db.accountingEntry.count({ where: { cashTransactionId: rejectedAdvance.id } })
    ).toBe(0);
    expect(
      await db.auditLog.count({
        where: { entity: "CashTransaction", entityId: rejectedAdvance.id, action: "REJECT" },
      })
    ).toBe(1);

    const transfer = await makeTransfer(owned1.id, owned2.id, { createdBy: s.admin.id });
    const approvedTransfer = await approvalCall(s.managerToken, "transfer", transfer.id);
    expect(approvedTransfer.status).toBe(200);
    expect(
      (await db.transfer.findUniqueOrThrow({ where: { id: transfer.id } })).approvalStatus
    ).toBe("APPROVED");
    expect(
      await db.auditLog.count({
        where: {
          entity: "Transfer",
          entityId: transfer.id,
          action: "APPROVE",
          userId: s.manager.id,
        },
      })
    ).toBe(1);
    const fromAccount = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: owned1.id },
    });
    const toAccount = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: owned2.id },
    });
    // From employee also has the approved 100 advance, so balance = +100 - 50.
    expect(fromAccount.currentBalance).toBe(50);
    expect(toAccount.currentBalance).toBe(50);

    const rejectedTransfer = await makeTransfer(owned1.id, owned2.id, {
      createdBy: s.manager.id,
    });
    const rejectTransferRes = await approvalCall(
      s.managerToken,
      "transfer",
      rejectedTransfer.id,
      "reject"
    );
    expect(rejectTransferRes.status).toBe(200);
    expect(
      (await db.transfer.findUniqueOrThrow({ where: { id: rejectedTransfer.id } }))
        .approvalStatus
    ).toBe("REJECTED");
    expect(
      await db.auditLog.count({
        where: { entity: "Transfer", entityId: rejectedTransfer.id, action: "REJECT" },
      })
    ).toBe(1);
    expect(
      (await db.employeeCashAccount.findUniqueOrThrow({ where: { employeeId: owned1.id } }))
        .currentBalance
    ).toBe(50);
    expect(
      (await db.employeeCashAccount.findUniqueOrThrow({ where: { employeeId: owned2.id } }))
        .currentBalance
    ).toBe(50);
  });

  it("bulk-approves mixed authorized, foreign, and nonexistent items with matching non-disclosing skips", async () => {
    const owned1 = await makeEmployee(s.manager.id, "bulk-1");
    const owned2 = await makeEmployee(s.manager.id, "bulk-2");
    const foreign = await makeEmployee(s.admin.id, "bulk-foreign");

    const authorizedAdvance = await makeAdvance(owned1.id, { createdBy: s.admin.id });
    const foreignAdvance = await makeAdvance(foreign.id, { createdBy: s.manager.id });
    await grantRecordAccess("cashTransaction", foreignAdvance.id, s.manager.id);
    const authorizedTransfer = await makeTransfer(owned1.id, owned2.id, {
      createdBy: s.admin.id,
    });
    const mixedTransfer = await makeTransfer(owned1.id, foreign.id, {
      createdBy: s.manager.id,
    });

    const res = await bulkCall(s.managerToken, [
      { entity: "cashTransaction", id: authorizedAdvance.id },
      { entity: "cashTransaction", id: foreignAdvance.id },
      { entity: "cashTransaction", id: "missing-bulk-cash" },
      { entity: "transfer", id: authorizedTransfer.id },
      { entity: "transfer", id: mixedTransfer.id },
    ]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.approved).toBe(2);
    expect(body.data.skipped).toBe(3);

    const foreignError = body.data.errors.find((e: string) =>
      e.startsWith(`cashTransaction:${foreignAdvance.id}`)
    );
    const missingError = body.data.errors.find((e: string) =>
      e.startsWith("cashTransaction:missing-bulk-cash")
    );
    expect(foreignError).toMatch(/ - not found$/);
    expect(missingError).toMatch(/ - not found$/);
    expect(foreignError.split(" - ")[1]).toBe(missingError.split(" - ")[1]);

    expect(
      (await db.cashTransaction.findUniqueOrThrow({ where: { id: authorizedAdvance.id } }))
        .approvalStatus
    ).toBe("APPROVED");
    expect(
      (await db.transfer.findUniqueOrThrow({ where: { id: authorizedTransfer.id } }))
        .approvalStatus
    ).toBe("APPROVED");
    const stillPendingAdvance = await db.cashTransaction.findUniqueOrThrow({
      where: { id: foreignAdvance.id },
    });
    expect(stillPendingAdvance.approvalStatus).toBe("PENDING");
    expect(stillPendingAdvance.paidAt).toBeNull();
    expect(
      (await db.transfer.findUniqueOrThrow({ where: { id: mixedTransfer.id } })).approvalStatus
    ).toBe("PENDING");

    expect(
      await db.auditLog.count({
        where: { entityId: { in: [foreignAdvance.id, mixedTransfer.id] }, action: "APPROVE" },
      })
    ).toBe(0);
    expect(
      await db.accountingEntry.count({ where: { cashTransactionId: foreignAdvance.id } })
    ).toBe(0);
  });

  it("rolls back a failed single approval cleanly and succeeds on retry after funding", async () => {
    const employee = await makeEmployee(s.admin.id, "rollback-single");
    const wallet = await companyWalletService.create({
      name: `Approval Rollback Wallet ${Date.now()}`,
      createdBy: s.admin.id,
      initialBalance: 100,
    });
    const advance = await makeAdvance(employee.id, {
      amount: 500,
      paymentMethod: "COMPANY_WALLET",
      walletId: wallet.id,
      createdBy: s.admin.id,
    });

    const failed = await approvalCall(s.adminToken, "cashTransaction", advance.id);
    expect(failed.status).toBe(409);

    const afterFailure = await db.cashTransaction.findUniqueOrThrow({
      where: { id: advance.id },
    });
    expect(afterFailure.approvalStatus).toBe("PENDING");
    expect(afterFailure.paidAt).toBeNull();
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(100);
    expect(
      await db.walletTransaction.count({
        where: { walletId: wallet.id, type: "ADVANCE" },
      })
    ).toBe(0);
    expect(
      await db.accountingEntry.count({ where: { cashTransactionId: advance.id } })
    ).toBe(0);
    expect(
      await db.auditLog.count({
        where: { entityId: advance.id, action: "APPROVE" },
      })
    ).toBe(0);

    await companyWalletService.fund(wallet.id, 1000, s.admin.id, "retry funding");

    const retried = await approvalCall(s.adminToken, "cashTransaction", advance.id);
    expect(retried.status).toBe(200);
    const stored = await db.cashTransaction.findUniqueOrThrow({ where: { id: advance.id } });
    expect(stored.approvalStatus).toBe("APPROVED");
    expect(stored.paidAt).toBeTruthy();
    expect((await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } })).balance).toBe(600);
    expect(
      await db.accountingEntry.count({
        where: { cashTransactionId: advance.id, type: "ADVANCE_PAYMENT" },
      })
    ).toBe(1);
    expect(
      await db.auditLog.count({ where: { entityId: advance.id, action: "APPROVE" } })
    ).toBe(1);
  });

  it("keeps each bulk item atomic: one failing item rolls back while a valid item commits", async () => {
    const failingEmployee = await makeEmployee(s.admin.id, "bulk-rollback-bad");
    const goodEmployee = await makeEmployee(s.admin.id, "bulk-rollback-good");
    const wallet = await companyWalletService.create({
      name: `Bulk Rollback Wallet ${Date.now()}`,
      createdBy: s.admin.id,
      initialBalance: 50,
    });
    const failingAdvance = await makeAdvance(failingEmployee.id, {
      amount: 500,
      paymentMethod: "COMPANY_WALLET",
      walletId: wallet.id,
      createdBy: s.admin.id,
    });
    const goodAdvance = await makeAdvance(goodEmployee.id, {
      amount: 10,
      paymentMethod: "CASH",
      createdBy: s.admin.id,
    });

    const res = await bulkCall(s.adminToken, [
      { entity: "cashTransaction", id: failingAdvance.id },
      { entity: "cashTransaction", id: goodAdvance.id },
    ]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.approved).toBe(1);
    expect(body.data.skipped).toBe(1);

    const failed = await db.cashTransaction.findUniqueOrThrow({
      where: { id: failingAdvance.id },
    });
    expect(failed.approvalStatus).toBe("PENDING");
    expect(failed.paidAt).toBeNull();
    expect(
      await db.walletTransaction.count({
        where: { walletId: wallet.id, type: "ADVANCE" },
      })
    ).toBe(0);
    expect(
      await db.accountingEntry.count({ where: { cashTransactionId: failingAdvance.id } })
    ).toBe(0);
    expect(
      await db.auditLog.count({ where: { entityId: failingAdvance.id, action: "APPROVE" } })
    ).toBe(0);

    const good = await db.cashTransaction.findUniqueOrThrow({
      where: { id: goodAdvance.id },
    });
    expect(good.approvalStatus).toBe("APPROVED");
    expect(good.paidAt).toBeTruthy();
    expect(
      await db.accountingEntry.count({
        where: { cashTransactionId: goodAdvance.id, type: "ADVANCE_PAYMENT" },
      })
    ).toBe(1);
    expect(
      await db.auditLog.count({ where: { entityId: goodAdvance.id, action: "APPROVE" } })
    ).toBe(1);
  });

  it("serializes concurrent single and bulk approvals so financial effects post once", async () => {
    const employee = await makeEmployee(s.manager.id, "concurrent-single");
    const advance = await makeAdvance(employee.id, { createdBy: s.admin.id });

    const [first, second] = await Promise.all([
      approvalCall(s.managerToken, "cashTransaction", advance.id),
      approvalCall(s.managerToken, "cashTransaction", advance.id),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(
      await db.accountingEntry.count({
        where: { cashTransactionId: advance.id, type: "ADVANCE_PAYMENT" },
      })
    ).toBe(1);
    expect(
      await db.auditLog.count({
        where: { entity: "CashTransaction", entityId: advance.id, action: "APPROVE" },
      })
    ).toBe(1);
    expect(
      (await db.employeeCashAccount.findUniqueOrThrow({ where: { employeeId: employee.id } }))
        .currentBalance
    ).toBe(100);

    const bulkEmployee = await makeEmployee(s.manager.id, "concurrent-bulk");
    const bulkAdvance = await makeAdvance(bulkEmployee.id, { createdBy: s.admin.id });
    const items = [{ entity: "cashTransaction", id: bulkAdvance.id }];
    const [bulkA, bulkB] = await Promise.all([
      bulkCall(s.managerToken, items),
      bulkCall(s.managerToken, items),
    ]);
    expect(bulkA.status).toBe(200);
    expect(bulkB.status).toBe(200);
    const bulkBodies = [await bulkA.json(), await bulkB.json()];
    expect(bulkBodies.reduce((sum, body) => sum + body.data.approved, 0)).toBe(1);
    expect(
      await db.accountingEntry.count({
        where: { cashTransactionId: bulkAdvance.id, type: "ADVANCE_PAYMENT" },
      })
    ).toBe(1);
    expect(
      await db.auditLog.count({
        where: { entity: "CashTransaction", entityId: bulkAdvance.id, action: "APPROVE" },
      })
    ).toBe(1);
  });

  it("serializes concurrent approve and reject on the same transfer with one audit and consistent balances", async () => {
    const from = await makeEmployee(s.manager.id, "concurrent-transfer-from");
    const to = await makeEmployee(s.manager.id, "concurrent-transfer-to");
    const transfer = await makeTransfer(from.id, to.id, {
      amount: 75,
      createdBy: s.admin.id,
    });

    const [approveRes, rejectRes] = await Promise.all([
      approvalCall(s.managerToken, "transfer", transfer.id, "approve"),
      approvalCall(s.managerToken, "transfer", transfer.id, "reject"),
    ]);
    expect([approveRes.status, rejectRes.status].sort()).toEqual([200, 409]);

    const stored = await db.transfer.findUniqueOrThrow({ where: { id: transfer.id } });
    expect(["APPROVED", "REJECTED"]).toContain(stored.approvalStatus);
    expect(
      await db.auditLog.count({
        where: { entity: "Transfer", entityId: transfer.id },
      })
    ).toBe(1);
    const fromAccount = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: from.id },
    });
    const toAccount = await db.employeeCashAccount.findUniqueOrThrow({
      where: { employeeId: to.id },
    });
    if (stored.approvalStatus === "APPROVED") {
      expect(fromAccount.currentBalance).toBe(-75);
      expect(toAccount.currentBalance).toBe(75);
    } else {
      expect(fromAccount.currentBalance).toBe(0);
      expect(toAccount.currentBalance).toBe(0);
    }
  });
});
