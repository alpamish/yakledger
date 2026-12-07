// Canonical permission catalogue shared by the Next.js application and Rust backend.
// Keep role defaults and permission dependencies in shared/permission-catalog.json.
import catalog from "../../shared/permission-catalog.json";

export interface PermissionDef {
  name: string;
  label: string;
  module: string;
}

export const PERMISSIONS = catalog.permissions as PermissionDef[];

export const ROLES = [
  "ADMIN",
  "MANAGER",
  "USER",
  "WATCHER",
  "TIMESHEET_USER",
  "EXPENSE_USER",
  "DATA_ENTRY",
] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_LABELS = catalog.role_labels as Record<Role, string>;
export const ROLE_PERMISSIONS = catalog.role_permissions as Record<string, string[]>;
export const PERMISSION_DEPENDENCIES = catalog.dependencies as Record<string, string[]>;

/** Expand a permission list through its dependency graph (transitively). */
export function resolvePermissions(base: string[]): string[] {
  const resolved = new Set<string>();
  const queue = [...base];

  while (queue.length > 0) {
    const permission = queue.shift() as string;
    if (resolved.has(permission)) continue;
    resolved.add(permission);

    for (const dependency of PERMISSION_DEPENDENCIES[permission] ?? []) {
      if (!resolved.has(dependency)) queue.push(dependency);
    }
  }

  return [...resolved];
}

/** Effective default permissions for a role (base + reference/action dependencies). */
export function resolveRolePermissions(role: string): string[] {
  if (role === "ADMIN") return PERMISSIONS.map((permission) => permission.name);
  return resolvePermissions(ROLE_PERMISSIONS[role] ?? []);
}
