# Private upload storage migration

## Storage contract

New runtime uploads are written outside Next.js `public/` to:

- `$YAKLEDGER_UPLOAD_DIR`, when configured; otherwise
- `<application-root>/var/uploads`.

Existing URL shapes such as `/uploads/employees/...` remain unchanged. The
catch-all route authenticates the caller, checks the relevant employee,
machinery, contractor, expense, or asset access scope, then reads only from
the private storage root. It has no fallback to `public/uploads`.

Company logos are intentionally public branding assets and are stored in
`public/company-logos`, separately from protected uploads. New logo uploads reject
SVG and re-encode accepted raster images as PNG. The migration tool also
re-encodes legacy top-level logo images as PNG; legacy `/uploads/logo-*` URLs
redirect to the sanitized `.png` name.

## Legacy migration (copy only)

Before deploying this change to an environment that already has files in
`public/uploads`:

1. Back up the complete legacy upload directory.
2. Set `YAKLEDGER_UPLOAD_DIR` to the durable private storage directory if it
   differs from the default.
3. Run a dry run:

   ```sh
   bun run uploads:migrate
   ```

4. Review the reported copy count, conflicts, and skipped symlinks. Resolve
   every conflict before continuing.
5. Copy files without deleting the source:

   ```sh
   bun run uploads:migrate --apply
   ```

6. Verify representative employee ID, contractor ID, machinery ID, asset,
   and expense attachments through authenticated requests using users both
   inside and outside the relevant access scopes.
7. Only after backup and verification, remove the legacy `public/uploads`
   directory from the deployed runtime and any shared/static hosting volume.
   Do not rely on this application route to protect files that remain in
   Next.js's public directory.

The migration script is deliberately non-destructive: it copies missing files,
skips byte-identical destinations, reports differing destination files as
conflicts, skips symlinks, and never deletes source files. Legacy top-level
`logo-*` images are also copied into `public/company-logos` so old
`/uploads/logo-*` links can redirect to their new public location.

## Deployment checks still required

- Confirm the deployed process uses the same private storage root for upload
  writes and reads, and that it is on persistent storage.
- Confirm `.next/standalone/public/uploads` is absent after the production
  build. The build script removes the copied legacy directory.
- Confirm the original public directory and any CDN/reverse-proxy cache no
  longer expose legacy files.
- Confirm the deployment's Next.js development server is not exposed publicly;
  `public/` is served statically by Next.js in development too.
- Run upload and authorization tests plus the full typecheck/build suite.

## Security status

Code now directs new employee, machinery, contractor, asset, and expense
uploads to private storage. The route no longer reads from `public/uploads`.
The standalone build excludes the copied legacy upload directory.

The P0 finding remains OPEN until the legacy files have been backed up,
copied, verified, and removed from every publicly served `public/uploads`
location, and the deployed static URL bypass has been tested directly.
