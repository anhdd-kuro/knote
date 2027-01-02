import { z } from "zod";
import { createdResult } from "../helpers/created-result";
import { test, expect } from "@playwright/test";

declare global {
  interface Window { firstWide?: boolean }
}

// Normal or full width for readers of published pages (#2084,
// modules/shared/public-width.ts, modules/publishing/ui/public-width-toggle.tsx): a button beside
// the light/dark one. The page starts as its owner set it, the choice stays
// on the device for that publication and is there before the first paint;
// no button on phones, narrow windows and databases.
test("published pages: readers switch between normal and full width", async ({ page, browser }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const publish = async (title: string, kind: string) => {
    const { id } = createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `${title} ${info.project.name} ${Date.now()}`, kind }));
    await command({ action: "page.publish", pageId: id, enabled: true });
    return { id, token: z.string().parse((await (await page.request.get(`/api/pages/${id}`)).json()).page.public_token) };
  };
  const text = await publish("Breite", "document");

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const visitor = await context.newPage();
  visitor.on("pageerror", (e) => errors.push(e.message));
  // The width of <main> when its content starts to be there, before React.
  await visitor.addInitScript(() => {
    new MutationObserver((_, observer) => {
      const main = document.querySelector("main.public-page");
      if (!main?.querySelector("h1")) return;
      observer.disconnect();
      window.firstWide = main.classList.contains("public-wide");
    }).observe(document, { childList: true, subtree: true });
  });
  const first = () => visitor.evaluate(() => window.firstWide);
  const main = visitor.locator("main.public-page");
  const width = async () => (await main.boundingBox())!.width;
  const wider = visitor.getByRole("button", { name: "Volle Breite" });
  const normal = visitor.getByRole("button", { name: "Normale Breite" });

  await visitor.goto(`${origin}/share/${text.token}`);
  await expect(wider).toBeVisible();
  expect(await width()).toBeLessThan(900);
  await wider.click();
  await expect(normal).toBeVisible();
  expect(await width()).toBeGreaterThan(1300);
  // Kept on this device, without a cookie, and there from the start.
  await visitor.reload();
  await expect(normal).toBeVisible();
  expect(await first()).toBe(true);
  expect(await width()).toBeGreaterThan(1300);
  expect((await context.cookies()).filter((c) => /width/i.test(c.name))).toEqual([]);

  // Back to the owner's width: nothing is kept, the owner's setting counts.
  await normal.click();
  expect(await width()).toBeLessThan(900);
  expect(await visitor.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("flowplan-public-width")))).toEqual([]);
  await command({ action: "page.update", pageId: text.id, patch: { full_width: true } });
  await visitor.reload();
  await expect(normal).toBeVisible();
  expect(await width()).toBeGreaterThan(1300);
  await normal.click();
  await visitor.reload();
  await expect(wider).toBeVisible();
  expect(await first()).toBe(false);
  expect(await width()).toBeLessThan(900);

  // Without room beside the text there is nothing to choose.
  await visitor.setViewportSize({ width: 900, height: 900 });
  await expect(wider).toBeHidden();
  await visitor.setViewportSize({ width: 390, height: 844 });
  await expect(wider).toBeHidden();

  // A database always uses the window.
  await visitor.setViewportSize({ width: 1440, height: 900 });
  const table = await publish("Breite Datenbank", "database");
  await visitor.goto(`${origin}/share/${table.token}`);
  await expect(visitor.getByRole("button", { name: /^Farbschema/ })).toBeVisible();
  await expect(visitor.locator(".public-width-toggle")).toHaveCount(0);
  await context.close();
  for (const { id } of [text, table]) await command({ action: "page.delete", pageId: id });
  expect(errors).toEqual([]);
});
