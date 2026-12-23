import { NextRequest, NextResponse } from "next/server";
import { Prisma, EmployeeStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { requireAnyPermission, checkUserPermission } from "@/lib/permissions";
import { sanitizeSalaryFields } from "@/services/hr.service";
import { buildAccessScope, withScope } from "@/lib/access-control";

// GET /api/employees/list - Simple employee list for dropdowns/selects
export async function GET(request: NextRequest) {
  const result = await requireAnyPermission(request, ["employees:view", "content:employees"]);
  if ("status" in result) return result;
  const user = result.user;
  try {
    const { searchParams } = new URL(request.url);
    const statusParam = searchParams.get("status");
    const lite = searchParams.get("lite") === "1";

    const where: Prisma.EmployeeWhereInput = {};
    if (statusParam && statusParam !== "ALL") {
      const validStatus = Object.values(EmployeeStatus).find((value) => value === statusParam);
      if (!validStatus) {
        return NextResponse.json(
          { success: false, error: "Invalid employee status filter" },
          { status: 400 }
        );
      }
      where.status = validStatus;
    }

    // Picker mode must enforce the same record-level access as the main employee endpoint.
    const scopedWhere = withScope(where, await buildAccessScope(user, "employee"));

    // Picker/roster payload: names only, no salary, ID or contract fields.
    if (lite) {
      const liteEmployees = await db.employee.findMany({
        where: scopedWhere,
        select: {
          id: true,
          fullName: true,
          jobTitle: true,
          department: true,
          status: true,
          workStartTime: true,
          workEndTime: true,
        },
        orderBy: { fullName: "asc" },
      });
      return NextResponse.json({ success: true, data: liteEmployees });
    }

    const canViewSalary = await checkUserPermission(
      user.id,
      user.role,
      "employees:salary:view"
    );

    const employees = await db.employee.findMany({
      where: scopedWhere,
      select: {
        id: true,
        employeeNumber: true,
        fullName: true,
        fatherName: true,
        grandfatherName: true,
        gender: true,
        dateOfBirth: true,
        nationality: true,
        phoneNumber: true,
        email: true,
        address: true,
        nationalId: true,
        jobTitle: true,
        department: true,
        employmentType: true,
        salary: true,
        baseSalaryMinor: true,
        currency: true,
        workHoursPerDay: true,
        overtimeRate: true,
        workStartTime: true,
        workEndTime: true,
        breakMinutes: true,
        hireDate: true,
        status: true,
        employeeCategory: true,
        contractStartDate: true,
        contractEndDate: true,
        probationEndDate: true,
        terminationDate: true,
        terminationReason: true,
        workLocation: true,
        supervisorId: true,
        quitingDate: true,
        emergencyContactName: true,
        emergencyContactPhone: true,
        createdBy: true,
        createdAt: true,
        updatedAt: true,
        supervisor: { select: { fullName: true } },
      },
      orderBy: { fullName: "asc" },
    });

    const safe = employees.map((e) => sanitizeSalaryFields(e, canViewSalary));

    return NextResponse.json({
      success: true,
      data: safe,
    });
  } catch (error) {
    console.error("Employee list error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch employee list" },
      { status: 500 }
    );
  }
}
