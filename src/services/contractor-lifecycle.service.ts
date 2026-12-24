// Contractor lifecycle service (Phase 5).
//
// suspend / blacklist / reactivate with a required reason and guarded
// transitions. ARCHIVED contractors are managed by the Phase 1 archive
// mechanics (delete/archive routes), not here.
//
// Transition rules:
//   suspend:    ACTIVE | INACTIVE      → SUSPENDED
//   blacklist:  ACTIVE | INACTIVE | SUSPENDED → BLACKLISTED
//   reactivate: SUSPENDED | BLACKLISTED → ACTIVE
import { db } from "@/lib/db";
import { ContractorStatus } from "@prisma/client";

export class LifecycleError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400
  ) {
    super(message);
    this.name = "LifecycleError";
  }
}

export type LifecycleAction = "suspend" | "blacklist" | "reactivate";

export interface LifecycleInput {
  contractorId: string;
  action: LifecycleAction;
  /** Required for suspend/blacklist; ignored on reactivate. */
  reason?: string | null;
  userId: string;
}

const ALLOWED_FROM: Record<LifecycleAction, ContractorStatus[]> = {
  suspend: [ContractorStatus.ACTIVE, ContractorStatus.INACTIVE],
  blacklist: [ContractorStatus.ACTIVE, ContractorStatus.INACTIVE, ContractorStatus.SUSPENDED],
  reactivate: [ContractorStatus.SUSPENDED, ContractorStatus.BLACKLISTED],
};

const TARGET: Record<LifecycleAction, ContractorStatus> = {
  suspend: ContractorStatus.SUSPENDED,
  blacklist: ContractorStatus.BLACKLISTED,
  reactivate: ContractorStatus.ACTIVE,
};

const ACTION_LABEL: Record<LifecycleAction, string> = {
  suspend: "Suspended",
  blacklist: "Blacklisted",
  reactivate: "Reactivated",
};

export async function changeLifecycle(input: LifecycleInput) {
  const { action, contractorId, userId } = input;
  const reason = input.reason?.trim() || null;

  if ((action === "suspend" || action === "blacklist") && !reason) {
    throw new LifecycleError("A reason is required");
  }

  return db.$transaction(async (tx) => {
    // Serialize lifecycle transitions for this contractor and re-read status
    // under the row lock so two concurrent transitions cannot both validate
    // against the same pre-change status.
    const lockedCount = await tx.$executeRaw`
      UPDATE "Contractor" SET "updatedAt" = "updatedAt" WHERE "id" = ${contractorId}
    `;
    if (lockedCount !== 1) throw new LifecycleError("Contractor not found", 404);

    const contractor = await tx.contractor.findUniqueOrThrow({
      where: { id: contractorId },
      select: { id: true, contractorName: true, status: true },
    });
    if (!ALLOWED_FROM[action].includes(contractor.status)) {
      throw new LifecycleError(
        `Cannot ${action} a contractor with status ${contractor.status}`
      );
    }

    const now = new Date();
    const updated = await tx.contractor.update({
      where: { id: contractorId },
      data: {
        status: TARGET[action],
        statusChangedById: userId,
        ...(action === "suspend"
          ? { suspendedAt: now, suspendedReason: reason }
          : {}),
        ...(action === "blacklist"
          ? { blacklistedAt: now, blacklistedReason: reason }
          : {}),
        ...(action === "reactivate"
          ? {
              suspendedAt: null,
              suspendedReason: null,
              blacklistedAt: null,
              blacklistedReason: null,
            }
          : {}),
      },
      select: {
        id: true,
        contractorName: true,
        status: true,
        suspendedAt: true,
        suspendedReason: true,
        blacklistedAt: true,
        blacklistedReason: true,
        statusChangedById: true,
        updatedAt: true,
      },
    });

    await tx.auditLog.create({
      data: {
        action: "UPDATE",
        entity: "Contractor",
        entityId: contractorId,
        details: `${ACTION_LABEL[action]} contractor ${contractor.contractorName}${
          reason ? ` — ${reason}` : ""
        } (was ${contractor.status})`,
        userId,
      },
    });

    return updated;
  });
}
