import { afterEach, describe, expect, it, vi } from "vitest";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("Rust project administration API", () => {
  it("lists projects with encoded search and status filters", async () => {
    const rows = [{ id: "p-1", code: "PRJ-00001", name: "Road project", status: "PLANNED" }];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(rows));
    vi.stubGlobal("fetch", fetchMock);
    const { projectsApi } = await import("@/services/api");
    await expect(projectsApi.list({ status: "PLANNED", search: "road works" })).resolves.toEqual(rows);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/projects?status=PLANNED&search=road+works");
  });

  it("creates projects with the Rust minor-unit and default-cost-center fields", async () => {
    const project = { id: "p-1", code: "PRJ-00001", name: "Road", contract_value_minor: 125000 };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(project, 201));
    vi.stubGlobal("fetch", fetchMock);
    const { projectsApi } = await import("@/services/api");
    await expect(projectsApi.create({
      name: "Road", currency: "AFN", contract_value_minor: 125000,
      manager_id: "user-1", default_cost_center_id: "center-1",
    })).resolves.toEqual(project);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/projects");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      name: "Road", currency: "AFN", contract_value_minor: 125000,
      manager_id: "user-1", default_cost_center_id: "center-1",
    });
  });

  it("patches nullable project dimensions and preserves API validation errors", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ id: "project/a", manager_id: null, default_cost_center_id: null }))
      .mockResolvedValueOnce(jsonResponse({ error: "an ACTIVE project requires a manager and default cost center" }, 422));
    vi.stubGlobal("fetch", fetchMock);
    const { projectsApi } = await import("@/services/api");
    await projectsApi.update("project/a", { manager_id: null, default_cost_center_id: null });
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/projects/project%2Fa");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("PATCH");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ manager_id: null, default_cost_center_id: null });
    await expect(projectsApi.update("p-1", { status: "ACTIVE" })).rejects.toMatchObject({
      status: 422, message: "an ACTIVE project requires a manager and default cost center",
    });
  });

  it("lists, upserts, and removes members through project-scoped routes", async () => {
    const member = { project_id: "p-1", user_id: "u/1", full_name: "Test User", email: "test@example.invalid", user_status: "ACTIVE", role: "ENGINEER" };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse([member]))
      .mockResolvedValueOnce(jsonResponse(member, 201))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const { projectsApi } = await import("@/services/api");
    await expect(projectsApi.listMembers("p-1")).resolves.toEqual([member]);
    await expect(projectsApi.upsertMember("p-1", { user_id: "u/1", role: "ENGINEER" })).resolves.toEqual(member);
    await expect(projectsApi.removeMember("p-1", "u/1")).resolves.toBeUndefined();
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/bff/projects/p-1/members");
    expect(String(fetchMock.mock.calls[1][0])).toBe("/api/bff/projects/p-1/members");
    expect(fetchMock.mock.calls[1][1]?.method).toBe("PUT");
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ user_id: "u/1", role: "ENGINEER" });
    expect(String(fetchMock.mock.calls[2][0])).toBe("/api/bff/projects/p-1/members/u%2F1");
    expect(fetchMock.mock.calls[2][1]?.method).toBe("DELETE");
  });
});
