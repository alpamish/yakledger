import "dotenv/config";
import { db } from "../src/lib/db";
import { recomputeOpenPayrollsForEmployee } from "../src/services/hr.service";

// One-time repair: refresh the carry-forward ("Prev Debt") figures of every
// open payroll, oldest period first. Needed after the prior-period rule was
// corrected — payrolls generated as touching periods (one period ending on the
// day the next starts) used to skip the immediately preceding payroll.
//
// Run with: bunx tsx scripts/recompute-payroll-carry.ts [--user=<userId>]
// Idempotent; paid and cancelled payrolls are never touched.

async function main() {
  const userArg = process.argv.find((a) => a.startsWith("--user="))?.split("=")[1];
  const user = userArg
    ? await db.user.findUnique({ where: { id: userArg } })
    : await db.user.findFirst({ where: { role: "ADMIN" }, orderBy: { createdAt: "asc" } });

  if (!user) {
    throw new Error(
      "No user available for audit logging. Pass --user=<userId> or create an ADMIN user."
    );
  }

  const employees = await db.payroll.findMany({
    where: { status: { in: ["APPROVED", "PARTIALLY_PAID"] } },
    select: { employeeId: true },
    distinct: ["employeeId"],
  });

  console.log(`Recomputing open payrolls for ${employees.length} employee(s)...`);

  let updatedCount = 0;
  for (const { employeeId } of employees) {
    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { fullName: true },
    });
    const { updated } = await recomputeOpenPayrollsForEmployee(employeeId, user.id);
    updatedCount += updated.length;
    console.log(
      `  ${employee?.fullName ?? employeeId}: ${updated.length} payroll(s) updated`
    );
  }

  console.log(`Recompute complete: ${updatedCount} payroll(s) changed.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await db.$disconnect();
  });
