import { createdResult } from "../helpers/created-result";
import { test, expect, type Page } from "@playwright/test";
import { toggleReadingMode } from "./page-top-bar";
import { freshSession } from "./fresh-session";

// The controls the whole app uses, with the keyboard and a screen reader
// (#2024): choice fields say the marked entry and take typed words, groups of
// choices move with the arrow keys, toggles and buttons say state and name.
const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
test.beforeEach(() => test.skip(test.info().project.name === "mobile", "Keyboard and top bar of the desktop"));

async function setup(page: Page) {
  await freshSession(page, origin);
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await command({ action: "workspace.create", name: "Tasten" });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const create = async (title: string) => createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title })).id;
  return { left: await create("Links"), right: await create("Rechts"), command };
}

test("icon dialog: tabs, colours, icons and the size with the keyboard", async ({ page }) => {
  const { left } = await setup(page);
  await page.goto(`/#page=${left}`);
  await page.getByTitle("Seitensymbol ändern").click();
  const dialog = page.getByRole("dialog", { name: "Seitensymbol" });
  // The arrow keys only move here, Enter opens.
  await dialog.getByRole("tab", { name: "Emoji", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  const icons = dialog.getByRole("tab", { name: "Symbole", exact: true });
  await expect(icons).toBeFocused();
  await expect(icons).toHaveAttribute("aria-selected", "false");
  await page.keyboard.press("Enter");
  await expect(icons).toHaveAttribute("aria-selected", "true");

  // Colours: one Tab stop, an arrow key chooses.
  const colours = dialog.getByRole("radiogroup", { name: "Symbolfarbe" });
  await expect(colours.locator('[tabindex="0"]')).toHaveCount(1);
  await colours.getByRole("radio", { name: "Farbe Rot" }).click();
  await page.keyboard.press("ArrowRight");
  await expect(colours.getByRole("radio", { name: "Farbe Pink" })).toBeFocused();
  await expect(colours.getByRole("radio", { name: "Farbe Pink" })).toHaveAttribute("aria-checked", "true");

  const grid = dialog.getByRole("listbox", { name: "Symbole" });
  await expect(grid.locator('[tabindex="0"]')).toHaveCount(1);
  await grid.getByRole("option").first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(grid.getByRole("option").nth(1)).toBeFocused();

  // The choice field: what is marked is said, typed letters form a word. The
  // mouse still rests where the list opens.
  await dialog.getByLabel("Symbolgröße").focus();
  await page.keyboard.press("ArrowDown");
  const said = page.locator("span[aria-live]:has(+ .fp-select-list)");
  await expect(said).toHaveText("Standard, 1 von 3");
  await page.keyboard.press("ArrowDown");
  await expect(said).toHaveText("Klein");
  await page.keyboard.type("gr");
  await expect(said).toHaveText("Groß");
  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("Symbolgröße")).toHaveValue("large");

  // Uploading: a button the keyboard reaches.
  await dialog.getByRole("tab", { name: "Bild", exact: true }).click();
  const upload = dialog.getByRole("button", { name: "Bild hochladen", exact: true });
  await upload.focus();
  await expect(upload).toBeFocused();
  await Promise.all([page.waitForEvent("filechooser"), upload.press("Enter")]);
});

test("states and names: navigation, top bar and split view", async ({ page }) => {
  const { left, right, command } = await setup(page);
  // The comments button appears when the page has an open discussion.
  await command({ action: "comment.create", pageId: left, body: "Frage" });
  await page.goto(`/?split=${right}#page=${left}`);
  await expect(page.locator(".split-pane [role=tabpanel]")).toHaveAccessibleName(/Rechts/);

  await page.goto(`/#page=${left}`);
  const bar = page.locator(".topbar");
  const star = bar.getByRole("button", { name: "Favorit", exact: true });
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sidebar .favorite-nav", { hasText: "Links" })).toHaveAttribute("aria-current", "page");
  await expect(bar.locator(".comments-button")).toHaveAttribute("aria-expanded", "false");
  // The name changes, so there is no pressed state besides.
  await toggleReadingMode(page);
  await expect(bar.locator(".read-mode-toggle")).toHaveAccessibleName("Bearbeiten");
  await expect(bar.locator(".read-mode-toggle")).not.toHaveAttribute("aria-pressed");
  await bar.locator(".read-mode-toggle").click();

  // Desktop Inbox opens beside the current document. The bell announces
  // the panel state while the favorite remains the current page.
  await page.goto("/#inbox");
  const inbox = page.locator(".sidebar").getByRole("button", { name: /^Posteingang/ });
  const current = page.locator('.sidebar [aria-current="page"]');
  await expect(inbox).toHaveAttribute("aria-expanded", "true");
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAccessibleName("Links");
  await page.getByRole("button", { name: "Posteingang schließen" }).click();
  await expect(inbox).toHaveAttribute("aria-expanded", "false");
  await expect(current).toHaveAccessibleName("Links");
});

test("the type filter menu moves with the arrow keys and announces the chosen type", async ({ page }) => {
  const { left } = await setup(page);
  await page.goto(`/#page=${left}`);
  await expect(page.getByLabel("Dokumentinhalt", { exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const filters = page.getByRole("group", { name: "Suchergebnisse filtern" });
  await filters.getByRole("button", { name: "Filter hinzufügen" }).click();
  await page.getByRole("menuitem", { name: "Typ", exact: true }).press("ArrowRight");
  const all = page.getByRole("menuitemradio", { name: "Alles", exact: true });
  const documents = page.getByRole("menuitemradio", { name: "Dokumente", exact: true });
  await expect(all).toHaveAttribute("aria-checked", "true");
  await all.press("ArrowDown");
  await expect(documents).toBeFocused();
  await page.keyboard.press("Enter");
  await filters.getByRole("button", { name: "Typ", exact: true }).click();
  await expect(documents).toHaveAttribute("aria-checked", "true");
  await expect(all).toHaveAttribute("aria-checked", "false");
});
