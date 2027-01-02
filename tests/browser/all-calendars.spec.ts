import { test, expect, type Locator, type Page } from "@playwright/test";
import { createdResult } from "../helpers/created-result";
import { z } from "zod";
import { bootstrapId } from "../helpers/bootstrap-result";
import { switchOn } from "./workspace-modules";

// "Alle Kalender" (modules/screens/ui/all-calendars.tsx, #1738): opened from the
// sidebar's Meetings tab, the entries of every calendar and the meetings in
// one month or week, each calendar shown or hidden and that remembered, a
// click opens the record; on a phone the month with the chosen day's list.
// The clock is fixed on a Wednesday in 2031 and the requests are answered
// here (tests/all-calendars.test.ts checks the server) – nothing depends on
// today's date.
const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
test.use({ timezoneId: "Europe/Berlin" });
const TEAM = "00000000-0000-4000-8000-00000000ca01",
  HOME = "00000000-0000-4000-8000-00000000ca02",
  ROW = "00000000-0000-4000-8000-00000000ce01";
const askedSchema = z.object({ from: z.string(), to: z.string(), hidden: z.array(z.string()), zone: z.string() });
type Asked = z.output<typeof askedSchema>;
let restore: (() => Promise<void>) | null = null;
const plannedMeetings: string[] = [];
test.afterEach(async ({ page }) => {
  try {
    for (const meetingId of plannedMeetings.splice(0)) {
      const response = await page.request.post("/api/command", { headers: { origin }, data: { action: "scheduling.cancel", meetingId } });
      expect(response.ok(), await response.text()).toBe(true);
    }
  } finally {
    await restore?.();
    restore = null;
  }
});

async function start(page: Page, capped = false) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  await page.request.post("/api/command", { headers: { origin }, data: { action: "profile.onboarded" } });
  await page.request.post("/api/command", { headers: { origin }, data: { action: "profile.sidebarTabs", sidebarTabs: true } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  restore = await switchOn(page.request, bootstrapId(boot.workspace), ["scheduling"]);
  await page.clock.setFixedTime(new Date("2031-03-12T10:00:00+01:00"));
  const asked: Asked[] = [];
  const event = (id: string, pageId: string, title: string, start: string, end: string) => ({ id, pageId, rowId: ROW, title, start, end, timed: start.includes("T") });
  const events = [
    event("1", TEAM, "Kick-off", "2031-03-12T09:00:00Z", "2031-03-12T10:30:00Z"),
    event("2", TEAM, "Klausur", "2031-03-13", "2031-03-14"),
    event("3", HOME, "Zahnarzt", "2031-03-12T14:00:00Z", "2031-03-12T15:00:00Z"),
    event("4", HOME, "April-Termin", "2031-04-16", "2031-04-16"),
    event("5", TEAM, "Nachtschicht", "2031-03-11T21:00:00Z", "2031-03-12T05:00:00Z"),
    event("6", TEAM, "Jour fixe", "2031-03-11T09:00:00Z", "2031-03-11T09:45:00Z"),
  ];
  await page.route("**/api/home/calendars", (route) => {
    const body = askedSchema.parse(route.request().postDataJSON());
    asked.push(body);
    return route.fulfill({
      json: {
        from: body.from,
        to: body.to,
        calendars: [
          { id: TEAM, name: "Team" },
          { id: HOME, name: "Zuhause", color: "#ff9500" },
        ],
        events: events.filter((e) => !body.hidden.includes(e.pageId) && e.start.slice(0, 10) <= body.to && e.end.slice(0, 10) >= body.from),
        capped,
      },
    });
  });
  await page.route("**/api/scheduling/meetings?*", (route) =>
    route.fulfill({
      json: {
        meetings: [
          { id: "00000000-0000-4000-8000-00000000aa01", title: "Design-Review", start: Date.parse("2031-03-12T12:00:00Z"), end: Date.parse("2031-03-12T13:00:00Z"), timeZone: "Europe/Berlin", status: "scheduled", series: false, response: "accepted", organizer: true, people: 3, call: false, callRunning: false },
        ],
      },
    }),
  );
  return asked;
}

test("all calendars: month and week, one hidden and remembered, a click opens the record", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The phone has its own test below.");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const asked = await start(page);
  await page.goto("/#home");
  const sidebar = page.locator("aside.sidebar");
  await sidebar.getByRole("tab", { name: /^Meetings/ }).click();
  await sidebar.getByRole("link", { name: "Alle Kalender" }).click();
  await expect.poll(() => new URL(page.url()).hash).toBe("#calendars");
  const screen = page.locator(".all-calendars");
  await expect(screen.getByRole("heading", { name: "Alle Kalender", level: 1 })).toBeVisible();

  // The month's grid only, and everything on its day.
  const day = (date: string) => screen.locator(`.calendar-day[data-day="${date}"]`);
  await expect(day("2031-03-12").getByRole("button", { name: /Kick-off/ })).toBeVisible();
  await expect(day("2031-03-12").getByRole("button", { name: /Zahnarzt/ })).toBeVisible();
  await expect(day("2031-03-12").getByRole("button", { name: /Design-Review/ })).toBeVisible();
  await expect(day("2031-03-14").getByRole("button", { name: /Klausur/ })).toBeVisible();
  expect(asked[0]).toMatchObject({ from: "2031-02-24", to: "2031-04-06", hidden: [], zone: "Europe/Berlin" });
  // In its calendar's colour.
  await expect(day("2031-03-12").locator(".calendar-chip").filter({ hasText: "Zahnarzt" })).toHaveAttribute("style", /#ff9500/);
  // No entry changes here.
  await expect(screen.locator(".calendar-edit")).toHaveCount(0);
  await expect(screen.getByRole("button", { name: "Abonnieren" })).toHaveCount(0);

  // A calendar hidden: gone at once, not asked for again, and remembered.
  await screen.getByRole("checkbox", { name: "Zuhause" }).uncheck();
  await expect(screen.getByRole("button", { name: /Zahnarzt/ })).toHaveCount(0);
  await expect.poll(() => asked.at(-1)?.hidden).toEqual([HOME]);
  await screen.getByRole("checkbox", { name: "Meetings" }).uncheck();
  await expect(screen.getByRole("button", { name: /Design-Review/ })).toHaveCount(0);

  // The week: its seven days.
  await screen.getByLabel("Kalender: Ansicht", { exact: true }).selectOption("week");
  await expect(screen.locator(".calendar-hours-column")).toHaveCount(7);
  await expect(screen.locator(".calendar-time-event").filter({ hasText: "Kick-off" })).toBeVisible();
  await expect.poll(() => asked.at(-1)).toMatchObject({ from: "2031-03-10", to: "2031-03-16" });
  // Nothing to edit here, so the text has the whole card; in 45 minutes both
  // lines are there in full height.
  const text = await screen.locator(".calendar-time-event").filter({ hasText: "Jour fixe" }).evaluate((card) => {
    const edge = card.getBoundingClientRect();
    return [...card.querySelectorAll(".calendar-time-body > :is(strong, span)")].map((el) => ({ free: edge.right - el.getBoundingClientRect().right, inside: el.getBoundingClientRect().bottom <= edge.bottom + 0.5, cut: el.scrollHeight - el.clientHeight }));
  });
  expect(text).toHaveLength(2);
  for (const line of text) {
    expect(line.free, JSON.stringify(text)).toBeLessThan(12);
    expect(line.inside && line.cut <= 1, JSON.stringify(text)).toBe(true);
  }
  // The calendars' boxes are as large as every other.
  expect((await screen.getByRole("checkbox", { name: "Team" }).boundingBox())!.width).toBe(16);

  await page.reload();
  await expect(screen.locator(".calendar-hours-column")).toHaveCount(7);
  await expect(screen.getByRole("checkbox", { name: "Zuhause" })).not.toBeChecked();
  await expect(screen.getByRole("checkbox", { name: "Meetings" })).not.toBeChecked();
  await expect(screen.getByRole("checkbox", { name: "Team" })).toBeChecked();

  // A click opens the record.
  await screen.locator(".calendar-time-event").filter({ hasText: "Kick-off" }).locator(".calendar-time-body").click();
  await expect.poll(() => page.url()).toContain(`page=${TEAM}&row=${ROW}`);
  expect(errors).toEqual([]);
});

test("all calendars on a phone: the month with the chosen day's events, more than fit says so", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "The phone's month.");
  await start(page, true);
  await page.goto("/#calendars");
  const screen = page.locator(".all-calendars");
  // Today's list below the month; the calendars folded above it.
  const list = screen.getByRole("region", { name: /Einträge am 2031-03-12/ });
  await expect(list.getByRole("button", { name: /Nachtschicht/ })).toContainText("bis 06:00");
  await expect(list.getByRole("button", { name: /Kick-off/ })).toBeVisible();
  await expect(screen.getByRole("checkbox", { name: "Zuhause" })).toBeHidden();
  await expect(screen.getByText(/Es gibt mehr Termine, als hier Platz haben/)).toBeVisible();
  await screen.getByText(/4 von 4/).click();
  await screen.getByRole("checkbox", { name: "Team" }).uncheck();
  await expect(list.getByRole("button", { name: /Kick-off/ })).toHaveCount(0);
  await expect(list.getByRole("button", { name: /Zahnarzt/ })).toBeVisible();
  // Another day by a tap; nothing is wider than the screen.
  await screen.locator('.calendar-day[data-day="2031-03-13"] > button').first().click();
  await expect(screen.getByRole("region", { name: /2031-03-13/ })).toContainText("Keine Einträge an diesem Tag.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

// Planning from the calendar (#1901): the server stores each meeting in
// the demo workspace. Keep the submitted fields and cancel it after the test.
const meetingCommand = z.looseObject({ action: z.literal("scheduling.create"), allDay: z.boolean().optional() });
async function planned(page: Page, submit: Locator) {
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/command") && r.request().method() === "POST" && meetingCommand.safeParse(r.request().postDataJSON()).success,
  );
  await submit.click();
  const created = await response;
  expect(created.ok(), await created.text()).toBe(true);
  plannedMeetings.push(createdResult(await created.json()).id);
  return meetingCommand.parse(created.request().postDataJSON());
}

test("planning from all calendars: a double-click on a time, the + of a day", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The phone has its own test below.");
  await start(page);
  await page.goto("/#calendars");
  const screen = page.locator(".all-calendars");
  await screen.getByLabel("Kalender: Ansicht", { exact: true }).selectOption("week");
  const hour = screen.getByRole("button", { name: "Meeting am 2031-03-13 (Donnerstag) um 09:00 planen" });
  await hour.scrollIntoViewIfNeeded();
  // A single click does nothing; a double-click takes the half hour it is on.
  await hour.click({ position: { x: 60, y: 45 } });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await hour.dblclick({ position: { x: 60, y: 45 } });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("09:30");
  await dialog.getByLabel("Titel", { exact: true }).fill("Rückblick");
  const refreshed = page.waitForResponse("**/api/home/calendars");
  const body = await planned(page, dialog.getByRole("button", { name: "Planen", exact: true }));
  await expect(dialog).toHaveCount(0);
  expect(body).toMatchObject({ title: "Rückblick", start: "2031-03-13T09:30", duration: 30, timeZone: "Europe/Berlin" });
  expect(body.allDay).toBeUndefined();
  // Still in the calendar, which loads again.
  expect(new URL(page.url()).hash).toBe("#calendars");
  await refreshed;

  // The all-day row, the month and the overview: that day, all day.
  const plus = { name: "Meeting am 2031-03-14 (Freitag) planen" };
  await screen.locator(".calendar-all-day-label").and(screen.getByRole("button", plus)).click();
  await dialog.getByLabel("Titel", { exact: true }).fill("Teamtag");
  await dialog.getByRole("button", { name: "Weiter einrichten" }).click();
  await expect(dialog.getByRole("checkbox", { name: "Ganztägig" })).toBeChecked();
  await expect(dialog.getByLabel("Datum", { exact: true })).toHaveValue("2031-03-14");
  await expect(dialog.getByLabel("Beginn", { exact: true })).toHaveCount(0);
  // Its reminder (#1994): none unless chosen.
  for (let i = 0; i < 2; i++) await dialog.getByRole("button", { name: "Weiter", exact: true }).click();
  const reminder = dialog.getByRole("combobox", { name: "Erinnerung" });
  await expect(reminder).toHaveValue("0");
  await reminder.selectOption({ label: "Am Abend davor, 18:00" });
  const wholeDay = await planned(page, dialog.getByRole("button", { name: "Jetzt planen" }));
  await expect(dialog).toHaveCount(0);
  expect(wholeDay).toMatchObject({ title: "Teamtag", start: "2031-03-14T00:00", allDay: true, remindMin: 360 });
  for (const layout of ["month", "overview"]) {
    await screen.getByLabel("Kalender: Ansicht", { exact: true }).selectOption(layout);
    await screen.locator('[data-day="2031-03-14"]').hover();
    await screen.getByRole("button", plus).click();
    await expect(dialog.getByLabel("Titel", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  // Not on days long gone: the server would refuse them.
  await expect(screen.getByRole("button", { name: "Meeting am 2031-03-10 (Montag) planen" })).toHaveCount(0);
});

test("planning from all calendars on a phone: the + is there to tap", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "The phone's way.");
  await start(page);
  await page.goto("/#calendars");
  const screen = page.locator(".all-calendars");
  await expect(screen.getByRole("button", { name: "Meeting am 2031-03-12 (Mittwoch) planen" })).toBeVisible();
  await screen.getByRole("button", { name: "Kalenderoptionen", exact: true }).click();
  const options = page.getByRole("dialog", { name: "Kalenderoptionen" });
  await options.getByLabel("Kalender: Ansicht", { exact: true }).selectOption("overview");
  await options.getByRole("button", { name: "Schließen", exact: true }).click();
  const plus = screen.getByRole("button", { name: "Meeting am 2031-03-14 (Freitag) planen" });
  const box = (await plus.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await plus.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Titel", { exact: true }).fill("Teamtag");
  const body = await planned(page, dialog.getByRole("button", { name: "Planen", exact: true }));
  await expect(dialog).toHaveCount(0);
  expect(body).toMatchObject({ start: "2031-03-14T00:00", allDay: true });
});

test("without scheduled meetings there is nothing to plan with", async ({ page }) => {
  await start(page);
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const modules = async (change: { turnOn: string[] } | { turnOff: string[] }) => {
    const r = await page.request.post("/api/command", { headers: { origin }, data: { action: "workspace.modules", workspaceId: boot.workspace.id, ...change } });
    expect(r.ok(), await r.text()).toBe(true);
  };
  await modules({ turnOff: ["scheduling"] });
  try {
    await page.goto("/#calendars");
    const screen = page.locator(".all-calendars");
    await expect(screen.locator(".calendar-day").first()).toBeVisible();
    await expect(screen.getByRole("button", { name: /Kick-off/ }).first()).toBeVisible();
    await expect(screen.getByRole("button", { name: /^Meeting am .* planen$/ })).toHaveCount(0);
  } finally {
    // The state `start` left; afterEach restores the workspace's own.
    await modules({ turnOn: ["scheduling"] });
  }
});

// Calendars by iCal link and "Meine Aufgaben" (#1924).
test("all calendars: an iCal event opens read only, a task is ticked off and brought back", async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const ICAL = "00000000-0000-4000-8000-00000000ca05",
    BROKEN = "00000000-0000-4000-8000-00000000ca06",
    DOC = "00000000-0000-4000-8000-00000000da01";
  await page.request.post("/api/auth/demo", { headers: { origin } });
  await page.request.post("/api/command", { headers: { origin }, data: { action: "profile.onboarded" } });
  await page.clock.setFixedTime(new Date("2031-03-12T10:00:00+01:00"));
  let done = false;
  await page.route("**/api/home/calendars", (route) => {
    const body = askedSchema.parse(route.request().postDataJSON());
    return route.fulfill({
      json: {
        from: body.from,
        to: body.to,
        calendars: [
          { id: ICAL, name: "Proton", color: "#7950f2", kind: "ical" },
          { id: BROKEN, name: "Abfuhr", kind: "ical", state: "failed" },
        ],
        events: [],
        external: [{ calendar: ICAL, key: "k1", title: "Klavierstunde", start: "2031-03-12T15:00:00Z", end: "2031-03-12T16:00:00Z", timed: true }],
        tasks: done || body.hidden.includes("tasks") ? [] : [{ id: "t1", day: "2031-03-12", page: "Offsite", pageId: DOC, rowId: null, index: 0, text: "Raum buchen", canEdit: true }],
        capped: false,
      },
    });
  });
  const detailsRequest = z.looseObject({ calendar: z.string(), key: z.string(), day: z.string(), zone: z.string() });
  const opened: z.output<typeof detailsRequest>[] = [];
  await page.route("**/api/home/calendars/event", (route) => {
    opened.push(detailsRequest.parse(route.request().postDataJSON()));
    return route.fulfill({
      json: { title: "Klavierstunde", start: "2031-03-12T15:00:00Z", end: "2031-03-12T16:00:00Z", timed: true, calendar: "Proton", location: "Musikschule", description: "Noten <b>mitbringen</b><br>https://musik.example.org/absage" },
    });
  });
  const taskCommand = z.looseObject({ action: z.string() });
  const commands: z.output<typeof taskCommand>[] = [];
  await page.route("**/api/command", (route) => {
    const body = taskCommand.parse(route.request().postDataJSON());
    if (body.action !== "task.update" && body.action !== "tasks.batch.undo") return route.continue();
    commands.push(body);
    done = body.action === "task.update";
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/#calendars");
  const screen = page.locator(".all-calendars");
  const entries = phone ? screen.getByRole("region", { name: /Einträge am 2031-03-12/ }) : screen.locator('.calendar-day[data-day="2031-03-12"]');

  await entries.getByRole("button", { name: /Klavierstunde/ }).click();
  const dialog = page.getByRole("dialog", { name: "Klavierstunde" });
  await expect(dialog.getByText("Musikschule")).toBeVisible();
  // Text, never HTML; its link can be followed.
  await expect(dialog.getByText("Noten mitbringen")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "https://musik.example.org/absage" })).toHaveAttribute("rel", /noopener/);
  expect(opened[0]).toMatchObject({ calendar: ICAL, key: "k1", day: "2031-03-12", zone: "Europe/Berlin" });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // The calendar that does not answer says so in the list.
  if (phone) await screen.getByText(/3 von 3/).click();
  await expect(screen.getByText("Antwortet gerade nicht")).toBeVisible();
  await expect(screen.getByRole("checkbox", { name: "Meine Aufgaben" })).toBeChecked();
  if (phone) await screen.getByText(/3 von 3/).click();

  const box = entries.getByRole("checkbox", { name: "Raum buchen erledigt" });
  if (phone) expect((await entries.locator(".calendar-tick").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await box.check();
  await expect(entries.getByRole("button", { name: "Raum buchen" })).toHaveCount(0);
  await page.getByRole("button", { name: "Rückgängig" }).click();
  await expect(box).not.toBeChecked();
  const where = { pageId: DOC, rowId: null, index: 0, text: "Raum buchen" };
  expect(commands).toEqual([
    { action: "task.update", ...where, checked: true },
    { action: "tasks.batch.undo", undo: [{ kind: "task.update", ...where, status: "open" }] },
  ]);

  // Its text opens the document.
  await entries.getByRole("button", { name: "Raum buchen" }).click();
  await expect.poll(() => page.url()).toContain(`page=${DOC}`);
});
