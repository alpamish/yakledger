import { spawnSync } from "node:child_process";
import { validatePrismaPushTarget } from "./prisma-db-push-safety";

try {
  validatePrismaPushTarget(process.env.DATABASE_URL);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Unsafe Prisma db push target.");
  process.exit(1);
}

const result = spawnSync(
  "prisma",
  ["db", "push", "--schema=prisma/schema.prisma"],
  { stdio: "inherit" }
);

if (result.error) {
  console.error("Failed to start Prisma CLI:", result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
