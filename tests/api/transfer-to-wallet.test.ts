import { POST } from "@/app/api/employee-wallet/transfer-to-wallet/route";
import { POST as transferEmployees } from "@/app/api/employee-wallet/transfer/route";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, TEST_USER } from "../helpers";
import { companyWalletService } from "@/services/company-wallet.service";
import { walletService } from "@/services/wallet.service";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let walletId: string;
let secondEmployeeId = "";

beforeAll(async () => {
  tokens = await seedUsers();
  const secondEmployee = await db.employee.create({
    data: {
      fullName: "Transfer Destination", fatherName: "Test", phoneNumber: "0700000002",
      jobTitle: "Worker", department: "OPERATIONS", hireDate: new Date(), createdBy: tokens.admin.id,
    },
  });
  secondEmployeeId = secondEmployee.id;
  const wallet = await companyWalletService.create({
    name: "Route Test Wallet",
    createdBy: tokens.admin.id,
  });
  walletId = wallet.id;
  // Seed balance via the real flow: account + approved advance.
  await db.employeeCashAccount.create({ data: { employeeId: tokens.employee.id } });
  await db.cashTransaction.create({
    data: {
      employeeId: tokens.employee.id,
      type: "ADVANCE",
      amount: 10000,
      approvalStatus: "APPROVED",
      createdBy: tokens.admin.id,
      approvedById: tokens.admin.id,
      approvedAt: new Date(),
    },
  });
  await walletService.recomputeBalance(tokens.employee.id);
});

describe("POST /api/employee-wallet/transfer", () => {
  it("transfers between two accessible employees atomically", async () => {
    const res = await transferEmployees(buildRequest("/api/employee-wallet/transfer", {
      token: tokens.adminToken,
      method: "POST",
      body: { fromEmployeeId: tokens.employee.id, toEmployeeId: secondEmployeeId, amount: 25, note: "test" },
    }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.fromEmployeeId).toBe(tokens.employee.id);
    expect(body.data.toEmployeeId).toBe(secondEmployeeId);
    const audit = await db.auditLog.findFirst({ where: { entityId: body.data.id, userId: tokens.admin.id } });
    expect(audit).toBeTruthy();
  });

  it("rejects transfer when either employee is outside the actor scope", async () => {
    const permission = await db.permission.findUnique({ where: { name: "cashAdvance:create" } });
    expect(permission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
      create: { userId: TEST_USER.id, permissionId: permission!.id, granted: true },
      update: { granted: true },
    });
    try {
      const res = await transferEmployees(buildRequest("/api/employee-wallet/transfer", {
        token: tokens.userToken,
        method: "POST",
        body: { fromEmployeeId: tokens.employee.id, toEmployeeId: secondEmployeeId, amount: 5 },
      }));
      expect(res.status).toBe(404);
    } finally {
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: permission!.id } });
    }
  });
});

describe("POST /api/employee-wallet/transfer-to-wallet", () => {
  it("transfers cash from an employee wallet to a company wallet", async () => {
    const accountBefore = await db.employeeCashAccount.findUnique({
      where: { employeeId: tokens.employee.id },
    });
    const walletBefore = await db.wallet.findUnique({ where: { id: walletId } });

    const res = await POST(
      buildRequest("/api/employee-wallet/transfer-to-wallet", {
        token: tokens.adminToken,
        method: "POST",
        body: { employeeId: tokens.employee.id, walletId, amount: 2500, note: "test transfer" },
      })
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.type).toBe("RETURN");
    expect(json.data.walletId).toBe(walletId);

    const account = await db.employeeCashAccount.findUnique({
      where: { employeeId: tokens.employee.id },
    });
    // The employee is debited exactly the transferred amount, wherever the
    // balance stood after earlier tests in this file.
    expect(account!.currentBalance).toBe(accountBefore!.currentBalance - 2500);

    const wallet = await db.wallet.findUnique({ where: { id: walletId } });
    expect(wallet!.balance).toBe(walletBefore!.balance + 2500);
  });

  it("rejects invalid amount", async () => {
    const res = await POST(
      buildRequest("/api/employee-wallet/transfer-to-wallet", {
        token: tokens.adminToken,
        method: "POST",
        body: { employeeId: tokens.employee.id, walletId, amount: 0 },
      })
    );
    expect(res.status).toBe(400);
  });

  it("denies a user without wallets:manage permission", async () => {
    const res = await POST(
      buildRequest("/api/employee-wallet/transfer-to-wallet", {
        token: tokens.userToken,
        method: "POST",
        body: { employeeId: tokens.employee.id, walletId, amount: 100 },
      })
    );
    expect(res.status).toBe(403);
  });

  it("requires cashAdvance:approve for forced transfers", async () => {
    // Owned by the USER so the employee-scope check passes and the forced
    // transfer reaches the cashAdvance:approve gate under test.
    const ownEmployee = await db.employee.create({
      data: {
        fullName: "Forced Transfer Employee",
        fatherName: "Test",
        phoneNumber: "0700000010",
        jobTitle: "Worker",
        department: "OPERATIONS",
        hireDate: new Date(),
        createdBy: TEST_USER.id,
      },
    });
    const names = ["cashAdvance:create", "wallets:manage"];
    const permissions = await db.permission.findMany({ where: { name: { in: names } } });
    expect(permissions).toHaveLength(2);
    for (const permission of permissions) {
      await db.userPermission.upsert({
        where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission.id } },
        create: { userId: TEST_USER.id, permissionId: permission.id, granted: true },
        update: { granted: true },
      });
    }
    try {
      const res = await POST(buildRequest("/api/employee-wallet/transfer-to-wallet", {
        token: tokens.userToken,
        method: "POST",
        body: { employeeId: ownEmployee.id, walletId, amount: 1, force: true },
      }));
      expect(res.status).toBe(403);
    } finally {
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: { in: permissions.map((p) => p.id) } } });
      await db.employee.deleteMany({ where: { id: ownEmployee.id } });
    }
  });
  it("does not transfer from an employee outside the actor scope", async () => {
    const names = ["cashAdvance:create", "wallets:manage"];
    const permissions = await db.permission.findMany({ where: { name: { in: names } } });
    expect(permissions).toHaveLength(2);
    for (const permission of permissions) {
      await db.userPermission.upsert({
        where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission.id } },
        create: { userId: TEST_USER.id, permissionId: permission.id, granted: true },
        update: { granted: true },
      });
    }
    try {
      const res = await POST(buildRequest("/api/employee-wallet/transfer-to-wallet", {
        token: tokens.userToken, method: "POST",
        body: { employeeId: tokens.employee.id, walletId, amount: 1 },
      }));
      expect(res.status).toBe(404);
    } finally {
      await db.userPermission.deleteMany({ where: { userId: TEST_USER.id, permissionId: { in: permissions.map((p) => p.id) } } });
    }
  });
  it("rejects transfer when employee has insufficient balance", async () => {
    const res = await POST(
      buildRequest("/api/employee-wallet/transfer-to-wallet", {
        token: tokens.adminToken,
        method: "POST",
        body: { employeeId: tokens.employee.id, walletId, amount: 999999 },
      })
    );
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toContain("Insufficient employee wallet balance");
  });

  it("force-receives cash even when employee balance is insufficient", async () => {
    const balanceBefore = await db.employeeCashAccount.findUnique({
      where: { employeeId: tokens.employee.id },
    });
    const employeeBalance = balanceBefore!.currentBalance;

    const res = await POST(
      buildRequest("/api/employee-wallet/transfer-to-wallet", {
        token: tokens.adminToken,
        method: "POST",
        body: {
          employeeId: tokens.employee.id,
          walletId,
          amount: employeeBalance + 500,
          note: "forced receive",
          force: true,
        },
      })
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.type).toBe("RETURN");

    const account = await db.employeeCashAccount.findUnique({
      where: { employeeId: tokens.employee.id },
    });
    expect(account!.currentBalance).toBe(-500);

    const wallet = await db.wallet.findUnique({ where: { id: walletId } });
    expect(wallet!.balance).toBe(employeeBalance + 500 + 2500);
  });
});

describe("concurrent employee-to-company-wallet transfers", () => {
  it("does not allow two transfers to spend the same employee balance", async () => {
    const employee = await db.employee.create({
      data: {
        fullName: "Concurrent Transfer Employee",
        fatherName: "Test",
        phoneNumber: "0700000099",
        jobTitle: "Worker",
        department: "OPERATIONS",
        hireDate: new Date(),
        createdBy: tokens.admin.id,
      },
    });
    const wallet = await db.wallet.create({
      data: { name: "Concurrent Transfer Wallet" },
    });

    const transferIds: string[] = [];
    try {
      await db.employeeCashAccount.create({ data: { employeeId: employee.id } });
      await db.cashTransaction.create({
        data: {
          employeeId: employee.id,
          type: "ADVANCE",
          amount: 10000,
          approvalStatus: "APPROVED",
          createdBy: tokens.admin.id,
          approvedById: tokens.admin.id,
          approvedAt: new Date(),
        },
      });
      await walletService.recomputeBalance(employee.id);

      const attempts = await Promise.allSettled([
        walletService.transferToCompanyWallet(
          employee.id, wallet.id, 7000, tokens.admin, "concurrent transfer test"
        ),
        walletService.transferToCompanyWallet(
          employee.id, wallet.id, 7000, tokens.admin, "concurrent transfer test"
        ),
      ]);

      const successfulIds = attempts.flatMap((attempt) =>
        attempt.status === "fulfilled" ? [attempt.value.id] : []
      );
      transferIds.push(...successfulIds);
      expect(successfulIds).toHaveLength(1);
      expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);

      const account = await db.employeeCashAccount.findUniqueOrThrow({
        where: { employeeId: employee.id },
      });
      expect(account.currentBalance).toBe(3000);

      const returns = await db.cashTransaction.count({
        where: {
          employeeId: employee.id,
          type: "RETURN",
          note: "concurrent transfer test",
        },
      });
      expect(returns).toBe(1);

      const walletBalance = await db.walletTransaction.aggregate({
        _sum: { amount: true },
        where: { walletId: wallet.id },
      });
      expect(walletBalance._sum.amount ?? 0).toBe(7000);
    } finally {
      await db.cashTransaction.deleteMany({ where: { employeeId: employee.id } });
      await db.employeeCashAccount.deleteMany({ where: { employeeId: employee.id } });
      if (transferIds.length) {
        await db.auditLog.deleteMany({
          where: { entity: "CashTransaction", entityId: { in: transferIds } },
        });
      }
      await db.walletTransaction.deleteMany({ where: { walletId: wallet.id } });
      await db.employee.delete({ where: { id: employee.id } });
      await db.wallet.delete({ where: { id: wallet.id } });
    }
  });
});

describe("concurrent credits to a shared company wallet", () => {
  it("preserves both ledger credits when different employees transfer concurrently", async () => {
    const employees = await Promise.all([
      db.employee.create({
        data: {
          fullName: "Shared Wallet Sender One",
          fatherName: "Test",
          phoneNumber: "0700000097",
          jobTitle: "Worker",
          department: "OPERATIONS",
          hireDate: new Date(),
          createdBy: tokens.admin.id,
        },
      }),
      db.employee.create({
        data: {
          fullName: "Shared Wallet Sender Two",
          fatherName: "Test",
          phoneNumber: "0700000098",
          jobTitle: "Worker",
          department: "OPERATIONS",
          hireDate: new Date(),
          createdBy: tokens.admin.id,
        },
      }),
    ]);
    const employeeIds = employees.map((employee) => employee.id);
    const wallet = await db.wallet.create({
      data: { name: "Shared Wallet Concurrency Test" },
    });
    const transferIds: string[] = [];

    try {
      for (const employeeId of employeeIds) {
        await db.employeeCashAccount.create({ data: { employeeId } });
        await db.cashTransaction.create({
          data: {
            employeeId,
            type: "ADVANCE",
            amount: 10000,
            approvalStatus: "APPROVED",
            createdBy: tokens.admin.id,
            approvedById: tokens.admin.id,
            approvedAt: new Date(),
          },
        });
        await walletService.recomputeBalance(employeeId);
      }

      const attempts = await Promise.allSettled(
        employeeIds.map((employeeId) =>
          walletService.transferToCompanyWallet(
            employeeId, wallet.id, 7000, tokens.admin, "shared wallet concurrent credit"
          )
        )
      );
      const successfulIds = attempts.flatMap((attempt) =>
        attempt.status === "fulfilled" ? [attempt.value.id] : []
      );
      transferIds.push(...successfulIds);

      // SQLite may reject the losing concurrent writer with a retryable busy
      // error rather than waiting as PostgreSQL does. Retry only that conflict
      // after the first transaction has completed; unrelated errors must fail.
      for (let index = 0; index < attempts.length; index++) {
        const attempt = attempts[index];
        if (attempt.status !== "rejected") continue;
        const reason = attempt.reason as { message?: string; code?: string };
        const conflict = `${reason?.message ?? String(attempt.reason)} ${reason?.code ?? ""}`;
        expect(conflict).toMatch(/database is locked|SQLITE_BUSY|P2034|P1008/i);
        const retried = await walletService.transferToCompanyWallet(
          employeeIds[index], wallet.id, 7000, tokens.admin, "shared wallet concurrent credit"
        );
        transferIds.push(retried.id);
      }
      expect(transferIds).toHaveLength(2);

      const walletRow = await db.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
      const walletLedger = await db.walletTransaction.aggregate({
        _sum: { amount: true },
        where: { walletId: wallet.id },
      });
      expect(walletRow.balance).toBe(14000);
      expect(walletLedger._sum.amount ?? 0).toBe(14000);

      const accounts = await db.employeeCashAccount.findMany({
        where: { employeeId: { in: employeeIds } },
      });
      expect(accounts).toHaveLength(2);
      expect(accounts.every((account) => account.currentBalance === 3000)).toBe(true);
    } finally {
      await db.cashTransaction.deleteMany({ where: { employeeId: { in: employeeIds } } });
      await db.employeeCashAccount.deleteMany({ where: { employeeId: { in: employeeIds } } });
      if (transferIds.length) {
        await db.auditLog.deleteMany({
          where: { entity: "CashTransaction", entityId: { in: transferIds } },
        });
      }
      await db.walletTransaction.deleteMany({ where: { walletId: wallet.id } });
      await db.employee.deleteMany({ where: { id: { in: employeeIds } } });
      await db.wallet.delete({ where: { id: wallet.id } });
    }
  });
});
