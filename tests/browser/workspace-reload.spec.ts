import { test, expect } from "@playwright/test";
import { createdResult } from "../helpers/created-result";
import { freshSession } from "./fresh-session";

// #188: a reload stays in the workspace (and on the page) it was in, and the
// server renders that workspace right away – no flash of the first one.
test("a reload keeps the workspace on the start page and on a page", async ({ page, browser }, info) => {
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await command({ action: "profile.onboarded" });
  const name = `Zweiter ${info.project.name} ${Date.now()}`;
  const other = await command({ action: "workspace.create", name });
  const otherBoot = await (await page.request.get(`/api/bootstrap?workspace=${other.id}`)).json();
  const inOther = await command({
    action: "page.create",
    workspaceId: other.id,
    spaceId: otherBoot.spaces[0].id,
    title: `Drüben ${info.project.name}`,
    kind: "document",
  });
  await page.goto("/");
  if (info.project.name.includes("mobile"))
    await page.locator(".topbar").getByRole("button", { name: "Navigation öffnen", exact: true }).click();
  await page.locator(".workspace-switch").click();
  await page.getByRole("menuitem").filter({ hasText: name }).click();
  await expect(page.locator(".workspace-switch")).toContainText(name);
  await page.reload();
  await expect(page.locator(".workspace-switch")).toContainText(name);
  // On a page of that workspace, a reload stays on the page.
  await page.locator("#main-content").getByText(`Drüben ${info.project.name}`).first().click();
  await expect(page).toHaveURL(new RegExp(`#page=${inOther.id}`));
  await expect(page.locator(".page-title")).toHaveValue(`Drüben ${info.project.name}`);
  await page.reload();
  await expect(page.locator(".page-title")).toHaveValue(`Drüben ${info.project.name}`);
  await expect(page.locator(".workspace-switch")).toContainText(name);
  // The server renders the remembered workspace (seen without scripts):
  // no flash of the first workspace before the app has loaded.
  const plain = await browser.newContext({ javaScriptEnabled: false, baseURL: page.url() });
  await plain.addCookies(await page.context().cookies());
  const served = await plain.newPage();
  await served.goto("/");
  await expect(served.locator(".workspace-switch")).toContainText(name);
  await plain.close();
});

// A link of the page the server sent, tapped while the app still starts: the
// router writes the address it began with back over the new one.
test("a place opened before the app is ready stays open", async ({ page }) => {
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  // A fresh account has no remembered workspace from an earlier reload.
  await freshSession(page, origin);
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return createdResult(await response.json());
  };
  await command({ action: "workspace.create", name: "Navigation" });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const title = "Früh geöffnet";
  const target = await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title, kind: "document" });
  // Hold the Vite entry so the server-rendered sidebar is present while the
  // workspace has yet to read the address. A stale replaceState emits no hashchange.
  const start = Promise.withResolvers<void>();
  await page.route("**/assets/index-*.js", async (route) => {
    await start.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto("/#home", { waitUntil: "commit" });
    await expect(page.locator(".sidebar")).toBeAttached();
    await expect(page.locator("html")).not.toHaveAttribute("data-flowplan-ready", "1");
    await page.evaluate(async (id) => {
      const changed = new Promise<void>((resolve) => window.addEventListener("hashchange", () => resolve(), { once: true }));
      location.hash = `page=${id}`;
      await changed;
      history.replaceState(history.state, "", "#home");
    }, target.id);
    await expect(page).toHaveURL(/#home$/);
  } finally {
    start.resolve();
  }
  await expect(page.locator("html")).toHaveAttribute("data-flowplan-ready", "1", { timeout: 30_000 });
  await expect(page.locator(".page-title")).toHaveValue(title, { timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`#page=${target.id}`));
});
