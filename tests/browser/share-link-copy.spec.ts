import { test, expect, type Page } from "@playwright/test";
import { allowClipboard, readClipboard } from "./engines";

// The link just made offers "Link kopieren" in words, apart from the page's
// internal link below. When the browser refuses the clipboard, the link
// stands in a calm notice, selected, to copy by hand – never in a red error.
const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";

async function shareDialog(page: Page, refuse: boolean) {
  if (refuse) {
    const cdp = await page.context().newCDPSession(page);
    const { browserContextId } = (await cdp.send("Target.getTargetInfo")).targetInfo;
    await cdp.send("Browser.setPermission", { origin, browserContextId, permission: { name: "clipboard-write" }, setting: "denied" });
  } else await allowClipboard(page, origin);
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async <Input extends { action: string }>(data: Input) => (await page.request.post("/api/command", { headers: { origin }, data })).json();
  await command({ action: "profile.onboarded" });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const { id } = await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Link ${Date.now()}` });
  await page.goto(`/#page=${id}`);
  await expect(page.locator("textarea.page-title")).toBeVisible({ timeout: 30_000 });
  if ((page.viewportSize()?.width ?? 1440) > 767) await page.locator(".topbar .share-button").click();
  else {
    await page.getByRole("button", { name: "Seitenaktionen" }).click();
    await page.getByRole("menuitem", { name: "Teilen", exact: true }).click();
  }
  return { id, dialog: page.getByRole("dialog", { name: "Seite teilen" }) };
}

test("a new link offers to copy it in words", async ({ page }) => {
  const { dialog } = await shareDialog(page, false);
  // "Erweitert" unfolds the links.
  await dialog.getByRole("button", { name: "Erweitert", exact: true }).click();
  await dialog.getByRole("button", { name: "Neuer Link" }).click();
  await dialog.getByLabel("Linkname").fill("Familie");
  await dialog.getByRole("button", { name: "Link erstellen" }).click();
  const copy = dialog.locator(".sh-link").locator(".confirm-button.primary");
  await expect(copy).toBeFocused();
  await expect(copy).toHaveText("Link kopieren");
  await copy.click();
  await expect(copy).toHaveText("Kopiert");
  expect(await readClipboard(page)).toMatch(/\/share\/[\w-]+$/);
  // The page's own address has another name.
  await expect(dialog.getByRole("button", { name: "Interner Link (nur Mitglieder)" })).toBeVisible();
});

test("a refused copy shows the link to select, not an error", async ({ page }) => {
  const { id, dialog } = await shareDialog(page, true);
  await dialog.getByRole("button", { name: "Interner Link (nur Mitglieder)" }).click();
  // In the phone's dialog, or as a message beside the desktop's popover.
  const notice = page.locator(".dialog-notice, .toast").filter({ hasText: "Kopieren ging nicht." });
  await expect(notice).toContainText("Kopieren ging nicht. Markiere den Link:");
  const field = notice.getByRole("textbox", { name: "Zum Kopieren" });
  await expect(field).toHaveValue(new RegExp(`#page=${id}$`));
  await expect(field).toBeFocused();
  expect(await field.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(await field.inputValue());
  await expect(dialog.locator(".error-alert:not(.dialog-notice)")).toHaveCount(0);
});
