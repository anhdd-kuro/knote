import { z } from "zod";
import { freshSession } from "./fresh-session";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import type { JsonValue } from "../../modules/shared/json-value";

// Themes (docs/specs/themes.md): a person applies the built-in "Lagune"
// under Darstellung → Themes – its colours come with the page itself
// (rendered on the server, no flash) while the sidebar and the top bar stay
// K-Note's – and switches back to the workspace's (K-Note's) look. A test
// server may sign every test in as the same person, so the test puts the
// default back.
const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
async function command(page: Page, data: Record<string, JsonValue | undefined>) {
  const r = await page.request.post("/api/command", { headers: { origin }, data });
  expect(r.ok(), await r.text()).toBe(true);
  return r.json();
}
const rootVar = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

test.afterEach(async ({ page }) => {
  const answer = await page.request.get("/api/bootstrap");
  if (!answer.ok()) return;
  const boot = await answer.json();
  await page.request.post("/api/command", { headers: { origin }, data: { action: "theme.choose", workspaceId: boot.workspace.id, themeId: null } });
});

test("apply a theme in the settings, see it on the next page load, switch back", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.request.post("/api/auth/demo", { headers: { origin } });
  await command(page, { action: "profile.onboarded" });
  await page.goto("/#settings/appearance/theme-gallery");
  const lagoon = page.locator('.theme-card[data-theme-id="lagoon"]');
  await lagoon.getByRole("button", { name: "Verwenden" }).click({ timeout: 30_000 });
  await expect.poll(() => rootVar(page, "--sidebar")).toBe("#f7f8fc");
  await expect.poll(() => rootVar(page, "--text")).toBe("#333333");
  await expect(page.locator("html")).toHaveAttribute("data-theme-bg-dark", "#1a202c");
  await expect(lagoon).toHaveClass(/active/);

  // Printed (also from the dark mode) the page keeps the print palette.
  await page.emulateMedia({ media: "print", colorScheme: "dark" });
  await expect.poll(() => rootVar(page, "--text")).toMatch(/^#111(111)?$/);
  await page.emulateMedia({ media: "screen", colorScheme: "light" });

  // Rendered with the page: the variables are in the HTML.
  const html = await (await page.request.get("/")).text();
  expect(html).toContain("--sidebar:#f7f8fc");

  // Back to the workspace's theme (K-Note): nothing of the theme stays.
  await page.getByLabel("Dein Theme").selectOption("");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme-bg-dark");
  await expect.poll(() => rootVar(page, "--sidebar")).toBe("#f8f8f7");
  await expect(page.locator("style[data-ui-theme]")).toHaveCount(0);
});

test("a theme changes sizes and the toolbar's default, not K-Note's layout", async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  await page.emulateMedia({ colorScheme: "light" });
  // A saved toolbar preference wins over the theme. The shared demo
  // account has already used the editor in other specs.
  await freshSession(page, origin);
  await command(page, { action: "workspace.create", name: "Themes" });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  await command(page, { action: "theme.choose", workspaceId: boot.workspace.id, themeId: "lagoon" });
  // A title like no other spec's: "Verwandte Seiten" with similar ones would
  // take the room below the text.
  const title = randomUUID().slice(0, 8);
  const doc = z.object({ id: z.string() }).parse(await command(page, { action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title, kind: "document" }));
  await page.goto(`/#page=${doc.id}`);
  const editor = page.getByLabel("Dokumentinhalt", { exact: true });
  await editor.waitFor({ timeout: 30_000 });

  if (!phone) {
    // K-Note's own sidebar and top bar, whatever switches the theme brings.
    await expect(page.locator("aside.sidebar .sidebar-toolbar")).toBeVisible();
    await expect(page.locator(".topbar")).toBeVisible();
    // The formatting toolbar: on demand (the theme's default for someone who never chose).
    await expect(page.locator(".editor-toolbar")).toHaveCount(0);
  }
  // The theme's page title: 32 px / 600 on wide windows.
  if (!phone && (page.viewportSize()?.width ?? 0) > 1200) {
    const title = page.getByRole("textbox", { name: "Seitentitel", exact: true });
    await expect.poll(() => title.evaluate((el) => getComputedStyle(el).fontWeight)).toBe("600");
    await expect.poll(() => title.evaluate((el) => getComputedStyle(el).fontSize)).toBe("32px");
  }
});

test("the theme editor's preview shows a whole window scaled to its column", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.request.post("/api/auth/demo", { headers: { origin } });
  await command(page, { action: "profile.onboarded" });
  await page.goto("/#settings/appearance/theme-gallery");
  await page.locator('.theme-card[data-theme-id="clear"]').getByRole("button", { name: "Klar duplizieren und bearbeiten" }).click({ timeout: 30_000 });
  const pane = page.locator(".theme-editor .theme-preview-pane").first();
  await pane.waitFor();
  // The chosen corners are told, not only shown (#2024).
  const corners = page.getByRole("group", { name: "Ecken" });
  await corners.getByRole("button", { name: "Rund", exact: true }).click();
  await expect(corners.getByRole("button", { pressed: true })).toHaveText(["Rund"]);
  // The window keeps its proportions (1024 × 640) and fills the pane's width.
  await expect
    .poll(async () => {
      const p = (await pane.boundingBox())!;
      const app = (await pane.locator(".theme-preview-app").boundingBox())!;
      return Math.abs(app.width - p.width) < 3 && Math.abs(app.height - p.height) < 3 && Math.abs(p.height / p.width - 0.625) < 0.01;
    })
    .toBe(true);
  // The open page's row is grey as in the app, not in the accent.
  await expect.poll(() => pane.locator(".theme-preview-row.selected").evaluate((el) => getComputedStyle(el).color)).toBe("rgb(37, 37, 34)");
  // The title sits on one line, as in the app.
  const title = pane.locator(".theme-preview-title");
  expect(await title.evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).fontSize))).toBeLessThan(1.5);
});

// "Wie der Arbeitsbereich" (#1882): an own theme with the typeface the
// workspace uploaded, in the preview, in the app and in the page as the
// server renders it; the theme follows when the workspace changes its face.
test("an own theme keeps the workspace's uploaded typeface", async ({ page }) => {
  test.skip(!process.env.FLOWPLAN_DATA_DIR, "Braucht den Datenordner des Testservers.");
  await page.request.post("/api/auth/demo", { headers: { origin } });
  await command(page, { action: "profile.onboarded" });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const workspaceId: string = boot.workspace.id;
  // The demo account may not upload: the face goes in as a row.
  const face = randomUUID();
  const db = new DatabaseSync(join(process.env.FLOWPLAN_DATA_DIR!, "flowplan.sqlite"));
  db.exec("PRAGMA busy_timeout=5000;");
  db.prepare("INSERT INTO workspace_fonts(id,workspace_id,name,mime,format,variable,data,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(face, workspaceId, "Hausschrift", "font/woff2", "woff2", 1, readFileSync(join("public", "fonts", "theme", "lora-latin-wght-normal.woff2")), boot.user.id, Date.now());
  let mine = "";
  try {
    await command(page, { action: "workspace.theme", workspaceId, theme: { fonts: { ui: `custom:${face}` } } });
    await page.goto("/#settings/appearance/theme-gallery");
    await page.locator('.theme-card[data-theme-id="clear"]').getByRole("button", { name: "Klar duplizieren und bearbeiten" }).click({ timeout: 30_000 });
    const editor = page.locator(".theme-editor");
    const paneFont = () => editor.locator(".theme-preview-pane").first().evaluate((el) => getComputedStyle(el).fontFamily);
    // The copy starts with Clear's system face, also while the app shows the uploaded one.
    await expect.poll(paneFont).toMatch(/^system-ui/);
    const ui = editor.locator("fieldset").filter({ has: page.locator("legend", { hasText: "Schriften" }) }).locator("select").first();
    await expect(ui.locator('option[value="workspace"]')).toHaveText("Wie der Arbeitsbereich (Hausschrift)");
    await ui.selectOption("workspace");
    await expect.poll(paneFont).toContain(`wsf-${face}`);
    // The long choice stays inside its box on a narrow phone.
    const size = page.viewportSize()!;
    // (On the desktop K-Note shows the settings as a dialog of two columns.)
    if (size.width < 700) {
      await page.setViewportSize({ width: 320, height: size.height });
      await expect.poll(() => editor.locator(".theme-editor-controls").evaluate((el) => [...el.querySelectorAll("fieldset, select")].every((x) => x.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1))).toBe(true);
      await page.setViewportSize(size);
    }
    await editor.getByRole("button", { name: "Speichern und anwenden" }).click();
    await expect(editor).toHaveCount(0);
    await expect.poll(() => rootVar(page, "--bg")).toMatch(/^#(ffffff|202020)$/);
    await expect.poll(() => rootVar(page, "--font-ui")).toContain(`wsf-${face}`);
    const now = await (await page.request.get("/api/bootstrap")).json();
    mine = now.uiTheme.id;
    expect(now.uiTheme.source).toBe("person");

    // Rendered with the page, and the browser loads the face.
    const html = await (await page.request.get("/")).text();
    expect(html).toContain(`/api/workspace-fonts/${face}`);
    await page.reload();
    await expect.poll(() => page.evaluate((name) => [...document.fonts].some((f) => f.family.includes(name) && f.status === "loaded"), `wsf-${face}`), { timeout: 30_000 }).toBe(true);

    // The workspace takes another face: the theme follows.
    await command(page, { action: "workspace.theme", workspaceId, theme: { fonts: { ui: "work-sans" } } });
    await page.reload();
    await expect.poll(() => rootVar(page, "--font-ui"), { timeout: 30_000 }).toContain("Work Sans");
  } finally {
    await page.request.post("/api/command", { headers: { origin }, data: { action: "theme.choose", workspaceId, themeId: null } });
    if (mine) await page.request.post("/api/command", { headers: { origin }, data: { action: "theme.delete", id: mine } });
    await page.request.post("/api/command", { headers: { origin }, data: { action: "workspace.theme", workspaceId, theme: null } });
    db.prepare("DELETE FROM workspace_fonts WHERE id=?").run(face);
    db.close();
  }
});
