# Legacy Prisma AppSettings import

## Purpose

Import the single legacy Prisma `AppSettings` row into the authenticated tenant's Rust/PostgreSQL company profile and settings. This is an explicit migration operation; it does not change the active Prisma settings API or retire Prisma.

## Source export

Export the row returned by Prisma `appSettings.findUnique({ where: { id: "default" } })`. Submit the complete row as the `source` object. The API accepts the legacy camelCase fields:

- `companyName` -> `core.company.name`
- `taxId` -> `core.company.tax_id`
- `companyLogo`, `address`, `phone`, `email`, `website` -> `core.company_setting.settings`
- `allowSignup` -> `core.company_setting.settings.legacyCompatibility.allowSignup` only. It is retained as legacy data and must never control authentication or public signup.
- `updatedAt` and `lastSyncTimestamp` -> import receipt metadata.

## Endpoint

`POST /api/v1/company/settings/import`

Requires both `company:edit` and `settings:edit`.

Example preview request:

```json
{
  "sourceKey": "prisma-appsettings:default",
  "mode": "dry_run",
  "expectedCompanyVersion": 1,
  "expectedSettingsUpdatedAt": null,
  "confirmOverwrite": false,
  "source": {
    "companyName": "ARIA KHAN",
    "companyLogo": null,
    "address": null,
    "phone": null,
    "email": null,
    "website": null,
    "taxId": null,
    "allowSignup": false,
    "updatedAt": null,
    "lastSyncTimestamp": null
  }
}
```

1. Run `dry_run` first. It makes no writes and returns any fields that would overwrite existing non-empty data.
2. Review the conflicts and current versions.
3. Run `apply` with the returned current `companyVersion` as `expectedCompanyVersion`, the returned settings timestamp as `expectedSettingsUpdatedAt`, and `confirmOverwrite: true` only when the listed overwrites are approved.
4. Repeating the exact same source key and content is idempotent. Reusing a source key with different content returns a conflict. Use a new source key for a separately reviewed source revision.

The import updates the company profile and settings in one PostgreSQL transaction, records an immutable receipt, and appends an audit event. Stale company/settings versions are rejected. No production import is run automatically by this code.

## Settings-page migration workflow

The Settings page now exposes a permission-gated migration panel to users who have both `company:edit` and `settings:edit`:

1. **Preview migration** reads the current legacy Prisma `AppSettings` row and current Rust company/settings versions, then calls the Rust importer in `dry_run` mode.
2. The panel displays the source hash, current Rust versions, and each conflicting field. Preview performs no writes.
3. **Apply import** is a separate explicit action. Before sending it, the client re-reads the legacy source and refuses to apply if its values changed after preview. The Rust endpoint independently checks the expected company version and settings timestamp.
4. A successful import reports `applied`; an identical repeat is idempotently reported as `already_applied`.

The panel does not automatically import on page load, save, or login. It does not change the active legacy settings read/write path, upload logos, or switch report consumers. A production import still requires a separately reviewed operator action.

## Cutover boundary

The Prisma `AppSettings` model and Next.js settings route remain operational. Do not switch reads/writes or remove Prisma until the imported data has been checked against the legacy row and Rust settings parity is separately verified.
