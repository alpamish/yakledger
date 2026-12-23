import { GET, POST } from "@/app/api/backup/route";
import { seedUsers, buildRequest } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;

beforeAll(async () => {
  tokens = await seedUsers();
});

describe("/api/backup — retired SQLite application endpoint", () => {
  it("rejects non-admin access", async () => {
    const getResponse = await GET(buildRequest("/api/backup", { token: tokens.userToken }));
    const postResponse = await POST(buildRequest("/api/backup", {
      token: tokens.userToken,
      method: "POST",
      body: { action: "create" },
    }));
    expect(getResponse.status).toBe(403);
    expect(postResponse.status).toBe(403);
  });

  it("returns an explicit retirement response to authenticated admins", async () => {
    const getResponse = await GET(buildRequest("/api/backup", { token: tokens.adminToken }));
    const postResponse = await POST(buildRequest("/api/backup", {
      token: tokens.adminToken,
      method: "POST",
      body: { action: "restore", file: "anything", password: "anything" },
    }));

    for (const response of [getResponse, postResponse]) {
      expect(response.status).toBe(410);
      const body = await response.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain("backend/scripts/db-backup.sh");
      expect(body.error).toContain("backend/scripts/db-restore-drill.sh");
    }
  });
});
