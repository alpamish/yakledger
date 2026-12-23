const ALLOWED_TEST_DATABASES = new Set([
  "yakledger_pgtest",
  "yakledger_test",
  "yakledger_e2e",
]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function validatePrismaPushTarget(rawUrl: string | undefined): URL {
  if (!rawUrl) {
    throw new Error("DATABASE_URL is required. Refusing to run Prisma db push without an explicit target.");
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("DATABASE_URL is not a valid URL. Refusing to run Prisma db push.");
  }

  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("Prisma db push is PostgreSQL-only. Refusing a non-PostgreSQL target.");
  }

  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error("Prisma db push is restricted to loopback PostgreSQL test databases.");
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (!ALLOWED_TEST_DATABASES.has(databaseName)) {
    throw new Error(
      `Prisma db push is restricted to disposable test databases. Rejected database: ${databaseName || "(missing name)"}`
    );
  }

  return url;
}
