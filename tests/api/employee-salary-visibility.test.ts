import { GET as getEmployees } from "@/app/api/employees/route";
import { GET as getEmployeeDetail } from "@/app/api/employees/[id]/route";
import { GET as getEmployeeList } from "@/app/api/employees/list/route";
import { POST as getFinancialSummary } from "@/app/api/employees/financial-summary/route";
import { db } from "@/lib/db";
import { seedUsers, TEST_MANAGER, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let managerEmpId: string;

beforeAll(async () => {
  tokens = await seedUsers();
  // Give the seeded (admin-owned) employee a salary so visibility can be asserted.
  await db.employee.update({
    where: { id: tokens.employee.id },
    data: { salary: 5000 },
  });
  // MANAGER only sees employees it created (no content:employees grant),
  // so create one owned by the manager to test manager salary visibility.
  const mgrEmp = await db.employee.create({
    data: {
      fullName: "Manager Owned Emp",
      fatherName: "M",
      phoneNumber: "0700000099",
      jobTitle: "Supervisor",
      department: "OPERATIONS",
      hireDate: new Date(),
      salary: 7000,
      createdBy: TEST_MANAGER.id,
    },
  });
  managerEmpId = mgrEmp.id;
});

describe("salary visibility gate", () => {
  it("includes salary for ADMIN (has employees:salary:view)", async () => {
    const res = await getEmployeeList(
      new Request("http://localhost:3000/api/employees/list", {
        headers: { Authorization: `Bearer ${tokens.adminToken}` },
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const emp = body.data.find((e: any) => e.id === tokens.employee.id);
    expect(emp).toBeDefined();
    expect("salary" in emp).toBe(true);
    expect(emp.salary).toBe(5000);
  });

  it("scopes employee roster for USER without content:employees", async () => {
    const res = await getEmployeeList(
      new Request("http://localhost:3000/api/employees/list", {
        headers: { Authorization: `Bearer ${tokens.userToken}` },
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    // A user without content:employees must not see another user's employee in the roster.
    const emp = body.data.find((e: any) => e.id === tokens.employee.id);
    expect(emp).toBeUndefined();
  });

  it("includes salary for MANAGER on its own employee (has employees:salary:view)", async () => {
    const res = await getEmployees(
      new Request(
        `http://localhost:3000/api/employees?page=1&pageSize=50`,
        { headers: { Authorization: `Bearer ${tokens.managerToken}` } }
      ) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const emp = body.data.data.find((e: any) => e.id === managerEmpId);
    expect(emp).toBeDefined();
    expect("salary" in emp).toBe(true);
    expect(emp.salary).toBe(7000);
  });

  it("allows financial summary for a MANAGER with salary permission and scoped employee access", async () => {
    const res = await getFinancialSummary(
      new Request("http://localhost:3000/api/employees/financial-summary", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokens.managerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ids: [managerEmpId] }),
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.employees).toHaveLength(1);
    expect(body.data.employees[0].id).toBe(managerEmpId);
    expect(body.data.employees[0].salary).toBe(7000);
  });

  it("denies financial summary to USER without employees:salary:view", async () => {
    const res = await getFinancialSummary(
      new Request("http://localhost:3000/api/employees/financial-summary", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokens.userToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ids: [tokens.employee.id] }),
      }) as never
    );
    expect(res.status).toBe(403);
  });

  it("applies employee scope to lite picker mode", async () => {
    const res = await getEmployeeList(
      new Request("http://localhost:3000/api/employees/list?lite=1", {
        headers: { Authorization: `Bearer ${tokens.userToken}` },
      }) as never
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.some((e: any) => e.id === tokens.employee.id)).toBe(false);
  });

  it("denies detail access to USER for an employee outside their scope", async () => {
    const res = await getEmployeeDetail(
      new Request(`http://localhost:3000/api/employees/${tokens.employee.id}`, {
        headers: { Authorization: `Bearer ${tokens.userToken}` },
      }) as never,
      { params: Promise.resolve({ id: tokens.employee.id }) }
    );
    expect(res.status).toBe(404);
  });

  it("allows detail for USER on an employee they created but hides salary", async () => {
    const own = await db.employee.create({
      data: {
        fullName: "User Owned Emp",
        fatherName: "U",
        phoneNumber: "0700000100",
        jobTitle: "Clerk",
        department: "OPERATIONS",
        hireDate: new Date(),
        salary: 4000,
        createdBy: TEST_USER.id,
      },
    });

    const res = await getEmployeeDetail(
      new Request(`http://localhost:3000/api/employees/${own.id}`, {
        headers: { Authorization: `Bearer ${tokens.userToken}` },
      }) as never,
      { params: Promise.resolve({ id: own.id }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.id).toBe(own.id);
    // USER lacks employees:salary:view — the salary fields stay hidden.
    expect("salary" in body.data).toBe(false);
    expect(body.data.totalSalaryPaid).toBeUndefined();
  });
});
