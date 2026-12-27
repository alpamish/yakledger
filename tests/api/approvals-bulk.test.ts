import { POST as BULK_POST } from "@/app/api/approvals/bulk/route";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN } from "../helpers";
import { companyWalletService } from "@/services/company-wallet.service";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let contractorId: string;

beforeAll(async () => {
  tokens = await seedUsers();
  const contractor = await db.contractor.create({
    data: {
      contractorName: "Bulk Test Contractor",
      fatherName: "F",
      contractorType: "OTHER",
      phoneNumber: "0700000001",
      status: "ACTIVE",
      createdBy: TEST_ADMIN.id,
    },
  });
  contractorId = contractor.id;
});

async function seedPendingFuelUsage(id: string) {
  await db.fuelUsage.create({
    data: {
      id,
      contractorId,
      machineryId: null,
      fuelType: "DIESEL",
      quantity: 10,
      unitPrice: 2,
      totalCost: 20,
      date: new Date(),
      createdBy: TEST_ADMIN.id,
      approvalStatus: "PENDING",
    },
  });
}

describe("/api/approvals/bulk — bulk approve", () => {
  it("rejects an empty items array", async () => {
    const res = await BULK_POST(
      buildApprovalRequest(tokens.adminToken, { items: [] })
    );
    expect(res.status).toBe(400);
  });

  it("approves multiple pending records and returns counts", async () => {
    await seedPendingFuelUsage("fu_bulk_1");
    await seedPendingFuelUsage("fu_bulk_2");

    const res = await BULK_POST(
      buildApprovalRequest(tokens.adminToken, {
        items: [
          { entity: "fuelUsage", id: "fu_bulk_1" },
          { entity: "fuelUsage", id: "fu_bulk_2" },
        ],
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.approved).toBe(2);
    expect(body.data.skipped).toBe(0);

    const rec1 = await db.fuelUsage.findUniqueOrThrow({ where: { id: "fu_bulk_1" } });
    const rec2 = await db.fuelUsage.findUniqueOrThrow({ where: { id: "fu_bulk_2" } });
    expect(rec1.approvalStatus).toBe("APPROVED");
    expect(rec2.approvalStatus).toBe("APPROVED");
    expect(rec1.approvedById).toBe(TEST_ADMIN.id);
    expect(rec1.approvedAt).not.toBeNull();
  });

  it("skips already-approved records without erroring", async () => {
    await seedPendingFuelUsage("fu_bulk_3");
    await db.fuelUsage.update({
      where: { id: "fu_bulk_3" },
      data: { approvalStatus: "APPROVED" },
    });

    const res = await BULK_POST(
      buildApprovalRequest(tokens.adminToken, {
        items: [{ entity: "fuelUsage", id: "fu_bulk_3" }],
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.approved).toBe(0);
    expect(body.data.skipped).toBe(1);
  });

  it("creates an audit log for each approved record", async () => {
    await seedPendingFuelUsage("fu_bulk_4");
    await BULK_POST(
      buildApprovalRequest(tokens.adminToken, {
        items: [{ entity: "fuelUsage", id: "fu_bulk_4" }],
      })
    );

    const logs = await db.auditLog.findMany({ where: { entityId: "fu_bulk_4", action: "APPROVE" } });
    expect(logs.length).toBe(1);
    expect(logs[0].userId).toBe(TEST_ADMIN.id);
  });
});

describe("/api/approvals/bulk — concurrency and scope", () => {
  it("deducts a company wallet once when a pending expense is bulk-approved concurrently", async () => {
    const wallet = await companyWalletService.create({
      name: `Bulk Approve Wallet ${Date.now()}`,
      type: "CASH",
      currency: "AFN",
      initialBalance: 1000,
      createdBy: TEST_ADMIN.id,
    });
    const expense = await db.expense.create({
      data: {
        title: "Bulk approve concurrent expense",
        category: "MISCELLANEOUS",
        amount: 120,
        paymentMethod: "CASH",
        paidTo: "Vendor",
        paidBy: "Company",
        expenseDate: new Date(),
        walletId: wallet.id,
        deductFromWallet: false,
        createdBy: TEST_ADMIN.id,
        approvalStatus: "PENDING",
      },
    });

    const body = { items: [{ entity: "expense", id: expense.id }] };
    const [first, second] = await Promise.all([
      BULK_POST(buildApprovalRequest(tokens.adminToken, body)),
      BULK_POST(buildApprovalRequest(tokens.adminToken, body)),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const results = [await first.json(), await second.json()];
    expect(results.reduce((sum, result) => sum + result.data.approved, 0)).toBe(1);

    const stored = await db.expense.findUniqueOrThrow({ where: { id: expense.id } });
    expect(stored.approvalStatus).toBe("APPROVED");
    const refreshed = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(refreshed.balance).toBe(880);
    const txns = await db.walletTransaction.findMany({
      where: { walletId: wallet.id, type: "EXPENSE", expenseId: expense.id },
    });
    expect(txns).toHaveLength(1);
    expect(txns[0].amount).toBe(-120);
  });

  it("bulk-approves only attendance records in the caller's roster scope", async () => {
    const permission = await db.permission.findUniqueOrThrow({
      where: { name: "employees:attendance:manage" },
    });
    await db.userPermission.upsert({
      where: {
        userId_permissionId: {
          userId: tokens.user.id,
          permissionId: permission.id,
        },
      },
      create: { userId: tokens.user.id, permissionId: permission.id, granted: true },
      update: { granted: true },
    });
    const owned = await db.employee.create({
      data: {
        fullName: "Bulk Approval Owned Employee",
        fatherName: "F",
        phoneNumber: "0700000013",
        jobTitle: "Operator",
        department: "OPERATIONS",
        hireDate: new Date("2026-01-01"),
        createdBy: tokens.user.id,
      },
    });
    const foreign = await db.employee.create({
      data: {
        fullName: "Bulk Approval Foreign Employee",
        fatherName: "F",
        phoneNumber: "0700000014",
        jobTitle: "Operator",
        department: "OPERATIONS",
        hireDate: new Date("2026-01-01"),
        createdBy: TEST_ADMIN.id,
      },
    });
    const ownedRecord = await db.attendance.create({
      data: {
        employeeId: owned.id,
        date: new Date("2026-11-02"),
        status: "PRESENT",
        createdBy: TEST_ADMIN.id,
        approvalStatus: "PENDING",
      },
    });
    const foreignRecord = await db.attendance.create({
      data: {
        employeeId: foreign.id,
        date: new Date("2026-11-02"),
        status: "ABSENT",
        createdBy: TEST_ADMIN.id,
        approvalStatus: "PENDING",
      },
    });

    try {
      const response = await BULK_POST(
        buildApprovalRequest(tokens.userToken, {
          items: [
            { entity: "attendance", id: ownedRecord.id },
            { entity: "attendance", id: foreignRecord.id },
          ],
        })
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data.approved).toBe(1);
      expect(body.data.skipped).toBe(1);
      expect((await db.attendance.findUniqueOrThrow({ where: { id: ownedRecord.id } })).approvalStatus).toBe("APPROVED");
      expect((await db.attendance.findUniqueOrThrow({ where: { id: foreignRecord.id } })).approvalStatus).toBe("PENDING");
    } finally {
      await db.attendance.deleteMany({
        where: { id: { in: [ownedRecord.id, foreignRecord.id] } },
      });
      await db.employee.deleteMany({
        where: { id: { in: [owned.id, foreign.id] } },
      });
      await db.userPermission.deleteMany({
        where: { userId: tokens.user.id, permissionId: permission.id },
      });
    }
  });

  it("does not bulk-approve a cash transaction outside the caller's record scope", async () => {
    const advance = await db.cashTransaction.create({
      data: {
        employeeId: tokens.employee.id,
        type: "ADVANCE",
        amount: 5000,
        approvalStatus: "PENDING",
        createdBy: TEST_ADMIN.id,
      },
    });

    const response = await BULK_POST(
      buildApprovalRequest(tokens.managerToken, {
        items: [{ entity: "cashTransaction", id: advance.id }],
      })
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.approved).toBe(0);
    expect(body.data.skipped).toBe(1);
    const unchanged = await db.cashTransaction.findUniqueOrThrow({ where: { id: advance.id } });
    expect(unchanged.approvalStatus).toBe("PENDING");
    expect(unchanged.paidAt).toBeNull();
  });
});

function buildApprovalRequest(token: string, body: unknown) {
  const headers = new Headers();
  headers.set("Content-Type", "application/json");
  headers.set("Authorization", `Bearer ${token}`);
  const init: RequestInit = { method: "POST", headers, body: JSON.stringify(body) };
  return new Request("http://localhost:3000/api/approvals/bulk", init) as never;
}
