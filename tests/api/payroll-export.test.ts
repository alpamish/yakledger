import { GET } from "@/app/api/payroll/export/route";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, TEST_ADMIN } from "../helpers";
import { toMinor } from "@/lib/money";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let otherEmployeeId: string;

beforeAll(async () => {
  tokens = await seedUsers();
  const other = await db.employee.create({
    data: {
      fullName: "Other Employee",
      fatherName: "Other",
      phoneNumber: "0700000099",
      jobTitle: "Accountant",
      department: "FINANCE",
      hireDate: new Date("2026-01-01"),
      createdBy: TEST_ADMIN.id,
    },
  });
  otherEmployeeId = other.id;
  await db.payroll.create({
    data: {
      employeeId: otherEmployeeId,
      periodStart: new Date("2026-05-01"),
      periodEnd: new Date("2026-05-31"),
      status: "APPROVED",
      createdById: TEST_ADMIN.id,
      lines: {
        create: {
          employeeId: otherEmployeeId,
          grossPayMinor: toMinor(40000),
          netPayableMinor: toMinor(40000),
          paymentStatus: "UNPAID",
        },
      },
    },
  });
  await db.payroll.create({
    data: {
      employeeId: tokens.employee.id,
      periodStart: new Date("2026-06-01"),
      periodEnd: new Date("2026-06-30"),
      status: "APPROVED",
      createdById: TEST_ADMIN.id,
      approvedById: TEST_ADMIN.id,
      approvedAt: new Date(),
      lines: {
        create: {
          employeeId: tokens.employee.id,
          grossPayMinor: toMinor(25000),
          amountAlreadyReceivedMinor: toMinor(2000),
          previousDebtMinor: toMinor(1000),
          netPayableMinor: toMinor(23000),
          remainingEmployeeDebtMinor: toMinor(0),
          paymentStatus: "PAID",
        },
      },
    },
  });
  await db.payroll.create({
    data: {
      employeeId: tokens.employee.id,
      periodStart: new Date("2026-07-01"),
      periodEnd: new Date("2026-07-31"),
      status: "DRAFT",
      createdById: TEST_ADMIN.id,
      lines: {
        create: {
          employeeId: tokens.employee.id,
          grossPayMinor: toMinor(25000),
          netPayableMinor: toMinor(25000),
          paymentStatus: "UNPAID",
        },
      },
    },
  });
});

describe("GET /api/payroll/export", () => {
  it("returns all payroll records as JSON with format=json", async () => {
    const res = await GET(
      buildRequest("/api/payroll/export?format=json", { token: tokens.adminToken })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data).toHaveLength(3);
    expect(json.data[0].employee.fullName).toBe("Test Employee");
    expect(json.data[0].lines[0].grossPayMinor).toBe(toMinor(25000));
  });

  it("respects the status filter in JSON mode", async () => {
    const res = await GET(
      buildRequest("/api/payroll/export?format=json&status=APPROVED", {
        token: tokens.adminToken,
      })
    );
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data).toHaveLength(2);
    expect(json.data.every((p: any) => p.status === "APPROVED")).toBe(true);
  });

  it("filters JSON to a single employee", async () => {
    const res = await GET(
      buildRequest(`/api/payroll/export?format=json&employeeId=${tokens.employee.id}`, {
        token: tokens.adminToken,
      })
    );
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data).toHaveLength(2);
    expect(
      json.data.every((p: any) => p.employee.id === tokens.employee.id)
    ).toBe(true);
  });

  it("filters CSV to a single employee", async () => {
    const res = await GET(
      buildRequest(`/api/payroll/export?employeeId=${tokens.employee.id}`, {
        token: tokens.adminToken,
      })
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Test Employee");
    expect(text).not.toContain("Other Employee");
  });

  it("respects department and type filters in JSON mode", async () => {
    const emp = await db.employee.findUnique({
      where: { id: tokens.employee.id },
      select: { department: true },
    });
    const byDept = await GET(
      buildRequest(
        `/api/payroll/export?format=json&department=${encodeURIComponent(emp!.department)}`,
        { token: tokens.adminToken }
      )
    );
    const deptJson = await byDept.json();
    expect(deptJson.data).toHaveLength(2);

    // Both seeded payrolls are STANDARD type.
    const byType = await GET(
      buildRequest("/api/payroll/export?format=json&type=FINAL_SETTLEMENT", {
        token: tokens.adminToken,
      })
    );
    const typeJson = await byType.json();
    expect(typeJson.data).toHaveLength(0);
  });

  it("returns CSV by default", async () => {
    const res = await GET(
      buildRequest("/api/payroll/export", { token: tokens.adminToken })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/csv");
    const text = await res.text();
    expect(text).toContain("Employee");
    expect(text).toContain("Test Employee");
  });

  it("neutralizes formula-leading employee text in CSV exports", async () => {
    const original = await db.employee.findUniqueOrThrow({ where: { id: tokens.employee.id }, select: { fullName: true } });
    try {
      await db.employee.update({ where: { id: tokens.employee.id }, data: { fullName: "=HYPERLINK(\"https://example.invalid\")" } });
      const res = await GET(buildRequest("/api/payroll/export", { token: tokens.adminToken }));
      expect(res.status).toBe(200);
      const csv = await res.text();
      expect(csv).toContain("'=HYPERLINK(");
    } finally {
      await db.employee.update({ where: { id: tokens.employee.id }, data: { fullName: original.fullName } });
    }
  });
  it("denies payroll export when payroll is visible but attendance is not", async () => {
    const payrollView = await db.permission.findUniqueOrThrow({
      where: { name: "employees:payroll:view" },
    });
    const attendanceView = await db.permission.findUniqueOrThrow({
      where: { name: "employees:attendance:view" },
    });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: tokens.user.id, permissionId: payrollView.id } },
      create: { userId: tokens.user.id, permissionId: payrollView.id, granted: true },
      update: { granted: true },
    });
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: tokens.user.id, permissionId: attendanceView.id } },
      create: { userId: tokens.user.id, permissionId: attendanceView.id, granted: false },
      update: { granted: false },
    });
    const res = await GET(
      buildRequest("/api/payroll/export?format=json", { token: tokens.userToken })
    );
    expect(res.status).toBe(403);
    await db.userPermission.deleteMany({
      where: { userId: tokens.user.id, permissionId: { in: [payrollView.id, attendanceView.id] } },
    });
  });

  it("exports only payroll rows for employees in the caller's attendance roster", async () => {
    const payrollView = await db.permission.findUniqueOrThrow({
      where: { name: "employees:payroll:view" },
    });
    const attendanceView = await db.permission.findUniqueOrThrow({
      where: { name: "employees:attendance:view" },
    });
    for (const permission of [payrollView, attendanceView]) {
      await db.userPermission.upsert({
        where: { userId_permissionId: { userId: tokens.user.id, permissionId: permission.id } },
        create: { userId: tokens.user.id, permissionId: permission.id, granted: true },
        update: { granted: true },
      });
    }

    const scopedEmployee = await db.employee.create({
      data: {
        fullName: "Scoped Export Employee",
        fatherName: "Scoped",
        phoneNumber: "0700000088",
        jobTitle: "Engineer",
        department: "ENGINEERING",
        hireDate: new Date("2026-01-01"),
        createdBy: tokens.user.id,
      },
    });
    const outOfScopeEmployee = await db.employee.create({
      data: {
        fullName: "Out of Scope Export Employee",
        fatherName: "Other",
        phoneNumber: "0700000087",
        jobTitle: "Engineer",
        department: "ENGINEERING",
        hireDate: new Date("2026-01-01"),
        createdBy: TEST_ADMIN.id,
      },
    });
    for (const employeeId of [scopedEmployee.id, outOfScopeEmployee.id]) {
      await db.payroll.create({
        data: {
          employeeId,
          periodStart: new Date("2026-08-01"),
          periodEnd: new Date("2026-08-31"),
          status: "APPROVED",
          createdById: TEST_ADMIN.id,
          lines: {
            create: {
              employeeId,
              grossPayMinor: toMinor(10000),
              netPayableMinor: toMinor(10000),
              paymentStatus: "UNPAID",
            },
          },
        },
      });
    }

    const res = await GET(
      buildRequest("/api/payroll/export?format=json", { token: tokens.userToken })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data).toHaveLength(1);
    expect(json.data[0].employee.id).toBe(scopedEmployee.id);
    expect(json.data.some((row: any) => row.employee.id === outOfScopeEmployee.id)).toBe(false);

    await db.userPermission.deleteMany({
      where: { userId: tokens.user.id, permissionId: { in: [payrollView.id, attendanceView.id] } },
    });
  });

  it("denies a user without payroll view permission", async () => {
    const res = await GET(
      buildRequest("/api/payroll/export?format=json", { token: tokens.userToken })
    );
    expect(res.status).toBe(403);
  });
});
