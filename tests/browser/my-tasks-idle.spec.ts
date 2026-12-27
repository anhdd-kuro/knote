import { test, expect, type Page } from "@playwright/test";
import { createdResult } from "../helpers/created-result";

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
  const row = createdResult(await command({ action: "row.create", pageId: db, cells: { title, status: "Offen", who: boot.user.id } })).id;
  const asked = { times: 0 };
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/records") asked.times++;
  });
  return { boot, command, title, asked, db, row };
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
  await expect(page.locator('.home-widget[data-widget-kind="tasks"] .my-tasks-group li').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  asked.times = 0;
  await page.waitForTimeout(2000);
  expect(asked.times).toBe(0);
});

test("My tasks left open shows a record changed elsewhere, also after the connection was lost", async ({ page, context }) => {
  const { boot, command, title, asked, db, row } = await setup(page);
  await page.goto("/#tasks");
  const rows = page.locator(".my-tasks-group li");
  await expect(rows.filter({ hasText: title })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  asked.times = 0;
  await command({ action: "row.update", pageId: db, rowId: row, version: 1, cells: { title: `Umbenannt ${title}` } });
  await expect(rows.filter({ hasText: `Umbenannt ${title}` })).toBeVisible();
  await page.waitForTimeout(1500);
  expect(asked.times).toBe(1);
  await context.setOffline(true);
  await page.waitForTimeout(500);
  await command({ action: "row.create", pageId: db, cells: { title: `Offline ${title}`, status: "Offen", who: boot.user.id } });
  await context.setOffline(false);
  await expect(rows.filter({ hasText: `Offline ${title}` })).toBeVisible({ timeout: 15_000 });
});
