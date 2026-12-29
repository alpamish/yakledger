import path from "node:path";
import { getPrivateUploadsRoot } from "../src/lib/uploads";
import { retireLegacyPublicUploads } from "../src/lib/public-upload-retirement";

const apply = process.argv.includes("--apply");

retireLegacyPublicUploads({
  sourceRoot: path.join(process.cwd(), "public", "uploads"),
  destinationRoot: getPrivateUploadsRoot(),
  publicRoot: path.join(process.cwd(), "public"),
  apply,
})
  .then((result) => {
    console.log(JSON.stringify({
      mode: apply ? "verified-retirement" : "dry-run",
      filesVerified: result.fileCount,
      filesRetired: result.deletedCount,
      sourceFilesDeleted: result.deletedCount,
    }, null, 2));
  })
  .catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message
        : "Legacy upload retirement failed; no cleanup should be assumed"
    );
    process.exitCode = 1;
  });
