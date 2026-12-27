import { test, expect, type Browser, type TestInfo } from "@playwright/test";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
async function open(browser: Browser, info: TestInfo) {
  const { viewport, isMobile, hasTouch } = info.project.use;
  const context = await browser.newContext({
    baseURL: origin,
    viewport,
    isMobile,
    hasTouch,
    locale: "de-DE",
    extraHTTPHeaders: { "Accept-Language": "de-DE,de;q=0.9" },
    storageState: { cookies: [], origins: [{ origin: new URL(origin).origin, localStorage: [{ name: "flowplan-offline-offer", value: "never" }] }] },
  });
  const page = await context.newPage();
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return await response.json();
  };
  await command({ action: "profile.onboarded" });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const place = { workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id };
  const database = await command({ action: "page.create", ...place, kind: "database", title: `Belege ${info.project.name} ${Date.now()}` });
  const seen = { workspace: 0, live: false };
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/bootstrap") seen.workspace++;
    if (path === "/api/live") seen.live = true;
  });
  const settle = async (ms: number) => {
    await expect.poll(() => seen.live, { timeout: 15_000 }).toBe(true);
    await page.waitForTimeout(ms);
    seen.workspace = 0;
  };
  return { context, page, command, boot, place, database, seen, settle };
}
const within = { timeout: 15_000 };

test("an open collection follows new, changed and removed records, without loading the workspace for an edit", async ({ browser }, info) => {
  const { context, page, command, place, database, seen, settle } = await open(browser, info);
  const word = `Beleg${info.project.name}${Date.now()}`;
  const first = await command({ action: "row.create", pageId: database.id, cells: { title: `${word} eins` } });
  const collection = await command({ action: "collection.create", workspaceId: place.workspaceId, name: `Sammlung ${word}`, query: `title:${word} type:record` });
  await page.goto(`/#collection/${collection.id}`);
  await expect(page.getByText("1 Treffer", { exact: true })).toBeVisible(within);
  await settle(3000);
  const second = await command({ action: "row.create", pageId: database.id, cells: { title: `${word} zwei` } });
  await expect(page.getByText("2 Treffer", { exact: true })).toBeVisible(within);
  await expect(page.getByRole("list", { name: "Treffer" }).getByText(`${word} zwei`)).toBeVisible();
  await page.getByRole("button", { name: "Tabelle", exact: true }).click();
  const table = page.getByRole("region", { name: "Treffer als Tabelle" });
  await command({ action: "row.update", pageId: database.id, rowId: first.id, version: first.version ?? 1, cells: { title: `${word} umbenannt` } });
  await expect(table.getByText(`${word} umbenannt`)).toBeVisible(within);
  expect(seen.workspace, "loads of the workspace").toBe(0);
  await command({ action: "row.delete", pageId: database.id, rowId: second.id });
  await expect(page.getByText("1 Treffer", { exact: true })).toBeVisible(within);
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  await context.close();
});

test("a database on the start page follows an edit elsewhere", async ({ browser }, info) => {
  const { context, page, command, boot, place, database, seen, settle } = await open(browser, info);
  const layout = { ...boot.home.layout, widgets: [{ id: "belege", kind: "database", size: "m", config: { pageId: database.id } }] };
  await command({ action: "home.save", workspaceId: place.workspaceId, layout });
  await page.goto("/#home");
  const widget = page.locator('.home-widget[data-widget-kind="database"]');
  await expect(widget).toBeVisible(within);
  await settle(21_000);
  const title = `Neu ${Date.now()}`;
  await command({ action: "row.create", pageId: database.id, cells: { title } });
  await expect(widget.getByText(title)).toBeVisible(within);
  expect(seen.workspace, "loads of the workspace").toBe(0);
  await command({ action: "home.save", workspaceId: place.workspaceId, layout: boot.home.layout });
  await context.close();
});

test("the tag overview counts a record that gets a tag elsewhere", async ({ browser }, info) => {
  const { context, page, command, place, database, seen, settle } = await open(browser, info);
  const name = `Marke${info.project.name}${Date.now()}`;
  await command({ action: "tag.save", workspaceId: place.workspaceId, name });
  const { fields, views, version } = (await (await page.request.get(`/api/pages/${database.id}`)).json()).database;
  await command({ action: "database.update", pageId: database.id, version, views, fields: [...fields, { id: "marken", name: "Marken", type: "multiselect", tagOptions: true, options: [] }] });
  const row = await command({ action: "row.create", pageId: database.id, cells: { title: "Beleg" } });
  await page.goto("/#tags");
  const count = page.locator(".tag-view-chip", { hasText: name }).locator(".tag-view-count");
  await expect(count).toHaveText("0", within);
  await settle(3000);
  await command({ action: "row.update", pageId: database.id, rowId: row.id, version: row.version ?? 1, cells: { marken: [name] } });
  await expect(count).toHaveText("1", within);
  expect(seen.workspace, "loads of the workspace").toBe(0);
  await context.close();
});
