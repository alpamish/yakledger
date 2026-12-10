import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@/services/settings";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const legacy: AppSettings = {
  id: "default",
  companyName: "ARIA KHAN",
  companyLogo: "/uploads/logo.png",
  address: "Qaisar Road",
  phone: "+93-700-000-000",
  email: "office@example.invalid",
  website: "https://example.invalid",
  taxId: "AF-TAX-001",
  allowSignup: false,
  updatedAt: "2026-12-08T10:00:00.000Z",
  lastSyncTimestamp: "2026-12-08T09:30:00.000Z",
};

function stubLegacyToken() {
  vi.stubGlobal("localStorage", { getItem: vi.fn(() => "legacy-token") });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("legacy settings import client", () => {
  it("previews the current legacy row without applying it", async () => {
    stubLegacyToken();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: "company-1", version: 4 }))
      .mockResolvedValueOnce(jsonResponse({ settings: {}, updated_at: null }))
      .mockResolvedValueOnce(jsonResponse({ success: true, data: legacy }))
      .mockResolvedValueOnce(jsonResponse({
        status: "dry_run",
        source_key: "prisma-appsettings:default:2026-12-08T10:00:00.000Z",
        source_hash: "a".repeat(64),
        conflicts: [],
        company_version: 4,
        settings_updated_at: null,
        imported_at: null,
      }));
    vi.stubGlobal("fetch", fetchMock);

    const { legacySettingsImportApi } = await import("@/services/legacy-settings-import");
    const preview = await legacySettingsImportApi.preview();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/company");
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/bff/company/settings");
    expect(String(fetchMock.mock.calls[2][0])).toBe("/api/settings");
    expect(String(fetchMock.mock.calls[3][0])).toBe("/api/bff/company/settings/import");
    const request = JSON.parse(String(fetchMock.mock.calls[3][1]?.body));
    expect(request).toMatchObject({
      sourceKey: "prisma-appsettings:default:2026-12-08T10:00:00.000Z",
      mode: "dry_run",
      expectedCompanyVersion: 4,
      expectedSettingsUpdatedAt: null,
      confirmOverwrite: false,
      source: {
        companyName: "ARIA KHAN",
        companyLogo: "/uploads/logo.png",
        allowSignup: false,
        lastSyncTimestamp: legacy.lastSyncTimestamp ?? null,
      },
    });
    expect(preview.result.status).toBe("dry_run");
  });

  it("requires the legacy source to remain unchanged before applying", async () => {
    stubLegacyToken();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        data: { ...legacy, address: "Changed after preview" },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const { legacySettingsImportApi } = await import("@/services/legacy-settings-import");
    const preview = {
      request: {
        sourceKey: "prisma-appsettings:default:2026-12-08T10:00:00.000Z",
        mode: "dry_run" as const,
        expectedCompanyVersion: 4,
        expectedSettingsUpdatedAt: null,
        confirmOverwrite: false,
        source: {
          companyName: legacy.companyName,
          companyLogo: legacy.companyLogo,
          address: legacy.address,
          phone: legacy.phone,
          email: legacy.email,
          website: legacy.website,
          taxId: legacy.taxId,
          allowSignup: legacy.allowSignup,
          updatedAt: legacy.updatedAt,
          lastSyncTimestamp: legacy.lastSyncTimestamp ?? null,
        },
      },
      result: {
        status: "dry_run" as const,
        source_key: "prisma-appsettings:default:2026-12-08T10:00:00.000Z",
        source_hash: "a".repeat(64),
        conflicts: ["company.name"],
        company_version: 4,
        settings_updated_at: null,
        imported_at: null,
      },
    };

    await expect(legacySettingsImportApi.apply(preview)).rejects.toThrow(
      "Legacy settings changed after preview",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("applies only after re-reading an unchanged source and confirms reviewed conflicts", async () => {
    stubLegacyToken();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, data: legacy }))
      .mockResolvedValueOnce(jsonResponse({
        status: "applied",
        source_key: "prisma-appsettings:default:2026-12-08T10:00:00.000Z",
        source_hash: "a".repeat(64),
        conflicts: ["company.name"],
        company_version: 5,
        settings_updated_at: "2026-12-08T10:01:00.000Z",
        imported_at: "2026-12-08T10:01:00.000Z",
      }));
    vi.stubGlobal("fetch", fetchMock);

    const { legacySettingsImportApi } = await import("@/services/legacy-settings-import");
    const preview = {
      request: {
        sourceKey: "prisma-appsettings:default:2026-12-08T10:00:00.000Z",
        mode: "dry_run" as const,
        expectedCompanyVersion: 4,
        expectedSettingsUpdatedAt: null,
        confirmOverwrite: false,
        source: {
          companyName: legacy.companyName,
          companyLogo: legacy.companyLogo,
          address: legacy.address,
          phone: legacy.phone,
          email: legacy.email,
          website: legacy.website,
          taxId: legacy.taxId,
          allowSignup: legacy.allowSignup,
          updatedAt: legacy.updatedAt,
          lastSyncTimestamp: legacy.lastSyncTimestamp ?? null,
        },
      },
      result: {
        status: "dry_run" as const,
        source_key: "prisma-appsettings:default:2026-12-08T10:00:00.000Z",
        source_hash: "a".repeat(64),
        conflicts: ["company.name"],
        company_version: 4,
        settings_updated_at: null,
        imported_at: null,
      },
    };

    const result = await legacySettingsImportApi.apply(preview);
    expect(result.status).toBe("applied");
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/bff/company/settings/import");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
      mode: "apply",
      expectedCompanyVersion: 4,
      confirmOverwrite: true,
    });
  });
});
