// Contractor claim service (Phase 4) — all claim money math lives here.
//
// A claim turns APPROVED work (timesheets with snapshotted contract rates)
// into a payable document:
//   gross = Σ line amounts (hours × snapshotted rate)
//   net   = gross − retention − Σ deductions − Σ advance recoveries
// Approval posts the liability to the contractor ledger exactly once
// (postedAt guard) and applies outstanding-advance recovery FIFO.
//
// Status flow:
//   DRAFT → SUBMITTED → VERIFIED → FINANCE_REVIEW → APPROVED → POSTED
//   (approve posts the ledger entry, so APPROVED and POSTED are set together)
//   any pre-post state → REJECTED / VOID
// Approved/posted claims are immutable: corrections go through reverseClaim.
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { round2 } from "@/lib/money";
import { APPROVED as FRAMEWORK_APPROVED, buildAccessScope, withScope } from "@/lib/access-control";
import { checkUserPermission, type AuthUser } from "@/lib/permissions";
import { resolveActiveActor, type ActorInput } from "@/lib/access-actor";
import { generateBusinessNumber, CLAIM_NUMBER } from "@/lib/business-number";
import { allowsManualClaimLines } from "@/lib/contract-types";
import { writeLedgerEntry, recomputeBalance, lockContractor } from "@/services/contractor-ledger.service";
import {
  extendScheduleWindow,
  releaseClaimedScheduleItems,
} from "@/services/contract-schedule.service";

/** Claim workflow states (stored as strings for SQLite/PG parity). */
export const CLAIM_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "VERIFIED",
  "FINANCE_REVIEW",
  "APPROVED",
  "POSTED",
  "PARTIALLY_PAID",
  "PAID",
  "REJECTED",
  "VOID",
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** States from which no further edit is allowed (immutable financial record). */
export const FINAL_CLAIM_STATUSES: ClaimStatus[] = [
  "APPROVED",
  "POSTED",
  "PARTIALLY_PAID",
  "PAID",
  "REJECTED",
  "VOID",
];

export const DEDUCTION_TYPES = [
  "FUEL",
  "PENALTY",
  "MATERIALS",
  "ACCOMMODATION",
  "FOOD",
  "TRANSPORT",
  "TAX",
  "OTHER",
] as const;
export type DeductionType = (typeof DEDUCTION_TYPES)[number];

export class ClaimError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400
  ) {
    super(message);
    this.name = "ClaimError";
  }
}

async function resolveClaimActor(
  tx: Prisma.TransactionClient,
  actor: ActorInput,
  requiredPermission?: string
): Promise<AuthUser> {
  const user = await resolveActiveActor(tx, actor);
  if (!user) throw new ClaimError("Actor is not authorized", 403);
  if (
    requiredPermission &&
    !(await checkUserPermission(user.id, user.role, requiredPermission, tx))
  ) {
    throw new ClaimError("Required claim permission is no longer active", 403);
  }
  return user;
}

async function lockScopedClaim(
  tx: Prisma.TransactionClient,
  claimId: string,
  actorInput: ActorInput,
  requiredPermission?: string
) {
  const user = await resolveClaimActor(tx, actorInput, requiredPermission);
  const contractorScope = await buildAccessScope(user, "contractor", tx);
  const scope = { contractor: contractorScope };
  const ref = await tx.contractorClaim.findFirst({
    where: withScope({ id: claimId }, scope),
    select: { contractorId: true },
  });
  if (!ref) throw new ClaimError("Claim not found", 404);

  await lockContractor(tx, ref.contractorId);

  const claim = await tx.contractorClaim.findFirst({
    where: withScope({ id: claimId, contractorId: ref.contractorId }, scope),
  });
  if (!claim) {
    const exists = await tx.contractorClaim.findUnique({
      where: { id: claimId },
      select: { id: true },
    });
    if (exists) {
      throw new ClaimError("Claim contractor changed concurrently; reload and retry", 409);
    }
    throw new ClaimError("Claim not found", 404);
  }
  return { claim, user };
}

export interface ClaimLineInput {
  sourceType?: "TIMESHEET" | "MANUAL" | "VARIATION";
  timesheetId?: string | null;
  description: string;
  quantity: number;
  unitLabel?: string | null;
  rateLabel?: string | null;
  rateAmount: number;
  amount?: number | null;
}

/**
 * Build a claim from APPROVED timesheets of one contract.
 * - Every timesheet must be APPROVED, belong to the contract, not be void,
 *   and not already be claimed by a non-void claim.
 * - Line amounts use the timesheet's SNAPSHOT rate (rateAmount), so later
 *   rate changes never rewrite the claim.
 */
export async function createClaimFromTimesheets(input: {
  contractId: string; timesheetIds: string[]; title?: string; periodStart?: Date;
  periodEnd?: Date; notes?: string | null; userId: ActorInput;
}) {
  const { contractId, timesheetIds } = input;
  if (timesheetIds.length === 0) throw new ClaimError("At least one timesheet is required");

  return db.$transaction(async (tx) => {
    const user = await resolveClaimActor(tx, input.userId, "contractors:claims:create");
    const contractorScope = await buildAccessScope(user, "contractor", tx);
    const scope = { contractor: contractorScope };

    const contractRef = await tx.contractorContract.findFirst({
      where: withScope({ id: contractId }, scope),
      select: { contractorId: true },
    });
    if (!contractRef) throw new ClaimError("Contract not found", 404);
    await lockContractor(tx, contractRef.contractorId);

    const contract = await tx.contractorContract.findFirst({
      where: withScope({ id: contractId, contractorId: contractRef.contractorId }, scope),
      select: { id: true, contractorId: true, retentionPercent: true },
    });
    if (!contract) {
      const exists = await tx.contractorContract.findUnique({
        where: { id: contractId },
        select: { id: true },
      });
      if (exists) throw new ClaimError("Contract changed concurrently; reload and retry", 409);
      throw new ClaimError("Contract not found", 404);
    }

    const timesheets = await tx.timesheet.findMany({
      where: withScope({ id: { in: timesheetIds } }, scope),
    });
    if (timesheets.length !== timesheetIds.length) throw new ClaimError("One or more timesheets not found", 404);
    for (const ts of timesheets) {
      if (ts.contractorId !== contract.contractorId) {
        throw new ClaimError(`Timesheet ${ts.id} belongs to a different contractor`, 400);
      }
      if (ts.contractId !== contractId) throw new ClaimError(`Timesheet ${ts.id} belongs to a different contract`, 400);
      if (ts.approvalStatus !== FRAMEWORK_APPROVED) {
        throw new ClaimError(`Timesheet on ${ts.date.toISOString().slice(0, 10)} is not approved and cannot be claimed`, 400);
      }
    }
    const existingLines = await tx.contractorClaimLine.findMany({
      where: { timesheetId: { in: timesheetIds }, claim: { status: { not: "VOID" } } },
      select: { timesheetId: true, claimId: true },
    });
    if (existingLines.length > 0) {
      const claimNumbers = await tx.contractorClaim.findMany({
        where: { id: { in: [...new Set(existingLines.map((l) => l.claimId))] } },
        select: { claimNumber: true },
      });
      throw new ClaimError(`Some timesheets are already claimed (${claimNumbers.map((c) => c.claimNumber).join(", ")})`, 409);
    }

    const lines: ClaimLineInput[] = timesheets.map((ts) => {
      const rateAmount = ts.rateAmount ?? 0;
      return {
        sourceType: "TIMESHEET", timesheetId: ts.id,
        description: `Work on ${ts.date.toISOString().slice(0, 10)}${ts.machineryId ? " (machinery)" : ""}`,
        quantity: ts.totalHours, unitLabel: "hour", rateLabel: ts.rateLabel,
        rateAmount, amount: round2(ts.totalHours * rateAmount),
      };
    });
    const grossAmount = round2(lines.reduce((s, l) => s + (l.amount ?? round2(l.quantity * l.rateAmount)), 0));
    const retentionPercent = contract.retentionPercent;
    const retentionAmount = round2((grossAmount * retentionPercent) / 100);
    const dates = timesheets.map((ts) => ts.date.getTime());
    const periodStart = input.periodStart ?? new Date(Math.min(...dates));
    const periodEnd = input.periodEnd ?? new Date(Math.max(...dates));
    const claimNumber = await generateBusinessNumber(tx, CLAIM_NUMBER);
    const netAmount = round2(grossAmount - retentionAmount);
    const claim = await tx.contractorClaim.create({
      data: {
        claimNumber, contractorId: contract.contractorId, contractId,
        title: input.title ?? `Claim ${claimNumber}`, periodStart, periodEnd,
        grossAmount, retentionPercent, retentionAmount, deductionsTotal: 0,
        advanceRecoveryTotal: 0, netAmount, status: "DRAFT", notes: input.notes ?? null,
        createdBy: user.id,
        lines: { create: lines.map((l) => ({
          sourceType: l.sourceType ?? "TIMESHEET", timesheetId: l.timesheetId ?? null,
          description: l.description, quantity: l.quantity, unitLabel: l.unitLabel ?? null,
          rateLabel: l.rateLabel ?? null, rateAmount: l.rateAmount,
          amount: l.amount ?? round2(l.quantity * l.rateAmount),
        })) },
      }, include: { lines: true },
    });
    await tx.auditLog.create({
      data: {
        action: "CREATE", entity: "ContractorClaim", entityId: claim.id,
        details: `Created claim ${claimNumber} (gross ${grossAmount}, retention ${retentionAmount}, net ${netAmount})`,
        userId: user.id,
      },
    });
    return claim;
  });
}

/**
 * Build a claim from MANUAL/UNIT lines (no timesheets) — the billing path for
 * construction works (building, road, civil), unit-based works (concrete m³,
 * rebar tons, material supply), and scheduled period payments.
 *
 * - The contract's type must allow manual billing (see contract-types registry).
 * - Unit lines: amount = quantity × unitPrice when quantity is given, else a
 *   lump-sum line with quantity 1.
 * - scheduleItemIds: bill open payment-schedule periods — each becomes a
 *   MANUAL line at the item's snapshotted amount and links the item to this
 *   claim (the unique (contract, period) constraint prevents double-billing).
 * - Same lifecycle guarantees as timesheet claims: retention snapshot,
 *   single ledger post, FIFO advance recovery.
 */
export async function createManualClaim(input: {
  contractId: string;
  lines: Array<{ description: string; quantity?: number; unitLabel?: string | null; unitPrice?: number; amount?: number }>;
  scheduleItemIds?: string[]; title?: string; periodStart?: Date; periodEnd?: Date;
  notes?: string | null; userId: ActorInput;
}) {
  const { contractId, lines: rawLines, scheduleItemIds = [] } = input;
  if (rawLines.length === 0 && scheduleItemIds.length === 0) throw new ClaimError("At least one line or schedule period is required");

  const lines: ClaimLineInput[] = rawLines.map((l) => {
    const description = l.description?.trim();
    if (!description) throw new ClaimError("Every line needs a description");
    const quantity = l.quantity ?? 1;
    if (quantity <= 0) throw new ClaimError("Line quantity must be positive");
    const unitPrice = l.unitPrice;
    if (unitPrice !== undefined && unitPrice < 0) throw new ClaimError("Line unit price must be >= 0");
    const amount = l.amount !== undefined ? round2(l.amount) : unitPrice !== undefined ? round2(quantity * unitPrice) : 0;
    if (amount < 0) throw new ClaimError("Line amount must be >= 0");
    if (l.amount !== undefined && unitPrice !== undefined) {
      const expected = round2(quantity * unitPrice);
      if (Math.abs(expected - amount) > 0.01) throw new ClaimError(`Line "${description}": amount ${amount} does not match quantity × unit price (${expected})`);
    }
    return { sourceType: "MANUAL", description, quantity, unitLabel: l.unitLabel ?? null, rateLabel: null, rateAmount: unitPrice ?? amount, amount };
  });

  return db.$transaction(async (tx) => {
    const user = await resolveClaimActor(tx, input.userId, "contractors:claims:create");
    const contractorScope = await buildAccessScope(user, "contractor", tx);
    const scope = { contractor: contractorScope };

    const contractRef = await tx.contractorContract.findFirst({
      where: withScope({ id: contractId }, scope),
      select: { contractorId: true },
    });
    if (!contractRef) throw new ClaimError("Contract not found", 404);
    await lockContractor(tx, contractRef.contractorId);

    const contract = await tx.contractorContract.findFirst({
      where: withScope({ id: contractId, contractorId: contractRef.contractorId }, scope),
      select: { id: true, contractorId: true, contractType: true, retentionPercent: true },
    });
    if (!contract) {
      const exists = await tx.contractorContract.findUnique({
        where: { id: contractId },
        select: { id: true },
      });
      if (exists) throw new ClaimError("Contract changed concurrently; reload and retry", 409);
      throw new ClaimError("Contract not found", 404);
    }
    if (!allowsManualClaimLines(contract.contractType)) {
      throw new ClaimError(`Contract type ${contract.contractType} is billed from timesheets and cannot be billed with manual lines`, 400);
    }
    const scheduleItems = scheduleItemIds.length
      ? await tx.contractScheduleItem.findMany({ where: { id: { in: scheduleItemIds }, contractId } })
      : [];
    if (scheduleItems.length !== scheduleItemIds.length) throw new ClaimError("One or more schedule periods not found on this contract", 404);
    const alreadyBilled = scheduleItems.filter((i) => i.claimId !== null);
    if (alreadyBilled.length > 0) throw new ClaimError(`Period ${alreadyBilled.map((i) => i.periodLabel).join(", ")} already billed`, 409);

    const claimLines: ClaimLineInput[] = [...lines];
    for (const item of scheduleItems) claimLines.push({
      sourceType: "MANUAL", description: `Scheduled payment — period ${item.periodLabel}`,
      quantity: 1, unitLabel: null, rateLabel: item.periodLabel, rateAmount: item.amount, amount: item.amount,
    });
    const grossAmount = round2(claimLines.reduce((s, l) => s + (l.amount ?? 0), 0));
    const retentionPercent = contract.retentionPercent;
    const retentionAmount = round2((grossAmount * retentionPercent) / 100);
    const now = new Date();
    const periodStart = input.periodStart ?? scheduleItems[0]?.dueDate ?? now;
    const periodEnd = input.periodEnd ?? (scheduleItems.length > 0 ? scheduleItems[scheduleItems.length - 1].dueDate : input.periodStart ?? now);
    const claimNumber = await generateBusinessNumber(tx, CLAIM_NUMBER);
    const netAmount = round2(grossAmount - retentionAmount);
    const claim = await tx.contractorClaim.create({
      data: {
        claimNumber, contractorId: contract.contractorId, contractId,
        title: input.title ?? `Claim ${claimNumber}`, periodStart, periodEnd,
        grossAmount, retentionPercent, retentionAmount, deductionsTotal: 0,
        advanceRecoveryTotal: 0, netAmount, status: "DRAFT", notes: input.notes ?? null,
        createdBy: user.id,
        lines: { create: claimLines.map((l) => ({
          sourceType: l.sourceType ?? "MANUAL", timesheetId: null,
          description: l.description, quantity: l.quantity, unitLabel: l.unitLabel ?? null,
          rateLabel: l.rateLabel ?? null, rateAmount: l.rateAmount, amount: l.amount ?? round2(l.quantity * l.rateAmount),
        })) },
      }, include: { lines: true },
    });
    if (scheduleItems.length > 0) {
      const linked = await tx.contractScheduleItem.updateMany({
        where: { id: { in: scheduleItems.map((i) => i.id) }, contractId, claimId: null },
        data: { claimId: claim.id },
      });
      if (linked.count !== scheduleItems.length) throw new ClaimError("One or more schedule periods were claimed concurrently; retry the claim", 409);
    }
    await tx.auditLog.create({
      data: {
        action: "CREATE", entity: "ContractorClaim", entityId: claim.id,
        details: `Created manual claim ${claimNumber} (gross ${grossAmount}, retention ${retentionAmount}, net ${netAmount})`,
        userId: user.id,
      },
    });
    return claim;
  });
}

/** Recompute the claim's money totals from its lines/deductions/recoveries. */
export async function recomputeClaimTotals(claimId: string, tx: Prisma.TransactionClient) {
  const claim = await tx.contractorClaim.findUniqueOrThrow({
    where: { id: claimId },
    include: { lines: true, deductions: true, advanceRecoveries: true },
  });

  const grossAmount = round2(claim.lines.reduce((s, l) => s + l.amount, 0));
  const retentionAmount = round2((grossAmount * claim.retentionPercent) / 100);
  const deductionsTotal = round2(claim.deductions.reduce((s, d) => s + d.amount, 0));
  const advanceRecoveryTotal = round2(claim.advanceRecoveries.reduce((s, r) => s + r.amount, 0));
  // netAmount is the claim's own payable and deliberately excludes advance
  // recovery — recovery only redirects cash (cash payable =
  // netAmount − advanceRecoveryTotal). Subtracting it here would make
  // getOutstandingByContractor/allocatePayment double-subtract it.
  const netAmount = round2(grossAmount - retentionAmount - deductionsTotal);

  if (netAmount < 0) {
    throw new ClaimError(
      `Deductions (${round2(retentionAmount + deductionsTotal)}) exceed gross (${grossAmount}); net would be negative`,
      400
    );
  }

  return tx.contractorClaim.update({
    where: { id: claimId },
    data: { grossAmount, retentionAmount, deductionsTotal, advanceRecoveryTotal, netAmount },
  });
}

/**
 * Edit a draft claim's metadata (title/period/notes). Money fields are
 * derived from lines/deductions and cannot be set directly. Only DRAFT
 * claims are editable — once submitted the workflow owns the record.
 */
export async function updateClaimDraft(
  claimId: string,
  data: { title?: string; periodStart?: Date; periodEnd?: Date; notes?: string | null },
  actor: ActorInput
) {
  return db.$transaction(async (tx) => {
    const { claim, user } = await lockScopedClaim(tx, claimId, actor, "contractors:claims:edit");
    if (claim.status !== "DRAFT") {
      throw new ClaimError(`A ${claim.status.toLowerCase()} claim cannot be edited`, 409);
    }

    const periodStart = data.periodStart ?? claim.periodStart;
    const periodEnd = data.periodEnd ?? claim.periodEnd;
    if (periodEnd < periodStart) {
      throw new ClaimError("periodEnd must be on or after periodStart");
    }

    const updated = await tx.contractorClaim.update({
      where: { id: claimId },
      data: {
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.notes !== undefined ? { notes: data.notes } : {}),
        periodStart,
        periodEnd,
      },
    });

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorClaim",
        entityId: claimId,
        details: `Updated draft claim ${claim.claimNumber}`,
        userId: user.id,
      },
    });

    return updated;
  });
}

/** Add a deduction to a draft claim. */
export async function addDeduction(input: {
  claimId: string;
  type: DeductionType;
  description: string;
  amount: number;
  userId: ActorInput;
}) {
  const { claimId, type, description, amount } = input;
  if (amount <= 0) throw new ClaimError("Deduction amount must be positive");

  return db.$transaction(async (tx) => {
    const { claim, user } = await lockScopedClaim(tx, claimId, input.userId, "contractors:claims:edit");
    if (claim.status !== "DRAFT") {
      throw new ClaimError("Deductions can only be added while the claim is a draft", 409);
    }

    await tx.contractorDeduction.create({
      data: { claimId, type, description, amount, appliedBy: user.id },
    });
    const updated = await recomputeClaimTotals(claimId, tx);

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorClaim",
        entityId: claimId,
        details: `Added deduction ${type} ${amount} to ${claim.claimNumber}`,
        userId: user.id,
      },
    });

    return updated;
  });
}

/** Remove a deduction from a draft claim. */
export async function removeDeduction(input: {
  claimId: string;
  deductionId: string;
  userId: ActorInput;
}) {
  const { claimId, deductionId, userId } = input;
  return db.$transaction(async (tx) => {
    const { claim } = await lockScopedClaim(tx, claimId, userId, "contractors:claims:edit");
    if (claim.status !== "DRAFT") {
      throw new ClaimError("Deductions can only be changed while the claim is a draft", 409);
    }
    const deduction = await tx.contractorDeduction.findFirst({
      where: { id: deductionId, claimId },
    });
    if (!deduction) throw new ClaimError("Deduction not found", 404);
    if (deduction.supplySettlementId) {
      throw new ClaimError(
        "This deduction originates from a machinery charge — detach it through the settlement flow",
        409
      );
    }

    await tx.contractorDeduction.delete({ where: { id: deductionId } });
    return recomputeClaimTotals(claimId, tx);
  });
}

/** Guarded status transition shared by submit/verify/financeReview. */
async function transition(
  claimId: string,
  from: ClaimStatus[],
  to: ClaimStatus,
  userId: ActorInput,
  extra?: (tx: Prisma.TransactionClient, claim: { id: string; claimNumber: string }) => Promise<void>,
  requiredPermission = "contractors:claims:edit"
) {
  return db.$transaction(async (tx) => {
    const { claim, user } = await lockScopedClaim(tx, claimId, userId, requiredPermission);
    if (!from.includes(claim.status as ClaimStatus)) {
      throw new ClaimError(
        `Cannot move claim from ${claim.status} to ${to}`,
        409
      );
    }

    const updated = await tx.contractorClaim.update({
      where: { id: claimId },
      data: {
        status: to,
        ...(to === "SUBMITTED"
          ? { approvalStatus: "PENDING", submittedById: user.id }
          : {}),
        ...(to === "VERIFIED" ? { verifiedById: user.id } : {}),
        ...(to === "FINANCE_REVIEW" ? { financeReviewedById: user.id } : {}),
      },
    });

    if (extra) await extra(tx, claim);

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorClaim",
        entityId: claimId,
        details: `Claim ${claim.claimNumber}: ${claim.status} → ${to}`,
        userId: user.id,
      },
    });

    return updated;
  });
}

export const submitClaim = (claimId: string, userId: ActorInput) =>
  transition(claimId, ["DRAFT"], "SUBMITTED", userId);

export const verifyClaim = (claimId: string, userId: ActorInput) =>
  transition(claimId, ["SUBMITTED"], "VERIFIED", userId);

export const financeReviewClaim = (claimId: string, userId: ActorInput) =>
  transition(claimId, ["VERIFIED"], "FINANCE_REVIEW", userId);

export const rejectClaim = (claimId: string, userId: ActorInput, note?: string) =>
  db.$transaction(async (tx) => {
    const { claim, user } = await lockScopedClaim(tx, claimId, userId, "contractors:claims:approve");
    if (!["SUBMITTED", "VERIFIED", "FINANCE_REVIEW"].includes(claim.status)) {
      throw new ClaimError(`Cannot reject a claim in status ${claim.status}`, 409);
    }
    const updated = await tx.contractorClaim.update({
      where: { id: claimId },
      data: {
        status: "REJECTED",
        approvalStatus: "REJECTED",
        approvedById: user.id,
        approvedAt: new Date(),
        approvalNote: note ?? null,
      },
    });
    // A rejected claim releases any payment-schedule periods it had claimed.
    await releaseClaimedScheduleItems(tx, claimId);
    await tx.auditLog.create({
      data: {
        action: "REJECT",
        entity: "ContractorClaim",
        entityId: claimId,
        details: `Rejected claim ${claim.claimNumber}${note ? `: ${note}` : ""}`,
        userId: user.id,
      },
    });
    return updated;
  });

/**
 * Void a claim that never posted a liability (draft/rejected).
 * Posted claims cannot be voided — use reverseClaim.
 */
export const voidClaim = (claimId: string, userId: ActorInput) =>
  db.$transaction(async (tx) => {
    // Serialize with approval/payment: a void must not race a post, and two
    // voids must not both release the same schedule periods.
    const { claim, user } = await lockScopedClaim(tx, claimId, userId, "contractors:claims:edit");
    if (claim.postedAt) {
      throw new ClaimError(
        "A posted claim cannot be voided; reverse it instead",
        409
      );
    }
    if (["VOID", "PAID", "PARTIALLY_PAID"].includes(claim.status)) {
      throw new ClaimError(`Cannot void a claim in status ${claim.status}`, 409);
    }
    const updated = await tx.contractorClaim.update({
      where: { id: claimId },
      data: { status: "VOID", voidedAt: new Date() },
    });
    // A voided claim releases any payment-schedule periods it had claimed.
    await releaseClaimedScheduleItems(tx, claimId);
    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorClaim",
        entityId: claimId,
        details: `Voided claim ${claim.claimNumber}`,
        userId: user.id,
      },
    });
    return updated;
  });

/**
 * Approve + post: sets APPROVED/POSTED, applies advance recovery (FIFO),
 * and writes CLAIM_POSTED (+ RETENTION_HELD) ledger entries — exactly once.
 * Callable from FINANCE_REVIEW (full flow) or APPROVED-for-admin shortcut.
 */
export async function approveAndPostClaim(claimId: string, userId: ActorInput, note?: string) {
  return db.$transaction(async (tx) => {
    // Serialize with every other financial mutation for this contractor: two
    // concurrent approvals must not both pass the postedAt guard below.
    const { claim, user } = await lockScopedClaim(tx, claimId, userId, "contractors:claims:approve");
    if (!["SUBMITTED", "VERIFIED", "FINANCE_REVIEW", "APPROVED"].includes(claim.status)) {
      throw new ClaimError(`Cannot approve a claim in status ${claim.status}`, 409);
    }
    if (claim.postedAt) {
      throw new ClaimError("Claim liability was already posted", 409);
    }

    // 1. Advance recovery FIFO on outstanding advances.
    const advances = await tx.contractorAdvance.findMany({
      where: {
        contractorId: claim.contractorId,
        status: { in: ["OUTSTANDING", "PARTIALLY_RECOVERED"] },
      },
      orderBy: { date: "asc" },
    });

    const claimNet = round2(claim.netAmount);
    if (!Number.isFinite(claimNet) || claimNet < 0) {
      throw new ClaimError("Claim net amount is invalid; reconcile before posting", 409);
    }
    let remainingNet = claimNet;
    let recoveryTotal = 0;
    const now = new Date();

    for (const advance of advances) {
      if (remainingNet <= 0) break;
      // Refuse to build on top of an invalid source counter or status. The
      // write-off and reversal paths apply the same outstanding-balance rules.
      const advanceAmount = round2(advance.amount);
      const recoveredAmount = round2(advance.recoveredAmount);
      const percent = advance.recoveryPercent ?? 0;
      if (
        !Number.isFinite(advanceAmount) || advanceAmount <= 0 ||
        !Number.isFinite(recoveredAmount) || recoveredAmount < 0 ||
        recoveredAmount > advanceAmount + 0.009 ||
        !Number.isFinite(percent) || percent < 0 || percent > 100 ||
        (advance.status === "OUTSTANDING" && recoveredAmount > 0.009) ||
        (advance.status === "PARTIALLY_RECOVERED" &&
          (recoveredAmount <= 0.009 || recoveredAmount >= advanceAmount - 0.009))
      ) {
        throw new ClaimError(
          `Advance ${advance.advanceNumber} has an invalid recovered balance or status; reconcile before posting`,
          409
        );
      }
      if (percent <= 0) continue;
      // Recover per the advance's configured percent of the claim's net
      // payable, capped at the advance's outstanding balance.
      const byPercent = round2((claimNet * percent) / 100);
      const advanceOutstanding = round2(advanceAmount - recoveredAmount);
      if (!Number.isFinite(byPercent) || !Number.isFinite(advanceOutstanding) || advanceOutstanding <= 0) {
        throw new ClaimError(`Advance ${advance.advanceNumber} has an invalid outstanding balance; reconcile before posting`, 409);
      }
      const amount = round2(Math.min(byPercent, advanceOutstanding, remainingNet));
      if (!Number.isFinite(amount)) {
        throw new ClaimError("Advance recovery calculation is invalid; reconcile before posting", 409);
      }
      if (amount <= 0) continue;

      await tx.advanceRecovery.create({
        data: { advanceId: advance.id, claimId, amount, date: now },
      });

      const newRecovered = round2(recoveredAmount + amount);
      if (!Number.isFinite(newRecovered) || newRecovered > advanceAmount + 0.009) {
        throw new ClaimError("Advance recovered balance would become invalid; reconcile before posting", 409);
      }
      await tx.contractorAdvance.update({
        where: { id: advance.id },
        data: {
          recoveredAmount: newRecovered,
          status: newRecovered >= advance.amount ? "RECOVERED" : "PARTIALLY_RECOVERED",
        },
      });

      await writeLedgerEntry(tx, {
        contractorId: claim.contractorId,
        contractId: claim.contractId,
        claimId,
        advanceId: advance.id,
        type: "ADVANCE_RECOVERY",
        // Zero on the debt ledger: the disbursement entry already reduced the
        // balance when the cash was handed over. Recovery only redirects this
        // claim's cash payable (tracked via advanceRecoveryTotal), so writing
        // a non-zero amount here would double-subtract.
        amount: 0,
        reference: `Advance ${advance.advanceNumber} recovered via ${claim.claimNumber} (${amount})`,
        occurredAt: now,
        createdBy: user.id,
      });

      remainingNet = round2(remainingNet - amount);
      recoveryTotal = round2(recoveryTotal + amount);
      if (!Number.isFinite(remainingNet) || !Number.isFinite(recoveryTotal)) {
        throw new ClaimError("Advance recovery totals are invalid; reconcile before posting", 409);
      }
    }

    // 2. Recovery is tracked separately: claim.netAmount stays the claim's
    // own net payable; the ADVANCE_RECOVERY ledger entries below reduce the
    // cash actually owed. (Cash payable = netAmount − advanceRecoveryTotal.)
    if (recoveryTotal > 0) {
      await tx.contractorClaim.update({
        where: { id: claimId },
        data: { advanceRecoveryTotal: recoveryTotal },
      });
    }

    // 3. Post the liability: CLAIM_POSTED for net payable + RETENTION_HELD
    // (retention is a separate liability until released).
    await writeLedgerEntry(tx, {
      contractorId: claim.contractorId,
      contractId: claim.contractId,
      claimId,
      type: "CLAIM_POSTED",
      amount: claim.netAmount,
      reference: `Claim ${claim.claimNumber} posted`,
      occurredAt: now,
      createdBy: user.id,
    });

    if (claim.retentionAmount > 0) {
      await writeLedgerEntry(tx, {
        contractorId: claim.contractorId,
        contractId: claim.contractId,
        claimId,
        type: "RETENTION_HELD",
        // Retention adds to the company's debt (it's owed, just later).
        amount: claim.retentionAmount,
        reference: `Retention held on ${claim.claimNumber}`,
        occurredAt: now,
        createdBy: user.id,
      });
    }

    // 4. Mark posted + approved; stamp the approval framework fields.
    const updated = await tx.contractorClaim.update({
      where: { id: claimId },
      data: {
        status: "POSTED",
        approvalStatus: FRAMEWORK_APPROVED,
        approvedById: user.id,
        approvedAt: now,
        approvalNote: note ?? null,
        postedAt: now,
      },
    });

    // 5. Applied machinery-supply settlements (Phase 3) become POSTED with
    // the claim — the deduction reduced the payable exactly once at apply
    // time; this only closes their lifecycle when the liability posts.
    await tx.supplySettlement.updateMany({
      where: { claimId, status: "APPLIED" },
      data: { status: "POSTED", postedAt: now },
    });
    await tx.machinerySupply.updateMany({
      where: { settlementStatus: "APPLIED", settlements: { some: { claimId } } },
      data: { settlementStatus: "POSTED" },
    });

    // 6. Open-ended scheduled contracts: keep the rolling window of upcoming
    // periods stocked (a period was just consumed by this claim).
    const scheduledContract = await tx.contractorContract.findUnique({
      where: { id: claim.contractId },
      select: {
        id: true,
        startDate: true,
        endDate: true,
        paymentCycle: true,
        cycleAmount: true,
      },
    });
    if (scheduledContract) await extendScheduleWindow(tx, scheduledContract);

    await tx.auditLog.create({
      data: {
        action: "APPROVE",
        entity: "ContractorClaim",
        entityId: claimId,
        details: `Approved & posted claim ${claim.claimNumber}: net ${claim.netAmount}, retention ${claim.retentionAmount}, advance recovery ${recoveryTotal}`,
        userId: user.id,
      },
    });

    return { ...updated, balanceAfter: await recomputeBalance(claim.contractorId, tx) };
  });
}

/**
 * Reverse a posted claim (correction path — never edit history).
 * Requires zero allocations (fully unpaid) or a force flag is NOT provided:
 * paid claims must have their payments reversed first.
 */
export async function reverseClaim(claimId: string, userId: ActorInput, reason: string) {
  return db.$transaction(async (tx) => {
    // Same contractor lock as approval/payment: revalidate postedAt and
    // paidAmount after acquiring it so a concurrent reversal cannot double-post
    // the compensating ledger entries.
    const { claim, user } = await lockScopedClaim(tx, claimId, userId, "contractors:claims:reverse");
    if (!claim.postedAt) {
      throw new ClaimError("Only a posted claim can be reversed", 409);
    }
    const activeAllocations = await tx.paymentAllocation.aggregate({
      _sum: { amount: true },
      where: { claimId },
    });
    if (claim.paidAmount > 0 || (activeAllocations._sum.amount ?? 0) > 0.009) {
      throw new ClaimError(
        "A claim with payments must have those payments reversed first",
        409
      );
    }
    if (claim.status === "VOID") {
      throw new ClaimError("Claim was already reversed", 409);
    }
    const releasedRetention = await tx.retentionRelease.aggregate({
      _sum: { amount: true },
      where: { claimId },
    });
    if ((releasedRetention._sum.amount ?? 0) > 0.009) {
      throw new ClaimError(
        "A claim with released retention cannot be reversed; the retention payout must be corrected separately first",
        409
      );
    }

    // A write-off is a final ledger event against the advance's then-current
    // outstanding balance. Reversing a claim recovery afterward would reopen
    // the advance counter without reversing that write-off entry.
    const recoveries = await tx.advanceRecovery.findMany({
      where: { claimId },
      include: { advance: true },
    });
    if (recoveries.some((recovery) => recovery.advance.status === "WRITTEN_OFF")) {
      throw new ClaimError(
        "A claim linked to a written-off advance cannot be reversed; correct the advance write-off first",
        409
      );
    }
    if (recoveries.some((recovery) => recovery.advance.status === "REVERSED")) {
      throw new ClaimError(
        "A claim linked to a reversed advance cannot be reversed; the advance must not be reopened",
        409
      );
    }

    // The claim summary, recovery rows, advance counters, and zero-value
    // contractor-ledger audit rows are four representations of the same
    // recovery event. Refuse to mutate any of them when they disagree.
    if (
      !Number.isFinite(claim.advanceRecoveryTotal) ||
      claim.advanceRecoveryTotal < 0 ||
      recoveries.some((recovery) => {
        const advanceAmount = round2(recovery.advance.amount);
        const recoveredAmount = round2(recovery.advance.recoveredAmount);
        const status = recovery.advance.status;
        return (
          !Number.isFinite(recovery.amount) ||
          recovery.amount <= 0 ||
          !Number.isFinite(advanceAmount) ||
          advanceAmount <= 0 ||
          !Number.isFinite(recoveredAmount) ||
          recoveredAmount < 0 ||
          recoveredAmount > advanceAmount + 0.009 ||
          !["OUTSTANDING", "PARTIALLY_RECOVERED", "RECOVERED"].includes(status) ||
          (status === "OUTSTANDING" && recoveredAmount > 0.009) ||
          (status === "PARTIALLY_RECOVERED" &&
            (recoveredAmount <= 0.009 || recoveredAmount >= advanceAmount - 0.009)) ||
          (status === "RECOVERED" && recoveredAmount < advanceAmount - 0.009)
        );
      })
    ) {
      throw new ClaimError(
        "Claim advance-recovery values are invalid; reconcile the claim before reversal",
        409
      );
    }
    const recordedRecoveryTotal = round2(recoveries.reduce((sum, recovery) => sum + recovery.amount, 0));
    if (!Number.isFinite(recordedRecoveryTotal) || Math.abs(recordedRecoveryTotal - claim.advanceRecoveryTotal) > 0.009) {
      throw new ClaimError(
        "Claim advance-recovery total does not match its recovery records; reconcile the claim before reversal",
        409
      );
    }

    const recoveryLedgerEntries = await tx.contractorLedgerEntry.findMany({
      where: { claimId, type: "ADVANCE_RECOVERY" },
      select: {
        advanceId: true,
        amount: true,
        contractorId: true,
        contractId: true,
        paymentId: true,
        retentionReleaseId: true,
      },
    });
    const recoveryAmountsByAdvance = new Map<string, number>();
    for (const recovery of recoveries) {
      if (recovery.advance.contractorId !== claim.contractorId) {
        throw new ClaimError("Claim recovery references an advance belonging to another contractor", 409);
      }
      recoveryAmountsByAdvance.set(
        recovery.advanceId,
        round2((recoveryAmountsByAdvance.get(recovery.advanceId) ?? 0) + recovery.amount)
      );
    }
    const ledgerCountsByAdvance = new Map<string, number>();
    for (const entry of recoveryLedgerEntries) {
      if (
        entry.amount !== 0 ||
        !entry.advanceId ||
        !recoveryAmountsByAdvance.has(entry.advanceId) ||
        entry.contractorId !== claim.contractorId ||
        entry.contractId !== claim.contractId ||
        entry.paymentId !== null ||
        entry.retentionReleaseId !== null
      ) {
        throw new ClaimError("Claim advance-recovery ledger history is inconsistent; reconcile it before reversal", 409);
      }
      ledgerCountsByAdvance.set(entry.advanceId, (ledgerCountsByAdvance.get(entry.advanceId) ?? 0) + 1);
    }
    if (
      recoveryLedgerEntries.length !== recoveries.length ||
      [...recoveryAmountsByAdvance.keys()].some((advanceId) =>
        ledgerCountsByAdvance.get(advanceId) !== recoveries.filter((recovery) => recovery.advanceId === advanceId).length
      )
    ) {
      throw new ClaimError(
        "Claim advance-recovery ledger history does not match its recovery records; reconcile before reversal",
        409
      );
    }
    const allAdvanceRecoveries = recoveries.length > 0
      ? await tx.advanceRecovery.groupBy({
          by: ["advanceId"],
          where: { advanceId: { in: [...recoveryAmountsByAdvance.keys()] } },
          _sum: { amount: true },
        })
      : [];
    const allRecoveredByAdvance = new Map(
      allAdvanceRecoveries.map((row) => [row.advanceId, round2(row._sum.amount ?? 0)])
    );
    for (const recovery of recoveries) {
      const allRecordedForAdvance = allRecoveredByAdvance.get(recovery.advanceId) ?? 0;
      if (
        !Number.isFinite(allRecordedForAdvance) ||
        Math.abs(allRecordedForAdvance - recovery.advance.recoveredAmount) > 0.009 ||
        recovery.advance.recoveredAmount > recovery.advance.amount + 0.009
      ) {
        throw new ClaimError(
          `Advance ${recovery.advance.advanceNumber} has an inconsistent recovered balance; reconcile it before reversing this claim`,
          409
        );
      }
    }

    const now = new Date();

    // Reverse the ledger: negate CLAIM_POSTED and RETENTION_HELD.
    await writeLedgerEntry(tx, {
      contractorId: claim.contractorId,
      contractId: claim.contractId,
      claimId,
      type: "CLAIM_REVERSAL",
      amount: -claim.netAmount,
      reference: `Reversal of ${claim.claimNumber}: ${reason}`,
      occurredAt: now,
      createdBy: user.id,
    });
    if (claim.retentionAmount > 0) {
      await writeLedgerEntry(tx, {
        contractorId: claim.contractorId,
        contractId: claim.contractId,
        claimId,
        type: "RETENTION_RELEASED",
        amount: -claim.retentionAmount,
        reference: `Retention reversal on ${claim.claimNumber}: ${reason}`,
        occurredAt: now,
        createdBy: user.id,
      });
    }

    // Restore each advance exactly once using the aggregate amount recovered
    // by this claim. This remains correct even if legacy/corrupt data contains
    // more than one recovery row for the same advance and claim.
    const advancesToRestore = new Map<string, { advance: (typeof recoveries)[number]["advance"]; amount: number }>();
    for (const recovery of recoveries) {
      const existing = advancesToRestore.get(recovery.advanceId);
      advancesToRestore.set(recovery.advanceId, {
        advance: recovery.advance,
        amount: round2((existing?.amount ?? 0) + recovery.amount),
      });
    }
    for (const { advance, amount } of advancesToRestore.values()) {
      const newRecovered = round2(advance.recoveredAmount - amount);
      await tx.contractorAdvance.update({
        where: { id: advance.id },
        data: {
          recoveredAmount: newRecovered,
          status: newRecovered <= 0 ? "OUTSTANDING" : "PARTIALLY_RECOVERED",
        },
      });
    }
    await tx.advanceRecovery.deleteMany({ where: { claimId } });

    const updated = await tx.contractorClaim.update({
      where: { id: claimId },
      data: { status: "VOID", voidedAt: now, advanceRecoveryTotal: 0 },
    });
    // A reversed claim releases any payment-schedule periods it had claimed —
    // the periods fall back to PENDING so a corrected claim can bill them.
    await releaseClaimedScheduleItems(tx, claimId);

    // Machinery-supply settlements (Phase 3): the voided claim no longer
    // reduces the contractor payable — settlements fall back to PENDING so
    // they can be applied to a corrected claim later.
    const voidedSettlements = await tx.supplySettlement.findMany({
      where: { claimId, status: { in: ["APPLIED", "POSTED"] } },
      select: { id: true, machinerySupplyId: true },
    });
    if (voidedSettlements.length > 0) {
      // The voided claim keeps its deduction rows for history, but their
      // unique settlement link is detached so the released settlement can be
      // applied to a corrected claim without tripping the unique constraint.
      await tx.contractorDeduction.updateMany({
        where: {
          claimId,
          supplySettlementId: { in: voidedSettlements.map((s) => s.id) },
        },
        data: { supplySettlementId: null },
      });
      await tx.supplySettlement.updateMany({
        where: { claimId, status: { in: ["APPLIED", "POSTED"] } },
        data: { status: "PENDING", claimId: null, appliedAt: null, postedAt: null },
      });
      // Fuel settlements have no machinerySupplyId — drop the nulls.
      const supplyIds = voidedSettlements
        .map((s) => s.machinerySupplyId)
        .filter((id): id is string => Boolean(id));
      if (supplyIds.length > 0) {
        await tx.machinerySupply.updateMany({
          where: { id: { in: supplyIds } },
          data: { settlementStatus: "PENDING" },
        });
      }
    }

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorClaim",
        entityId: claimId,
        details: `Reversed posted claim ${claim.claimNumber}: ${reason}`,
        userId: user.id,
      },
    });

    return updated;
  });
}

/**
 * Release retention held on a posted claim. Retention is a separate
 * liability — releasing it pays out cash, so callers (the route) pair this
 * with a payment; here we only move the ledger.
 */
export async function releaseRetention(input: {
  claimId: string;
  amount: number;
  date: Date;
  reason: string;
  userId: ActorInput;
}) {
  const { claimId, amount, date, reason, userId } = input;
  if (amount <= 0) throw new ClaimError("Release amount must be positive");

  return db.$transaction(async (tx) => {
    // Serialize retention releases per contractor so two concurrent releases
    // cannot both pass the "amount <= remaining" check and over-release.
    const { claim, user } = await lockScopedClaim(tx, claimId, userId, "contractors:claims:approve");
    if (!claim.postedAt) {
      throw new ClaimError("Retention can only be released on a posted claim", 409);
    }
    if (claim.status === "VOID") {
      throw new ClaimError("Retention cannot be released on a voided claim", 409);
    }
    const alreadyReleased = await tx.retentionRelease.aggregate({
      _sum: { amount: true },
      where: { claimId },
    });
    const released = alreadyReleased._sum.amount ?? 0;
    const remaining = round2(claim.retentionAmount - released);
    if (amount > remaining) {
      throw new ClaimError(
        `Only ${remaining} of retention remains on ${claim.claimNumber}`,
        400
      );
    }

    const entry = await tx.retentionRelease.create({
      data: { claimId, amount, date, reason, releasedBy: user.id },
    });

    await writeLedgerEntry(tx, {
      contractorId: claim.contractorId,
      contractId: claim.contractId,
      claimId,
      retentionReleaseId: entry.id,
      type: "RETENTION_RELEASED",
      // Releasing pays out cash: reduces the company's remaining debt.
      amount: -amount,
      reference: `Retention release on ${claim.claimNumber}: ${reason}`,
      occurredAt: date,
      createdBy: user.id,
    });

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "ContractorClaim",
        entityId: claimId,
        details: `Released retention ${amount} on ${claim.claimNumber}: ${reason}`,
        userId: user.id,
      },
    });

    return entry;
  });
}
