import { assertNoPublicUploads } from "../src/lib/public-uploads-guard";

assertNoPublicUploads().catch((error: unknown) => {
  console.error(
    error instanceof Error
      ? error.message
      : "Refusing to start: legacy public upload validation failed"
  );
  process.exitCode = 1;
});
