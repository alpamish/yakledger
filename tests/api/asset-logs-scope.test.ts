import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { POST } from "@/app/api/asset-logs/route";
import { buildRequest, seedUsers, TEST_USER } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let assetId = "";

beforeAll(async () => {
  tokens = await seedUsers();
  const asset = await db.asset.create({
    data: {
      name: "Scoped Asset Log Test",
      category: "EQUIPMENT",
      purchaseDate: new Date(),
      purchasePrice: 100,
      currentValue: 100,
      createdBy: tokens.admin.id,
    },
  });
  assetId = asset.id;
});

describe("POST /api/asset-logs resource scope", () => {
  it("rejects an asset outside the actor's access scope even with assets:create", async () => {
    const permission = await db.permission.findUnique({ where: { name: "assets:create" } });
    expect(permission).toBeTruthy();
    await db.userPermission.upsert({
      where: { userId_permissionId: { userId: TEST_USER.id, permissionId: permission!.id } },
      create: { userId: TEST_USER.id, permissionId: permission!.id, granted: true },
      update: { granted: true },
    });
    try {
      const res = await POST(buildRequest("/api/asset-logs", {
        token: tokens.userToken,
        method: "POST",
        body: { assetId, date: new Date().toISOString() },
      }));
      expect(res.status).toBe(404);
      expect(await db.assetLog.count({ where: { assetId } })).toBe(0);
    } finally {
      await db.userPermission.deleteMany({
        where: { userId: TEST_USER.id, permissionId: permission!.id },
      });
    }
  });
});
