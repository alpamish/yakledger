import {
  PERMISSIONS,
  ROLES,
  resolveRolePermissions,
} from "@/lib/permission-catalog";
import { db } from "@/lib/db";

/**
 * Restore the canonical permission catalogue.
 *
 * Uses the shared catalogue (the same definitions the app and Rust backend
 * read) — no duplicated permission lists. Idempotent: existing definition and
 * role-mapping rows are left untouched, so re-running never fails.
 *
 * Deliberately does NOT create UserPermission rows: those are per-user grants
 * that individual tests set up, and seeding them here would leak privileges
 * between test files.
 */
export async function seedPermissions(): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.permission.createMany({
      data: PERMISSIONS,
      skipDuplicates: true,
    });

    const stored = await tx.permission.findMany({
      select: { id: true, name: true },
    });
    const idByName = new Map(stored.map((row) => [row.name, row.id]));

    const rolePermissions: { role: string; permissionId: string }[] = [];
    for (const role of ROLES) {
      for (const name of resolveRolePermissions(role)) {
        const permissionId = idByName.get(name);
        if (!permissionId) continue;
        rolePermissions.push({ role, permissionId });
      }
    }

    if (rolePermissions.length > 0) {
      await tx.rolePermission.createMany({
        data: rolePermissions,
        skipDuplicates: true,
      });
    }
  });
}
