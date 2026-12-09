import { expect, test, type Page } from "@playwright/test";

const password = process.env.YL_E2E_PASSWORD;
if (!password || password.length < 12) {
  throw new Error("YL_E2E_PASSWORD must be set to the isolated E2E fixture password.");
}

const users = {
  alphaAdmin: "e2e.admin.alpha@example.invalid",
  alphaViewer: "e2e.viewer.alpha@example.invalid",
  bravoAdmin: "e2e.admin.bravo@example.invalid",
} as const;

async function signIn(page: Page, email: string) {
  await page.goto("/");
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByPlaceholder("Enter your password").fill(password!);
  await page.getByRole("button", { name: "Sign In" }).click();

  await expect.poll(async () => {
    return (await page.request.get("/api/auth/me")).status();
  }, { message: `session for ${email} should authenticate` }).toBe(200);

  await expect(page.getByPlaceholder("you@example.com")).toHaveCount(0);
}

async function projectCodes(page: Page): Promise<string[]> {
  const response = await page.request.get("/api/bff/projects");
  expect(response.status(), "project list request should be authorized").toBe(200);
  const rows = await response.json() as Array<{ code: string }>;
  return rows.map((row) => row.code).sort();
}

test("real login stores HttpOnly sessions and survives a full page reload", async ({ page }) => {
  await signIn(page, users.alphaAdmin);

  const cookies = await page.context().cookies();
  expect(cookies.find((cookie) => cookie.name === "yl_at")?.httpOnly).toBe(true);
  expect(cookies.find((cookie) => cookie.name === "yl_rt")?.httpOnly).toBe(true);

  await page.reload();
  await expect.poll(async () => {
    return (await page.request.get("/api/auth/me")).status();
  }).toBe(200);
  await expect(page.getByLabel("Email")).toHaveCount(0);

  expect(await projectCodes(page)).toEqual(["E2E-A-ALLOWED", "E2E-A-RESTRICTED"]);
});

test("project viewer sees only the project explicitly assigned to them", async ({ page }) => {
  await signIn(page, users.alphaViewer);

  const meResponse = await page.request.get("/api/auth/me");
  expect(meResponse.status()).toBe(200);
  const me = await meResponse.json();
  expect(me.data.permissions["projects:view"]).toBe(true);
  expect(me.data.permissions["projects:create"] ?? false).toBe(false);

  expect(await projectCodes(page)).toEqual(["E2E-A-ALLOWED"]);
});

test("a second tenant cannot see the first tenant's projects", async ({ page }) => {
  await signIn(page, users.bravoAdmin);
  expect(await projectCodes(page)).toEqual(["E2E-B-ONLY"]);
});

test("refresh cookie rotates a missing access session and restores authentication", async ({ page }) => {
  await signIn(page, users.alphaAdmin);

  // Stop authenticated-page background requests from racing the deliberate
  // refresh-cookie rotation below. The APIRequestContext still shares the
  // browser context's cookies while the page itself has no running app code.
  await page.goto("about:blank");
  await page.context().clearCookies({ name: "yl_at" });
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);

  const refresh = await page.request.post("/api/bff/auth/refresh");
  expect(refresh.status(), await refresh.text()).toBe(200);

  const cookies = await page.context().cookies();
  expect(cookies.find((cookie) => cookie.name === "yl_at")?.httpOnly).toBe(true);
  expect((await page.request.get("/api/auth/me")).status()).toBe(200);
});

test("logout revokes the session and returns the browser to sign-in", async ({ page }) => {
  await signIn(page, users.alphaAdmin);

  await page.getByRole("button", { name: "User menu" }).click();
  const logoutItem = page.getByRole("menuitem", { name: "Log out" });
  await expect(logoutItem).toBeVisible();
  // Logout immediately unmounts the authenticated shell; keyboard activation
  // avoids waiting for a click target that is intentionally removed on success.
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");

  await expect(page.getByPlaceholder("you@example.com")).toBeVisible();
  await expect.poll(async () => {
    return (await page.request.get("/api/auth/me")).status();
  }).toBe(401);

  const cookies = await page.context().cookies();
  expect(cookies.some((cookie) => cookie.name === "yl_at" && cookie.value.length > 0)).toBe(false);
});
