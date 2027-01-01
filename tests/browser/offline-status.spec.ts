import { test, expect } from "@playwright/test";

// Offline shows as a small icon at the end of the top bar (#296), not as a
// banner over the page: a tap opens the explanation, Escape closes it, and
// it goes away once the connection is back. A drop of a moment (a tunnel)
// shows nothing (#1354, modules/offline/calm-offline.ts).
const origin = () => process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const shots = process.env.OFFLINE_SHOTS;

test("offline is a small icon in the top bar with the explanation on a tap", async ({ page, context }, info) => {
  await page.request.post("/api/auth/demo", { headers: { origin: origin() } });
  await page.request.post("/api/command", { headers: { origin: origin() }, data: { action: "profile.onboarded" } });
  // On a page the bar's own buttons stand right of the icon.
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const created = await page.request.post("/api/command", { headers: { origin: origin() }, data: { action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Verbindung ${Date.now()}` } });
  const { id } = await created.json();
  await page.goto(`/#page=${id}`);
  const topbar = page.locator(".topbar");
  await expect(topbar).toBeVisible({ timeout: 30_000 });
  // The server already shows the shell. Wait for the home route to hydrate
  // so the browser has installed the navigation and network listeners.
  await expect(page.locator(".route-pending")).toHaveCount(0, { timeout: 20_000 });
  const before = (await topbar.boundingBox())!.y;

  const icon = topbar.locator(".offline-status-button");
  // A second offline and back: no icon, no announcement.
  await context.setOffline(true);
  await page.waitForTimeout(1000);
  await context.setOffline(false);
  await page.waitForTimeout(3000);
  await expect(icon).toHaveCount(0);
  await expect(topbar.getByRole("status").filter({ hasText: /^Offline/ })).toHaveCount(0);

  await context.setOffline(true);
  // Not at once …
  await expect(icon).toHaveCount(0);
  // … but after a few seconds offline.
  await expect(icon).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  // One message for screen readers, not "Offline" and "Gespeichert" (#1990).
  await expect(topbar.getByRole("status").filter({ hasText: /^Offline/ })).toHaveText(["Offline – diese Seite ist gespeichert"]);
  await expect(topbar.locator(".save-status [aria-hidden=true]", { hasText: "Gespeichert" })).toHaveCount(1);
  // The page does not move down.
  expect((await topbar.boundingBox())!.y).toBe(before);
  await expect(icon).toHaveAccessibleName("Offline – Details");
  // On the right side of the bar, not in its middle.
  const bar = (await topbar.boundingBox())!, at = (await icon.boundingBox())!;
  expect(at.x + at.width / 2).toBeGreaterThan(bar.x + bar.width * 0.6);
  await icon.click();
  const note = page.locator(".offline-status-note");
  await expect(note).toContainText("Offline – du siehst den zuletzt gespeicherten Stand. Textänderungen werden später abgeglichen.");
  await expect(icon).toHaveAttribute("aria-expanded", "true");
  // Inside the window, also on a phone.
  const box = (await note.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (shots) await page.screenshot({ path: `${shots}/offline-status-${info.project.name}.png` });
  await page.keyboard.press("Escape");
  await expect(note).toHaveCount(0);

  await context.setOffline(false);
  await expect(icon).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator(".toast")).toContainText("Wieder online, alles übertragen.", { timeout: 15_000 });
});

// The workspace's HTML is there before its code. A connection that dropped
// right then used to replace everything with a message for good (modules/ui/page-code.ts,
// modules/platform/stale-copy.ts).
for (const lost of ["the workspace's code", "the page's own scripts"])
  test(`a connection that drops while loading ${lost} leaves a working workspace`, async ({ page, context }) => {
    await page.request.post("/api/auth/demo", { headers: { origin: origin() } });
    await page.request.post("/api/command", { headers: { origin: origin() }, data: { action: "profile.onboarded" } });
    // Vite loads the workspace through import(), not a script tag. Hold
    // that chunk or the initial client entry while the server HTML shows.
    const onDemand = lost === "the workspace's code";
    const script = onDemand ? /\/assets\/workspace-app-[\w-]{8}\.js(?:\?|$)/ : /\/assets\/index-[\w-]{8}\.js(?:\?|$)/;
    const held = Promise.withResolvers<void>();
    const drop = Promise.withResolvers<void>();
    const failed = page.waitForEvent("requestfailed", (request) => script.test(request.url()));
    await context.route(script, async (route) => {
      held.resolve();
      await drop.promise;
      await route.abort("internetdisconnected");
    }, { times: 1 });
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator(".topbar")).toBeVisible({ timeout: 30_000 });
    await held.promise;
    // Vite can preload the workspace while the initial scripts are still in flight.
    if (onDemand) await page.locator('html[data-flowplan-ready="1"]').waitFor();
    await context.setOffline(true);
    drop.resolve();
    await failed;
    if (onDemand) {
      await expect(page.locator(".app-error, #flowplan-stale")).toHaveCount(0);
      await expect(page.locator(".topbar")).toBeVisible();
    }
    await context.setOffline(false);
    // Its code came, without a tap: the search opens.
    await page.locator('html[data-flowplan-ready="1"]').waitFor();
    await expect(async () => {
      const search = page.locator(".command-palette");
      if (!(await search.isVisible())) await page.keyboard.press("ControlOrMeta+k");
      await expect(search).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.locator(".app-error, #flowplan-stale")).toHaveCount(0);
  });
