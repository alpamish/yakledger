import type { Prisma } from "@prisma/client";
import type { AuthUser } from "@/lib/permissions";

export type ActorInput = AuthUser | string;

/**
 * Resolve a service actor inside the caller's transaction and verify that the
 * backing user still exists and is active. Service callers may pass either an
 * authenticated AuthUser or a legacy raw user id; the database row is the
 * authority for role and status in both cases.
 */
export async function resolveActiveActor(
  tx: Prisma.TransactionClient,
  actor: ActorInput
): Promise<AuthUser | null> {
  const actorId = typeof actor === "string" ? actor : actor?.id;
  if (!actorId) return null;
  const user = await tx.user.findUnique({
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
  if (!user || user.status !== "ACTIVE") return null;
  return user;
}
