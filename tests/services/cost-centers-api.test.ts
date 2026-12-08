import { afterEach, describe, expect, it, vi } from "vitest";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("Rust cost-center management API", () => {
  it("lists company cost centers through the Rust BFF", async () => {
    const rows = [{
      id: "cc-1",
      company_id: "company-1",
      parent_id: null,
      code: "CC-00001",
      name: "Project Operations",
      is_group: true,
      status: "ACTIVE",
      created_at: "2026-12-08T00:00:00Z",
      updated_at: "2026-12-08T00:00:00Z",
      version: 1,
    }];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(rows));
    vi.stubGlobal("fetch", fetchMock);

    const { costCentersApi } = await import("@/services/api");
    await expect(costCentersApi.list()).resolves.toEqual(rows);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/cost-centers");
  });

  it("creates a cost center and omits a blank optional code", async () => {
    const row = { id: "cc-2", code: "CC-00002", name: "Fuel", version: 1 };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(row, 201));
    vi.stubGlobal("fetch", fetchMock);

    const { costCentersApi } = await import("@/services/api");
    await costCentersApi.create({
      name: "Fuel",
      parent_id: "cc-parent",
      is_group: false,
    });
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/cost-centers");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      name: "Fuel",
      parent_id: "cc-parent",
      is_group: false,
    });
  });

  it("sends optimistic version on update and archive", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: "cc/a", version: 8 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const { costCentersApi } = await import("@/services/api");
    await costCentersApi.update("cc/a", {
      expected_version: 7,
      name: "Fuel and lubricants",
      parent_id: null,
      is_group: false,
      status: "ACTIVE",
    });
    await costCentersApi.archive("cc/a", 8);

    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/cost-centers/cc%2Fa");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("PUT");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      expected_version: 7,
      name: "Fuel and lubricants",
      parent_id: null,
      is_group: false,
      status: "ACTIVE",
    });
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/bff/cost-centers/cc%2Fa/archive");
    expect(fetchMock.mock.calls[1][1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ expected_version: 8 });
  });

  it("preserves stale-version and archive-blocker messages", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(jsonResponse({ error: "stale cost center version" }, 409))
      .mockResolvedValueOnce(jsonResponse({ error: "reassign project defaults and budget lines before archiving this cost center" }, 409)));

    const { costCentersApi } = await import("@/services/api");
    await expect(costCentersApi.update("cc-1", {
      expected_version: 1,
      name: "Fuel",
      parent_id: null,
      is_group: false,
      status: "ACTIVE",
    })).rejects.toMatchObject({ status: 409, message: "stale cost center version" });
    await expect(costCentersApi.archive("cc-1", 2)).rejects.toMatchObject({
      status: 409,
      message: "reassign project defaults and budget lines before archiving this cost center",
    });
  });
});
