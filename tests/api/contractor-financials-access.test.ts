import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { generateToken, hashPassword } from "@/lib/auth";
import { seedUsers, buildRequest, grantRecordAccess } from "../helpers";
import { POST as POST_CONTRACTOR } from "@/app/api/contractors/route";
import { POST as POST_CONTRACT } from "@/app/api/contracts/route";
import { POST as POST_ADVANCE } from "@/app/api/contractor-advances/route";
import { POST as POST_PAYMENT } from "@/app/api/contractor-payments/route";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let scopeUserId: string;
let scopeUserToken: string;
let visibleContractorId: string;
let foreignContractId: string;
let foreignContractorId: string;
let restrictedWalletId: string;
const permissionIds: string[] = [];

beforeAll(async () => {
  tokens = await seedUsers();
  const unique = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  const scopeUser = await db.user.create({
    data: {
      id: `u_fin_scope_${unique}`,
      email: `financial-scope-${unique}@test.local`,
      name: "Financial Scope Test User",
      password: await hashPassword("financial-scope-test-password"),
      role: "USER",
    },
  });
  scopeUserId = scopeUser.id;
  scopeUserToken = generateToken({
    userId: scopeUser.id,
    email: scopeUser.email,
    role: scopeUser.role,
  });

  for (const name of ["contractors:advances:create", "contractors:payments:create"]) {
    const permission = await db.permission.findUniqueOrThrow({ where: { name } });
    permissionIds.push(permission.id);
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: scopeUserId, permissionId: permission.id } },
      create: { userId: scopeUserId, permissionId: permission.id, granted: true },
      update: { granted: true },
    });
  }

  const visible = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: "Visible Financial Scope",
        fatherName: "Test",
        phoneNumber: `070${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
        contractorType: "LABOR_CONTRACTOR",
      },
    })
  );
  expect(visible.status).toBe(201);
  visibleContractorId = (await visible.json()).data.id;
  await grantRecordAccess("contractor", visibleContractorId, scopeUserId);

  const foreign = await POST_CONTRACTOR(
    buildRequest("/api/contractors", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorName: "Foreign Financial Scope",
        fatherName: "Test",
        phoneNumber: `070${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
        contractorType: "LABOR_CONTRACTOR",
      },
    })
  );
  expect(foreign.status).toBe(201);
  foreignContractorId = (await foreign.json()).data.id;

  const contract = await POST_CONTRACT(
    buildRequest("/api/contracts", {
      token: tokens.adminToken,
      method: "POST",
      body: {
        contractorId: foreignContractorId,
        title: "Foreign contract must not be attachable",
        contractType: "BUILDING",
        value: 10000,
        startDate: "2026-01-01",
        endDate: "2026-12-31",
      },
    })
  );
  expect(contract.status).toBe(201);
  foreignContractId = (await contract.json()).data.id;

  const wallet = await db.wallet.create({
    data: { name: "Restricted contractor wallet", type: "CASH", currency: "AFN" },
  });
  restrictedWalletId = wallet.id;
  await db.walletUser.create({
    data: { walletId: restrictedWalletId, userId: tokens.admin.id },
  });
});

afterAll(async () => {
  if (!tokens) return;
  await db.userPermission.deleteMany({
    where: { userId: scopeUserId, permissionId: { in: permissionIds } },
  });
  await db.recordAccess.deleteMany({ where: { userId: scopeUserId } });
  await db.walletUser.deleteMany({ where: { walletId: restrictedWalletId } });
  await db.wallet.deleteMany({ where: { id: restrictedWalletId } });
  await db.contractorContract.deleteMany({ where: { id: foreignContractId } });
  await db.contractor.deleteMany({
    where: { id: { in: [visibleContractorId, foreignContractorId] } },
  });
  await db.user.deleteMany({ where: { id: scopeUserId } });
});

describe("contractor financial API cross-resource authorization", () => {
  it("rejects an advance using a wallet assigned to another user", async () => {
    const response = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: scopeUserToken,
        method: "POST",
        body: {
          contractorId: visibleContractorId,
          amount: 100,
          date: "2026-10-01",
          walletId: restrictedWalletId,
        },
      })
    );
    expect(response.status).toBe(404);
    expect(await db.contractorAdvance.count({ where: { contractorId: visibleContractorId } })).toBe(0);
  });

  it("rejects a cash payment using a wallet assigned to another user", async () => {
    const response = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: visibleContractorId,
          amount: 100,
          paymentDate: "2026-10-01",
          method: "CASH",
          walletId: restrictedWalletId,
        },
      })
    );
    expect(response.status).toBe(404);
    expect(await db.contractorPayment.count({ where: { contractorId: visibleContractorId } })).toBe(0);
  });

  it("rejects an advance linked to a contract outside the selected contractor", async () => {
    const response = await POST_ADVANCE(
      buildRequest("/api/contractor-advances", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: visibleContractorId,
          contractId: foreignContractId,
          amount: 100,
          date: "2026-10-02",
        },
      })
    );
    expect(response.status).toBe(404);
    expect(await db.contractorAdvance.count({ where: { contractorId: visibleContractorId } })).toBe(0);
  });

  it("rejects a payment linked to a contract outside the selected contractor", async () => {
    const response = await POST_PAYMENT(
      buildRequest("/api/contractor-payments", {
        token: tokens.userToken,
        method: "POST",
        body: {
          contractorId: visibleContractorId,
          contractId: foreignContractId,
          amount: 100,
          paymentDate: "2026-10-02",
          method: "BANK_TRANSFER",
        },
      })
    );
    expect(response.status).toBe(404);
    expect(await db.contractorPayment.count({ where: { contractorId: visibleContractorId } })).toBe(0);
  });
});
