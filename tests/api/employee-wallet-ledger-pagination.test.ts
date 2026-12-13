import { beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/employee-wallet/route";
import { db } from "@/lib/db";
import { walletService } from "@/services/wallet.service";
import { buildRequest, seedUsers } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let employeeId = "";

beforeAll(async () => {
  tokens = await seedUsers();
  const employee = await db.employee.create({
    data: {
      fullName: "Paged Ledger Employee",
      fatherName: "Test",
      phoneNumber: "0707777000",
      jobTitle: "Operator",
      department: "OPERATIONS",
      hireDate: new Date(),
      createdBy: tokens.admin.id,
    },
  });
  employeeId = employee.id;
  await walletService.createAdvance(employeeId, 100, { id: tokens.admin.id, role: "ADMIN" });
  await walletService.createReturn(employeeId, 25, { id: tokens.admin.id, role: "ADMIN" }, "return one");
  await walletService.createAdvance(employeeId, 50, { id: tokens.admin.id, role: "ADMIN" }, { note: "second advance" });
});

describe("GET /api/employee-wallet database ledger pagination", () => {
  it("returns a bounded page, total count and aggregate summary", async () => {
    const res = await GET(buildRequest(
      `/api/employee-wallet?employeeId=${employeeId}&page=1&pageSize=1`,
      { token: tokens.adminToken }
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.ledger).toHaveLength(1);
    expect(body.data.total).toBe(3);
    expect(body.data.page).toBe(1);
    expect(body.data.pageSize).toBe(1);
    expect(body.data.summary.totalAdvances).toBe(150);
    expect(body.data.summary.totalReturns).toBe(25);
  });

  it("preserves running balance across pages", async () => {
    const first = await GET(buildRequest(
      `/api/employee-wallet?employeeId=${employeeId}&page=1&pageSize=2`,
      { token: tokens.adminToken }
    ));
    const second = await GET(buildRequest(
      `/api/employee-wallet?employeeId=${employeeId}&page=2&pageSize=2`,
      { token: tokens.adminToken }
    ));
    const firstBody = await first.json();
    const secondBody = await second.json();
    expect(firstBody.data.ledger).toHaveLength(2);
    expect(secondBody.data.ledger).toHaveLength(1);
    expect(secondBody.data.ledger[0].runningBalance).toBe(125);
  });

  it("applies type and search filters in the database", async () => {
    const res = await GET(buildRequest(
      `/api/employee-wallet?employeeId=${employeeId}&type=RETURN&search=return%20one`,
      { token: tokens.adminToken }
    ));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.total).toBe(1);
    expect(body.data.ledger[0].type).toBe("RETURN");
    expect(body.data.ledger[0].description).toBe("return one");
  });
});
