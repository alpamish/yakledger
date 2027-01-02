import { NextRequest } from "next/server";
import { generateToken } from "@/lib/auth";
import { db } from "@/lib/db";
import { Role, Department } from "@prisma/client";

// bcrypt cost-12 hashes for the fixed fixture passwords `${id}-pw`.
const TEST_PASSWORD_HASHES: Record<string, string> = {
  u_admin_api: "$2b$12$nEegQ0r7bD2cpcFCZ2c6ROU.F0Bxl7.fVgulgoo40BASnSB9Yya.W",
  u_user_api: "$2b$12$M3kjdYniRZJvECVQJ4Ifte11ATstREZPWz9n6BGBSRRJBdEGOoXhK",
  u_mgr_api: "$2b$12$X.ch3YtUY8nKLakwfSBZOeTULMdvv9TkWsnyXv.0pL3nK2Dm1Tiuu",
};

export const TEST_ADMIN = { id: "u_admin_api", email: "admin@api.test", role: Role.ADMIN };
export const TEST_USER = { id: "u_user_api", email: "user@api.test", role: Role.USER };
export const TEST_MANAGER = { id: "u_mgr_api", email: "mgr@api.test", role: Role.MANAGER };

export type SeedResult = {
  adminToken: string;
  userToken: string;
  managerToken: string;
  admin: typeof TEST_ADMIN;
  user: typeof TEST_USER;
  manager: typeof TEST_MANAGER;
  employee: { id: string; fullName: string };
};

/** Seed users (admin/user/manager) + one employee owned by admin. */
export async function seedUsers(): Promise<SeedResult> {
  for (const u of [
    { ...TEST_ADMIN, name: "Admin API" },
    { ...TEST_USER, name: "User API" },
    { ...TEST_MANAGER, name: "Manager API" },
  ] as { id: string; email: string; role: Role; name: string }[]) {
    const password = TEST_PASSWORD_HASHES[u.id];
    if (!password) throw new Error(`Missing fixture password hash for ${u.id}`);
    await db.user.upsert({
      where: { id: u.id },
      update: {},
      create: { id: u.id, email: u.email, name: u.name, password, role: u.role },
    });
  }

  const employee = await db.employee.create({
    data: {
      fullName: "Test Employee",
      fatherName: "Emp",
      phoneNumber: "0700000000",
      jobTitle: "Operator",
      department: Department.OPERATIONS,
      hireDate: new Date(),
      createdBy: TEST_ADMIN.id,
    },
  });

  const mk = (u: { id: string; email: string; role: Role }) =>
    generateToken({ userId: u.id, email: u.email, role: u.role });

  return {
    adminToken: mk(TEST_ADMIN),
    userToken: mk(TEST_USER),
    managerToken: mk(TEST_MANAGER),
    admin: TEST_ADMIN,
    user: TEST_USER,
    manager: TEST_MANAGER,
    employee: { id: employee.id, fullName: employee.fullName },
  };
}

/** Explicitly share a fixture record with a test actor; role permissions alone do not widen record visibility. */
export async function grantRecordAccess(
  entity: string,
  entityId: string,
  userId: string,
  accessType: "view" | "edit" = "edit",
  grantedBy: string = TEST_ADMIN.id
): Promise<void> {
  await db.recordAccess.upsert({
    where: { entity_entityId_userId: { entity, entityId, userId } },
    update: { accessType, grantedBy },
    create: { entity, entityId, userId, accessType, grantedBy },
  });
}

export const TEST_JWT_SECRET = "vitest-test-secret";

interface BuildRequestOpts {
  token?: string;
  method?: string;
  headers?: HeadersInit;
  body?: unknown;
}

/** Build a NextRequest with optional Bearer auth. `body` is JSON-stringified. */
export function buildRequest(path: string, opts: BuildRequestOpts = {}): NextRequest {
  const { token, method = "GET", body, headers } = opts;
  const h = new Headers(headers);
  h.set("Content-Type", "application/json");
  if (token) h.set("Authorization", `Bearer ${token}`);
  const init: RequestInit = { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
  return new Request(`http://localhost:3000${path}`, init) as unknown as NextRequest;
}

/** Assert a nullable database result exists before dereferencing it in a test. */
export function mustExist<T>(value: T | null | undefined, message = "Expected database row to exist"): T {
  if (value == null) throw new Error(message);
  return value;
}
