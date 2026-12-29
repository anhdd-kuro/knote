import { test, expect } from "@playwright/test";

// A menu opens as its button is pressed. When it comes to lie under the
// resting pointer – a record's dialog grows while its content loads – the
// release of that press must not choose the entry there: a click on "⋯" ran
// "Drucken / PDF" (modules/ui/ui/menu-sheet.tsx). Moving to an entry with the
// button held and letting go still chooses it.
test("letting go of the click that opened a menu chooses nothing", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1440) < 768, "a menu is a sheet at the bottom there");
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const db = await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Menü ${Date.now()}`, kind: "database" });
  const row = await command({ action: "row.create", pageId: db.id, cells: { title: "Idee" } });
  await page.goto(`/#page=${db.id}&row=${row.id}`);
  const record = page.getByRole("dialog", { name: /^Eintrag „/ });
  await expect(record.getByLabel("Dokumentinhalt")).toBeVisible({ timeout: 30_000 });
  const more = record.getByRole("button", { name: "Weitere Aktionen" });
  const entry = page.getByRole("menuitem", { name: "In Seite umwandeln …", exact: true });
  const press = async () => {
    // At rest: the dialog no longer grows.
    await more.click({ trial: true });
    const box = (await more.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await expect(entry).toBeVisible();
    return at;
  };
  const dialog = page.getByRole("dialog", { name: "In Seite umwandeln" });

  const at = await press();
  // The menu moves so that the entry lies under the pointer.
  await entry.evaluate((el, { x, y }) => {
    const box = el.getBoundingClientRect(),
      menu = el.closest<HTMLElement>("[data-radix-popper-content-wrapper]")!;
    menu.style.translate = `${x - box.x - box.width / 2}px ${y - box.y - box.height / 2}px`;
  }, at);
  await expect.poll(() => entry.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), at)).toBe(true);
  await page.mouse.up();
  await expect(entry).toBeVisible();
  await expect(dialog).toHaveCount(0);
  // The next click chooses it.
  await page.mouse.down();
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Pressed, moved to the entry, let go (within 200 ms it still counts as the
  // click that opened the menu).
  await press();
  const pressed = await page.evaluate(() => performance.now());
  await entry.hover();
  await page.waitForFunction((start) => performance.now() - start > 250, pressed);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
});
