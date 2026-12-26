import { test, expect, type Page } from "@playwright/test";
import { createdResult } from "../helpers/created-result";

// My tasks left open asks for its records (/api/records) when it opens and
// then rests – on its own screen and in the start page's widget. Counted in
// the browser, since only the build has the component as the React Compiler
// makes it (tests/my-tasks-records-load.test.ts has the single steps).
const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";

async function setup(page: Page) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const title = `Ruhe ${Date.now()}`;
  const db = createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, kind: "database", title: `Ablage ${title}` })).id;
  const schema = (await (await page.request.get(`/api/pages/${db}`)).json()).database;
  await command({
    action: "database.update",
    pageId: db,
    version: schema.version,
    fields: [
      { id: "title", name: "Aufgabe", type: "text" },
      { id: "status", name: "Status", type: "select", options: ["Offen", "Erledigt"] },
      { id: "who", name: "Person", type: "person" },
    ],
    views: schema.views,
  });
  await command({ action: "row.create", pageId: db, cells: { title, status: "Offen", who: boot.user.id } });
  // How often the records were asked for, from now on.
  const asked = { times: 0 };
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/records") asked.times++;
  });
  return { boot, command, title, asked };
}

test("My tasks whose first request was lost asks again only on \"Try again\"", async ({ page }) => {
  const { title, asked } = await setup(page);
  await page.route("**/api/records?**", (route) => route.abort());
  await page.goto("/#tasks");
  const again = page.locator(".my-tasks").getByRole("button", { name: "Erneut versuchen" });
  await expect(again).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  asked.times = 0;
  await page.waitForTimeout(2000);
  expect(asked.times).toBe(0);
  await page.unroute("**/api/records?**");
  await again.click();
  await expect(page.locator(".my-tasks-group li", { hasText: title })).toBeVisible();
  await page.waitForTimeout(1500);
  expect(asked.times).toBe(1);
});

test("My tasks left open does not ask for its records again", async ({ page }) => {
  const { title, asked } = await setup(page);
  await page.goto("/#tasks");
  await expect(page.locator(".my-tasks-group li", { hasText: title })).toBeVisible({ timeout: 30_000 });
  // What the start still brings (a new bootstrap) has come and gone.
  await page.waitForTimeout(1500);
  asked.times = 0;
  await page.waitForTimeout(2000);
  expect(asked.times).toBe(0);
});

test("the start page's My tasks widget left open does not ask for its records again", async ({ page }) => {
  const { boot, command, asked } = await setup(page);
  await command({
    action: "home.save",
    workspaceId: boot.workspace.id,
    scope: "workspace",
    layout: { ...boot.home.layout, widgets: [{ id: "mytasks", kind: "tasks", size: "m", config: { max: 10, mine: { source: "databases", person: "mine", range: "any", done: false } } }] },
  });
  await page.goto("/#home");
  // Any row: the widget shows ten, and other specs' records may come first.
  await expect(page.locator('.home-widget[data-widget-kind="tasks"] .my-tasks-group li').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  asked.times = 0;
  await page.waitForTimeout(2000);
  expect(asked.times).toBe(0);
});
