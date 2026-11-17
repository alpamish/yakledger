/**
 * Shared payroll view types. Extracted from the page so the table, the
 * expandable row detail and the bulk-approve bar can all import one source of
 * truth without a circular dependency. Mirrors the list endpoint payload.
 */

export interface PayrollLineView {
  id: string;
  baseSalaryMinor: number;
  currency: string;
  attendanceDays: number;
  extraDays: number;
  extraDaysPayMinor: number;
  overtimeHours: number;
  overtimePayMinor: number;
  allowancesMinor: number;
  bonusesMinor: number;
  deductionsMinor: number;
  grossPayMinor: number;
  amountAlreadyReceivedMinor: number;
  previousDebtMinor: number;
  advancesDeductedMinor: number;
  adjustmentsDeductedMinor: number;
  adjustmentsEarnedMinor: number;
  previousAdjustmentsDeductedMinor: number;
  previousAdjustmentsEarnedMinor: number;
  loanDeductionMinor: number;
  netPayableMinor: number;
  remainingEmployeeDebtMinor: number;
  paymentStatus: string;
  paymentMethod: string | null;
  netPayMinor: number;
  expensesPaidMinor: number;
  deductExpenses: boolean;
}

export interface PayrollRecordView {
  id: string;
  employeeId: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  type?: string;
  /** Month base used for salary proration (28 or 30). */
  daysPerMonth?: number;
  walletId: string | null;
  totalPaidMinor?: number;
  employee: {
    id: string;
    fullName: string;
    employeeNumber: string | null;
  } | null;
  lines: PayrollLineView[];
  wallet: {
    id: string;
    name: string;
    currency: string;
  } | null;
  createdBy: { id: string; name: string } | null;
  approvedBy: { id: string; name: string } | null;
}

export interface PayrollSummaryView {
  totalGrossMinor: number;
  totalAlreadyReceivedMinor: number;
  totalNetPayableMinor: number;
  /** Amount actually payable to employees (floored per payroll at 0). */
  totalPayableMinor: number;
  /** Everything recorded as paid against the filtered set. */
  totalPaidMinor: number;
  /** Unpaid salary on approved / partially paid payrolls. */
  totalOutstandingMinor: number;
  totalRemainingDebtMinor: number;
  totalExpensesMinor: number;
  paidLines: number;
  unpaidLines: number;
}

export interface PayrollListResponseView {
  data: PayrollRecordView[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: PayrollSummaryView;
}
