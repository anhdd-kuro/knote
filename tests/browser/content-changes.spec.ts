import { test, expect, type Browser, type TestInfo } from "@playwright/test";
import { z } from "zod";
import { freshSession } from "./fresh-session";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
async function open(browser: Browser, info: TestInfo, { isolated = false } = {}) {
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
  if (isolated) await freshSession(page, origin);
  else await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return await response.json();
  };
  if (isolated) await command({ action: "workspace.create", name: "Marken" });
  else await command({ action: "profile.onboarded" });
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

test("a collection with slow answers: signals do not stop its reading, and more matches loaded meanwhile stay", async ({ browser }, info) => {
  const { context, page, command, place, database, settle } = await open(browser, info);
  const word = `Langsam${info.project.name}${Date.now()}`,
    total = 700;
  await command({ action: "row.create", pageId: database.id, cells: { title: word } });
  const collection = await command({ action: "collection.create", workspaceId: place.workspaceId, name: `Sammlung ${word}`, query: `title:${word} type:record` });
  const real = await (await page.request.get(`/api/collections/${collection.id}`)).json();
  const server = { version: 1, slow: false, aborted: 0 };
  type Reading = { offset: number; answer: () => void };
  const ready: Reading[] = [],
    awaited: ((reading: Reading) => void)[] = [];
  const reading = () =>
    new Promise<Reading>((resolve) => {
      const first = ready.shift();
      if (first) resolve(first);
      else awaited.push(resolve);
    });
  const ofCollection = (url: URL) => url.pathname === `/api/collections/${collection.id}`;
  page.on("requestfailed", (request) => {
    if (ofCollection(new URL(request.url()))) server.aborted++;
  });
  await page.route(ofCollection, async (route) => {
    const { version } = server;
    const query = new URL(route.request().url()).searchParams;
    const offset = Number(query.get("offset")),
      until = Math.min(total, offset + Number(query.get("limit")));
    if (server.slow)
      await new Promise<void>((answer) => {
        const given = awaited.shift();
        if (given) given({ offset, answer });
        else ready.push({ offset, answer });
      });
    const items = Array.from({ length: until - offset }, (_, i) => ({ ...real.items[0], rowId: `r${offset + i}`, title: `Fassung ${version} Nummer ${offset + i}` }));
    await route.fulfill({ json: { ...real, items, total, truncated: until < total, nextOffset: until < total ? until : null } });
  });
  const signal = () => page.evaluate(() => window.dispatchEvent(new Event("flowplan:content-changed")));
  await page.goto(`/#collection/${collection.id}`);
  const rows = page.getByRole("list", { name: "Treffer" }).getByRole("listitem");
  await expect(rows).toHaveCount(500, within);
  await settle(1000);
  Object.assign(server, { version: 2, slow: true, aborted: 0 });
  await signal();
  const second = await reading();
  await signal();
  await page.waitForTimeout(12_000);
  expect([server.aborted, ready.length], "readings stopped, readings waiting").toEqual([0, 0]);
  server.version = 3;
  second.answer();
  await expect(rows.first()).toContainText("Fassung 2");
  const third = await reading();
  await page.getByRole("button", { name: "Mehr laden" }).click();
  const more = await reading();
  more.answer();
  await expect(rows).toHaveCount(total);
  third.answer();
  const rest = await reading();
  await expect(rows).toHaveCount(total);
  rest.answer();
  await expect(rows.first()).toContainText("Fassung 3");
  await expect(rows).toHaveCount(total);
  expect([third.offset, more.offset, rest.offset]).toEqual([0, 500, 500]);
  expect(server.aborted).toBe(0);
  await context.close();
});

test("a database on the start page follows an edit elsewhere", async ({ browser }, info) => {
  const { context, page, command, boot, place, database, seen, settle } = await open(browser, info);
  const layout = { ...boot.home.layout, widgets: [{ id: "belege", kind: "database", size: "m", config: { pageId: database.id } }] };
  await command({ action: "home.save", workspaceId: place.workspaceId, layout });
  await page.goto("/#home");
  const widget = page.locator('.home-widget[data-widget-kind="database"]');
  await expect(widget).toBeVisible(within);
  await settle(3000);
  const title = `Neu ${Date.now()}`;
  await command({ action: "row.create", pageId: database.id, cells: { title } });
  await expect(widget.getByText(title)).toBeVisible(within);
  expect(seen.workspace, "loads of the workspace").toBe(0);
  await command({ action: "home.save", workspaceId: place.workspaceId, layout: boot.home.layout });
  await context.close();
});

test("the start page follows quick edits elsewhere next to a list of recent edits, too", async ({ browser }, info) => {
  const { context, page, command, boot, place, database, seen, settle } = await open(browser, info);
  const widgets = [
    { id: "belege", kind: "database", size: "m", config: { pageId: database.id } },
    { id: "zuletzt", kind: "recent", size: "m", config: { mode: "edited" } },
  ];
  await command({ action: "home.save", workspaceId: place.workspaceId, layout: { ...boot.home.layout, widgets } });
  await page.goto("/#home");
  const widget = page.locator('.home-widget[data-widget-kind="database"]');
  await expect(widget).toBeVisible(within);
  await expect(page.locator('.home-widget[data-widget-kind="recent"]')).toBeVisible(within);
  await settle(3000);
  const first = `Eins ${Date.now()}`,
    second = `Zwei ${Date.now()}`;
  await command({ action: "row.create", pageId: database.id, cells: { title: first } });
  await expect(widget.getByText(first)).toBeVisible({ timeout: 35_000 });
  await command({ action: "row.create", pageId: database.id, cells: { title: second } });
  await expect(widget.getByText(second)).toBeVisible({ timeout: 35_000 });
  expect(seen.workspace, "loads of the workspace").toBeGreaterThan(0);
  await command({ action: "home.save", workspaceId: place.workspaceId, layout: boot.home.layout });
  await context.close();
});

test("the page browser follows an edit elsewhere in each of its tabs", async ({ browser }, info) => {
  const { context, page, command, place, seen, settle } = await open(browser, info);
  const tag = `${info.project.name}${Date.now()}`;
  const space = await command({ action: "space.create", workspaceId: place.workspaceId, name: `Bereich ${tag}` });
  const make = async (title: string) => (await command({ action: "page.create", workspaceId: place.workspaceId, spaceId: space.id, kind: "database", title })).id;
  const older = await make("Erste");
  await page.waitForTimeout(1100);
  const newer = await make("Zweite");
  for (const pageId of [older, newer]) await command({ action: "favorite", pageId, value: true });
  await page.request.get(`/api/pages/${older}`, { headers: { "X-Flowplan-Visit": "1" } });
  const grid = page.getByRole("treegrid");
  const order = () => grid.locator(`[data-key="${older}"], [data-key="${newer}"]`).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-key")));
  const answer = z.object({ items: z.array(z.object({ id: z.string().optional(), updatedAt: z.string().optional() })) });
  const edited: string[] = [];
  page.on("response", async (response) => {
    if (!response.url().includes("/api/navigation") || !response.ok()) return;
    const { items } = answer.parse(await response.json());
    edited.push(items.find((item) => item.id === older)?.updatedAt ?? "");
  });

  await page.goto(`/#browse/all/${space.id}`);
  await page.getByRole("combobox", { name: "Sortieren" }).selectOption("updated");
  await expect.poll(order, within).toEqual([newer, older]);
  await settle(3000);
  await command({ action: "row.create", pageId: older, cells: { title: "Neu" } });
  await expect.poll(order, within).toEqual([older, newer]);

  for (const tab of ["Zuletzt besucht", "Favoriten"]) {
    edited.length = 0;
    await page.getByRole("tab", { name: tab }).click();
    await expect(grid.locator(`[data-key="${older}"]`)).toBeVisible(within);
    await expect.poll(() => edited.at(-1) ?? "", { ...within, message: tab }).not.toBe("");
    const before = edited.at(-1) ?? "";
    await expect.poll(() => new Date().toISOString().slice(0, 19) > before.replace(" ", "T").slice(0, 19), within).toBe(true);
    await command({ action: "row.create", pageId: older, cells: { title: "Neu" } });
    await expect.poll(() => edited.at(-1) ?? "", { ...within, message: tab }).not.toBe(before);
    expect((edited.at(-1) ?? "") > before, tab).toBe(true);
  }
  expect(seen.workspace, "loads of the workspace").toBe(0);
  await context.close();
});

test("the tag overview counts a record that gets a tag elsewhere", async ({ browser }, info) => {
  // In a workspace with guests, tag usage changes which tags they may see.
  // That case intentionally refreshes the workspace. Test the member-only case here.
  const { context, page, command, place, database, seen, settle } = await open(browser, info, { isolated: true });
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
