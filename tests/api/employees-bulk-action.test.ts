import { POST } from "@/app/api/employees/bulk-action/route";
import { db } from "@/lib/db";
import { seedUsers, TEST_ADMIN, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;

beforeAll(async () => {
  tokens = await seedUsers();
});

const B = (body: unknown) =>
  buildRequest("/api/employees/bulk-action", { token: tokens.adminToken, method: "POST", body });

describe("/api/employees/bulk-action — deactivate persists quitingDate", () => {
  it("deactivate sets quitingDate when missing", async () => {
    const emp = await db.employee.create({
      data: {
        fullName: "Bulk Deact Test",
        fatherName: "F",
        phoneNumber: "0700000001",
        jobTitle: "Driver",
        department: "LABOR",
        hireDate: new Date("2026-01-01"),
        status: "ACTIVE",
        createdBy: TEST_ADMIN.id,
      },
    });

    const res = await POST(B({ ids: [emp.id], action: "deactivate" }));
    expect(res.status).toBe(200);

    const updated = await db.employee.findUnique({ where: { id: emp.id } });
    expect(updated?.status).toBe("INACTIVE");
    expect(updated?.quitingDate).not.toBeNull();
  });

  it("deactivate preserves existing quitingDate", async () => {
    const existingDate = new Date("2026-06-15");
    const emp = await db.employee.create({
      data: {
        fullName: "Bulk Deact Preserve",
        fatherName: "F",
        phoneNumber: "0700000002",
        jobTitle: "Driver",
        department: "LABOR",
        hireDate: new Date("2026-01-01"),
        status: "ACTIVE",
        quitingDate: existingDate,
        createdBy: TEST_ADMIN.id,
      },
    });

    const res = await POST(B({ ids: [emp.id], action: "deactivate" }));
    expect(res.status).toBe(200);

    const updated = await db.employee.findUnique({ where: { id: emp.id } });
    expect(updated?.status).toBe("INACTIVE");
    expect(updated?.quitingDate?.toISOString()).toBe(existingDate.toISOString());
  });

  it("activate clears quitingDate", async () => {
    const emp = await db.employee.create({
      data: {
        fullName: "Bulk Activate Test",
        fatherName: "F",
        phoneNumber: "0700000003",
        jobTitle: "Driver",
        department: "LABOR",
        hireDate: new Date("2026-01-01"),
        status: "INACTIVE",
        quitingDate: new Date("2026-06-01"),
        createdBy: TEST_ADMIN.id,
      },
    });

    const res = await POST(B({ ids: [emp.id], action: "activate" }));
    expect(res.status).toBe(200);

    const updated = await db.employee.findUnique({ where: { id: emp.id } });
    expect(updated?.status).toBe("ACTIVE");
    expect(updated?.quitingDate).toBeNull();
  });
});
