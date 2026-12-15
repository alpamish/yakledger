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
    for (const permission of PERMISSIONS) {
      await tx.permission.upsert({
        where: { name: permission.name },
        create: permission,
        update: {},
      });
    }

    const stored = await tx.permission.findMany({
      select: { id: true, name: true },
    });
    const idByName = new Map(stored.map((row) => [row.name, row.id]));

    for (const role of ROLES) {
      for (const name of resolveRolePermissions(role)) {
        const permissionId = idByName.get(name);
        if (!permissionId) continue;
        await tx.rolePermission.upsert({
          where: { role_permissionId: { role, permissionId } },
          create: { role, permissionId },
          update: {},
        });
      }
    }
  });
}
