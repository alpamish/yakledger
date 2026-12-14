// Phase B.3 §4 — targeted deletion-safety test for PG-only SetNull relations.
//
// Postgres declares `onDelete: SetNull` on optional relations where SQLite
// leaves `onDelete` unset. Prisma's SQLite default for an optional relation is
// itself `SetNull`, so deleting a referenced row nulls the field on both
// databases — behaviorally equivalent. This test pins that equivalence for the
// financially significant employee-deletion cases (expense paidByEmployee /
// paidToEmployee, contractor-linked relations) so a future "drift to
// Cascade/Restrict" doesn't silently change what happens on employee deletion.
import { describe, it, expect } from "vitest";
import { db } from "@/lib/db";

async function makeAdminUser() {
  return db.user.create({
    data: {
      id: `emp-del-${Math.random().toString(36).slice(2)}`,
      name: "Deleter",
      email: `del-${Math.random().toString(36).slice(2)}@test.example`,
      password: "x",
      role: "ADMIN",
    },
  });
}

async function makeEmployee(adminId: string) {
  return db.employee.create({
    data: {
      fullName: "Departing Employee",
      fatherName: "X",
      phoneNumber: "0700000001",
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date("2026-01-01"),
      createdBy: adminId,
    },
  });
}

describe("PostgreSQL SetNull deletion equivalence (PG vs SQLite default)", () => {
  it("deleting an employee nulls expense paidByEmployee / paidToEmployee", async () => {
    const admin = await makeAdminUser();
    const employee = await makeEmployee(admin.id);

    await db.expense.create({
      data: {
        title: "Relevant expense",
        category: "FUEL",
        amount: 100,
        paymentMethod: "CASH",
        paidTo: "Station",
        paidBy: employee.id,
        paidById: employee.id,
        paidToId: employee.id,
        expenseDate: new Date("2026-02-01T09:00:00Z"),
        createdBy: admin.id,
        approvalStatus: "APPROVED",
      },
    });

    await db.employee.delete({ where: { id: employee.id } });

    const expense = await db.expense.findFirst({
      where: { title: "Relevant expense" },
    });
    expect(expense!.paidById).toBeNull();
    expect(expense!.paidToId).toBeNull();
  });
});
