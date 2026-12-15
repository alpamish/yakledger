import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  PERMISSIONS,
  ROLES,
  resolveRolePermissions,
} from "@/lib/permission-catalog";
import { seedPermissions } from "../seed-permissions";

// These assertions all rely on tests/setup.ts having restored the canonical
// permission catalogue for this (isolated) test database.

describe("canonical permission seeding", () => {
  it("seeds every permission definition from the shared catalogue", async () => {
    const stored = await db.permission.findMany({ select: { name: true } });
    expect(stored.length).toBe(PERMISSIONS.length);
    expect(stored.map((row) => row.name).sort()).toEqual(
      PERMISSIONS.map((permission) => permission.name).sort()
    );
  });

  it("preserves the distinction between definitions and user grants", async () => {
    // No user-specific grants are created by the seed.
    expect(await db.userPermission.count()).toBe(0);
  });

  it("maps every role to its resolved default permissions", async () => {
    for (const role of ROLES) {
      const expected = resolveRolePermissions(role).length;
      const actual = await db.rolePermission.count({ where: { role } });
      expect(actual, `role ${role}`).toBe(expected);
    }
  });

  it("is idempotent when run again", async () => {
    const before = {
      permissions: await db.permission.count(),
      rolePermissions: await db.rolePermission.count(),
      userPermissions: await db.userPermission.count(),
    };

    await seedPermissions();

    expect(await db.permission.count()).toBe(before.permissions);
    expect(await db.rolePermission.count()).toBe(before.rolePermissions);
    expect(await db.userPermission.count()).toBe(before.userPermissions);
  });
});
