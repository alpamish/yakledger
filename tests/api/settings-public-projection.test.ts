import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { GET } from "@/app/api/settings/route";
import { buildRequest, seedUsers } from "../helpers";

let tokens: Awaited<ReturnType<typeof seedUsers>>;
let originalSettings: Awaited<ReturnType<typeof db.appSettings.findUnique>>;

beforeAll(async () => {
  tokens = await seedUsers();
  originalSettings = await db.appSettings.findUnique({ where: { id: "default" } });
  await db.appSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      companyName: "Public Branding Test",
      companyLogo: "/company-logos/logo-test.png",
      address: "Public address",
      phone: "+9300000000",
      email: "public@example.test",
      website: "https://example.test",
      taxId: "PRIVATE-TAX-ID-123",
      allowSignup: false,
    },
    update: {
      companyName: "Public Branding Test",
      companyLogo: "/company-logos/logo-test.png",
      address: "Public address",
      phone: "+9300000000",
      email: "public@example.test",
      website: "https://example.test",
      taxId: "PRIVATE-TAX-ID-123",
      allowSignup: false,
    },
  });
});

afterAll(async () => {
  if (originalSettings) {
    await db.appSettings.update({
      where: { id: "default" },
      data: {
        companyName: originalSettings.companyName,
        companyLogo: originalSettings.companyLogo,
        address: originalSettings.address,
        phone: originalSettings.phone,
        email: originalSettings.email,
        website: originalSettings.website,
        taxId: originalSettings.taxId,
        allowSignup: originalSettings.allowSignup,
      },
    });
  } else {
    await db.appSettings.deleteMany({ where: { id: "default" } });
  }
});

describe("GET /api/settings public projection", () => {
  it("returns only safe branding/contact fields without an authenticated settings viewer", async () => {
    const response = await GET(buildRequest("/api/settings"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.companyName).toBe("Public Branding Test");
    expect(body.data.companyLogo).toBe("/company-logos/logo-test.png");
    expect(body.data.taxId).toBeUndefined();
    expect(body.data.allowSignup).toBeUndefined();
  });

  it("returns the full settings record to an authorized settings viewer", async () => {
    const response = await GET(buildRequest("/api/settings", { token: tokens.adminToken }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.taxId).toBe("PRIVATE-TAX-ID-123");
    expect(body.data.allowSignup).toBe(false);
  });
});
