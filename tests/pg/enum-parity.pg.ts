// Phase B.3 §1 — permanent PostgreSQL enum parity gate.
//
// Each PG `enum` block must expose exactly the canonical values that the
// TypeScript side / seed / permission catalog accept. If these drift again,
// PG writes throw (500) wherever SQLite would succeed — this test catches the
// regression before it reaches CI.
//
// Runs against the disposable loopback PG cluster only (see tests/pg/db-safety.ts).
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";

const DEPARTMENTS = [
  "ADMINISTRATION", "FINANCE", "OPERATIONS", "ENGINEERING",
  "LOGISTICS", "SECURITY", "MACHINERY_TEAM", "LABOR", "KITCHEN",
  "PROCUREMENT", "SAFETY", "SITE_MANAGEMENT", "FLEET",
  "QUALITY_CONTROL", "HOUSEKEEPING",
];

const ATTENDANCE_STATUSES = [
  "PRESENT", "ABSENT", "HALF_DAY", "LEAVE", "HOLIDAY", "SICK", "OFF_DAY",
];

const ROLES = [
  "ADMIN", "MANAGER", "USER", "WATCHER", "TIMESHEET_USER",
  "EXPENSE_USER", "DATA_ENTRY",
];

const ASSET_CATEGORIES = [
  "VEHICLE", "FUEL", "FURNITURE", "LAPTOP", "ELECTRONICS", "MACHINERY",
  "OFFICE_EQUIPMENT", "OTHER",
];

const CONTRACTOR_TYPES = [
  "MACHINERY_CONTRACTOR", "TRANSPORTATION_CONTRACTOR", "LABOR_CONTRACTOR",
  "MATERIAL_SUPPLIER", "ELECTRICAL_CONTRACTOR", "PLUMBING_CONTRACTOR",
  "SUBCONTRACTOR", "CONSULTANT", "STRUCTURAL_CONTRACTOR", "OTHER",
];

const CATEGORIES = [
  "FUEL", "SALARY", "MAINTENANCE", "REPAIR", "TRANSPORTATION", "MACHINERY",
  "MACHINERY_TRANSPORTATION", "FOOD", "MATERIALS", "EQUIPMENT_RENTAL",
  "OFFICE_EXPENSE", "REWARD", "BONUS", "MEDICATION", "LOG", "RENT",
  "UTILITIES", "TRAVEL", "MISCELLANEOUS",
];

/** Distinct, ordered values of a PG enum type (by type name). */
async function enumValues(enumName: string): Promise<string[]> {
  const rows = await db.$queryRaw<{ label: string }[]>`
    SELECT e.enumlabel AS label
    FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = ${enumName}
    ORDER BY e.enumsortorder
  `;
  return rows.map((row) => row.label);
}

describe("PostgreSQL enum parity with canonical TS definitions", () => {
  it("Department exposes exactly the canonical DEPARTMENTS", async () => {
    expect(await enumValues("Department")).toEqual(DEPARTMENTS);
  });

  it("AttendanceStatus exposes exactly the canonical statuses", async () => {
    expect(await enumValues("AttendanceStatus")).toEqual(ATTENDANCE_STATUSES);
  });

  it("Role exposes exactly the canonical permission-catalog roles", async () => {
    expect(await enumValues("Role")).toEqual(ROLES);
  });

  it("AssetCategory exposes exactly the canonical categories", async () => {
    expect(await enumValues("AssetCategory")).toEqual(ASSET_CATEGORIES);
  });

  it("ContractorType exposes exactly the canonical types", async () => {
    expect(await enumValues("ContractorType")).toEqual(CONTRACTOR_TYPES);
  });

  it("Expense Category exposes exactly the canonical categories", async () => {
    expect(await enumValues("Category")).toEqual(CATEGORIES);
  });
});
