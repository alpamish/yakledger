// Contract payment-schedule service — recurring MONTHLY/ANNUAL billing plans
// for lease/progress contracts (house construction, land lease, vehicle hire).
//
// Items are generated when a contract becomes ACTIVE and are fulfilled
// exclusively through claims: a claim that bills a period links it
// (scheduleItem.claimId); no separate ledger path exists. Open-ended
// contracts (no endDate) keep a rolling window of upcoming periods.
//
// Snapshot philosophy: a billed item keeps the amount it was generated with,
// even if contract.cycleAmount changes later — only PENDING items reprice.
import { Prisma } from "@prisma/client";
import { round2 } from "@/lib/money";

/** Hard cap on generated items per contract (10 years monthly). */
const MAX_ITEMS = 120;
/** Rolling-window size for open-ended contracts. */
const ROLLING_WINDOW = 12;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** "2026-05" for monthly periods, "2026" for annual. */
function periodLabel(date: Date, cycle: "MONTHLY" | "ANNUAL"): string {
  return cycle === "MONTHLY"
    ? `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`
    : `${date.getUTCFullYear()}`;
}

/** Advance a date by one period (month/year) keeping the day-of-month, clamped. */
function nextPeriod(date: Date, cycle: "MONTHLY" | "ANNUAL"): Date {
  const d = new Date(date.getTime());
  if (cycle === "MONTHLY") {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + 1);
    d.setUTCDate(Math.min(day, daysInMonth(d.getUTCFullYear(), d.getUTCMonth())));
  } else {
    d.setUTCFullYear(d.getUTCFullYear() + 1);
  }
  return d;
}

function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

export interface ScheduleSyncResult {
  created: number;
  repriced: number;
  removed: number;
}

/**
 * Bring a contract's schedule in line with its paymentCycle/cycleAmount/dates.
 * - ONE_TIME: no schedule (removes any leftover PENDING, unlinked items).
 * - MONTHLY/ANNUAL: create missing period items from startDate; open-ended
 *   contracts keep a rolling ROLLING_WINDOW of future periods; PENDING items
 *   reprice to the current cycleAmount (billed items keep their snapshot).
 * Safe to call repeatedly — idempotent per (contractId, periodLabel).
 */
export async function syncContractSchedule(
  tx: Prisma.TransactionClient,
  contract: {
    id: string;
    startDate: Date;
    endDate: Date | null;
    paymentCycle: string;
    cycleAmount: number | null;
  }
): Promise<ScheduleSyncResult> {
  const result: ScheduleSyncResult = { created: 0, repriced: 0, removed: 0 };
  if (contract.paymentCycle === "ONE_TIME") {
    const removed = await tx.contractScheduleItem.deleteMany({
      where: { contractId: contract.id, claimId: null },
    });
    result.removed = removed.count;
    return result;
  }

  const cycle = contract.paymentCycle as "MONTHLY" | "ANNUAL";
  if (cycle !== "MONTHLY" && cycle !== "ANNUAL") return result;

  const existing = await tx.contractScheduleItem.findMany({
    where: { contractId: contract.id },
    select: { periodLabel: true, claimId: true, amount: true },
  });
  const existingByLabel = new Map(existing.map((i) => [i.periodLabel, i]));

  // Horizon: endDate, or a rolling window of future periods for open-ended
  // contracts (at least ROLLING_WINDOW unbilled periods ahead).
  let horizon: Date | null = contract.endDate ?? null;
  if (!horizon) {
    const unbilled = existing.filter((i) => i.claimId === null).length;
    if (unbilled >= ROLLING_WINDOW) return result; // window still stocked
    let cursor = new Date(
      Date.UTC(contract.startDate.getUTCFullYear(), contract.startDate.getUTCMonth(), 1)
    );
    // Walk from startDate to find the last generated period, then extend.
    for (const item of existing) {
      const [y, m] = item.periodLabel.split("-").map(Number);
      const labelDate = cycle === "ANNUAL"
        ? new Date(Date.UTC(y, contract.startDate.getUTCMonth(), 1))
        : new Date(Date.UTC(y, (m ?? 1) - 1, 1));
      if (labelDate.getTime() > cursor.getTime()) cursor = labelDate;
    }
    const extraNeeded = ROLLING_WINDOW - unbilled;
    horizon = cursor;
    for (let i = 0; i < extraNeeded; i++) horizon = nextPeriod(horizon!, cycle);
  }

  const cycleAmount = contract.cycleAmount ?? 0;
  let total = existing.length;
  let cursor = new Date(
    Date.UTC(
      contract.startDate.getUTCFullYear(),
      contract.startDate.getUTCMonth(),
      contract.startDate.getUTCDate()
    )
  );
  let guard = 0;
  while (cursor.getTime() <= horizon!.getTime() && guard < MAX_ITEMS * 2) {
    guard++;
    const label = periodLabel(cursor, cycle);
    const item = existingByLabel.get(label);
    if (!item) {
      if (total >= MAX_ITEMS) break;
      await tx.contractScheduleItem.create({
        data: { contractId: contract.id, dueDate: cursor, periodLabel: label, amount: round2(cycleAmount) },
      });
      total++;
      result.created++;
    } else if (item.claimId === null && round2(item.amount) !== round2(cycleAmount)) {
      await tx.contractScheduleItem.updateMany({
        where: { contractId: contract.id, periodLabel: label, claimId: null },
        data: { amount: round2(cycleAmount) },
      });
      result.repriced++;
    }
    cursor = nextPeriod(cursor, cycle);
  }

  return result;
}

/**
 * Extend the rolling window of an open-ended scheduled contract after a
 * period was billed (so there are always upcoming periods to bill).
 */
export async function extendScheduleWindow(
  tx: Prisma.TransactionClient,
  contract: {
    id: string;
    startDate: Date;
    endDate: Date | null;
    paymentCycle: string;
    cycleAmount: number | null;
  }
): Promise<void> {
  if (contract.endDate || contract.paymentCycle === "ONE_TIME") return;
  const unbilled = await tx.contractScheduleItem.count({
    where: { contractId: contract.id, claimId: null },
  });
  if (unbilled >= ROLLING_WINDOW) return;
  await syncContractSchedule(tx, contract);
}

/**
 * Release schedule items claimed by a claim that is being rejected, voided or
 * reversed — the periods fall back to PENDING so they can be billed again.
 */
export async function releaseClaimedScheduleItems(
  tx: Prisma.TransactionClient,
  claimId: string
): Promise<number> {
  const released = await tx.contractScheduleItem.updateMany({
    where: { claimId },
    data: { claimId: null },
  });
  return released.count;
}
