import { Prisma, PrismaClient } from "@prisma/client";

const dbUrl = process.env.DATABASE_URL ?? "";

function buildPrismaOptions(baseUrl: string): Prisma.PrismaClientOptions {
  const options: Prisma.PrismaClientOptions = {
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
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
      // Prisma reports invalid or missing DATABASE_URL during connection.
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
