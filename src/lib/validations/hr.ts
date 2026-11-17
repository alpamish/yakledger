import { z } from "zod";
import {
  PAYROLL_ADJUSTMENT_DIRECTIONS,
  PAYROLL_ADJUSTMENT_KINDS,
  PAYROLL_TYPES,
} from "../payroll-status";

export const salaryChangeSchema = z.object({
  amount: z.number().min(0, "Salary must be non-negative"),
  currency: z.string().default("AFN"),
  effectiveFrom: z.string().min(1, "Effective date is required"),
  reason: z.string().optional(),
  notes: z.string().optional(),
});

export const contractSchema = z.object({
  contractNumber: z.string().min(1, "Contract number is required"),
  contractType: z.string().default("FIXED_TERM"),
  startDate: z.string().min(1),
  endDate: z.string().optional().nullable(),
  salaryMinor: z.number().min(0).optional(),
  currency: z.string().default("AFN"),
  position: z.string().optional(),
  department: z.string().optional(),
  project: z.string().optional(),
  status: z.string().default("ACTIVE"),
  fileUrl: z.string().optional(),
  notes: z.string().optional(),
});

export const documentSchema = z.object({
  documentType: z.string().min(1, "Document type is required"),
  documentNumber: z.string().optional(),
  issueDate: z.string().optional().nullable(),
  expiryDate: z.string().optional().nullable(),
  fileUrl: z.string().optional(),
  notes: z.string().optional(),
});

export const leaveTypeSchema = z.object({
  name: z.string().min(1, "Name is required"),
  description: z.string().optional(),
  isPaid: z.boolean().default(true),
  defaultDays: z.number().int().positive().optional(),
  isActive: z.boolean().default(true),
});

export const leaveRequestSchema = z.object({
  leaveTypeId: z.string().optional().nullable(),
  startDate: z.string().min(1),
  endDate: z.string().min(1),
  days: z.number().min(0).optional(),
  reason: z.string().optional(),
});

export const assignmentSchema = z.object({
  project: z.string().min(1, "Project is required"),
  position: z.string().optional(),
  startDate: z.string().min(1),
  endDate: z.string().optional().nullable(),
  notes: z.string().optional(),
});

export const payrollGenerateSchema = z.object({
  periodStart: z.string().min(1),
  periodEnd: z.string().min(1),
  employeeIds: z.array(z.string()).optional(),
  allowancesMinor: z.number().int().min(0).optional(),
  bonusesMinor: z.number().int().min(0).optional(),
  deductionsMinor: z.number().int().min(0).optional(),
  walletId: z.string().optional(),
  deductExpenses: z.boolean().optional(),
  workDays: z.number().int().min(1).max(31).optional(),
  // Month base for salary proration: 28 or 30 days (default 30). Stored on
  // each generated payroll so edits/recalculations reuse the same divisor.
  daysPerMonth: z.union([z.literal(28), z.literal(30)]).optional(),
  type: z.enum(PAYROLL_TYPES).optional(),
});

export const payrollLineUpdateSchema = z.object({
  lineId: z.string().min(1),
  overtimeHours: z.number().min(0).optional(),
  allowancesMinor: z.number().int().min(0).optional(),
  bonusesMinor: z.number().int().min(0).optional(),
  deductionsMinor: z.number().int().min(0).optional(),
  // AFN amount paid for worked days beyond the payroll's month base
  // (auto-suggested at generation; HR-editable).
  extraDaysPayMinor: z.number().int().min(0).optional(),
  // AFN amount of loan repayment to deduct this period (0 = none). Becomes a
  // sticky HR override of the automatic proposal.
  loanDeductionMinor: z.number().min(0).optional(),
  netPayableMinor: z.number().int().optional(),
  remainingEmployeeDebtMinor: z.number().int().min(0).optional(),
  deductExpenses: z.boolean().optional(),
  walletId: z.string().optional(),
});

// Manual payroll adjustment (PDF §1 "Payroll Adjustments"). `amount` is AFN
// on the wire — the route converts with toMinor, like every other payroll
// payload. `direction` only applies to kind OTHER: the PREVIOUS_* kinds
// imply their sign (overpayment deducts, underpayment earns). A reason is
// always required.
export const payrollAdjustmentSchema = z.object({
  employeeId: z.string().min(1, "Employee is required"),
  kind: z.enum(PAYROLL_ADJUSTMENT_KINDS),
  direction: z.enum(PAYROLL_ADJUSTMENT_DIRECTIONS).optional(),
  amount: z.number().positive("Amount must be greater than zero"),
  reason: z.string().trim().min(1, "A reason is required"),
  note: z.string().optional(),
});

// Split a payroll's gross pay across projects. `value` is a percentage when
// mode is PERCENT, or an amount in AFN when mode is AMOUNT.
export const projectAllocationsSchema = z.object({
  allocations: z.array(
    z.object({
      project: z.string().trim().min(1, "Project name is required"),
      mode: z.enum(["PERCENT", "AMOUNT"]),
      value: z.number().positive("Must be greater than zero"),
    })
  ),
});

// Reimbursement of approved employee-paid expenses (outside salary payroll).
export const reimbursementSchema = z.object({
  expenseIds: z.array(z.string().min(1)).min(1, "Select at least one expense"),
  paymentMethod: z.enum(["CASH", "BANK_TRANSFER", "COMPANY_WALLET"]),
  walletId: z.string().optional(),
  note: z.string().optional(),
});
