import { test, expect, type Browser, type TestInfo } from "@playwright/test";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
async function person(browser: Browser, info: TestInfo) {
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
  return { context, page };
}

test("a list of edited times follows an edit elsewhere, an open document does not load the workspace for it", async ({ browser }, info) => {
  const a = await person(browser, info),
    b = await person(browser, info);
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await a.page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return await response.json();
  };
  const boot = await (await a.page.request.get("/api/bootstrap")).json();
  const place = { workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id };
  const folder = await command({ action: "page.create", ...place, kind: "folder", title: `Ordner ${Date.now()}` });
  const child = await command({ action: "page.create", ...place, parentId: folder.id, kind: "database", title: "Darin" });
  const text = await command({ action: "page.create", ...place, kind: "document", title: `Text ${Date.now()}` });
  const row = await command({ action: "row.create", pageId: child.id, cells: { title: "Eintrag" } });
  let version = row.version ?? 1;
  const edit = async () => {
    const saved = await command({ action: "row.update", pageId: child.id, rowId: row.id, version, cells: { title: `Eintrag ${version}` } });
    version = saved.rowVersion ?? version + 1;
  };
  let loads = 0,
    following = false;
  b.page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/bootstrap") loads++;
    if (path === "/api/live") following = true;
  });
  await b.page.goto(`/#page=${text.id}`);
  await expect.poll(() => following, { timeout: 10_000 }).toBe(true);
  await b.page.waitForTimeout(3000);
  loads = 0;
  await edit();
  await b.page.waitForTimeout(4000);
  expect(loads, "the open document").toBe(0);

  await b.page.goto(`/#page=${folder.id}`);
  await expect.poll(() => loads, { timeout: 15_000, message: "the folder opens after an edit was missed" }).toBeGreaterThan(0);
  await b.page.waitForTimeout(1000);
  loads = 0;
  await edit();
  await expect.poll(() => loads, { timeout: 15_000, message: "the open folder" }).toBeGreaterThan(0);
  await a.context.close();
  await b.context.close();
});
