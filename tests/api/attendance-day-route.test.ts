import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { seedUsers, buildRequest, type SeedResult } from "../helpers";
import { POST as postAttendanceDay } from "@/app/api/attendance/day/route";
import { GET as getAttendanceSummary } from "@/app/api/attendance/summary/route";

let s: SeedResult;
let seq = 0;

beforeAll(async () => {
  s = await seedUsers();
});

async function makeEmployee() {
  seq += 1;
  return db.employee.create({
    data: {
      fullName: `Attendance Day Route ${seq}`,
      fatherName: "Test",
      phoneNumber: `079${randomUUID().replace(/-/g, "").slice(0, 7)}`,
      jobTitle: "Worker",
      department: "OPERATIONS",
      hireDate: new Date("2026-01-01"),
      status: "ACTIVE",
      createdBy: s.admin.id,
    },
  });
}

describe("attendance day endpoint", () => {
  it("creates a day record through the canonical scoped attendance upsert", async () => {
    const employee = await makeEmployee();
    const response = await postAttendanceDay(
      buildRequest("/api/attendance/day", {
        token: s.adminToken,
        method: "POST",
        body: {
          employeeId: employee.id,
          date: "2026-10-12",
          status: "PRESENT",
          notes: "Day endpoint regression",
        },
      })
    );

    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.success).toBe(true);
    expect(payload.data.employeeId).toBe(employee.id);
    expect(payload.data.status).toBe("PRESENT");
    expect(
      await db.attendance.count({
        where: { employeeId: employee.id, date: new Date("2026-10-12") },
      })
    ).toBe(1);
  });

  it("rejects invalid day dates through the day endpoint", async () => {
    const employee = await makeEmployee();
    const response = await postAttendanceDay(
      buildRequest("/api/attendance/day", {
        token: s.adminToken,
        method: "POST",
        body: {
          employeeId: employee.id,
          date: "2026-02-31",
          status: "PRESENT",
        },
      })
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/YYYY-MM-DD/);
    expect(await db.attendance.count({ where: { employeeId: employee.id } })).toBe(0);
  });

  it("rejects malformed summary date filters before querying attendance", async () => {
    const employee = await makeEmployee();
    const response = await getAttendanceSummary(
      buildRequest(
        `/api/attendance/summary?employeeId=${employee.id}&dateFrom=not-a-date`,
        { token: s.adminToken }
      )
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/YYYY-MM-DD/);
  });
});
