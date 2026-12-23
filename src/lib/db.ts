import { PrismaClient } from "@prisma/client";

const dbUrl = process.env.DATABASE_URL ?? "";

/**
 * Build Prisma client options.
 *
 * PostgreSQL deployments may opt into connection pooling by setting
 * PRISMA_CONNECTION_LIMIT (e.g. "10"). The URL is bounded when the caller
 * has not already supplied a connection_limit.
 */
function buildPrismaOptions(baseUrl: string): Record<string, unknown> {
  const options: Record<string, unknown> = {
    log:
      process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  };

  const limit = Number(process.env.PRISMA_CONNECTION_LIMIT ?? "");
  if (limit > 0) {
    try {
      const url = new URL(baseUrl);
      if (!url.searchParams.has("connection_limit")) {
        url.searchParams.set("connection_limit", String(limit));
      }
      if (!url.searchParams.has("pgbouncer")) {
        url.searchParams.set("pgbouncer", "true");
      }
      options.datasourceUrl = url.toString();
    } catch {
      // Invalid or missing URL: Prisma reports the configuration error.
    }
  }

  return options;
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const db: PrismaClient =
  globalForPrisma.prisma ?? new PrismaClient(buildPrismaOptions(dbUrl));

globalForPrisma.prisma = db;
