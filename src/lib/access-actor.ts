import type { Prisma } from "@prisma/client";
import {
  resolveActiveActor as resolveLockedActiveActor,
  type AuthUser,
} from "@/lib/permissions";

export type ActorInput = AuthUser | string;

/**
 * Resolve a service actor inside the caller's transaction and hold the active
 * user row for the duration of the write. Raw-id callers first load the
 * current actor, while authenticated callers must still match their token's
 * role and authVersion.
 */
export async function resolveActiveActor(
  tx: Prisma.TransactionClient,
  actor: ActorInput
): Promise<AuthUser | null> {
  const user =
    typeof actor === "string"
      ? await tx.user.findUnique({
          where: { id: actor },
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
            avatar: true,
            status: true,
            authVersion: true,
          },
        })
      : actor;
  if (!user) return null;
  return resolveLockedActiveActor(tx, user);
}
