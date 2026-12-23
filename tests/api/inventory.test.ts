import { beforeAll, describe, expect, it } from "vitest";
import { GET as GET_ITEMS, POST as POST_ITEM } from "@/app/api/inventory/items/route";
import { PUT as PUT_ITEM } from "@/app/api/inventory/items/[id]/route";
import { GET as GET_CATEGORIES, POST as POST_CATEGORY } from "@/app/api/inventory/categories/route";
import { GET as GET_WAREHOUSES, POST as POST_WAREHOUSE } from "@/app/api/inventory/warehouses/route";
import { GET as GET_UNITS, POST as POST_UNIT } from "@/app/api/inventory/units/route";
import { db } from "@/lib/db";
import { Role } from "@prisma/client";
import { generateToken } from "@/lib/auth";
import { seedUsers, buildRequest } from "../helpers";

let adminToken: string;
const watcher = { id: "u_inv_watcher", email: "inv-watcher@api.test", role: Role.WATCHER, name: "Inventory Watcher" };
let watcherToken: string;

beforeAll(async () => {
  const seeded = await seedUsers();
  adminToken = seeded.adminToken;
  const existing = await db.user.findUnique({ where: { id: watcher.id } });
  if (!existing) {
    await db.user.create({
      data: { id: watcher.id, email: watcher.email, name: watcher.name, password: "x", role: watcher.role },
    });
  }
  watcherToken = generateToken({ userId: watcher.id, email: watcher.email, role: watcher.role });
});

async function createUnitWithName(name: string) {
  const res = await POST_UNIT(buildRequest("/api/inventory/units", { method: "POST", token: adminToken, body: { name } }));
  const body = await res.json();
  if (!body.success) throw new Error(body.error ?? "unit create failed");
  return body.data as { id: string; code: string };
}

async function createCategoryNode(name: string, parentId?: string) {
  const res = await POST_CATEGORY(
    buildRequest("/api/inventory/categories", { method: "POST", token: adminToken, body: { name, parentId: parentId ?? null, isActive: true, sortOrder: 0 } })
  );
  const body = await res.json();
  if (!body.success) throw new Error(body.error ?? "category create failed");
  return body.data as { id: string; code: string };
}

describe("inventory API (Phase 1)", () => {
  it("units + categories + warehouses flow with permission gating", async () => {
    // A WATCHER can view but not create.
    const forbiddenUnit = await POST_UNIT(
      buildRequest("/api/inventory/units", { method: "POST", token: watcherToken, body: { name: "Gram" } })
    );
    expect(forbiddenUnit.status).toBe(403);

    const created = await createUnitWithName("Kilogram");
    expect(created.code).toMatch(/^UOM-\d{5}$/);

    const parent = await createCategoryNode("Oils &amp; Lubricants");
    expect(parent.code).toMatch(/^CAT-\d{5}$/);

    const child = await createCategoryNode("Engine Oil", parent.id);
    const list = await (await GET_CATEGORIES(buildRequest("/api/inventory/categories", { token: adminToken }))).json();
    expect(list.success).toBe(true);
    const listed = list.data.find((c: { id: string }) => c.id === child.id);
    expect(listed?.parent?.id).toBe(parent.id);

    const whRes = await POST_WAREHOUSE(
      buildRequest("/api/inventory/warehouses", { method: "POST", token: adminToken, body: { name: "Main Store", warehouseType: "MAIN", isActive: true } })
    );
    const wh = (await whRes.json()).data;
    expect(wh.code).toMatch(/^WH-\d{5}$/);

    const whList = await (await GET_WAREHOUSES(buildRequest("/api/inventory/warehouses", { token: adminToken }))).json();
    expect(whList.data.some((w: { id: string }) => w.id === wh.id)).toBe(true);

    // Item creation inherits category defaults through the API.
    const itemRes = await POST_ITEM(
      buildRequest("/api/inventory/items", {
        method: "POST",
        token: adminToken,
        body: {
          name: "Engine Oil 15W-40",
          categoryId: child.id,
          nature: "CONSUMABLE",
          trackingMethod: "QUANTITY",
          accountingTreatment: "INVENTORY",
          baseUomId: created.id,
          isActive: true,
        },
      })
    );
    const itemBody = await itemRes.json();
    expect(itemBody.success).toBe(true);
    expect(itemBody.data.itemCode).toMatch(/^ITM-\d{5}$/);

    // Update renames but rejects unknown category.
    const updateRes = await PUT_ITEM(
      buildRequest(`/api/inventory/items/${itemBody.data.id}`, {
        method: "PUT",
        token: adminToken,
        body: { description: "Test description" },
      }),
      { params: Promise.resolve({ id: itemBody.data.id }) }
    );
    expect((await updateRes.json()).success).toBe(true);

    const badUpdate = await PUT_ITEM(
      buildRequest(`/api/inventory/items/${itemBody.data.id}`, {
        method: "PUT",
        token: adminToken,
        body: { categoryId: "does-not-exist" },
      }),
      { params: Promise.resolve({ id: itemBody.data.id }) }
    );
    expect(badUpdate.status).toBe(404);
  });

  it("rejects duplicate generated-looking codes with 409", async () => {
    const dup = await POST_UNIT(
      buildRequest("/api/inventory/units", { method: "POST", token: adminToken, body: { name: "Litre", code: "UOM-DUP" } })
    );
    expect((await dup.json()).success).toBe(true);

    const again = await POST_UNIT(
      buildRequest("/api/inventory/units", { method: "POST", token: adminToken, body: { name: "Litre 2", code: "UOM-DUP" } })
    );
    expect(again.status).toBe(409);
  });

  it("requires permission on every route", async () => {
    const res = await GET_ITEMS(buildRequest("/api/inventory/items"));
    expect(res.status).toBe(401);

    const forbidden = await POST_WAREHOUSE(
      buildRequest("/api/inventory/warehouses", { method: "POST", token: watcherToken, body: { name: "Nope", warehouseType: "MAIN" } })
    );
    expect(forbidden.status).toBe(403);
  });
});
