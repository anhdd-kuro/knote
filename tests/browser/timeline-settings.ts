import { expect, type Page } from "@playwright/test";

// Desktop opens a popover inside the grid. The phone sheet lives in a
// portal and makes the grid, including its settings button, inert.
const name = { name: "Timeline-Einstellungen", exact: true };
const panel = (page: Page) => page.getByRole("group", name);
const toggle = (page: Page) => page.getByRole("button", name).first();

export async function settings(page: Page) {
  const group = panel(page);
  if (!(await group.isVisible())) await toggle(page).click();
  await expect(group).toBeVisible();
  return group;
}

export async function closeSettings(page: Page) {
  const close = page.getByRole("dialog", name).getByRole("button", { name: "Schließen", exact: true });
  if (await close.isVisible()) await close.click();
  else await toggle(page).click();
  await expect(panel(page)).toHaveCount(0);
}
