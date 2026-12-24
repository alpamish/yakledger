import type { Prisma, PrismaClient } from "@prisma/client";

export type OperationalReconciliationOptions = {
  employeeId?: string;
  contractorId?: string;
};

export type OperationalReconciliationFinding = {
  code: string;
  entity: "Loan" | "Payroll" | "ContractorAdvance" | "ContractorClaim" | "ContractorPayment" | "ContractorLedgerEntry";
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
const ledgerAmount = (entries: Array<{ type: string; amount: number }>, type: string) =>
  round2(sum(entries.filter((entry) => entry.type === type).map((entry) => entry.amount)));
const ledgerCount = (entries: Array<{ type: string }>, type: string) =>
  entries.filter((entry) => entry.type === type).length;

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
          claimId: true,
          claim: { select: { contractorId: true } },
        },
      },
    },
  });

  const advanceLedgerRows = advances.length
    ? await client.contractorLedgerEntry.findMany({
        where: { advanceId: { in: advances.map((advance) => advance.id) } },
        select: { advanceId: true, claimId: true, contractorId: true, type: true, amount: true },
      })
    : [];
  const advanceLedgerById = new Map<string, typeof advanceLedgerRows>();
  for (const entry of advanceLedgerRows) {
    if (!entry.advanceId) continue;
    const rows = advanceLedgerById.get(entry.advanceId) ?? [];
    rows.push(entry);
    advanceLedgerById.set(entry.advanceId, rows);
  }

  for (const advance of advances) {
    const expectedRecovered = round2(sum(advance.recoveries.map((row) => row.amount)));
    const actualRecovered = round2(advance.recoveredAmount);
    const advanceEntries = advanceLedgerById.get(advance.id) ?? [];
    const expectedDisbursement = round2(-advance.amount);
    const actualDisbursement = ledgerAmount(advanceEntries, "ADVANCE_DISBURSED");
    if (differs(actualDisbursement, expectedDisbursement)) {
      add({
        code: "CONTRACTOR_ADVANCE_DISBURSEMENT_LEDGER_MISMATCH",
        entity: "ContractorAdvance",
        entityId: advance.id,
        reference: advance.advanceNumber,
        expected: expectedDisbursement,
        actual: actualDisbursement,
        message: "Advance disbursement ledger total differs from the source advance amount.",
      });
    }
    if (ledgerCount(advanceEntries, "ADVANCE_DISBURSED") !== 1) {
      add({
        code: "CONTRACTOR_ADVANCE_DISBURSEMENT_LEDGER_COUNT_MISMATCH",
        entity: "ContractorAdvance",
        entityId: advance.id,
        reference: advance.advanceNumber,
        expected: 1,
        actual: ledgerCount(advanceEntries, "ADVANCE_DISBURSED"),
        message: "Advance must have exactly one disbursement ledger entry.",
      });
    }
    const expectedWriteOff = advance.status === "WRITTEN_OFF"
      ? round2(advance.amount - advance.recoveredAmount)
      : 0;
    const actualWriteOff = ledgerAmount(advanceEntries, "WRITE_OFF");
    if (differs(actualWriteOff, expectedWriteOff)) {
      add({
        code: "CONTRACTOR_ADVANCE_WRITEOFF_LEDGER_MISMATCH",
        entity: "ContractorAdvance",
        entityId: advance.id,
        reference: advance.advanceNumber,
        expected: expectedWriteOff,
        actual: actualWriteOff,
        message: "Advance write-off ledger total differs from the remaining amount implied by its status and recoveries.",
      });
    }
    const expectedWriteOffCount = advance.status === "WRITTEN_OFF" ? 1 : 0;
    if (ledgerCount(advanceEntries, "WRITE_OFF") !== expectedWriteOffCount) {
      add({
        code: "CONTRACTOR_ADVANCE_WRITEOFF_LEDGER_COUNT_MISMATCH",
        entity: "ContractorAdvance",
        entityId: advance.id,
        reference: advance.advanceNumber,
        expected: expectedWriteOffCount,
        actual: ledgerCount(advanceEntries, "WRITE_OFF"),
        message: "Advance write-off ledger entry count differs from the advance lifecycle status.",
      });
    }
    const recoveryLedgerAmount = ledgerAmount(advanceEntries, "ADVANCE_RECOVERY");
    if (differs(recoveryLedgerAmount, 0)) {
      add({
        code: "CONTRACTOR_ADVANCE_RECOVERY_LEDGER_AMOUNT_MISMATCH",
        entity: "ContractorAdvance",
        entityId: advance.id,
        reference: advance.advanceNumber,
        expected: 0,
        actual: recoveryLedgerAmount,
        message: "Advance recovery ledger entries must be zero-value reclassification markers.",
      });
    }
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
      if (!Number.isFinite(recovery.amount) || recovery.amount <= 0) {
        add({
          code: "CONTRACTOR_ADVANCE_RECOVERY_INVALID_AMOUNT",
          entity: "ContractorAdvance",
          entityId: advance.id,
          reference: advance.advanceNumber,
          expected: 0.01,
          actual: recovery.amount,
          message: "Each advance recovery source row must have a positive finite amount.",
        });
      }
      const recoveryMarkers = advanceEntries.filter(
        (entry) => entry.type === "ADVANCE_RECOVERY" && entry.claimId === recovery.claimId
      );
      if (recoveryMarkers.length !== 1) {
        add({
          code: "CONTRACTOR_ADVANCE_RECOVERY_LEDGER_COUNT_MISMATCH",
          entity: "ContractorAdvance",
          entityId: advance.id,
          reference: advance.advanceNumber,
          expected: 1,
          actual: recoveryMarkers.length,
          message: "Each active advance recovery must have exactly one ledger marker for its claim.",
        });
      }
      if (recoveryMarkers.some((entry) => differs(entry.amount, 0))) {
        add({
          code: "CONTRACTOR_ADVANCE_RECOVERY_LEDGER_AMOUNT_MISMATCH",
          entity: "ContractorAdvance",
          entityId: advance.id,
          reference: advance.advanceNumber,
          expected: 0,
          actual: round2(sum(recoveryMarkers.map((entry) => entry.amount))),
          message: "Each active advance recovery marker must be zero-value.",
        });
      }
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
      postedAt: true,
      netAmount: true,
      retentionAmount: true,
      paidAmount: true,
      advanceRecoveryTotal: true,
      retentionReleases: { select: { id: true, amount: true } },
      advanceRecoveries: {
        select: {
          amount: true,
          advanceId: true,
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

  const claimLedgerRows = claims.length
    ? await client.contractorLedgerEntry.findMany({
        where: { claimId: { in: claims.map((claim) => claim.id) } },
        select: { claimId: true, advanceId: true, retentionReleaseId: true, contractorId: true, type: true, amount: true },
      })
    : [];
  const claimLedgerById = new Map<string, typeof claimLedgerRows>();
  for (const entry of claimLedgerRows) {
    if (!entry.claimId) continue;
    const rows = claimLedgerById.get(entry.claimId) ?? [];
    rows.push(entry);
    claimLedgerById.set(entry.claimId, rows);
  }

  for (const claim of claims) {
    const expectedRecovered = round2(sum(claim.advanceRecoveries.map((row) => row.amount)));
    const expectedPaid = round2(sum(claim.allocations.map((row) => row.amount)));
    const actualRecovered = round2(claim.advanceRecoveryTotal);
    const actualPaid = round2(claim.paidAmount);

    const claimEntries = claimLedgerById.get(claim.id) ?? [];
    const expectedClaimPosted = claim.postedAt ? round2(claim.netAmount) : 0;
    const actualClaimPosted = ledgerAmount(claimEntries, "CLAIM_POSTED");
    if (differs(actualClaimPosted, expectedClaimPosted)) {
      add({
        code: "CONTRACTOR_CLAIM_POSTED_LEDGER_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedClaimPosted,
        actual: actualClaimPosted,
        message: "Claim posted-liability ledger total differs from the source claim net amount and posting marker.",
      });
    }
    const expectedClaimPostedCount = claim.postedAt ? 1 : 0;
    if (ledgerCount(claimEntries, "CLAIM_POSTED") !== expectedClaimPostedCount) {
      add({
        code: "CONTRACTOR_CLAIM_POSTED_LEDGER_COUNT_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedClaimPostedCount,
        actual: ledgerCount(claimEntries, "CLAIM_POSTED"),
        message: "Claim posting ledger entry count differs from its posting marker.",
      });
    }

    const isReversedPostedClaim = !!claim.postedAt && claim.status === "VOID";
    const expectedClaimReversal = isReversedPostedClaim ? round2(-claim.netAmount) : 0;
    const actualClaimReversal = ledgerAmount(claimEntries, "CLAIM_REVERSAL");
    if (differs(actualClaimReversal, expectedClaimReversal)) {
      add({
        code: "CONTRACTOR_CLAIM_REVERSAL_LEDGER_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedClaimReversal,
        actual: actualClaimReversal,
        message: "Claim reversal ledger total differs from the source claim lifecycle.",
      });
    }
    const expectedClaimReversalCount = isReversedPostedClaim ? 1 : 0;
    if (ledgerCount(claimEntries, "CLAIM_REVERSAL") !== expectedClaimReversalCount) {
      add({
        code: "CONTRACTOR_CLAIM_REVERSAL_LEDGER_COUNT_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedClaimReversalCount,
        actual: ledgerCount(claimEntries, "CLAIM_REVERSAL"),
        message: "Claim reversal ledger entry count differs from its source lifecycle.",
      });
    }

    const expectedRetentionHeld = claim.postedAt ? round2(claim.retentionAmount) : 0;
    const actualRetentionHeld = ledgerAmount(claimEntries, "RETENTION_HELD");
    if (differs(actualRetentionHeld, expectedRetentionHeld)) {
      add({
        code: "CONTRACTOR_CLAIM_RETENTION_HELD_LEDGER_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedRetentionHeld,
        actual: actualRetentionHeld,
        message: "Retention-held ledger total differs from the source claim retention amount.",
      });
    }
    const expectedRetentionHeldCount = claim.postedAt && claim.retentionAmount > 0 ? 1 : 0;
    if (ledgerCount(claimEntries, "RETENTION_HELD") !== expectedRetentionHeldCount) {
      add({
        code: "CONTRACTOR_CLAIM_RETENTION_HELD_LEDGER_COUNT_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedRetentionHeldCount,
        actual: ledgerCount(claimEntries, "RETENTION_HELD"),
        message: "Retention-held ledger entry count differs from the source claim.",
      });
    }

    const totalRetentionReleased = round2(sum(claim.retentionReleases.map((release) => release.amount)));
    if (claim.retentionReleases.some((release) => !Number.isFinite(release.amount) || release.amount <= 0)) {
      add({
        code: "CONTRACTOR_RETENTION_RELEASE_INVALID_AMOUNT",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: 0.01,
        actual: totalRetentionReleased,
        message: "Each retention-release source row must have a positive finite amount.",
      });
    }
    if (totalRetentionReleased > claim.retentionAmount + 0.009) {
      add({
        code: "CONTRACTOR_RETENTION_RELEASE_EXCEEDS_HELD",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: claim.retentionAmount,
        actual: totalRetentionReleased,
        message: "Retention releases exceed the amount originally held for this claim.",
      });
    }
    if (claim.retentionReleases.length > 0 && (!claim.postedAt || claim.status === "VOID")) {
      add({
        code: "CONTRACTOR_RETENTION_RELEASE_INVALID_LIFECYCLE",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        message: "A retention release exists for a claim that is not currently posted and active.",
      });
    }
    for (const release of claim.retentionReleases) {
      const releaseEntries = claimEntries.filter(
        (entry) => entry.type === "RETENTION_RELEASED" && entry.retentionReleaseId === release.id
      );
      if (releaseEntries.length !== 1) {
        add({
          code: "CONTRACTOR_RETENTION_RELEASE_LEDGER_COUNT_MISMATCH",
          entity: "ContractorClaim",
          entityId: claim.id,
          reference: claim.claimNumber,
          expected: 1,
          actual: releaseEntries.length,
          message: "Each retention release must have exactly one linked ledger entry.",
        });
      }
      const expectedReleaseAmount = round2(-release.amount);
      const actualReleaseAmount = round2(sum(releaseEntries.map((entry) => entry.amount)));
      if (differs(actualReleaseAmount, expectedReleaseAmount)) {
        add({
          code: "CONTRACTOR_RETENTION_RELEASE_LEDGER_MISMATCH",
          entity: "ContractorClaim",
          entityId: claim.id,
          reference: claim.claimNumber,
          expected: expectedReleaseAmount,
          actual: actualReleaseAmount,
          message: "Linked retention-release ledger amount differs from its source release record.",
        });
      }
    }
    const sourceRetentionReleaseIds = new Set(claim.retentionReleases.map((release) => release.id));
    if (claimEntries.some(
      (entry) => entry.type === "RETENTION_RELEASED" && entry.retentionReleaseId &&
        !sourceRetentionReleaseIds.has(entry.retentionReleaseId)
    )) {
      add({
        code: "CONTRACTOR_RETENTION_RELEASE_LEDGER_SOURCE_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        message: "Retention-release ledger entry references a release record outside this claim.",
      });
    }

    const explicitRetentionReleased = round2(sum(claim.retentionReleases.map((row) => row.amount)));
    const expectedRetentionReleased = isReversedPostedClaim
      ? round2(-claim.retentionAmount)
      : round2(-explicitRetentionReleased);
    const actualRetentionReleased = ledgerAmount(claimEntries, "RETENTION_RELEASED");
    if (differs(actualRetentionReleased, expectedRetentionReleased)) {
      add({
        code: "CONTRACTOR_CLAIM_RETENTION_RELEASED_LEDGER_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedRetentionReleased,
        actual: actualRetentionReleased,
        message: "Retention release ledger total differs from active retention releases and claim reversal lifecycle.",
      });
    }
    const expectedRetentionReleasedCount = claim.retentionReleases.length +
      (isReversedPostedClaim && claim.retentionAmount > 0 ? 1 : 0);
    if (ledgerCount(claimEntries, "RETENTION_RELEASED") !== expectedRetentionReleasedCount) {
      add({
        code: "CONTRACTOR_CLAIM_RETENTION_RELEASED_LEDGER_COUNT_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: expectedRetentionReleasedCount,
        actual: ledgerCount(claimEntries, "RETENTION_RELEASED"),
        message: "Retention release ledger entry count differs from release records and reversal lifecycle.",
      });
    }

    const recoveryLedgerAmount = ledgerAmount(claimEntries, "ADVANCE_RECOVERY");
    if (differs(recoveryLedgerAmount, 0)) {
      add({
        code: "CONTRACTOR_CLAIM_ADVANCE_RECOVERY_LEDGER_MISMATCH",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: 0,
        actual: recoveryLedgerAmount,
        message: "Claim advance recovery ledger markers must not change the contractor's net ledger balance.",
      });
    }
    if (ledgerCount(claimEntries, "ADVANCE_RECOVERY") < claim.advanceRecoveries.length) {
      add({
        code: "CONTRACTOR_CLAIM_ADVANCE_RECOVERY_LEDGER_MISSING",
        entity: "ContractorClaim",
        entityId: claim.id,
        reference: claim.claimNumber,
        expected: claim.advanceRecoveries.length,
        actual: ledgerCount(claimEntries, "ADVANCE_RECOVERY"),
        message: "An active claim advance recovery is missing its zero-value ledger marker.",
      });
    }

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
      const recoveryMarkers = claimEntries.filter(
        (entry) => entry.type === "ADVANCE_RECOVERY" && entry.advanceId === recovery.advanceId
      );
      if (recoveryMarkers.length !== 1) {
        add({
          code: "CONTRACTOR_CLAIM_ADVANCE_RECOVERY_LEDGER_COUNT_MISMATCH",
          entity: "ContractorClaim",
          entityId: claim.id,
          reference: claim.claimNumber,
          expected: 1,
          actual: recoveryMarkers.length,
          message: "Each active claim advance recovery must have exactly one linked ledger marker.",
        });
      }
      if (recoveryMarkers.some((entry) => differs(entry.amount, 0))) {
        add({
          code: "CONTRACTOR_CLAIM_ADVANCE_RECOVERY_LEDGER_AMOUNT_MISMATCH",
          entity: "ContractorClaim",
          entityId: claim.id,
          reference: claim.claimNumber,
          expected: 0,
          actual: round2(sum(recoveryMarkers.map((entry) => entry.amount))),
          message: "Each active claim advance recovery marker must be zero-value.",
        });
      }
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

  const paymentLedgerRows = payments.length
    ? await client.contractorLedgerEntry.findMany({
        where: { paymentId: { in: payments.map((payment) => payment.id) } },
        select: { paymentId: true, contractorId: true, type: true, amount: true },
      })
    : [];
  const paymentLedgerById = new Map<string, typeof paymentLedgerRows>();
  for (const entry of paymentLedgerRows) {
    if (!entry.paymentId) continue;
    const rows = paymentLedgerById.get(entry.paymentId) ?? [];
    rows.push(entry);
    paymentLedgerById.set(entry.paymentId, rows);
  }

  // Ledger source IDs are scalar audit references rather than Prisma relations.
  // Validate them explicitly so orphaned or cross-contractor entries are not
  // silently omitted by the per-source aggregate queries above.
  const ledgerScope: Prisma.ContractorLedgerEntryWhereInput[] = options.contractorId
    ? [{ contractorId: options.contractorId }]
    : [];
  if (options.contractorId && claims.length) {
    ledgerScope.push({ claimId: { in: claims.map((claim) => claim.id) } });
  }
  if (options.contractorId && advances.length) {
    ledgerScope.push({ advanceId: { in: advances.map((advance) => advance.id) } });
  }
  if (options.contractorId && payments.length) {
    ledgerScope.push({ paymentId: { in: payments.map((payment) => payment.id) } });
  }
  const allLedgerEntries = await client.contractorLedgerEntry.findMany({
    // An unfiltered scan must include source-less ledger rows too; scoped scans
    // include both the contractor's rows and any entries referencing its sources.
    where: options.contractorId ? { OR: ledgerScope } : {},
    select: {
      id: true,
      contractorId: true,
      type: true,
      claimId: true,
      advanceId: true,
      paymentId: true,
      retentionReleaseId: true,
    },
  });
  const claimsById = new Map(claims.map((claim) => [claim.id, claim]));
  const advancesById = new Map(advances.map((advance) => [advance.id, advance]));
  const paymentsById = new Map(payments.map((payment) => [payment.id, payment]));
  const retentionReleaseToClaim = new Map<string, string>();
  for (const claim of claims) {
    for (const release of claim.retentionReleases) {
      retentionReleaseToClaim.set(release.id, claim.id);
    }
  }

  const requiredSourceByType: Record<string, "claimId" | "advanceId" | "paymentId"> = {
    CLAIM_POSTED: "claimId",
    CLAIM_REVERSAL: "claimId",
    RETENTION_HELD: "claimId",
    RETENTION_RELEASED: "claimId",
    ADVANCE_RECOVERY: "claimId",
    ADVANCE_DISBURSED: "advanceId",
    WRITE_OFF: "advanceId",
    PAYMENT: "paymentId",
    PAYMENT_REVERSAL: "paymentId",
  };

  for (const entry of allLedgerEntries) {
    const requiredSource = requiredSourceByType[entry.type];
    const requiredId = requiredSource ? entry[requiredSource] : null;
    if (!requiredSource || !requiredId) {
      add({
        code: "CONTRACTOR_LEDGER_SOURCE_REFERENCE_MISSING",
        entity: "ContractorLedgerEntry",
        entityId: entry.id,
        reference: entry.type,
        expected: 1,
        actual: 0,
        message: "Contractor ledger entry is missing the source record reference required by its type.",
      });
    }

    const sourceFields = [
      ["claimId", entry.claimId, claimsById],
      ["advanceId", entry.advanceId, advancesById],
      ["paymentId", entry.paymentId, paymentsById],
    ] as const;
    for (const [field, sourceId, sourceMap] of sourceFields) {
      if (!sourceId) continue;
      const source = sourceMap.get(sourceId);
      if (!source) {
        add({
          code: "CONTRACTOR_LEDGER_SOURCE_REFERENCE_ORPHAN",
          entity: "ContractorLedgerEntry",
          entityId: entry.id,
          reference: entry.type,
          expected: 1,
          actual: 0,
          message: `Contractor ledger ${field} points to a missing or out-of-scope source record.`,
        });
      } else if (source.contractorId !== entry.contractorId) {
        add({
          code: "CONTRACTOR_LEDGER_SOURCE_OWNER_MISMATCH",
          entity: "ContractorLedgerEntry",
          entityId: entry.id,
          reference: entry.type,
          expected: 1,
          actual: 0,
          message: `Contractor ledger ${field} belongs to a different contractor than the ledger entry.`,
        });
      }
    }

    const allowedSourceFields = entry.type === "ADVANCE_RECOVERY"
      ? ["claimId", "advanceId"]
      : requiredSource ? [requiredSource] : [];
    const unexpectedSource = sourceFields.some(
      ([field, sourceId]) => !!sourceId && !allowedSourceFields.includes(field)
    );
    if (unexpectedSource) {
      add({
        code: "CONTRACTOR_LEDGER_SOURCE_REFERENCE_INVALID",
        entity: "ContractorLedgerEntry",
        entityId: entry.id,
        reference: entry.type,
        expected: 0,
        actual: 1,
        message: "Contractor ledger entry contains a source reference that does not match its entry type.",
      });
    }

    if (entry.retentionReleaseId) {
      const releaseClaimId = retentionReleaseToClaim.get(entry.retentionReleaseId);
      if (!releaseClaimId || releaseClaimId !== entry.claimId) {
        add({
          code: "CONTRACTOR_LEDGER_RETENTION_RELEASE_REFERENCE_INVALID",
          entity: "ContractorLedgerEntry",
          entityId: entry.id,
          reference: entry.type,
          expected: 1,
          actual: 0,
          message: "Retention-release ledger entry does not reference the matching source retention-release record.",
        });
      }
    }
  }

  for (const payment of payments) {
    const paymentEntries = paymentLedgerById.get(payment.id) ?? [];
    const hasPostedPayment = ["COMPLETED", "REVERSED", "BOUNCED"].includes(payment.status);
    const hasPaymentReversal = ["REVERSED", "BOUNCED"].includes(payment.status);
    const expectedPaymentLedger = hasPostedPayment ? round2(-payment.amount) : 0;
    const actualPaymentLedger = ledgerAmount(paymentEntries, "PAYMENT");
    if (differs(actualPaymentLedger, expectedPaymentLedger)) {
      add({
        code: "CONTRACTOR_PAYMENT_LEDGER_MISMATCH",
        entity: "ContractorPayment",
        entityId: payment.id,
        reference: payment.paymentNumber,
        expected: expectedPaymentLedger,
        actual: actualPaymentLedger,
        message: "Payment ledger total differs from the payment amount and status.",
      });
    }
    const expectedPaymentCount = hasPostedPayment ? 1 : 0;
    if (ledgerCount(paymentEntries, "PAYMENT") !== expectedPaymentCount) {
      add({
        code: "CONTRACTOR_PAYMENT_LEDGER_COUNT_MISMATCH",
        entity: "ContractorPayment",
        entityId: payment.id,
        reference: payment.paymentNumber,
        expected: expectedPaymentCount,
        actual: ledgerCount(paymentEntries, "PAYMENT"),
        message: "Payment ledger entry count differs from its posting status.",
      });
    }
    const expectedPaymentReversal = hasPaymentReversal ? round2(payment.amount) : 0;
    const actualPaymentReversal = ledgerAmount(paymentEntries, "PAYMENT_REVERSAL");
    if (differs(actualPaymentReversal, expectedPaymentReversal)) {
      add({
        code: "CONTRACTOR_PAYMENT_REVERSAL_LEDGER_MISMATCH",
        entity: "ContractorPayment",
        entityId: payment.id,
        reference: payment.paymentNumber,
        expected: expectedPaymentReversal,
        actual: actualPaymentReversal,
        message: "Payment reversal ledger total differs from the payment status.",
      });
    }
    const expectedPaymentReversalCount = hasPaymentReversal ? 1 : 0;
    if (ledgerCount(paymentEntries, "PAYMENT_REVERSAL") !== expectedPaymentReversalCount) {
      add({
        code: "CONTRACTOR_PAYMENT_REVERSAL_LEDGER_COUNT_MISMATCH",
        entity: "ContractorPayment",
        entityId: payment.id,
        reference: payment.paymentNumber,
        expected: expectedPaymentReversalCount,
        actual: ledgerCount(paymentEntries, "PAYMENT_REVERSAL"),
        message: "Payment reversal ledger entry count differs from the payment status.",
      });
    }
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
