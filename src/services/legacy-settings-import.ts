import type { AppSettings } from "@/services/settings";

interface RustCompany {
  id: string;
  version: number;
}

interface RustCompanySettings {
  settings: Record<string, unknown>;
  updated_at: string | null;
}

export interface LegacySettingsImportRequest {
  sourceKey: string;
  mode: "dry_run" | "apply";
  expectedCompanyVersion: number;
  expectedSettingsUpdatedAt: string | null;
  confirmOverwrite: boolean;
  source: {
    companyName: string;
    companyLogo: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    website: string | null;
    taxId: string | null;
    allowSignup: boolean;
    updatedAt: string | null;
    lastSyncTimestamp: string | null;
  };
}

export interface LegacySettingsImportResult {
  status: "dry_run" | "applied" | "already_applied";
  source_key: string;
  source_hash: string;
  conflicts: string[];
  company_version: number;
  settings_updated_at: string | null;
  imported_at: string | null;
}

export interface LegacySettingsImportPreview {
  request: LegacySettingsImportRequest;
  result: LegacySettingsImportResult;
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      typeof body.error === "string"
        ? body.error
        : typeof body.message === "string"
          ? body.message
          : `Request failed (${response.status})`,
    );
  }
  return body as T;
}

async function readLegacySettings(): Promise<AppSettings> {
  const token = typeof window === "undefined" ? null : localStorage.getItem("auth_token");
  const response = await fetch("/api/settings", {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const envelope = await readJson<{ success: boolean; data?: AppSettings | null; error?: string }>(response);
  if (!envelope.success || !envelope.data) {
    throw new Error(envelope.error ?? "Legacy company settings were not found.");
  }
  return envelope.data;
}

function toSource(settings: AppSettings): LegacySettingsImportRequest["source"] {
  return {
    companyName: settings.companyName,
    companyLogo: settings.companyLogo,
    address: settings.address,
    phone: settings.phone,
    email: settings.email,
    website: settings.website,
    taxId: settings.taxId,
    allowSignup: settings.allowSignup,
    updatedAt: settings.updatedAt || null,
    lastSyncTimestamp: settings.lastSyncTimestamp ?? null,
  };
}

async function postImport(request: LegacySettingsImportRequest): Promise<LegacySettingsImportResult> {
  const response = await fetch("/api/bff/company/settings/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  return readJson<LegacySettingsImportResult>(response);
}

export const legacySettingsImportApi = {
  async preview(): Promise<LegacySettingsImportPreview> {
    const [companyResponse, settingsResponse, legacy] = await Promise.all([
      fetch("/api/bff/company"),
      fetch("/api/bff/company/settings"),
      readLegacySettings(),
    ]);
    const company = await readJson<RustCompany>(companyResponse);
    const companySettings = await readJson<RustCompanySettings>(settingsResponse);
    const request: LegacySettingsImportRequest = {
      sourceKey: legacy.updatedAt
        ? `prisma-appsettings:default:${legacy.updatedAt}`
        : "prisma-appsettings:default",
      mode: "dry_run",
      expectedCompanyVersion: company.version,
      expectedSettingsUpdatedAt: companySettings.updated_at,
      confirmOverwrite: false,
      source: toSource(legacy),
    };
    const result = await postImport(request);
    return { request, result };
  },

  async apply(preview: LegacySettingsImportPreview): Promise<LegacySettingsImportResult> {
    // Re-read the source before applying so a legacy edit made after preview
    // cannot be silently overwritten by a stale browser snapshot.
    const currentSource = toSource(await readLegacySettings());
    if (JSON.stringify(currentSource) !== JSON.stringify(preview.request.source)) {
      throw new Error("Legacy settings changed after preview. Run the preview again before applying.");
    }
    return postImport({
      ...preview.request,
      mode: "apply",
      confirmOverwrite: preview.result.conflicts.length > 0,
    });
  },
};
