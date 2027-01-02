import { expect, test, type Page } from "@playwright/test";

const password = process.env.YL_E2E_PASSWORD;
if (!password || password.length < 12) {
  throw new Error("YL_E2E_PASSWORD must be set to the isolated E2E fixture password.");
}

const users = {
  alphaAdmin: "e2e.admin.alpha@example.invalid",
  alphaViewer: "e2e.viewer.alpha@example.invalid",
  alphaFinance: "e2e.finance.alpha@example.invalid",
  bravoAdmin: "e2e.admin.bravo@example.invalid",
  equipmentViewer: "e2e.equipment.viewer.alpha@example.invalid",
  equipmentNoIssue: "e2e.equipment.no-issue.alpha@example.invalid",
  equipmentNoAssetView: "e2e.equipment.no-asset-view.alpha@example.invalid",
} as const;

async function signIn(page: Page, email: string) {
  // Every sign-in starts from a clean browser identity. A previous test may
  // have cleared HttpOnly cookies while leaving client-side auth hints behind;
  // those stale hints can keep the root route on the dashboard instead of
  // rendering the sign-in form.
  await page.context().clearCookies();
  await page.goto("/");
  await page.evaluate(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  await page.reload();
  await expect(page.getByPlaceholder("you@example.com")).toBeVisible();
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByPlaceholder("Enter your password").fill(password!);
  await page.getByRole("button", { name: "Sign In" }).click();

  await expect.poll(async () => {
    return (await page.request.get("/api/auth/me")).status();
  }, { message: `session for ${email} should authenticate` }).toBe(200);

  await expect(page.getByPlaceholder("you@example.com")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
}

async function projectCodes(page: Page): Promise<string[]> {
  // Keep the successful response from the poll. Issuing a second request
  // after auth restoration can race another refresh-cookie rotation and
  // intermittently turn an already-authorized check back into a 401.
  let codes: string[] = [];
  await expect.poll(async () => {
    const response = await page.request.get("/api/bff/projects");
    if (response.status() === 200) {
      const rows = await response.json() as Array<{ code: string }>;
      codes = rows.map((row) => row.code).sort();
    }
    return response.status();
  }, { message: "project list request should become authorized after session restoration" }).toBe(200);
  return codes;
}

test("an unauthenticated visitor reaches sign-in without a refresh cookie", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByPlaceholder("you@example.com")).toBeVisible();
  await page.reload();
  await expect(page.getByPlaceholder("you@example.com")).toBeVisible();
});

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

  const projectsResponse = await page.request.get("/api/bff/projects");
  expect(projectsResponse.status()).toBe(200);
  const viewerProjects = await projectsResponse.json() as Array<{ id: string; code: string }>;
  const allowedProject = viewerProjects.find((row) => row.code === "E2E-A-ALLOWED");
  expect(allowedProject).toBeTruthy();
  expect(await projectCodes(page)).toEqual(["E2E-A-ALLOWED"]);

  await page.getByRole("button", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "New project" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit project" })).toHaveCount(0);
  await expect(page.getByText(/Membership management requires/)).toBeVisible();

  const createDenied = await page.request.post("/api/bff/projects", {
    data: { name: "E2E viewer forbidden project", status: "PLANNED", currency: "AFN", contract_value_minor: 0 },
  });
  expect(createDenied.status()).toBe(403);

  const editDenied = await page.request.patch(`/api/bff/projects/${allowedProject!.id}`, {
    data: { name: "E2E unauthorized edit" },
  });
  expect(editDenied.status()).toBe(403);

  const memberDenied = await page.request.put(`/api/bff/projects/${allowedProject!.id}/members`, {
    data: { user_id: me.data.user.id, role: "VIEWER" },
  });
  expect(memberDenied.status()).toBe(403);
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



test("browser session restoration rotates the refresh cookie without losing the signed-in app", async ({ page }) => {
  await signIn(page, users.alphaAdmin);

  await page.context().clearCookies({ name: "yl_at" });
  await page.reload();

  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect.poll(async () => {
    return (await page.request.get("/api/auth/me")).status();
  }).toBe(200);
  expect(await projectCodes(page)).toEqual(["E2E-A-ALLOWED", "E2E-A-RESTRICTED"]);
});

test("project expense UI enforces WARN, STOP and IGNORE against PostgreSQL", async ({ page }) => {
  await signIn(page, users.alphaAdmin);

  const projectsResponse = await page.request.get("/api/bff/projects");
  expect(projectsResponse.status()).toBe(200);
  const projects = await projectsResponse.json() as Array<{ id: string; code: string }>;
  const project = projects.find((row) => row.code === "E2E-A-ALLOWED");
  expect(project, "Alpha allowed project fixture should exist").toBeTruthy();

  const accountsResponse = await page.request.get("/api/bff/accounts");
  expect(accountsResponse.status()).toBe(200);
  const accounts = await accountsResponse.json() as Array<{ id: string; code: string }>;
  const expenseAccount = accounts.find((row) => row.code === "5002");
  expect(expenseAccount, "seeded construction materials expense account should exist").toBeTruthy();

  const expensesNav = page.getByRole("button", { name: "Expenses", exact: true });
  await expect(expensesNav, "administrator should have the Expenses navigation permission").toBeVisible();
  await expensesNav.click();
  await expect(page.getByRole("heading", { name: "Expenses", exact: true })).toBeVisible();

  const panel = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Project expense (Rust budget-controlled)" }),
  });
  await expect(panel.getByRole("combobox", { name: "Project", exact: true })).toBeVisible();
  await panel.getByRole("combobox", { name: "Project", exact: true }).selectOption(project!.id);
  await panel.getByRole("combobox", { name: "Expense account", exact: true }).selectOption(expenseAccount!.id);

  const varianceUrl = `/api/bff/projects/${project!.id}/budget-variance`;
  type VarianceLine = {
    control_action: string;
    actual_minor: number;
    remaining_minor: number;
  };
  // Use the browser's live cookie jar for reads/writes after UI actions. The
  // standalone page.request API context can retain a pre-refresh access cookie.
  async function browserJson<T>(url: string, method = "GET", data?: unknown) {
    return page.evaluate(async ({ url, method, data }) => {
      const send = () =>
        fetch(url, {
          method,
          credentials: "same-origin",
          cache: "no-store",
          headers: data === undefined ? undefined : { "content-type": "application/json" },
          body: data === undefined ? undefined : JSON.stringify(data),
        });

      let response = await send();
      if (response.status === 401) {
        // Coordinate with the application's refreshSession() Web Lock. A
        // background API request may already be rotating the one-use refresh
        // token; after waiting, retry with the browser's current cookie first.
        type LockManagerLike = {
          request<T>(name: string, callback: () => Promise<T>): Promise<T>;
        };
        const lockManager = (navigator as Navigator & { locks?: LockManagerLike }).locks;
        if (lockManager?.request) {
          response = await lockManager.request("yakledger-session-refresh", async () => {
            const afterWait = await send();
            if (afterWait.status !== 401) return afterWait;

            const refreshed = await fetch("/api/bff/auth/refresh", {
              method: "POST",
              credentials: "same-origin",
              cache: "no-store",
            });
            return refreshed.ok ? send() : afterWait;
          });
        } else {
          const refreshed = await fetch("/api/bff/auth/refresh", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
          });
          if (refreshed.ok) response = await send();
        }
      }

      return { status: response.status, body: await response.json() };
    }, { url, method, data }) as Promise<{ status: number; body: T }>;
  }
  async function readVariance(): Promise<VarianceLine[]> {
    const response = await browserJson<VarianceLine[]>(varianceUrl);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(Array.isArray(response.body), JSON.stringify(response.body)).toBe(true);
    return response.body;
  }

  // A Playwright retry reuses the E2E database. Remove any posted records left
  // by an earlier failed attempt so each attempt starts from a clean budget.
  const expensesUrl = `/api/bff/expenses?project_id=${project!.id}`;
  const existingExpenses = await browserJson<Array<{ id: string; description: string; status: string }>>(expensesUrl);
  expect(existingExpenses.status, JSON.stringify(existingExpenses.body)).toBe(200);
  for (const description of ["E2E WARN within budget", "E2E WARN over budget", "E2E IGNORE allowed"]) {
    const existing = existingExpenses.body.find((row) => row.description === description && row.status === "POSTED");
    if (!existing) continue;
    const reversed = await browserJson<{ status: string }>(
      `/api/bff/expenses/${existing.id}/reverse`,
      "POST",
      { reversal_date: "2026-12-09", reason: "E2E retry cleanup" },
    );
    expect(reversed.status, JSON.stringify(reversed.body)).toBe(200);
    expect(reversed.body.status).toBe("REVERSED");
  }

  const initialLines = await readVariance();
  expect(initialLines).toHaveLength(3);
  expect(initialLines.every((line) => line.actual_minor === 0 && line.remaining_minor === 10000)).toBe(true);

  async function postFromPanel(date: string, amount: string, description: string) {
    await panel.getByLabel("Expense date").fill(date);
    await panel.getByLabel(/Amount/).fill(amount);
    await panel.getByLabel("Description").fill(description);
    // The shared request helper may receive an initial 401 from an expired
    // access cookie, refresh the HttpOnly session, then retry the POST. Wait
    // for that final response instead of capturing the expected first 401.
    const responsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/bff/expenses") &&
      response.request().method() === "POST" &&
      response.status() !== 401,
    );
    await panel.getByRole("button", { name: "Post project expense" }).click();
    return responsePromise;
  }

  // WARN: an in-budget posting succeeds without a warning.
  const withinBudgetPost = await postFromPanel("2026-12-09", "50.00", "E2E WARN within budget");
  expect(withinBudgetPost.status(), await withinBudgetPost.text()).toBe(201);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("status")).toHaveCount(0);

  let lines = await readVariance();
  let warnLine = lines.find((line) => line.control_action === "WARN");
  expect(warnLine).toMatchObject({ actual_minor: 5000, remaining_minor: 5000 });

  // WARN: an over-budget posting persists and returns the structured warning.
  const overBudgetPost = await postFromPanel("2026-12-09", "100.00", "E2E WARN over budget");
  expect(overBudgetPost.status(), await overBudgetPost.text()).toBe(201);
  await expect(panel.getByRole("status")).toContainText("Budget warning");
  await expect(panel.getByRole("status")).toContainText("50.00");

  lines = await readVariance();
  warnLine = lines.find((line) => line.control_action === "WARN");
  expect(warnLine).toMatchObject({ actual_minor: 15000, remaining_minor: -5000 });

  // Reverse both posted WARN expenses through the real Rust BFF endpoint.
  const expensesResponse = await browserJson<Array<{
    id: string;
    description: string;
    status: string;
  }>>(expensesUrl);
  expect(expensesResponse.status, JSON.stringify(expensesResponse.body)).toBe(200);
  const expenses = expensesResponse.body;
  for (const description of ["E2E WARN within budget", "E2E WARN over budget"]) {
    const expense = expenses.find((row) => row.description === description);
    expect(expense, `posted expense ${description} should be persisted`).toBeTruthy();
    const reversed = await browserJson<{ status: string }>(
      `/api/bff/expenses/${expense!.id}/reverse`,
      "POST",
      { reversal_date: "2026-12-09", reason: "E2E budget reversal" },
    );
    expect(reversed.status, JSON.stringify(reversed.body)).toBe(200);
    expect(reversed.body.status).toBe("REVERSED");
  }

  lines = await readVariance();
  warnLine = lines.find((line) => line.control_action === "WARN");
  expect(warnLine).toMatchObject({ actual_minor: 0, remaining_minor: 10000 });

  // STOP: over-budget posting is rejected and no expense document is persisted.
  const stoppedPost = await postFromPanel("2026-11-15", "150.00", "E2E STOP rejected");
  expect(stoppedPost.status()).toBe(409);
  await expect(panel.getByRole("alert")).toBeVisible();
  const afterStopResponse = await browserJson<Array<{ description: string }>>(expensesUrl);
  expect(afterStopResponse.status, JSON.stringify(afterStopResponse.body)).toBe(200);
  const afterStop = afterStopResponse.body;
  expect(afterStop.some((row) => row.description === "E2E STOP rejected")).toBe(false);

  // IGNORE: over-budget posting succeeds without a warning.
  const ignorePost = await postFromPanel("2026-10-15", "150.00", "E2E IGNORE allowed");
  expect(ignorePost.status(), await ignorePost.text()).toBe(201);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("status")).toHaveCount(0);
  lines = await readVariance();
  const ignoreLine = lines.find((line) => line.control_action === "IGNORE");
  expect(ignoreLine).toMatchObject({ actual_minor: 15000, remaining_minor: -5000 });
});

test("budget queries and expense posting remain permission- and tenant-scoped", async ({ page }) => {
  await signIn(page, users.alphaViewer);

  const projectsResponse = await page.request.get("/api/bff/projects");
  expect(projectsResponse.status()).toBe(200);
  const projects = await projectsResponse.json() as Array<{ id: string; code: string }>;
  const allowedProject = projects.find((row) => row.code === "E2E-A-ALLOWED");
  expect(allowedProject).toBeTruthy();

  const accountsResponse = await page.request.get("/api/bff/accounts");
  expect(accountsResponse.status()).toBe(403);
  // Company-wide dimensions must not leak to a project-scoped viewer.
  expect((await page.request.get("/api/bff/cost-centers")).status()).toBe(403);

  const deniedPost = await page.request.post("/api/bff/expenses", {
    data: {
      expense_date: "2026-12-09",
      account_id: "00000000-0000-0000-0000-000000000001",
      amount_minor: 1000,
      currency: "AFN",
      project_id: allowedProject!.id,
      description: "E2E viewer forbidden expense",
    },
  });
  expect(deniedPost.status()).toBe(403);

  // This test deliberately switches identities in one browser context.
  await page.context().clearCookies();
  await signIn(page, users.bravoAdmin);
  const alphaProjectsResponse = await page.request.get("/api/bff/projects");
  expect(alphaProjectsResponse.status()).toBe(200);
  const alphaProjects = await alphaProjectsResponse.json() as Array<{ id: string; code: string }>;
  expect(alphaProjects.some((row) => row.code === "E2E-A-ALLOWED")).toBe(false);

  const foreignBudget = await page.request.get(
    `/api/bff/projects/${allowedProject!.id}/budget-variance`,
  );
  expect(foreignBudget.status()).toBe(404);
});





test("scoped finance role can post expenses but cannot administer projects, budgets, or reversals", async ({ page }) => {
  await signIn(page, users.alphaFinance);

  const projectsResponse = await page.request.get("/api/bff/projects");
  expect(projectsResponse.status()).toBe(200);
  const projects = await projectsResponse.json() as Array<{
    id: string; code: string; default_cost_center_id: string | null;
  }>;
  expect(projects.map((row) => row.code)).toEqual(["E2E-A-ALLOWED"]);
  const project = projects[0];
  expect(project.default_cost_center_id).toBeTruthy();

  const accountsResponse = await page.request.get("/api/bff/accounts");
  expect(accountsResponse.status()).toBe(200);
  const accounts = await accountsResponse.json() as Array<{ id: string; code: string }>;
  const account = accounts.find((row) => row.code === "5002");
  expect(account).toBeTruthy();

  expect((await page.request.get("/api/bff/cost-centers")).status()).toBe(403);
  expect((await page.request.get(`/api/bff/projects/${project.id}/budget-variance`)).status()).toBe(200);

  const createProject = await page.request.post("/api/bff/projects", {
    data: { name: "E2E finance forbidden project", status: "PLANNED", currency: "AFN" },
  });
  expect(createProject.status()).toBe(403);

  const editProject = await page.request.patch(`/api/bff/projects/${project.id}`, {
    data: { description: "unauthorized finance edit" },
  });
  expect(editProject.status()).toBe(403);

  const manageMember = await page.request.put(`/api/bff/projects/${project.id}/members`, {
    data: { user_id: "00000000-0000-0000-0000-000000000001", role: "VIEWER" },
  });
  expect(manageMember.status()).toBe(403);

  const createBudget = await page.request.post(`/api/bff/projects/${project.id}/budgets`, {
    data: {
      period_start: "2026-12-01",
      period_end: "2026-12-31",
      lines: [{
        account_id: account!.id,
        cost_center_id: project.default_cost_center_id,
        amount_minor: 1000,
        control_action: "WARN",
      }],
    },
  });
  expect(createBudget.status()).toBe(403);

  const description = "E2E scoped finance role expense";
  const existingExpenses = await page.request.get(
    `/api/bff/expenses?project_id=${project.id}`,
  );
  expect(existingExpenses.status()).toBe(200);
  let expenses = await existingExpenses.json() as Array<{ id: string; description: string }>;
  let expense = expenses.find((row) => row.description === description);
  if (!expense) {
    const posted = await page.request.post("/api/bff/expenses", {
      data: {
        expense_date: "2026-12-09",
        account_id: account!.id,
        amount_minor: 1,
        currency: "AFN",
        project_id: project.id,
        cost_center_id: project.default_cost_center_id,
        description,
      },
    });
    expect(posted.status(), await posted.text()).toBe(201);
    expense = await posted.json();
  }
  expect(expense).toBeTruthy();

  const reverse = await page.request.post(`/api/bff/expenses/${expense!.id}/reverse`, {
    data: { reversal_date: "2026-12-09", reason: "finance role is not allowed to reverse" },
  });
  expect(reverse.status()).toBe(403);
});

test("cost-center UI manages hierarchy, edits versions, and safely archives nodes", async ({ page }) => {
  await signIn(page, users.alphaAdmin);

  const suffix = Date.now();
  const groupName = `E2E Browser Cost Group ${suffix}`;
  const leafName = `E2E Browser Cost Leaf ${suffix}`;
  const editedLeafName = `E2E Browser Cost Leaf Edited ${suffix}`;

  await page.getByRole("button", { name: "Cost Centers", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Cost centers", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "New cost center" }).click();
  await page.getByLabel("Name", { exact: true }).fill(groupName);
  await page.getByLabel("Group node (not a posting leaf)").check();
  const createGroupResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/bff/cost-centers") &&
    response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Create cost center", exact: true }).click();
  const createdGroup = await createGroupResponse;
  expect(createdGroup.status(), await createdGroup.text()).toBe(201);

  let response = await page.request.get("/api/bff/cost-centers");
  expect(response.status()).toBe(200);
  let centers = await response.json() as Array<{
    id: string; code: string; name: string; parent_id: string | null;
    is_group: boolean; status: string; version: number;
  }>;
  const group = centers.find((row) => row.name === groupName);
  expect(group).toMatchObject({ is_group: true, parent_id: null, status: "ACTIVE" });

  await page.getByRole("button", { name: "New cost center" }).click();
  await page.getByLabel("Name", { exact: true }).fill(leafName);
  await page.getByLabel("Parent group").selectOption(group!.id);
  await page.getByRole("button", { name: "Create cost center", exact: true }).click();

  response = await page.request.get("/api/bff/cost-centers");
  expect(response.status()).toBe(200);
  centers = await response.json();
  const leaf = centers.find((row) => row.name === leafName);
  expect(leaf).toMatchObject({ is_group: false, parent_id: group!.id, status: "ACTIVE" });

  const leafRow = page.getByRole("row").filter({ hasText: leafName });
  await expect(leafRow).toBeVisible();
  await leafRow.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Name", { exact: true }).fill(editedLeafName);
  const updateResponse = page.waitForResponse((candidate) =>
    candidate.url().endsWith(`/api/bff/cost-centers/${leaf!.id}`) &&
    candidate.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Save changes" }).click();
  const updated = await updateResponse;
  expect(updated.status(), await updated.text()).toBe(200);

  response = await page.request.get("/api/bff/cost-centers");
  centers = await response.json();
  const editedLeaf = centers.find((row) => row.id === leaf!.id);
  expect(editedLeaf).toMatchObject({
    name: editedLeafName,
    parent_id: group!.id,
    is_group: false,
    status: "ACTIVE",
    version: leaf!.version + 1,
  });

  const editedRow = page.getByRole("row").filter({ hasText: editedLeafName });
  page.once("dialog", (dialog) => dialog.accept());
  await editedRow.getByRole("button", { name: "Archive" }).click();
  await expect.poll(async () => {
    const result = await page.request.get("/api/bff/cost-centers");
    const rows = await result.json() as typeof centers;
    return rows.find((row) => row.id === leaf!.id)?.status;
  }).toBe("ARCHIVED");

  const groupRow = page.getByRole("row").filter({ hasText: groupName });
  page.once("dialog", (dialog) => dialog.accept());
  await groupRow.getByRole("button", { name: "Archive" }).click();
  await expect.poll(async () => {
    const result = await page.request.get("/api/bff/cost-centers");
    const rows = await result.json() as typeof centers;
    return rows.find((row) => row.id === group!.id)?.status;
  }).toBe("ARCHIVED");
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

test("project administration UI creates projects and revokes removed member scope", async ({ page }) => {
  await signIn(page, users.alphaAdmin);

  const projectName = "E2E Browser Membership Acceptance";
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();

  // Reuse the same fixture if Playwright retries after a partial success.
  // The first attempt still exercises project creation through the UI.
  let projectsResponse = await page.request.get("/api/bff/projects");
  expect(projectsResponse.status()).toBe(200);
  let projects = await projectsResponse.json() as Array<{
    id: string; code: string; name: string; version: number;
    description: string | null; contract_value_minor: number;
  }>;
  let created = projects.find((row) => row.name === projectName);
  if (!created) {
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill(projectName);
    await page.getByLabel("Status").selectOption("PLANNED");
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    await expect(page.getByRole("button", { name: /E2E Browser Membership Acceptance/ })).toBeVisible();

    projectsResponse = await page.request.get("/api/bff/projects");
    expect(projectsResponse.status()).toBe(200);
    projects = await projectsResponse.json();
    created = projects.find((row) => row.name === projectName);
  }
  expect(created, "created project should persist in Rust/PostgreSQL").toBeTruthy();

  const previousVersion = created!.version;
  await page.getByRole("button").filter({ hasText: created!.code }).click();
  await page.getByRole("button", { name: "Edit project" }).click();
  const editedDescription = "E2E project edit accepted";
  await page.getByLabel("Description").fill(editedDescription);
  await page.getByLabel("Contract value").fill("1234.56");
  const editResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/bff/projects/${created!.id}`) &&
    response.request().method() === "PATCH",
  );
  await page.getByRole("button", { name: "Save changes" }).click();
  const editResponse = await editResponsePromise;
  expect(editResponse.ok(), await editResponse.text()).toBe(true);

  projectsResponse = await page.request.get("/api/bff/projects");
  projects = await projectsResponse.json();
  created = projects.find((row) => row.id === created!.id);
  expect(created).toMatchObject({
    description: editedDescription,
    contract_value_minor: 123456,
    version: previousVersion + 1,
  });

  await expect(page.getByLabel("Company user")).toBeVisible();
  await page.getByLabel("Company user").selectOption({
    label: "E2E Alpha Project Viewer · e2e.viewer.alpha@example.invalid",
  });
  await page.getByLabel("Project role").selectOption("VIEWER");

  const membersUrl = `/api/bff/projects/${created!.id}/members`;
  const assignmentResponse = page.waitForResponse((response) =>
    response.url().endsWith(membersUrl) && response.request().method() === "PUT",
  );
  const assignButton = page.getByRole("button", { name: "Assign / update role" });
  await expect(assignButton).toBeEnabled();
  await assignButton.click();
  const assignedMutation = await assignmentResponse;
  expect([200, 201], await assignedMutation.text()).toContain(assignedMutation.status());

  const assignedResponse = await page.request.get(membersUrl);
  expect(assignedResponse.status()).toBe(200);
  const assigned = await assignedResponse.json() as Array<{
    user_id: string; email: string; role: string;
  }>;
  expect(assigned).toHaveLength(1);
  expect(assigned[0]).toMatchObject({ email: users.alphaViewer, role: "VIEWER" });

  // A newly assigned viewer receives only the project explicitly granted.
  await page.context().clearCookies();
  await signIn(page, users.alphaViewer);
  expect(await projectCodes(page)).toEqual(["E2E-A-ALLOWED", created!.code].sort());

  // Remove the membership through the Projects UI, then verify the viewer's
  // next authenticated session no longer contains that project.
  // The app keeps client auth state outside cookies as well. Clear both
  // browser storage areas before simulating a fresh administrator session.
  await page.evaluate(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  await page.context().clearCookies();
  await signIn(page, users.alphaAdmin);
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await page.getByRole("button").filter({ hasText: created!.code }).click();
  const viewerMemberRow = page
    .locator("div.flex.items-center.justify-between.gap-3.rounded-md.border.p-3")
    .filter({ hasText: "E2E Alpha Project Viewer" });
  await expect(viewerMemberRow).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await viewerMemberRow.getByRole("button", { name: "Remove", exact: true }).click();

  await expect.poll(async () => {
    const response = await page.request.get(membersUrl);
    if (!response.ok()) return -1;
    const rows = await response.json() as Array<{ email: string; role: string }>;
    return rows.some((row) => row.email === users.alphaViewer);
  }).toBe(false);
  const remainingMembers = await (await page.request.get(membersUrl)).json() as Array<{
    email: string; role: string;
  }>;
  expect(remainingMembers).toHaveLength(0);

  await page.context().clearCookies();
  await signIn(page, users.alphaViewer);
  expect(await projectCodes(page)).toEqual(["E2E-A-ALLOWED"]);
});



test("legacy AppSettings screenshot source imports safely into the isolated Rust tenant", async ({ page }) => {
  await signIn(page, users.alphaAdmin);
  // This test uses only direct API requests. Stop dashboard polling so its
  // legacy 401 recovery cannot rotate the session while the import sequence runs.
  await page.goto("about:blank");

  const source = {
    companyName: "آریا خان افغان شرکت",
    companyLogo: "/uploads/logo-1784153353131.png",
    address: null,
    phone: null,
    email: null,
    website: null,
    taxId: null,
    allowSignup: false,
    updatedAt: "2026-07-15T22:09:13.155Z",
    lastSyncTimestamp: "2026-07-07T09:15:02.833Z",
  };
  const sourceKey = `prisma-appsettings:e2e:${Date.now()}`;
  const companyResponse = await page.request.get("/api/bff/company");
  expect(companyResponse.status(), await companyResponse.text()).toBe(200);
  const company = await companyResponse.json() as { version: number; name: string };
  source.companyName = `${company.name} legacy import ${Date.now()}`;
  const settingsResponse = await page.request.get("/api/bff/company/settings");
  expect(settingsResponse.status()).toBe(200);
  const currentSettings = await settingsResponse.json() as {
    updated_at: string | null;
    settings: Record<string, unknown>;
  };

  const previewRequest = {
    sourceKey,
    mode: "dry_run" as const,
    expectedCompanyVersion: company.version,
    expectedSettingsUpdatedAt: currentSettings.updated_at,
    confirmOverwrite: false,
    source,
  };
  const previewResponse = await page.request.post("/api/bff/company/settings/import", {
    data: previewRequest,
  });
  expect(previewResponse.status(), await previewResponse.text()).toBe(200);
  const preview = await previewResponse.json() as {
    status: string;
    source_hash: string;
    conflicts: string[];
    company_version: number;
    settings_updated_at: string | null;
  };
  expect(preview.status).toBe("dry_run");
  expect(preview.conflicts).toContain("company.name");

  // A stale company version must be rejected even when overwrite is approved.
  const staleApply = await page.request.post("/api/bff/company/settings/import", {
    data: {
      ...previewRequest,
      mode: "apply",
      expectedCompanyVersion: preview.company_version + 1,
      expectedSettingsUpdatedAt: preview.settings_updated_at,
      confirmOverwrite: true,
    },
  });
  expect(staleApply.status()).toBe(409);

  const applyRequest = {
    ...previewRequest,
    mode: "apply" as const,
    expectedCompanyVersion: preview.company_version,
    expectedSettingsUpdatedAt: preview.settings_updated_at,
    confirmOverwrite: true,
  };
  const applyResponse = await page.request.post("/api/bff/company/settings/import", {
    data: applyRequest,
  });
  expect(applyResponse.status(), await applyResponse.text()).toBe(200);
  const applied = await applyResponse.json() as { status: string; company_version: number };
  expect(applied.status).toBe("applied");
  expect(applied.company_version).toBe(company.version + 1);

  const importedCompanyResponse = await page.request.get("/api/bff/company");
  expect(importedCompanyResponse.status(), "company profile should remain readable after legacy import").toBe(200);
  const importedCompanyBody = await importedCompanyResponse.json() as Record<string, unknown>;
  expect(importedCompanyBody).toHaveProperty("name", source.companyName);
  expect(importedCompanyBody).toHaveProperty("tax_id", null);

  const importedSettingsResponse = await page.request.get("/api/bff/company/settings");
  expect(importedSettingsResponse.status(), await importedSettingsResponse.text()).toBe(200);
  const importedSettings = await importedSettingsResponse.json() as {
    settings: Record<string, unknown>;
  };
  expect(importedSettings).toHaveProperty("settings");
  expect(importedSettings.settings.companyLogo).toBe(source.companyLogo);
  expect(importedSettings.settings.address).toBeNull();
  expect(importedSettings.settings.legacyCompatibility).toMatchObject({ allowSignup: false });

  // The exact source is replay-safe, but changed content cannot reuse its key.
  const replayResponse = await page.request.post("/api/bff/company/settings/import", {
    data: applyRequest,
  });
  expect(replayResponse.status()).toBe(200);
  expect((await replayResponse.json()).status).toBe("already_applied");

  const changedSourceResponse = await page.request.post("/api/bff/company/settings/import", {
    data: {
      ...applyRequest,
      source: { ...source, companyName: "Changed source must conflict" },
    },
  });
  expect(changedSourceResponse.status()).toBe(409);
});


test("inventory canonical controls follow refreshed company-wide project scope", async ({ page }) => {
  await signIn(page, users.alphaViewer);
  await page.reload();

  const scopedMeResponse = await page.request.get("/api/auth/me");
  expect(scopedMeResponse.status(), await scopedMeResponse.text()).toBe(200);
  const scopedMe = await scopedMeResponse.json();
  expect(scopedMe.data.user.projectsAll).toBe(false);
  expect(scopedMe.data.user.projectIds).toEqual(expect.any(Array));
  expect(scopedMe.data.user.projectIds.length).toBeGreaterThan(0);

  // Backend authorization remains authoritative even if a client attempts
  // to call canonical inventory endpoints directly.
  expect((await page.request.get("/api/bff/inventory/moves?limit=25")).status()).toBe(403);
  expect((await page.request.post(
    "/api/bff/inventory/moves/00000000-0000-4000-8000-000000000001/reverse",
    { data: { reason: "E2E scoped-user authorization check" } },
  )).status()).toBe(403);

  await page.getByRole("button", { name: "Inventory", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inventory", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Movements", exact: true }).click();
  await expect(page.getByRole("button", { name: "Opening balance", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Canonical ledger", exact: true })).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, users.alphaAdmin);
  await page.reload();

  const companyMeResponse = await page.request.get("/api/auth/me");
  expect(companyMeResponse.status(), await companyMeResponse.text()).toBe(200);
  const companyMe = await companyMeResponse.json();
  expect(companyMe.data.user.projectsAll).toBe(true);

  await page.getByRole("button", { name: "Inventory", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inventory", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Movements", exact: true }).click();
  await expect(page.getByRole("button", { name: "Opening balance", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Canonical ledger", exact: true })).toBeVisible();
});

test("equipment issue history is available only to inventory viewers", async ({ page }) => {
  await signIn(page, users.alphaViewer);
  expect((await page.request.get("/api/bff/inventory/equipment-issues")).status()).toBe(403);
  expect((await page.request.post("/api/bff/inventory/equipment-issues", { data: { stock_move_id: "00000000-0000-4000-8000-000000000001", fixed_asset_id: "00000000-0000-4000-8000-000000000002" } })).status()).toBe(403);
  expect((await page.request.get("/api/bff/inventory/equipment-issues/report")).status()).toBe(403);
  await page.getByRole("button", { name: "Equipment Issues", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Equipment issues", exact: true })).toBeVisible();
  await expect(page.getByText("Record equipment issue", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Record issue", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /CSV/i })).toBeDisabled();
  await expect(page.getByRole("button", { name: /XLSX/i })).toBeDisabled();
  await expect(page.getByRole("button", { name: /PDF/i })).toBeDisabled();

  await page.context().clearCookies();
  await signIn(page, users.equipmentViewer);

  // This fixture is company-wide; UI write controls are tested separately
  // with the non-admin project-scoped viewer above.
  const meResponse = await page.request.get("/api/auth/me");
  expect(meResponse.status(), await meResponse.text()).toBe(200);
  const me = await meResponse.json();
  expect(me.data.user.role).toBe("ADMIN");
  expect(me.data.permissions["*"]).toBe(true);

  const response = await page.request.get("/api/bff/inventory/equipment-issues?limit=25");
  expect(response.status(), await response.text()).toBe(200);
  const rows = await response.json() as Array<{ company_id: string; id: string }>;
  expect(Array.isArray(rows)).toBe(true);
  const reportResponse = await page.request.get("/api/bff/inventory/equipment-issues/report?from=2026-01-01&to=2026-12-31");
  expect(reportResponse.status(), await reportResponse.text()).toBe(200);
  const reportPage = await reportResponse.json() as {
    rows: Array<Record<string, unknown>>;
    total_count: number;
    totals: {
      issue_count: number;
      issued_cost_minor: number;
      project_cost_minor: number;
      recoverable_minor: number;
      recovered_minor: number;
      usage_delta: string;
    };
  };
  expect(Array.isArray(reportPage.rows)).toBe(true);
  expect(Number.isInteger(reportPage.total_count)).toBe(true);
  expect(reportPage.total_count).toBeGreaterThanOrEqual(reportPage.rows.length);
  expect(reportPage.totals).toMatchObject({
    issue_count: expect.any(Number),
    issued_cost_minor: expect.any(Number),
    project_cost_minor: expect.any(Number),
    recoverable_minor: expect.any(Number),
    recovered_minor: expect.any(Number),
    // Rust Decimal values are serialized as decimal strings by serde_json.\n    usage_delta: expect.anything(),
  });

  // The report keeps whole-filter totals even when a requested page is empty.
  const emptyPageResponse = await page.request.get(
    "/api/bff/inventory/equipment-issues/report?from=2026-01-01&to=2026-12-31&limit=1&offset=999999",
  );
  expect(emptyPageResponse.status(), await emptyPageResponse.text()).toBe(200);
  const emptyPage = await emptyPageResponse.json() as typeof reportPage;
  expect(emptyPage.rows).toEqual([]);
  expect(emptyPage.total_count).toBe(reportPage.total_count);
  expect(emptyPage.totals).toEqual(reportPage.totals);
  await page.getByRole("button", { name: "Equipment Issues", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Equipment issues", exact: true })).toBeVisible();
  // This company-wide fixture is a super-admin, so its write controls are
  // expected to be visible. Read-only control visibility is asserted above
  // against the ordinary project-scoped inventory viewer.
  await expect(page.getByRole("columnheader", { name: "Project", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Contractor", exact: true })).toBeVisible();
});

test("equipment CSV export fetches every page of the filtered report", async ({ page }) => {
  const allRows = Array.from({ length: 201 }, (_, index) => ({
    fixed_asset_id: `e2e-asset-${String(index).padStart(3, "0")}`,
    asset_no: `E2E-ASSET-${String(index).padStart(3, "0")}`,
    project_id: null,
    project_code: null,
    project_name: null,
    contractor_id: null,
    contractor_code: null,
    contractor_name: null,
    issue_count: 1,
    issued_cost_minor: 12500,
    project_cost_minor: 12500,
    recoverable_minor: 0,
    recovered_minor: 0,
    usage_delta: "0",
  }));
  const totals = {
    issue_count: allRows.length,
    issued_cost_minor: allRows.length * 12500,
    project_cost_minor: allRows.length * 12500,
    recoverable_minor: 0,
    recovered_minor: 0,
    usage_delta: "0",
  };
  const requestedOffsets: number[] = [];

  await page.route("**/api/bff/inventory/equipment-issues/report**", async (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 200);
    requestedOffsets.push(offset);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        rows: allRows.slice(offset, offset + limit),
        total_count: allRows.length,
        totals,
      }),
    });
  });
  await page.route(
    (url) => url.pathname === "/api/bff/inventory/equipment-issues",
    (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/api/bff/assets**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route("**/api/bff/inventory/moves**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );
  await page.route("**/api/bff/contractors**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  );

  await page.addInitScript(() => { window.print = () => undefined; });
  await signIn(page, users.equipmentViewer);
  await page.getByRole("button", { name: "Equipment Issues", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Equipment issues", exact: true })).toBeVisible();
  await expect(page.getByText("E2E-ASSET-000", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Load more/i }).click();
  await expect(page.getByText("E2E-ASSET-200", { exact: true })).toBeVisible();
  await expect(page.getByText("201 / 201", { exact: true })).toBeVisible();
  requestedOffsets.length = 0;

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: /CSV/i }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^equipment-issues-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(requestedOffsets).toEqual([0, 200]);

  requestedOffsets.length = 0;
  const workbookDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: /XLSX/i }).click();
  const workbookDownload = await workbookDownloadPromise;
  expect(workbookDownload.suggestedFilename()).toMatch(/^equipment-issues-\d{4}-\d{2}-\d{2}\.xlsx$/);
  expect(requestedOffsets).toEqual([0, 200]);

  requestedOffsets.length = 0;
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: /PDF/i }).click();
  await popupPromise;
  await expect.poll(() => [...requestedOffsets], { timeout: 10_000 }).toEqual([0, 200]);
});

test("equipment issue creation requires both inventory:issue and assets:view", async ({ page }) => {
  const cases = [
    {
      email: users.equipmentNoIssue,
      present: "assets:view",
      absent: "inventory:issue",
    },
    {
      email: users.equipmentNoAssetView,
      present: "inventory:issue",
      absent: "assets:view",
    },
  ] as const;

  for (const testCase of cases) {
    await signIn(page, testCase.email);
    const meResponse = await page.request.get("/api/auth/me");
    expect(meResponse.status(), await meResponse.text()).toBe(200);
    const me = await meResponse.json();
    expect(me.data.permissions["inventory:view"]).toBe(true);
    expect(me.data.permissions[testCase.present]).toBe(true);
    expect(me.data.permissions[testCase.absent] ?? false).toBe(false);

    await page.getByRole("button", { name: "Equipment Issues", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Equipment issues", exact: true })).toBeVisible();
    await expect(page.getByText("Record equipment issue", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Record issue", exact: true })).toHaveCount(0);

    await page.context().clearCookies();
  }
});
