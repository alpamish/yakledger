# Retiring legacy public uploads

## Why this is required

Next.js serves files beneath `public/` directly. Those requests do not pass through the authenticated upload route. A legacy file under `public/uploads` can therefore bypass the authorization checks in `src/app/uploads/[...path]/route.ts`.

The application now fails closed in development when any file or symlink remains under `public/uploads`. Production build and start scripts also assert that the standalone artifact contains no `.next/standalone/public/uploads` directory.

## Safe migration and retirement

Run these commands from the YakLedger repository on the host that owns the real upload files. Stop the application while performing the migration.

1. Confirm `YAKLEDGER_UPLOAD_DIR` points to private storage outside `public/`. If unset, the private default is `var/uploads`.
2. Copy the legacy files and generate sanitized public logo PNGs:

   ```sh
   bun run uploads:migrate --apply
   ```

   Review the JSON result. Do not continue if `conflicts` or `legacyPublicLogoConflicts` is non-empty, or if `skippedSymlinks` is non-zero.

3. Run the retirement command without `--apply`. This is a dry-run that verifies every source file has an identical private copy. Legacy logo files additionally require a valid sanitized PNG under `public/company-logos/`.

   ```sh
   bun run uploads:retire
   ```

4. Only after the dry-run reports the expected file count and no errors, remove the public copies:

   ```sh
   bun run uploads:retire --apply
   bun run uploads:check-public
   ```

   The retirement command preflights every file before deleting any source. It refuses to delete on missing or mismatched private copies, missing sanitized logos, symlinks, or path-boundary violations. It never deletes the private copies.

5. Review `git status` and commit the removals under `public/uploads/`. Keep `var/uploads/` (or the configured private upload directory) out of Git and back it up using the deployment's private-storage backup process.

## Runtime behavior

- `bun run dev` runs `uploads:check-public` before starting Next.js.
- `bun run build` removes legacy public uploads from the standalone output and asserts they are absent.
- `bun run start` refuses to start if the standalone output contains public uploads.
- The browser-acceptance workflow tests that the development guard rejects the legacy files, then removes them only from its disposable CI checkout before running Playwright.

The guard and retirement scripts do not migrate or delete files automatically. The host-side migration and explicit `--apply` retirement are required to complete the cleanup.

## Repository history

Removing files from the current tree does not remove their historical Git blobs. If this repository is publicly accessible and any historical upload contained sensitive information, a separately coordinated history purge and any necessary access/credential rotation are still required. Do not force-push history as part of this branch-only remediation without an explicit repository-maintainer decision.
