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
