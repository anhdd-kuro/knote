import { test, expect, type Page } from "@playwright/test";

test.use({ timezoneId: "UTC" });

// The calendar's list of records without a date is drawn in steps of 100:
// thousands of them were drawn again on every change of the month.

type Entry = { id: string; cells: { title?: string; start?: string } };

async function fixture(page: Page, name: string, undated: number) {
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const command = async <Input extends { action: string }>(data: Input) => {
    const r = await page.request.post("/api/command", { headers: { origin }, data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  const pageId: string = (await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, kind: "database", title: `${name} ${Date.now()}` })).id;
  const read = async () => (await page.request.get(`/api/pages/${pageId}`)).json();
  await command({
    action: "database.update",
    pageId,
    version: (await read()).database.version,
    fields: [
      { id: "title", name: "Name", type: "text" },
      { id: "start", name: "Beginn", type: "date", noTime: true },
    ],
    views: [{ id: "calendar", name: "Kalender", type: "calendar", filters: [], sorts: [], dateField: "start", calendar: { mode: "month", timeZone: "UTC" } }],
  });
  // The 15th is in the month's grid on every day of the year.
  const day = `${new Date().toISOString().slice(0, 7)}-15`;
  await command({ action: "row.create", pageId, cells: { title: "Abnahme", start: day } });
  for (let i = 1; i <= undated; i++) await command({ action: "row.create", pageId, cells: { title: `Offen ${String(i).padStart(3, "0")}` } });
  const start = async (title: string) => ((await read()).rows as Entry[]).find((r) => r.cells.title === title)?.cells.start || "";
  const calendar = page.getByRole("region", { name: "Kalender", exact: true });
  const list = calendar.locator(".undated");
  return { pageId, day, start, calendar, list, entries: list.locator(".calendar-unscheduled"), more: list.getByRole("button", { name: /^Weitere / }), cleanup: () => command({ action: "page.delete", pageId }) };
}

// The dated entry dragged by the mouse onto the list of records without a
// date, or onto the drop zone in the place of an empty one.
async function dropOnList(page: Page, f: Awaited<ReturnType<typeof fixture>>, over = async () => {}) {
  const chip = f.calendar.locator(`.calendar-day[data-day="${f.day}"] .calendar-event`).filter({ hasText: "Abnahme" });
  await chip.scrollIntoViewIfNeeded();
  const c = (await chip.boundingBox())!;
  await page.mouse.move(c.x + 10, c.y + c.height / 2);
  await page.mouse.down();
  await page.mouse.move(c.x + 40, c.y + 40, { steps: 4 });
  await expect(f.list).toHaveClass(/is-unschedule-target/);
  await f.list.locator(".calendar-unschedule-hint").scrollIntoViewIfNeeded();
  const hint = (await f.list.locator(".calendar-unschedule-hint").boundingBox())!;
  await page.mouse.move(hint.x + hint.width / 2, hint.y + hint.height / 2, { steps: 8 });
  await expect(f.list).toHaveClass(/is-unschedule-over/);
  await over();
  await page.mouse.up();
}

test("records without a date show in steps of 100, by keyboard too, and stay shown in another month", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "Same logic on phones; their date sheet is below.");
  const f = await fixture(page, "Schritte", 230);
  try {
    await page.goto(`/#page=${f.pageId}`);
    await expect(f.entries).toHaveCount(100, { timeout: 20_000 });
    await expect(f.more).toHaveText("Weitere 100 von 130 anzeigen");
    // Scrolling to the button draws nothing more: the list would grow back.
    await f.more.scrollIntoViewIfNeeded();
    await expect(f.entries).toHaveCount(100);
    await f.more.focus();
    await page.keyboard.press("Enter");
    await expect(f.entries).toHaveCount(200);
    await expect(f.more).toHaveText("Weitere 30 von 30 anzeigen");
    await expect(f.more).toBeFocused();
    // The number shown outlasts a change of the month.
    const month = f.calendar.locator(".calendar-title"),
      before = await month.textContent();
    await f.calendar.getByRole("button", { name: "Nächster Zeitraum" }).click();
    await expect(month).not.toHaveText(before!);
    await expect(f.entries).toHaveCount(200);
    // The last step takes the button away: the focus goes to its first record.
    await f.more.focus();
    await page.keyboard.press("Enter");
    await expect(f.entries).toHaveCount(230);
    await expect(f.more).toHaveCount(0);
    await expect(f.entries.nth(200).getByRole("button", { name: "Offen 201", exact: true })).toBeFocused();
    // The search covers the records that are not drawn.
    await page.reload();
    await expect(f.entries).toHaveCount(100, { timeout: 20_000 });
    await page.locator("button.toolbar-chip", { hasText: "Suchen" }).click();
    await page.getByLabel("Datenbank durchsuchen").fill("Offen 2");
    await expect(f.entries).toHaveCount(31);
    await expect(f.entries.last()).toContainText("Offen 230");
    await expect(f.more).toHaveCount(0);
    // 131 of the 230 names hold a 1: the button counts the matches alone.
    await page.getByLabel("Datenbank durchsuchen").fill("1");
    await expect(f.entries).toHaveCount(100);
    await expect(f.more).toHaveText("Weitere 31 von 31 anzeigen");
    await f.more.click();
    await expect(f.entries).toHaveCount(131);
    await expect(f.more).toHaveCount(0);
  } finally {
    await f.cleanup();
  }
});

test("an entry dropped on the long list loses its date, and Rückgängig restores it", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "Mouse gesture; phones use the date dialog.");
  const f = await fixture(page, "Ablegen", 130);
  try {
    await page.goto(`/#page=${f.pageId}`);
    await expect(f.more).toHaveText("Weitere 30 von 30 anzeigen", { timeout: 20_000 });
    await dropOnList(page, f);
    await expect.poll(() => f.start("Abnahme")).toBe("");
    await expect(f.entries).toHaveCount(100);
    await expect(f.more).toHaveText("Weitere 31 von 31 anzeigen");
    await page.locator(".toast").getByRole("button", { name: "Rückgängig" }).click();
    await expect.poll(() => f.start("Abnahme")).toBe(f.day);
    await expect(f.more).toHaveText("Weitere 30 von 30 anzeigen");
  } finally {
    await f.cleanup();
  }
});

test("exactly 100 records without a date are all drawn, without a button", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "Same logic on phones.");
  const f = await fixture(page, "Hundert", 100);
  try {
    await page.goto(`/#page=${f.pageId}`);
    await expect(f.entries).toHaveCount(100, { timeout: 20_000 });
    await expect(f.entries.last()).toContainText("Offen 100");
    await expect(f.more).toHaveCount(0);
  } finally {
    await f.cleanup();
  }
});

test("without such a record there is no list, only a drop zone while an entry is dragged", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "Mouse gesture; phones use the date dialog.");
  const f = await fixture(page, "Leer", 0);
  try {
    await page.goto(`/#page=${f.pageId}`);
    await expect(f.calendar.locator(".calendar-event").filter({ hasText: "Abnahme" })).toBeVisible({ timeout: 20_000 });
    await expect(f.list).toHaveCount(0);
    await dropOnList(page, f, async () => {
      await expect(f.list).toHaveClass(/calendar-unschedule-zone/);
      await expect(f.entries).toHaveCount(0);
      await expect(f.more).toHaveCount(0);
    });
    await expect.poll(() => f.start("Abnahme")).toBe("");
    await expect(f.entries).toHaveCount(1);
    await expect(f.entries).toContainText("Abnahme");
    await expect(f.more).toHaveCount(0);
    await page.locator(".toast").getByRole("button", { name: "Rückgängig" }).click();
    await expect.poll(() => f.start("Abnahme")).toBe(f.day);
    await expect(f.list).toHaveCount(0);
  } finally {
    await f.cleanup();
  }
});

test("Termin festlegen on a record of the second step dates that record", async ({ page }, info) => {
  const f = await fixture(page, "Festlegen", 101);
  try {
    await page.goto(`/#page=${f.pageId}`);
    await expect(f.more).toHaveText("Weitere 1 von 1 anzeigen", { timeout: 20_000 });
    if (info.project.name === "mobile") expect((await f.more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await f.more.click();
    await expect(f.entries).toHaveCount(101);
    await f.entries.nth(100).getByRole("button", { name: "Termin für Offen 101 bearbeiten", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Termin bearbeiten", exact: true });
    await dialog.getByLabel("Beginn", { exact: true }).fill(f.day);
    await dialog.getByRole("button", { name: "Termin speichern", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await f.start("Offen 101")).toBe(f.day);
    // A hundred are left: all of them drawn, and no button.
    await expect(f.entries).toHaveCount(100);
    await expect(f.more).toHaveCount(0);
  } finally {
    await f.cleanup();
  }
});

test("readers show more of the records without a date, without the date buttons", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "Same logic on phones.");
  const f = await fixture(page, "Lesen", 130);
  try {
    await page.route(`**/api/pages/${f.pageId}*`, async (route) => {
      const headers = { ...route.request().headers() };
      delete headers["if-none-match"];
      const response = await route.fetch({ headers });
      await route.fulfill({ response, status: 200, json: { ...(await response.json()), role: "viewer" } });
    });
    await page.goto(`/#page=${f.pageId}`);
    await expect(f.more).toHaveText("Weitere 30 von 30 anzeigen", { timeout: 20_000 });
    await f.more.click();
    await expect(f.entries).toHaveCount(130);
    await expect(f.list.getByRole("button", { name: /^Termin für / })).toHaveCount(0);
  } finally {
    await f.cleanup();
  }
});
