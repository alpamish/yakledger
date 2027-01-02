import type { Prisma } from "@prisma/client";
import {
  resolveActiveActor as resolveLockedActiveActor,
  type AuthUser,
} from "@/lib/permissions";

export type ActorInput = AuthUser | { id: string; role: string } | string;

/**
 * Resolve a service actor inside the caller's transaction and hold the active
 * user row for the duration of the write. Authenticated HTTP callers pass the
 * complete actor so token role/authVersion changes are detected. Legacy
 * service callers that only provide an id/role are resolved against the
 * current database actor before the lock is acquired.
 */
export async function resolveActiveActor(
  tx: Prisma.TransactionClient,
  actor: ActorInput
): Promise<AuthUser | null> {
  const hasAuthVersion =
    typeof actor !== "string" &&
    "authVersion" in actor &&
    typeof actor.authVersion === "number";
  const actorId = typeof actor === "string" ? actor : actor.id;
  const user = hasAuthVersion
    ? actor
    : await tx.user.findUnique({
        where: { id: actorId },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          avatar: true,
          status: true,
          authVersion: true,
        },
      });
  if (!user) return null;
  if (
    typeof actor !== "string" &&
    !hasAuthVersion &&
    actor.role !== user.role
  ) {
    return null;
  }
  return resolveLockedActiveActor(tx, user);
}
