/**
 * Client-independent Prisma error recognition.
 *
 * The app ships two generated Prisma clients: `@prisma/client` (SQLite) and
 * `.prisma/pg-client` (PostgreSQL). Their `PrismaClientKnownRequestError`
 * classes have distinct identities, so `err instanceof Prisma...` is false for
 * errors thrown by the PostgreSQL client. Every known request error carries a
 * stable `name` and `code` (P2002, P2025, P2003, ...) regardless of which
 * client generated it, so recognition must be based on those fields.
 *
 * These helpers only classify Prisma request errors; every other error is
 * returned untouched so existing fallbacks keep their behavior.
 */
export interface PrismaKnownErrorLike {
  name: "PrismaClientKnownRequestError";
  code: string;
  meta?: unknown;
}

export function isPrismaKnownError(error: unknown): error is PrismaKnownErrorLike {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return (
    candidate.name === "PrismaClientKnownRequestError" &&
    typeof candidate.code === "string"
  );
}

/** The Prisma error code (`P2002`, `P2025`, ...), or null for non-Prisma errors. */
export function prismaErrorCode(error: unknown): string | null {
  return isPrismaKnownError(error) ? error.code : null;
}

/** True when `error` is the given Prisma known-request error code. */
export function isPrismaErrorCode(error: unknown, code: string): boolean {
  return prismaErrorCode(error) === code;
}
