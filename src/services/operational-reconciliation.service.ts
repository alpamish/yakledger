import type { Prisma, PrismaClient } from "@prisma/client";

export type OperationalReconciliationOptions = {
  employeeId?: string;
  contractorId?: string;
};

export type OperationalReconciliationFinding = {
  code: string;
  entity: "Loan" | "Payroll" | "ContractorAdvance" | "ContractorClaim" | "ContractorPayment";
  entityId: string;
  reference: string;
  message: string;
  expected?: number;
  actual?: number;
};

type ReadClient = PrismaClient | Prisma.TransactionClient;

const round2 = (value: number) => Math.round(value * 100) / 100;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const differs = (left: number, right: number) => Math.abs(left - right) > 0.009;

export async function reconcileOperationalSubledgers(
  client: ReadClient,
  options: OperationalReconciliationOptions = {}
): Promise<OperationalReconciliationFinding[]> {
  const findings: OperationalReconciliationFinding[] = [];
  const add = (
    finding: OperationalReconciliationFinding
  ) => findings.push(finding);

  // Loan balance = principal - approved manual repayments - posted payroll allocations.
  const loans = await client.loan.findMany({
    where: options.employeeId ? { employeeId: options.employeeId } : {},
    select: {
      id: true,
      employeeId: true,
      principalMinor: true,
      balanceMinor: true,
      status: true,
      approvalStatus: true,
      allocations: { select: { amountMinor: true } },
      repayments: {
        where: { type: "LOAN_REPAYMENT", approvalStatus: "APPROVED" },
        select: { id: true, employeeId: true, amount: true },
      },
    },
  });

  for (const loan of loans) {
    const allocationMinor = sum(loan.allocations.map((row) => row.amountMinor));
    const repaymentMinor = sum(loan.repayments.map((row) => Math.round(row.amount * 100)));
    const expectedBalanceMinor = loan.principalMinor - allocationMinor - repaymentMinor;

    if (loan.balanceMinor < 0 || loan.balanceMinor > loan.principalMinor) {
      add({
        code: "LOAN_BALANCE_OUT_OF_RANGE",
        entity: "Loan",
        entityId: loan.id,
        reference: loan.employeeId,
        expected: loan.principalMinor,
        actual: loan.balanceMinor,
        message: "Stored loan balance is outside zero and original principal.",
      });
    }
    if (expectedBalanceMinor < 0) {
      add({
        code: "LOAN_LEDGER_OVERALLOCATED",
        entity: "Loan",
        entityId: loan.id,
        reference: loan.employeeId,
        expected: 0,
        actual: expectedBalanceMinor,
        message: "Approved repayments and payroll allocations exceed the loan principal.",
      });
    }
    if (loan.balanceMinor !== expectedBalanceMinor) {
      add({
        code: "LOAN_BALANCE_MISMATCH",
        entity: "Loan",
        entityId: loan.id,
        reference: loan.employeeId,
        expected: expectedBalanceMinor,
        actual: loan.balanceMinor,
        message: "Stored loan balance differs from principal less approved repayments and payroll allocations.",
      });
    }
    for (const repayment of loan.repayments) {
      if (repayment.employeeId !== loan.employeeId) {
        add({
          code: "LOAN_REPAYMENT_EMPLOYEE_MISMATCH",
          entity: "Loan",
          entityId: loan.id,
          reference: repayment.id,
          message: "Approved loan repayment belongs to a different employee.",
        });
      }
      if (!Number.isFinite(repayment.amount) || repayment.amount <= 0) {
        add({
          code: "LOAN_REPAYMENT_INVALID_AMOUNT",
          entity: "Loan",
          entityId: loan.id,
          reference: repayment.id,
          actual: repayment.amount,
          message: "Approved loan repayment must have a positive finite amount.",
        });
      }
    }
    if (loan.approvalStatus === "APPROVED" && loan.status !== "CANCELLED") {
      const expectedStatus = loan.balanceMinor === 0 ? "PAID" : "ACTIVE";
      if (loan.status !== expectedStatus) {
        add({
          code: "LOAN_STATUS_MISMATCH",
          entity: "Loan",
          entityId: loan.id,
          reference: loan.employeeId,
          message: `Approved loan with this balance should have status ${expectedStatus}.`,
        });
      }
    }
  }

  const orphanRepayments = await client.cashTransaction.findMany({
    where: {
      type: "LOAN_REPAYMENT",
      approvalStatus: "APPROVED",
      loanId: null,
      ...(options.employeeId ? { employeeId: options.employeeId } : {}),
    },
    select: { id: true, employeeId: true, amount: true },
  });
  for (const repayment of orphanRepayments) {
    add({
      code: "ORPHAN_APPROVED_LOAN_REPAYMENT",
      entity: "Loan",
      entityId: repayment.id,
      reference: repayment.employeeId,
      actual: repayment.amount,
      message: "Approved loan repayment has no linked loan.",
    });
  }

  // Payroll's historical expense-only settlements are supported by the
  // application reconciliation service. Use max(payment rows, approved
  // salary expenses) rather than adding duplicate representations together.
  const payrolls = await client.payroll.findMany({
    where: {
      ...(options.employeeId ? { employeeId: options.employeeId } : {}),
      status: { in: ["APPROVED", "PARTIALLY_PAID", "PAID"] },
    },
    select: {
      id: true,
      employeeId: true,
      status: true,
      totalPaidMinor: true,
      lines: {
        select: {
          netPayMinor: true,
          loanDeductionMinor: true,
          paymentStatus: true,
        },
      },
      payments: { select: { amountMinor: true } },
      expenses: {
        where: { category: "SALARY", approvalStatus: "APPROVED" },
        select: { amount: true },
      },
      loanAllocations: { select: { amountMinor: true } },
    },
  });

  for (const payroll of payrolls) {
    const paymentRowsMinor = sum(payroll.payments.map((row) => row.amountMinor));
    const salaryExpensesMinor = sum(payroll.expenses.map((row) => Math.round(row.amount * 100)));
    const expectedPaidMinor = Math.max(paymentRowsMinor, salaryExpensesMinor);
    const netPayMinor = sum(payroll.lines.map((line) => line.netPayMinor));
    const lineLoanDeductionMinor = sum(payroll.lines.map((line) => line.loanDeductionMinor));
    const loanAllocationMinor = sum(payroll.loanAllocations.map((row) => row.amountMinor));

    if (paymentRowsMinor > 0 && salaryExpensesMinor > 0 && differs(paymentRowsMinor, salaryExpensesMinor)) {
      add({
        code: "PAYROLL_PAYMENT_EXPENSE_DIVERGENCE",
        entity: "Payroll",
        entityId: payroll.id,
        reference: payroll.employeeId,
        expected: paymentRowsMinor,
        actual: salaryExpensesMinor,
        message: "Payroll payment rows and approved salary expenses differ; inspect legacy expense-only or incomplete payment records.",
      });
    }
    if (payroll.totalPaidMinor !== expectedPaidMinor) {
      add({
        code: "PAYROLL_PAID_COUNTER_MISMATCH",
        entity: "Payroll",
        entityId: payroll.id,
        reference: payroll.employeeId,
        expected: expectedPaidMinor,
        actual: payroll.totalPaidMinor,
        message: "Stored payroll paid counter differs from the supported payment-row / salary-expense reconciliation total.",
      });
    }
    if (payroll.totalPaidMinor < 0 || payroll.totalPaidMinor > netPayMinor) {
      add({
        code: "PAYROLL_PAID_OUT_OF_RANGE",
        entity: "Payroll",
        entityId: payroll.id,
        reference: payroll.employeeId,
        expected: netPayMinor,
        actual: payroll.totalPaidMinor,
        message: "Payroll paid amount is outside zero and net payable.",
      });
    }
    if (lineLoanDeductionMinor !== loanAllocationMinor) {
      add({
        code: "PAYROLL_LOAN_ALLOCATION_MISMATCH",
        entity: "Payroll",
        entityId: payroll.id,
        reference: payroll.employeeId,
        expected: lineLoanDeductionMinor,
        actual: loanAllocationMinor,
        message: "Payroll line loan deduction differs from the sum of its posted loan-allocation rows.",
      });
    }

    if (netPayMinor > 0) {
      const expectedStatus =
        payroll.totalPaidMinor <= 0
          ? "APPROVED"
          : payroll.totalPaidMinor >= netPayMinor
            ? "PAID"
            : "PARTIALLY_PAID";
      if (payroll.status !== expectedStatus) {
        add({
          code: "PAYROLL_STATUS_MISMATCH",
          entity: "Payroll",
          entityId: payroll.id,
          reference: payroll.employeeId,
          message: `Payroll payment totals imply status ${expectedStatus}, not ${payroll.status}.`,
        });
      }
      const expectedLineStatus =
        payroll.totalPaidMinor <= 0
          ? "UNPAID"
          : payroll.totalPaidMinor >= netPayMinor
            ? "PAID"
            : "PARTIALLY_PAID";
      if (payroll.lines.some((line) => line.paymentStatus !== expectedLineStatus)) {
        add({
          code: "PAYROLL_LINE_PAYMENT_STATUS_MISMATCH",
          entity: "Payroll",
          entityId: payroll.id,
          reference: payroll.employeeId,
          message: `Payroll line payment status should be ${expectedLineStatus}.`,
        });
      }
    }
  }

  // Contractor counters are projections of active source rows. Reversed claim
  // recoveries and payment allocations are removed by their lifecycle services.
  const advances = await client.contractorAdvance.findMany({
    where: options.contractorId ? { contractorId: options.contractorId } : {},
    select: {
      id: true,
      advanceNumber: true,
      contractorId: true,
      amount: true,
      recoveredAmount: true,
      status: true,
      recoveries: {
        select: {
          amount: true,
          claim: { select: { contractorId: true } },
        },
      },
    },
  });

  for (const advance of advances) {
    const expectedRecovered = round2(sum(advance.recoveries.map((row) => row.amount)));
    const actualRecovered = round2(advance.recoveredAmount);
    if (differs(actualRecovered, expectedRecovered)) {
      add({
        code: "CONTRACTOR_ADVANCE_RECOVERY_MISMATCH",
        entity: "ContractorAdvance",
        entityId: advance.id,
        reference: advance.advanceNumber,
        expected: expectedRecovered,
        actual: actualRecovered,
        message: "Stored advance recovered amount differs from active AdvanceRecovery rows.",
      });
    }
    if (actualRecovered < -0.009 || actualRecovered > advance.amount + 0.009) {
      add({
        code: "CONTRACTOR_ADVANCE_RECOVERY_OUT_OF_RANGE",
        entity: "ContractorAdvance",
        entityId: advance.id,
        reference: advance.advanceNumber,
        expected: advance.amount,
        actual: actualRecovered,
        message: "Advance recovered amount is outside zero and original amount.",
      });
    }
    if (advance.status !== "WRITTEN_OFF") {
      const expectedStatus =
        expectedRecovered <= 0.009
          ? "OUTSTANDING"
          : expectedRecovered >= advance.amount - 0.009
            ? "RECOVERED"
            : "PARTIALLY_RECOVERED";
      if (advance.status !== expectedStatus) {
        add({
          code: "CONTRACTOR_ADVANCE_STATUS_MISMATCH",
          entity: "ContractorAdvance",
          entityId: advance.id,
          reference: advance.advanceNumber,
          message: `Advance recovery rows imply status ${expectedStatus}, not ${advance.status}.`,
        });
      }
    }
    for (const recovery of advance.recoveries) {
      if (recovery.claim.contractorId !== advance.contractorId) {
        add({
          code: "CONTRACTOR_ADVANCE_RECOVERY_OWNER_MISMATCH",
          entity: "ContractorAdvance",
          entityId: advance.id,
          reference: advance.advanceNumber,
          message: "Advance recovery claim belongs to a different contractor.",
        });
      }
    }
  }

  const claims = await client.contractorClaim.findMany({
    where: options.contractorId ? { contractorId: options.contractorId } : {},
    select: {
      id: true,
      claimNumber: true,
      contractorId: true,
      status: true,
      netAmount: true,
      paidAmount: true,
      advanceRecoveryTotal: true,
      advanceRecoveries: {
        select: {
          amount: true,
          advance: { select: { contractorId: true } },
        },
      },
      allocations: {
        select: {
          amount: true,
          payment: { select: { contractorId: true } },
        },
      },
    },
  });

  for (const claim of claims) {
    const expectedRecovered = round2(sum(claim.advanceRecoveries.map((row) => row.amount)));
    const expectedPaid = round2(sum(claim.allocations.map((row) => row.amount)));
    const actualRecovered = round2(claim.advanceRecoveryTotal);
    const actualPaid = round2(claim.paidAmount);

    if (differs(actualRecovered, expectedRecovered)) {
      add({
        code: "CONTRACTOR_CLAIM_RECOVERY_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedRecovered,
        actual: actualRecovered,
        message: "Claim advance-recovery counter differs from active AdvanceRecovery rows.",
      });
    }
    if (differs(actualPaid, expectedPaid)) {
      add({
        code: "CONTRACTOR_CLAIM_PAID_COUNTER_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedPaid,
        actual: actualPaid,
        message: "Claim paid counter differs from active PaymentAllocation rows.",
      });
    }
    if (actualPaid + actualRecovered > claim.netAmount + 0.009) {
      add({
        code: "CONTRACTOR_CLAIM_OVERALLOCATED",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: claim.netAmount,
        actual: round2(actualPaid + actualRecovered),
        message: "Claim payments plus advance recoveries exceed net claim value.",
      });
    }
    if (["POSTED", "PARTIALLY_PAID", "PAID"].includes(claim.status)) {
      const cashPayable = round2(claim.netAmount - actualRecovered);
      if (cashPayable > 0.009) {
        const expectedStatus =
          actualPaid <= 0.009
            ? "POSTED"
            : actualPaid >= cashPayable - 0.009
              ? "PAID"
              : "PARTIALLY_PAID";
        if (claim.status !== expectedStatus) {
          add({
            code: "CONTRACTOR_CLAIM_STATUS_MISMATCH",
            entity: "ContractorClaim",
            entityId: claim.id,
            reference: claim.claimNumber,
            message: `Claim counters imply status ${expectedStatus}, not ${claim.status}.`,
          });
        }
      }
    }
    if (claim.status === "VOID" && (actualPaid > 0.009 || actualRecovered > 0.009)) {
      add({
        code: "VOID_CONTRACTOR_CLAIM_HAS_ACTIVE_ALLOCATIONS",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        actual: round2(actualPaid + actualRecovered),
        message: "Voided claim still has active payment or advance-recovery allocations.",
      });
    }
    for (const recovery of claim.advanceRecoveries) {
      if (recovery.advance.contractorId !== claim.contractorId) {
        add({
          code: "CONTRACTOR_CLAIM_RECOVERY_OWNER_MISMATCH",
          entity: "ContractorClaim",
          entityId: claim.id,
          reference: claim.claimNumber,
          message: "Claim advance recovery references an advance owned by a different contractor.",
        });
      }
    }
    for (const allocation of claim.allocations) {
      if (allocation.payment.contractorId !== claim.contractorId) {
        add({
          code: "CONTRACTOR_CLAIM_PAYMENT_OWNER_MISMATCH",
          entity: "ContractorClaim",
          entityId: claim.id,
          reference: claim.claimNumber,
          message: "Claim payment allocation references a payment owned by a different contractor.",
        });
      }
    }
  }

  const payments = await client.contractorPayment.findMany({
    where: options.contractorId ? { contractorId: options.contractorId } : {},
    select: {
      id: true,
      paymentNumber: true,
      contractorId: true,
      amount: true,
      status: true,
      allocations: {
        select: {
          amount: true,
          claim: { select: { contractorId: true } },
        },
      },
    },
  });

  for (const payment of payments) {
    const allocated = round2(sum(payment.allocations.map((row) => row.amount)));
    if (allocated > payment.amount + 0.009) {
      add({
        code: "CONTRACTOR_PAYMENT_OVERALLOCATED",
        entity: "ContractorPayment",
        entityId: payment.id,
        reference: payment.paymentNumber,
        expected: payment.amount,
        actual: allocated,
        message: "Payment allocations exceed the source contractor payment amount.",
      });
    }
    if (payment.status !== "COMPLETED" && allocated > 0.009) {
      add({
        code: "NONCOMPLETED_CONTRACTOR_PAYMENT_ALLOCATED",
        entity: "ContractorPayment",
        entityId: payment.id,
        reference: payment.paymentNumber,
        expected: 0,
        actual: allocated,
        message: "A pending or reversed contractor payment still has active claim allocations.",
      });
    }
    for (const allocation of payment.allocations) {
      if (allocation.claim.contractorId !== payment.contractorId) {
        add({
          code: "CONTRACTOR_PAYMENT_ALLOCATION_OWNER_MISMATCH",
          entity: "ContractorPayment",
          entityId: payment.id,
          reference: payment.paymentNumber,
          message: "Payment allocation references a claim owned by a different contractor.",
        });
      }
    }
  }

  return findings.sort((a, b) =>
    a.code.localeCompare(b.code) ||
    a.entity.localeCompare(b.entity) ||
    a.entityId.localeCompare(b.entityId)
  );
}
