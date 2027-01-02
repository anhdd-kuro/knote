import { test, expect, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { JsonMembers } from "../../modules/shared/json-value";
import { nextFrame } from "./frame-signals";
import { menuLevel, searchPageMenu } from "./page-top-bar";
import { viewTabs } from "./database-controls";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const COUNT = 1200;
const BOUND = 200;
const name = (n: number) => `Zeile ${String(n).padStart(4, "0")}`;
const LONG = " mit einem Titel, der auf dem Handy und in der schmalen Spalte über mehrere Zeilen geht".repeat(2);
const AREAS = ["Nord", "Süd", "West"];

const created = z.object({ id: z.string() });
const stored = z.object({
  database: z.object({ version: z.number(), views: z.array(z.object({ id: z.string(), rowOrder: z.array(z.string()).optional() })) }),
  rows: z.array(z.object({ id: z.string(), version: z.number(), cells: z.object({ title: z.string() }).catchall(z.unknown()) })),
});
async function start(page: Page) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async (data: JsonMembers) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data, timeout: 60_000 });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await command({ action: "profile.onboarded" });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("flowplan-app-promo", "1");
    } catch {}
  });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const read = async (id: string) => stored.parse(await (await page.request.get(`/api/pages/${id}`)).json());
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const database = async (title: string, view: JsonMembers, { count = COUNT, done = () => false, long = () => false, text = LONG, areas = AREAS }: { count?: number; done?: (n: number) => boolean; long?: (n: number) => boolean; text?: string; areas?: string[] } = {}) => {
    const { id } = created.parse(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, kind: "database", title: `${title} ${Date.now()}` }));
    await command({
      action: "database.update",
      pageId: id,
      version: (await read(id)).database.version,
      fields: [
        { id: "title", name: "Name", type: "text" },
        { id: "done", name: "Erledigt", type: "checkbox" },
        { id: "area", name: "Bereich", type: "select", options: areas },
        { id: "qty", name: "Menge", type: "text" },
      ],
      views: [{ id: "view", name: "Ansicht", filters: [], sorts: [], ...view }],
    });
    await command({
      action: "rows.import",
      pageId: id,
      rows: Array.from({ length: count }, (_, i) => ({
        title: name(i + 1) + (long(i + 1) ? text : ""),
        done: done(i + 1),
        area: areas[Math.floor((i * areas.length) / count)],
        qty: i % 4 ? "" : `${i} Stück`,
      })),
    });
    return id;
  };
  return { page, command, read, database, errors };
}
type App = Awaited<ReturnType<typeof start>>;

const CHECK = ".checklist-item";
const SPRINT = ".sprint-rows li:not(.virtual-spacer)";
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const numberOf = async (row: Locator) => Number((await row.textContent())!.match(/Zeile (\d{4})/)![1]);
const row = (page: Page, rows: string, n: number) => page.locator(rows).filter({ hasText: name(n) });
async function open(page: Page, id: string, rows: string) {
  await page.goto(`/#page=${id}`);
  await expect(page.locator(rows).first()).toBeVisible({ timeout: 30_000 });
}
const scrollPane = (page: Page, to: "start" | "end") =>
  page.locator(".main-scroll").evaluate((el, where) => {
    el.scrollTop = where === "end" ? el.scrollHeight : 0;
  }, to);
async function scrollToRow(page: Page, rows: string, n: number) {
  const aim = async () => {
    await page.evaluate(
      ({ rows, n }) => {
        const main = document.querySelector<HTMLElement>(".main-scroll")!;
        const pane = main.getBoundingClientRect();
        const drawn = [...document.querySelectorAll<HTMLElement>(rows)].map((el) => ({ n: Number(el.textContent!.match(/Zeile (\d{4})/)?.[1]), box: el.getBoundingClientRect() })).filter((r) => !Number.isNaN(r.n));
        const there = drawn.find((r) => r.n === n);
        const away = ({ box }: { box: DOMRect }) => Math.abs(box.top - pane.top - pane.height / 2);
        const near = there ?? drawn.reduce((a, b) => (away(b) < away(a) ? b : a));
        const height = drawn.reduce((sum, r) => sum + r.box.height, 0) / drawn.length;
        main.scrollTop += near.box.top + (n - near.n) * height - (pane.top + pane.height / 2);
      },
      { rows, n },
    );
    await frames(page);
    await expect(row(page, rows, n)).toBeInViewport({ timeout: 300 });
  };
  await expect(async () => {
    await aim();
    await aim();
  }).toPass({ timeout: 20_000 });
}
async function drawn(page: Page, rows: string, part: "whole" | "visible") {
  if (part === "whole") return expect(page.locator(".virtual-spacer")).toHaveCount(0);
  await expect(page.locator(".virtual-spacer").first()).toBeAttached();
  await expect.poll(() => page.locator(rows).count()).toBeLessThan(BOUND);
}
const opened = z.object({ database: z.object({ version: z.number(), fields: z.array(z.json()), views: z.array(z.object({ id: z.string() }).catchall(z.json())) }) });
async function change(app: App, id: string, view: JsonMembers | { groupBy: undefined }, which = "view") {
  const seen = app.page.waitForResponse((r) => r.request().method() === "GET" && r.url().includes(id) && r.ok() && r.request().resourceType() === "fetch");
  const { database } = opened.parse(await (await app.page.request.get(`/api/pages/${id}`)).json());
  await app.command({ action: "database.update", pageId: id, version: database.version, fields: database.fields, views: database.views.map((v) => (v.id === which ? { ...v, ...view } : v)) } as JsonMembers);
  await (await seen).finished();
}
const only = (areas: string[]) => ({ filters: AREAS.filter((a) => !areas.includes(a)).map((value) => ({ field: "area", op: "neq", value })) });
async function reachEnd(page: Page, last: Locator) {
  await expect(async () => {
    await scrollPane(page, "end");
    await expect(last).toBeInViewport({ timeout: 300 });
  }).toPass({ timeout: 20_000 });
}

test("a long grouped checklist: few lines drawn, all of them reached, ticked and added to", async ({ page }) => {
  const app = await start(page);
  const id = await app.database("Lang", { type: "checklist", groupBy: "area", checklist: { meta: ["qty"] } }, { long: (n) => n % 3 === 0 });
  await open(page, id, CHECK);
  const list = page.getByRole("region", { name: "Checkliste" });
  await expect(list.getByText("1200 offen · 0 erledigt")).toBeVisible();
  await expect(list.locator(".checklist-group-header")).toHaveCount(3);
  await expect(list.locator(".checklist-group-count")).toHaveText(["400", "400", "400"]);
  await expect(list.locator(".checklist-add")).toHaveCount(3);
  expect(await page.locator(CHECK).count()).toBeLessThan(BOUND);
  await expect(row(page, CHECK, 2)).toHaveAttribute("aria-posinset", "2");
  await expect(row(page, CHECK, 2)).toHaveAttribute("aria-setsize", "400");

  const add = list.getByRole("textbox", { name: "Eintrag zu Süd hinzufügen" });
  await add.fill("Noch nicht fertig");
  await scrollPane(page, "start");
  await expect(row(page, CHECK, 1)).toBeInViewport();
  await reachEnd(page, list.getByRole("textbox", { name: "Eintrag zu West hinzufügen" }));
  await expect(row(page, CHECK, COUNT)).toBeInViewport();
  expect(await page.locator(CHECK).count()).toBeLessThan(BOUND);
  await expect(add).toHaveValue("Noch nicht fertig");
  await add.press("Enter");
  await expect(add).toHaveValue("");
  await expect(list.locator(".checklist-group-count")).toHaveText(["400", "401", "400"]);

  await scrollToRow(page, CHECK, 605);
  await list.getByRole("checkbox", { name: `${name(605)} abhaken`, exact: true }).click();
  const done = list.getByRole("button", { name: "Erledigt (1)" });
  await expect(done).toHaveCount(1);
  await expect(row(page, CHECK, 605)).toHaveCount(0);
  await expect(row(page, CHECK, 604)).toBeInViewport();
  await done.click();
  await list.getByRole("checkbox", { name: `${name(605)} wieder öffnen`, exact: true }).click();
  await expect(done).toHaveCount(0);
  await scrollToRow(page, CHECK, 605);
  await expect.poll(async () => (await app.read(id)).rows.find((r) => r.cells.title.startsWith(name(605)))?.cells.done).toBe(false);

  const off = await page.evaluate(async (rows) => {
    const main = document.querySelector<HTMLElement>(".main-scroll")!;
    const next = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    let worst = 0;
    for (let step = 0; step < 30; step++) {
      const top = main.getBoundingClientRect().top + 60;
      const seen = [...document.querySelectorAll<HTMLElement>(rows)].find((r) => r.getBoundingClientRect().top > top)!;
      const was = seen.getBoundingClientRect().top;
      main.scrollTop -= 200;
      await next();
      worst = Math.max(worst, Math.abs(seen.getBoundingClientRect().top - was - 200));
    }
    return worst;
  }, CHECK);
  expect(off).toBeLessThan(3);
  expect(app.errors).toEqual([]);
});

test("a long list keeps its lines while a swipe moves it by less than half a screen", async ({ page }) => {
  const app = await start(page);
  const id = await app.database("Wischen", { type: "checklist" });
  await open(page, id, CHECK);
  await scrollToRow(page, CHECK, 600);
  await frames(page);
  const { changes, screens } = await page.evaluate(async (rows) => {
    const main = document.querySelector<HTMLElement>(".main-scroll")!;
    const next = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    let changes = 0;
    const seen = new MutationObserver((records) => {
      if (records.some((r) => [...r.addedNodes].some((n) => n instanceof Element && n.matches(rows)))) changes++;
    });
    seen.observe(document.querySelector(rows)!.parentElement!, { childList: true });
    const from = main.scrollTop;
    const screen = Math.min(main.clientHeight, innerHeight);
    while (main.scrollTop - from < 2 * screen) {
      main.scrollTop += 40;
      await next();
    }
    seen.disconnect();
    return { changes, screens: (main.scrollTop - from) / screen };
  }, CHECK);
  expect(screens).toBeGreaterThanOrEqual(2);
  expect(changes).toBeGreaterThan(1);
  expect(changes).toBeLessThanOrEqual(7);
  expect(app.errors).toEqual([]);
});

test("a jump to the top while a long list is drawing stays at the top", async ({ page }) => {
  const app = await start(page);
  const id = await app.database("Sprung", { type: "checklist" }, { long: (n) => n % 3 === 0 });
  await open(page, id, CHECK);
  for (const from of [900, 600, 300]) {
    await scrollToRow(page, CHECK, from);
    await frames(page);
    const top = await page.evaluate(async () => {
      const main = document.querySelector<HTMLElement>(".main-scroll")!;
      const next = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const jumped = new Promise<void>((r) =>
        main.addEventListener(
          "scroll",
          () =>
            requestAnimationFrame(() => {
              main.scrollTop = 0;
              r();
            }),
          { once: true },
        ),
      );
      main.scrollTop -= 1500;
      await jumped;
      await next();
      await next();
      return main.scrollTop;
    });
    expect(top).toBe(0);
  }
  await expect(row(page, CHECK, 1)).toBeInViewport();
  expect(app.errors).toEqual([]);
});

test("a jump in a long list lands where it aims when the browser lays the page out between two lines being exchanged", async ({ page }) => {
  await page.addInitScript(() => {
    const remove = Node.prototype.removeChild;
    Node.prototype.removeChild = function <T extends Node>(child: T): T {
      const gone = remove.call(this, child) as T;
      if (this instanceof HTMLElement && this.matches(".checklist-items")) document.querySelector(".main-scroll")?.getBoundingClientRect();
      return gone;
    };
  });
  const app = await start(page);
  const id = await app.database("Sprung", { type: "checklist" }, { long: (n) => n % 3 === 0 });
  await open(page, id, CHECK);
  await drawn(page, CHECK, "visible");
  for (let i = 0; i < 4; i++) {
    await scrollPane(page, "end");
    await frames(page);
  }
  const missed = await page.locator(".main-scroll").evaluate(async (el) => {
    const max = () => el.scrollHeight - el.clientHeight;
    const go = async (to: number) => {
      el.scrollTop = to;
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
      return el.scrollTop;
    };
    const missed: string[] = [];
    for (const beforeEnd of [0, 600, 1500, 3000, 6000, 15000]) {
      await go(max() - 12000 - beforeEnd);
      const aim = max() - beforeEnd;
      const now = await go(aim);
      if (Math.abs(now - Math.min(aim, max())) > 100) missed.push(`${beforeEnd} before the end: ${Math.round(now - aim)}`);
    }
    return missed;
  });
  expect(missed).toEqual([]);
  expect(app.errors).toEqual([]);
});

test("the bulk action of a long checklist covers the lines that are not drawn", async ({ page }) => {
  const app = await start(page);
  const id = await app.database("Fertig", { type: "checklist", checklist: { completed: "end" } }, { done: (n) => n > 100 });
  await open(page, id, CHECK);
  await expect(page.locator(CHECK)).toHaveCount(100);
  await expect(page.locator(".virtual-spacer")).toHaveCount(0);
  const list = page.getByRole("region", { name: "Checkliste" });
  await list.getByRole("button", { name: "Erledigt (1100)" }).click();
  await expect(page.locator(CHECK)).toHaveCount(COUNT);
  await page.reload();
  await expect(page.locator(".virtual-spacer").first()).toBeAttached();
  expect(await page.locator(CHECK).count()).toBeLessThan(BOUND);
  await reachEnd(page, row(page, CHECK, COUNT));
  await list.getByRole("button", { name: "Alle wieder öffnen" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Wieder öffnen" }).click();
  await expect(list.getByText("1200 offen · 0 erledigt")).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await app.read(id)).rows.filter((r) => r.cells.done).length, { timeout: 30_000 }).toBe(0);
  expect(app.errors).toEqual([]);
});

async function lift(page: Page, handle: Locator, touchDevice: boolean) {
  const box = (await handle.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = touchDevice ? await page.context().newCDPSession(page) : null;
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", point?: { x: number; y: number }) => cdp!.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
  let at = from;
  if (cdp) {
    await touch("touchStart", from);
    await expect(page.locator(".pointer-drag-preview")).toHaveCount(1);
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
  }
  const move = async (to: { x: number; y: number }, steps = 8) => {
    if (!cdp) await page.mouse.move(to.x, to.y, { steps });
    else
      for (let i = 1; i <= steps; i++) {
        await touch("touchMove", { x: at.x + ((to.x - at.x) * i) / steps, y: at.y + ((to.y - at.y) * i) / steps });
        await nextFrame(page);
      }
    at = to;
  };
  await move({ x: from.x, y: from.y + 20 });
  await expect(page.locator(".pointer-drag-preview")).toHaveCount(1);
  return { from, move, drop: () => (cdp ? touch("touchEnd") : page.mouse.up()) };
}

test("a line dragged far beyond the drawn ones lands where it is dropped", async ({ page }, info) => {
  const app = await start(page);
  const id = await app.database("Ziehen", { type: "checklist" });
  await open(page, id, CHECK);
  const handle = row(page, CHECK, 3).locator(".row-order-handle");
  await handle.scrollIntoViewIfNeeded();
  const drag = await lift(page, handle, info.project.name === "mobile");
  const pane = (await page.locator(".main-scroll").boundingBox())!;
  await drag.move({ x: drag.from.x, y: Math.min(pane.y + pane.height, page.viewportSize()!.height) - 8 });
  await expect.poll(() => page.locator(".main-scroll").evaluate((el) => el.scrollTop), { timeout: 60_000 }).toBeGreaterThan(5000);
  await expect(page.locator(`${CHECK}[data-drag-source]`)).toHaveCount(1);
  await drag.move({ x: drag.from.x, y: pane.y + pane.height / 2 });
  const hint = page.locator(`${CHECK}.order-drop-before, ${CHECK}.order-drop-after`);
  await expect(hint).toHaveCount(1);
  await frames(page);
  const target = await numberOf(hint);
  const before = (await hint.getAttribute("class"))!.includes("order-drop-before");
  expect(target).toBeGreaterThan(40);
  await drag.drop();
  await expect(page.locator(".pointer-drag-preview")).toHaveCount(0);
  const near = () => page.locator(CHECK).evaluateAll((rows) => rows.map((r) => Number(r.textContent!.match(/Zeile (\d{4})/)![1])));
  await expect.poll(async () => near().then((list) => list.indexOf(3) - list.indexOf(target))).toBe(before ? -1 : 1);
  await page.reload();
  await expect(page.locator(CHECK).nth(2)).toContainText(name(4), { timeout: 30_000 });
  await scrollToRow(page, CHECK, target);
  await expect.poll(async () => near().then((list) => list.indexOf(3) - list.indexOf(target))).toBe(before ? -1 : 1);
  expect(app.errors).toEqual([]);
});

test("a docked record's arrows walk over the groups of a long checklist", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Phones have no room for a docked record.");
  const app = await start(page);
  const id = await app.database("Angedockt", { type: "checklist", groupBy: "area", recordOpen: "side", sidePanel: "beside" });
  await open(page, id, CHECK);
  await scrollToRow(page, CHECK, 399);
  await row(page, CHECK, 399).locator(".checklist-title").click();
  const panel = (n: number) => page.getByRole("complementary", { name: `Eintrag „${name(n)}“` });
  await expect(panel(399)).toBeVisible();
  for (const n of [400, 401, 402]) {
    await scrollPane(page, "start");
    await expect(row(page, CHECK, 1)).toBeInViewport();
    await page.locator(".side-panel-heading").focus();
    await page.keyboard.press("ArrowDown");
    await expect(panel(n)).toBeVisible();
    await expect(row(page, CHECK, n)).toBeInViewport();
  }
  expect(app.errors).toEqual([]);
});

async function sprints(app: App, title: string, count = COUNT) {
  const id = await app.database(title, { type: "sprint" }, { count });
  await app.command({ action: "sprint.setup", pageId: id });
  return id;
}
const sprintOf = async (app: App, id: string, n: number) => {
  const { sprint } = z.object({ sprint: z.string().nullish() }).parse({ sprint: Object.entries((await app.read(id)).rows.find((r) => r.cells.title === name(n))!.cells).find(([key]) => !["title", "done", "area", "qty"].includes(key))?.[1] });
  return !!sprint;
};

test("a long backlog: few records drawn, planned by the choice and the keyboard, in place after closing", async ({ page }, info) => {
  const app = await start(page);
  const id = await sprints(app, "Backlog");
  await open(page, id, SPRINT);
  const backlog = page.getByRole("region", { name: "Backlog" });
  const sprint = page.getByRole("region", { name: "Sprint 1" });
  await expect(backlog.getByText("1200 Einträge")).toBeVisible();
  expect(await page.locator(SPRINT).count()).toBeLessThan(BOUND);
  const gaps = await backlog.locator(SPRINT).evaluateAll((rows) => rows.slice(0, 5).map((r, i) => Math.round(r.getBoundingClientRect().top - (i ? rows[i - 1].getBoundingClientRect().bottom : r.parentElement!.getBoundingClientRect().top))));
  expect(gaps).toEqual([0, 4, 4, 4, 4]);
  await reachEnd(page, row(page, SPRINT, COUNT));
  expect(await backlog.locator(SPRINT).last().evaluate((r) => Math.round(r.parentElement!.getBoundingClientRect().bottom - r.getBoundingClientRect().bottom))).toBe(0);
  expect(await page.locator(SPRINT).count()).toBeLessThan(BOUND);

  await expect(page.locator(".sprints [data-row-id]")).toHaveCount(0);

  await scrollToRow(page, SPRINT, 600);
  await row(page, SPRINT, 600).getByLabel("Verschieben nach").selectOption({ label: "Sprint 1" });
  await expect(backlog.getByText("1199 Einträge")).toBeAttached();
  await scrollPane(page, "start");
  await expect(sprint.locator(SPRINT)).toHaveText([new RegExp(name(600))]);
  await expect.poll(() => sprintOf(app, id, 600)).toBe(true);

  await scrollToRow(page, SPRINT, 700);
  await page.getByRole("button", { name: `${name(700)} verschieben`, exact: true }).focus();
  await page.keyboard.press("Space");
  await scrollPane(page, "start");
  await expect(row(page, SPRINT, 1)).toBeAttached();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(sprint.locator(SPRINT)).toHaveCount(2);
  await expect.poll(() => sprintOf(app, id, 700)).toBe(true);

  if (info.project.name === "desktop") {
    await scrollToRow(page, SPRINT, 800);
    const top = async () => (await row(page, SPRINT, 800).boundingBox())!.y;
    const was = await top();
    await row(page, SPRINT, 800).locator(".sprint-row-title").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(Math.abs((await top()) - was)).toBeLessThan(3);
    await expect(page.locator(".sprint-row-handle:focus")).toHaveCount(0);
  }
  expect(app.errors).toEqual([]);
});

test("a record dragged from deep in the backlog into the sprint above is saved", async ({ page }, info) => {
  const app = await start(page);
  const id = await sprints(app, "Planen");
  await open(page, id, SPRINT);
  const sprint = page.getByRole("region", { name: "Sprint 1" });
  await scrollToRow(page, SPRINT, 90);
  const drag = await lift(page, row(page, SPRINT, 90).locator(".sprint-row-handle"), info.project.name === "mobile");
  const pane = (await page.locator(".main-scroll").boundingBox())!;
  await drag.move({ x: drag.from.x, y: pane.y + 8 });
  await expect(sprint.locator("header")).toBeInViewport({ timeout: 60_000 });
  await expect(page.locator(`${SPRINT}[data-drag-source]`)).toContainText(name(90));
  await expect(async () => {
    const to = (await sprint.locator("header").boundingBox())!;
    await drag.move({ x: to.x + to.width / 2, y: to.y + to.height / 2 });
    await expect(sprint).toHaveClass(/ drop/, { timeout: 300 });
  }).toPass({ timeout: 20_000 });
  await drag.drop();
  await expect(sprint.locator(SPRINT)).toHaveText([new RegExp(name(90))]);
  await expect.poll(() => sprintOf(app, id, 90)).toBe(true);
  await expect(page.locator(`${SPRINT}[data-drag-source]`)).toHaveCount(0);
  await reachEnd(page, row(page, SPRINT, COUNT));
  await expect(row(page, SPRINT, 80)).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

for (const [what, rows] of [["checklist", CHECK], ["backlog", SPRINT]])
  test(`a long ${what} is printed with every record, also by the browser itself`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Print menu of the desktop.");
    const app = await start(page);
    const id = what === "checklist" ? await app.database("Drucken", { type: "checklist" }) : await sprints(app, "Drucken");
    await page.addInitScript(() => {
      window.print = () => {};
    });
    await open(page, id, rows);
    await page.getByRole("button", { name: "Seitenaktionen" }).click();
    await searchPageMenu(page, "Drucken / PDF");
    await menuLevel(page);
    await page.getByRole("menuitem", { name: "Drucken / PDF" }).click();
    await page.getByRole("dialog", { name: "Drucken / PDF" }).getByRole("button", { name: "Drucken", exact: true }).click();
    const copy = page.frameLocator("iframe.print-frame");
    await expect(copy.locator(rows).filter({ hasText: "Zeile" })).toHaveCount(COUNT, { timeout: 60_000 });
    await expect(copy.locator(rows).filter({ hasText: "Zeile" }).last()).toContainText(name(COUNT));
    await expect(copy.locator("body")).not.toContainText("nicht mitgedruckt");
    await expect.poll(() => page.locator(rows).count()).toBeLessThan(BOUND);
    expect(
      await page.evaluate((lines) => {
        window.dispatchEvent(new Event("beforeprint"));
        return document.querySelectorAll(lines).length;
      }, rows),
    ).toBe(COUNT);
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await expect.poll(() => page.locator(rows).count()).toBeLessThan(BOUND);
    expect(app.errors).toEqual([]);
  });

async function inDocument(page: Page, app: App, source: string, after = "<p>Danach</p>") {
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const { id: host } = created.parse(await app.command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, kind: "document", title: `Bericht ${Date.now()}` }));
  const read = async (id: string) => (await page.request.get(`/api/pages/${id}`)).json();
  const { htmlState, escaped } = await import("../../modules/document-model/document-server");
  const views = escaped(JSON.stringify((await read(source)).database.views));
  const html = `<p>Davor</p><div data-linked-database="${randomUUID()}" data-linked-source="${source}" data-linked-version="1" data-linked-views="${views}">Linked</div>${after}`;
  await app.command({ action: "document.sync", pageId: host, generation: (await read(host)).generation, update: Buffer.from(htmlState(html)).toString("base64") });
  return host;
}

test("find on the page leaves the place alone where one group ends and the next begins", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
  const app = await start(page);
  const id = await app.database("Grenze", { type: "checklist", groupBy: "area" }, { long: (n) => n > 60 && n % 2 === 0 });
  await open(page, await inDocument(page, app, id), CHECK);
  await page.locator(".page-title").first().click();
  await page.keyboard.press("ControlOrMeta+f");
  const box = page.locator(".find-bar").getByRole("searchbox");
  await expect(box).toBeFocused();
  await scrollToRow(page, CHECK, 401);
  await expect(row(page, CHECK, 400)).toBeInViewport();
  const top = async () => (await row(page, CHECK, 401).boundingBox())!.y;
  const was = await top();
  await box.fill("gibt es nicht");
  await expect(page.locator(CHECK)).toHaveCount(COUNT);
  expect(Math.abs((await top()) - was)).toBeLessThan(3);
  await box.fill("");
  await expect.poll(() => page.locator(CHECK).count()).toBeLessThan(BOUND);
  expect(Math.abs((await top()) - was)).toBeLessThan(3);
  expect(app.errors).toEqual([]);
});

for (const [what, rows] of [["checklist", CHECK], ["backlog", SPRINT]])
  test(`find on the page reaches every record of a long ${what} and leaves the place alone`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
    const app = await start(page);
    const id = what === "checklist" ? await app.database("Finden", { type: "checklist", groupBy: "area" }, { long: (n) => n % 3 === 0 }) : await sprints(app, "Finden");
    await open(page, await inDocument(page, app, id), rows);
    expect(await page.locator(rows).count()).toBeLessThan(BOUND);
    await page.locator(".page-title").first().click();
    await page.keyboard.press("ControlOrMeta+f");
    const find = page.locator(".find-bar");
    await expect(find.getByRole("searchbox")).toBeFocused();
    await scrollToRow(page, rows, 600);
    const top = async () => (await row(page, rows, 600).boundingBox())!.y;
    const was = await top();
    const height = () => page.locator(".main-scroll").evaluate((el) => el.scrollHeight);
    const counted = await height();
    await find.getByRole("searchbox").fill("gibt es nicht");
    await expect(page.locator(rows)).toHaveCount(COUNT);
    if (what === "backlog") expect(Math.abs((await height()) - counted)).toBeLessThan(COUNT / 10);
    expect(Math.abs((await top()) - was)).toBeLessThan(3);
    await find.getByRole("searchbox").fill("");
    await expect.poll(() => page.locator(rows).count()).toBeLessThan(BOUND);
    expect(Math.abs((await top()) - was)).toBeLessThan(3);
    await find.getByRole("searchbox").fill("Zeile 11");
    await expect(find.locator(".find-count")).toHaveText("1/100");
    await expect(row(page, rows, 1100)).toBeInViewport();
    await page.keyboard.press("Shift+Enter");
    await expect(row(page, rows, 1199)).toBeInViewport();
    const found = (await row(page, rows, 1199).boundingBox())!.y;
    await page.keyboard.press("Escape");
    await expect(find).toHaveCount(0);
    await expect.poll(() => page.locator(rows).count()).toBeLessThan(BOUND);
    expect(Math.abs((await row(page, rows, 1199).boundingBox())!.y - found)).toBeLessThan(3);
    expect(app.errors).toEqual([]);
  });

test("Tab and Shift+Tab walk through the lines beyond the drawn ones, none left out", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Tabulator", { type: "checklist" });
  await open(page, id, CHECK);
  await scrollToRow(page, CHECK, 300);
  await page.getByRole("checkbox", { name: `${name(300)} abhaken`, exact: true }).focus();
  const at = () => page.evaluate((line) => Number(document.activeElement?.closest(line)?.textContent?.match(/Zeile (\d{4})/)?.[1]), CHECK);
  for (const [key, step] of [["Tab", 1], ["Shift+Tab", -1]] as const) {
    let last = await at();
    const seen = [last];
    while (seen.length < 45) {
      await page.keyboard.press(key);
      const now = await at();
      if (now !== last) seen.push(now);
      last = now;
    }
    expect(seen).toEqual(seen.map((_, i) => seen[0] + i * step));
  }
  expect(app.errors).toEqual([]);
});

const TABLE = ".data-table tbody tr[data-row-id]";
for (const [what, rows, stop] of [
  ["checklist", CHECK, "input[type=checkbox]"],
  ["backlog", SPRINT, ".sprint-row-title"],
  ["table", TABLE, ".row-title-link"],
])
  test(`Tab goes on to the neighbour in a long ${what}, also after scrolling far away`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
    const app = await start(page);
    const id = what === "backlog" ? await sprints(app, "Nachbar") : await app.database("Nachbar", { type: what });
    await open(page, id, rows);
    await scrollToRow(page, rows, 11);
    await row(page, rows, 11).locator(stop).focus();
    const at = () => page.evaluate((line) => Number(document.activeElement?.closest(line)?.textContent?.match(/Zeile (\d{4})/)?.[1]), rows);
    let last = 11;
    for (const [key, next] of [["Tab", 12], ["Tab", 13], ["Shift+Tab", 12], ["Shift+Tab", 11], ["Shift+Tab", 10]] as const) {
      for (let press = 0; press < 12 && (await at()) === last; press++) {
        await scrollToRow(page, rows, 600);
        expect(await at()).toBe(last);
        await page.keyboard.press(key);
      }
      expect(await at()).toBe(next);
      await expect(row(page, rows, next)).toBeInViewport();
      last = next;
    }
    expect(await page.locator(rows).count()).toBeLessThan(BOUND);
    expect(app.errors).toEqual([]);
  });

test("Tab enters the groups at their first and last line, also after scrolling far away", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Eingang", { type: "checklist", groupBy: "area" });
  await open(page, id, CHECK);
  const at = () => page.evaluate((line) => Number(document.activeElement?.closest(line)?.textContent?.match(/Zeile (\d{4})/)?.[1]), CHECK);
  const headers = page.locator(".checklist-group-header button");
  const add = page.locator(".checklist-add input");
  for (const [from, key, next] of [[headers.nth(0), "Tab", 1], [add.nth(0), "Shift+Tab", 400], [headers.nth(1), "Tab", 401], [headers.nth(2), "Tab", 801], [add.nth(2), "Shift+Tab", 1200]] as const) {
    await from.focus();
    await scrollToRow(page, CHECK, 200);
    await page.keyboard.press(key);
    expect(await at()).toBe(next);
    await expect(row(page, CHECK, next)).toBeInViewport();
  }
  expect(await page.locator(CHECK).count()).toBeLessThan(BOUND);
  expect(app.errors).toEqual([]);
});

test("text selected over the records of a long backlog is copied whole", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Mouse and keyboard of the desktop.");
  const app = await start(page);
  const id = await sprints(app, "Kopieren");
  await open(page, id, SPRINT);
  const words = () => page.evaluate(() => getSelection()!.toString().match(/false/g)?.length ?? 0);
  const pane = (await page.locator(".main-scroll").boundingBox())!;
  await page.mouse.click(pane.x + 5, pane.y + pane.height / 2);
  await page.keyboard.press("ControlOrMeta+a");
  await expect.poll(words).toBe(COUNT);
  await scrollToRow(page, SPRINT, 600);
  const top = async () => (await row(page, SPRINT, 600).boundingBox())!.y;
  const was = await top();
  expect(await words()).toBe(COUNT);
  await page.evaluate(() => getSelection()!.removeAllRanges());
  await expect.poll(() => page.locator(SPRINT).count()).toBeLessThan(BOUND);
  expect(Math.abs((await top()) - was)).toBeLessThan(3);

  await scrollPane(page, "start");
  await expect(row(page, SPRINT, 3)).toBeInViewport();
  await row(page, SPRINT, 3).locator(".sprint-row-status").evaluate((el) => getSelection()!.selectAllChildren(el));
  await scrollToRow(page, SPRINT, 600);
  expect(await words()).toBe(1);
  expect(await page.locator(SPRINT).count()).toBeLessThan(BOUND);
  await row(page, SPRINT, 600).locator(".sprint-row-status").evaluate((el) => getSelection()!.extend(el, 1));
  await expect.poll(words).toBe(598);
  expect(app.errors).toEqual([]);
});

const idle = async (page: Page) => {
  for (let n = 0; n < 3; n++) {
    await frames(page);
    await page.evaluate(() => new Promise((r) => requestIdleCallback(r, { timeout: 1000 })));
  }
};
const planned = z.object({
  database: z.object({
    version: z.number(),
    views: z.array(z.object({ id: z.string(), type: z.string(), rowOrder: z.array(z.string()).optional() }).catchall(z.json())),
    fields: z.array(z.object({ id: z.string(), type: z.string() }).catchall(z.json())),
    settings: z.object({ sprints: z.array(z.object({ id: z.string() })) }),
  }),
  rows: z.array(z.object({ id: z.string(), version: z.number(), cells: z.object({ title: z.string() }).catchall(z.json()) })),
});
const plan = async (app: App, id: string) => {
  const { database, rows } = planned.parse(await (await app.page.request.get(`/api/pages/${id}`)).json());
  return { database, rows, view: database.views.find((v) => v.type === "sprint")!, field: database.fields.find((f) => f.type === "sprint")!.id, sprint: database.settings.sprints[0].id };
};
const lineOf = (r: { cells: { title: string } }) => Number(r.cells.title.slice(6, 10));
const inSouth = (n: number) => n % 3 === 0;
const without = (areas: string[]) => areas.map((value) => ({ field: "area", op: "neq", value }));
async function twoSprints(app: App, title: string) {
  const id = await sprints(app, title);
  const { database } = await plan(app, id);
  const views = database.views.map((v) => (v.type === "sprint" ? { ...v, filters: without(["West"]) } : v));
  await app.command({ action: "database.update", pageId: id, version: database.version, views, fields: [...database.fields, { id: "nr", name: "Nummer", type: "id", prefix: `N${randomUUID().slice(0, 5).toUpperCase()}` }] });
  const { rows, field, sprint } = await plan(app, id);
  const change = async (list: typeof rows, cells: JsonMembers) => {
    for (let at = 0; at < list.length; at += 200)
      await app.command({ action: "rows.bulk", pageId: id, operation: "update", rows: list.slice(at, at + 200).map(({ id, version }) => ({ id, version })), cells });
  };
  for (const area of ["Nord", "Süd"]) {
    const list = rows.filter((r) => inSouth(lineOf(r)) === (area === "Süd"));
    await change(list.filter((r) => lineOf(r) <= COUNT / 2), { [field]: sprint, area });
    await change(list.filter((r) => lineOf(r) > COUNT / 2), { area });
  }
  return id;
}
async function openFind(page: Page) {
  await page.locator(".page-title").first().focus();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.locator(".toolbar-chip-search input")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.locator(".find-bar").getByRole("searchbox")).toBeFocused();
}
const TITLE = 0;
const BETWEEN = -1;
type Step = ["click" | "double" | "shift" | "scroll" | "plan" | "hide", number] | ["press", string] | ["all"] | ["off"] | ["remove", number, number] | ["move", number, number] | ["narrow"] | ["widen"];
type Pair = { app: App; id: string; page: Page; whole: Page };
const PRESSES = ["Shift+ArrowDown", "Shift+ArrowUp", "Shift+ArrowRight", "Shift+ArrowLeft", "Shift+PageDown", "Shift+PageUp", "Shift+Home", "Shift+End", "Alt+Shift+ArrowDown", "Alt+Shift+ArrowUp", "ControlOrMeta+Shift+ArrowDown", "ControlOrMeta+Shift+ArrowUp", "ControlOrMeta+Shift+ArrowRight"];
function randomSteps(seed: number, others = false, left = { gone: new Set<number>(), narrow: false }): Step[] {
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const one = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  let last = 1;
  const free = (n: number) => {
    let line = Math.min(COUNT, Math.max(1, n));
    while (left.gone.has(line) || (left.narrow && inSouth(line))) line = (line % COUNT) + 1;
    return line;
  };
  const where = () => (random() < 0.12 ? one([TITLE, BETWEEN]) : (last = free(1 + Math.floor(random() * COUNT))));
  const near = () => free(last + Math.floor(random() * 4) - 1);
  const steps: Step[] = [[one(["click", "double"]), where()]];
  while (steps.length < (others ? 9 : 7)) {
    if (others && random() < 0.12) {
      steps.push([left.narrow ? "widen" : "narrow"]);
      left.narrow = !left.narrow;
      continue;
    }
    if (others && random() < 0.45) {
      const what = one(["remove", "move", "move", "plan", "hide"] as const);
      const line = random() < 0.75 ? near() : free(1 + Math.floor(random() * COUNT));
      if (what === "move") {
        const to = random() < 0.4 ? near() : free(1 + Math.floor(random() * COUNT));
        if (to !== line) steps.push([what, line, to]);
      } else if (what === "remove") {
        const count = one([1, 1, 2, 5]);
        steps.push([what, line, count]);
        for (let n = line; n < line + count; n++) left.gone.add(n);
      } else {
        steps.push([what, line]);
        if (what === "hide") left.gone.add(line);
      }
      continue;
    }
    const dice = random();
    if (dice < 0.3) steps.push(["scroll", free(1 + Math.floor(random() * COUNT))]);
    else if (dice < 0.5) steps.push(["shift", others && random() < 0.4 ? (last = free(1 + Math.floor(random() * last))) : where()]);
    else if (dice < 0.82) steps.push(["press", one(PRESSES)]);
    else if (dice < 0.92) steps.push([one(["click", "double"]), where()]);
    else steps.push(dice < 0.96 ? ["all"] : ["off"]);
  }
  return steps;
}
async function bring({ page, whole }: Pair, line: number) {
  const tops = (on: Page) =>
    on.evaluate((rows) => {
      const seen = [...document.querySelectorAll(rows)].map((el) => ({ n: Number(el.textContent!.match(/Zeile (\d{4})/)![1]), box: el.getBoundingClientRect() }));
      return { scroll: document.querySelector(".main-scroll")!.scrollTop, rows: seen.map(({ n, box }) => [n, box.top] as const), first: seen.find(({ box }) => box.bottom > 150 && box.top < innerHeight)?.n };
    }, SPRINT);
  await row(whole, SPRINT, line).evaluate((el) => el.scrollIntoView({ block: "center" }));
  const there = await tops(whole);
  const place = new Map(there.rows);
  let to = there.scroll;
  await expect(async () => {
    await page.locator(".main-scroll").evaluate((el, top) => {
      el.scrollTop = top;
    }, to);
    for (const on of [page, whole]) await frames(on);
    const here = await tops(page);
    if (here.first) to = here.scroll + new Map(here.rows).get(here.first)! - place.get(here.first)!;
    await expect(row(page, SPRINT, line)).toBeInViewport({ timeout: 300 });
  }).toPass({ timeout: 20_000 });
}
async function inView({ page, whole }: Pair, line: number) {
  const seen = (on: Page) =>
    on.evaluate(
      ([rows, name]) => {
        const box = [...document.querySelectorAll(rows)].find((el) => el.textContent?.includes(name))?.getBoundingClientRect();
        return !!box && box.top > 200 && box.bottom < innerHeight - 60;
      },
      [SPRINT, name(line)] as const,
    );
  return (await seen(page)) && (await seen(whole));
}
async function others({ app, id, page, whole }: Pair, [what, line, to]: Step) {
  const { database, rows, view, field, sprint } = await plan(app, id);
  const find = (n: number) => rows.find((r) => lineOf(r) === n)!;
  const seen = [page, whole].map((on) => on.waitForResponse((r) => r.request().method() === "GET" && r.url().includes(id) && r.ok()));
  if (what === "remove") {
    const list = rows.filter((r) => lineOf(r) >= Number(line) && lineOf(r) < Number(line) + Number(to));
    await app.command({ action: "rows.bulk", pageId: id, operation: "delete", rows: list.map(({ id, version }) => ({ id, version })) });
  } else if (what === "move") {
    const moved = find(Number(line));
    await app.command({ action: "row.move", pageId: id, viewId: view.id, version: database.version, rowId: moved.id, rowVersion: moved.version, targetId: find(Number(to)).id, placement: "before" });
  } else if (what === "narrow" || what === "widen") {
    const filters = without(what === "narrow" ? ["West", "Süd"] : ["West"]);
    await app.command({ action: "database.update", pageId: id, version: database.version, fields: database.fields, views: database.views.map((v) => (v === view ? { ...v, filters } : v)) });
  } else {
    const changed = find(Number(line));
    const cells = what === "hide" ? { area: "West" } : { [field]: changed.cells[field] === sprint ? "" : sprint };
    await app.command({ action: "row.update", pageId: id, rowId: changed.id, version: changed.version, cells });
  }
  for (const answer of await Promise.all(seen)) await answer.finished();
  for (const on of [page, whole]) await idle(on);
  for (const on of [page, whole])
    await on.evaluate(() => {
      const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()!;
      const lists = [anchorNode, focusNode].filter((node) => node instanceof HTMLUListElement);
      const gaps = lists.some((list) => [...list.querySelectorAll(".virtual-spacer")].some((el) => el.getBoundingClientRect().height));
      if (lists.length && !gaps) getSelection()!.setBaseAndExtent(anchorNode!, anchorOffset, focusNode!, focusOffset);
    });
}
async function take(pair: Pair, step: Step) {
  const [what, where] = step;
  if (what === "remove" || what === "move" || what === "plan" || what === "hide" || what === "narrow" || what === "widen") return others(pair, step);
  if (what === "scroll") return bring(pair, Number(where));
  const line = Number(where);
  const pointed = what === "click" || what === "double" || what === "shift";
  if (pointed && line > 0 && !(await inView(pair, line))) await bring(pair, line);
  for (const on of [pair.page, pair.whole]) {
    if (what === "press") await on.keyboard.press(where);
    else if (what === "all") await on.keyboard.press("ControlOrMeta+a");
    else if (what === "off") await on.evaluate(() => getSelection()!.removeAllRanges());
    else {
      const text = line > 0 ? row(on, SPRINT, line).locator(".sprint-row-status") : on.locator(line === TITLE ? ".page-title" : ".sprint-backlog h2").first();
      if (line <= 0) await text.scrollIntoViewIfNeeded();
      const box = (await text.boundingBox())!;
      if (what === "shift") await on.keyboard.down("Shift");
      await on.mouse.click(box.x + Math.min(box.width / 2, 12), box.y + box.height / 2, { clickCount: what === "double" ? 2 : 1 });
      if (what === "shift") await on.keyboard.up("Shift");
    }
    await frames(on);
  }
}
const SELECTIONS: Step[][] = [
  [["click", 300], ["scroll", 550], ["shift", 550]],
  [["click", 300], ["scroll", 900], ["shift", 900], ["shift", 20]],
  [["double", 1000], ["scroll", 40], ["press", "Shift+ArrowDown"], ["press", "Shift+ArrowDown"]],
  [["double", 604], ["scroll", 1190], ["press", "Shift+ArrowUp"]],
  [["double", 30], ["scroll", 1190], ["press", "ControlOrMeta+Shift+ArrowDown"], ["off"], ["shift", 400]],
];
const CHANGED: Step[][] = [
  [["click", 301], ["scroll", 1000], ["remove", 301, 1], ["scroll", 1150], ["shift", 1001]],
  [["click", 402], ["scroll", 1000], ["move", 402, 420], ["scroll", 20], ["shift", 200]],
  [["click", 450], ["scroll", 1000], ["move", 450, 100], ["scroll", 900], ["shift", 50]],
  [["double", 700], ["scroll", 100], ["plan", 700], ["scroll", 1100], ["shift", 1000]],
  [["click", 720], ["scroll", 100], ["hide", 720], ["shift", 200]],
  [["click", 750], ["scroll", 100], ["remove", 750, 1], ["remove", 749, 1], ["remove", 745, 4], ["shift", 200]],
  [["click", 800], ["scroll", 100], ["move", 1100, 640], ["scroll", 300], ["shift", 1050]],
];
const BACKWARDS: Step[][] = [
  [["click", 760], ["remove", 690, 60], ["shift", 755]],
  [["click", 900], ["remove", 841, 60], ["shift", 837]],
  [["click", 1000], ["shift", 780], ["remove", 1000, 1], ["press", "Shift+ArrowUp"], ["shift", 770]],
  [["click", 680], ["shift", 401], ["remove", 680, 1], ["shift", 380], ["shift", 1010]],
  [["click", 810], ["shift", 411], ["move", 810, 1002], ["shift", 380], ["shift", 950]],
  [["click", 820], ["shift", 421], ["remove", 421, 1], ["shift", 380], ["shift", 950]],
];
const ABOVE: Step[][] = [
  [["click", 700], ["remove", 640, 60], ["shift", 703]],
  [["click", 800], ["remove", 801, 60], ["shift", 797]],
  [["click", 902], ["move", 902, 620], ["shift", 630]],
  [["click", 905], ["move", 905, 625], ["shift", 635]],
];
const FILTERED: Step[][] = [
  [["click", 100], ["shift", 500], ["narrow"], ["shift", 700], ["widen"], ["shift", 40]],
  [["click", 700], ["shift", 300], ["narrow"], ["shift", 200], ["widen"], ["shift", 1000]],
  [["click", 902], ["narrow"], ["shift", 500], ["widen"], ["shift", 1100]],
  [["narrow"], ["click", 100], ["shift", 500], ["widen"], ["shift", 700]],
  [["narrow"], ["click", 1000], ["widen"], ["shift", 200]],
];
const mixed = (seed: number) => [randomSteps(seed, true, { gone: new Set<number>(), narrow: false })];
const inParts = (what: string, walks: Step[][], size: number) =>
  Array.from({ length: Math.ceil(walks.length / size) }, (_, part) => [`${what}, part ${part + 1},`, walks.slice(part * size, (part + 1) * size)] as const);
for (const [what, walks] of [["after scrolling away", SELECTIONS], ...inParts("while others change the records", CHANGED, 4), ...inParts("backwards while others change its records", BACKWARDS, 3), ["while others delete many records beside it", ABOVE], ...inParts("while the saved filter crosses the limit", FILTERED, 2), ...[11, 12, 13].map((seed) => [`while others change records in mixed order ${seed}`, mixed(seed)] as const), ["in mixed order", [1, 2, 3].map((seed) => randomSteps(seed))], ["in another mixed order", [4, 5, 6].map((seed) => randomSteps(seed))]] as const)
  test(`text clicked and pressed ${what} is selected as in a list drawn whole`, async ({ page, context }, info) => {
    test.skip(info.project.name !== "desktop", "Mouse and keyboard of the desktop.");
    const app = await start(page);
    const id = await twoSprints(app, "Auswahl");
    await open(page, id, SPRINT);
    const whole = await context.newPage();
    await open(whole, id, SPRINT);
    for (const on of [page, whole]) {
      await openFind(on);
      await on.addStyleTag({ content: ".find-count { display: none }" });
    }
    await whole.locator(".find-bar").getByRole("searchbox").fill("gibt es nicht");
    await expect(whole.locator(SPRINT)).toHaveCount(COUNT);
    const text = (on: Page) => on.evaluate(() => getSelection()!.toString().trimEnd());
    const pair = { app, id, page, whole };
    for (const steps of walks) {
      await take(pair, ["off"]);
      const done: Step[] = [];
      for (const step of steps) {
        done.push(step);
        await take(pair, step);
        const [selected, expected] = await Promise.all([page, whole].map(text));
        expect(selected === expected, `${JSON.stringify(done)}: ${selected.length} characters, ${expected.length} in a list drawn whole`).toBe(true);
      }
    }
    await take(pair, ["off"]);
    await expect.poll(() => page.locator(SPRINT).count()).toBeLessThan(BOUND);
    expect(app.errors).toEqual([]);
  });

test("Shift and a click on the title selects from the record clicked before, also when the browser is late", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Mouse of the desktop.");
  const app = await start(page);
  await open(page, await sprints(app, "Titel"), SPRINT);
  await scrollToRow(page, SPRINT, 900);
  await row(page, SPRINT, 900).locator(".sprint-row-status").click();
  await frames(page);
  await scrollPane(page, "start");
  await expect(page.locator(".page-title").first()).toBeInViewport();
  await frames(page);
  await page.evaluate(() =>
    window.addEventListener(
      "selectionchange",
      (event) => {
        event.stopImmediatePropagation();
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => document.dispatchEvent(new Event("selectionchange")))));
      },
      { capture: true, once: true },
    ),
  );
  await page.locator(".page-title").first().click({ modifiers: ["Shift"], position: { x: 12, y: 12 } });
  await expect.poll(() => page.evaluate(() => getSelection()!.toString().match(/false/g)?.length ?? 0)).toBe(899);
  expect(app.errors).toEqual([]);
});

test("a selection keeps its start while its group or another one is folded", async ({ page, context }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Gefaltet", { type: "checklist", groupBy: "area" });
  await open(page, id, CHECK);
  const whole = await context.newPage();
  await open(whole, id, CHECK);
  await openFind(whole);
  await whole.locator(".find-bar").getByRole("searchbox").fill("gibt es nicht");
  await expect(whole.locator(CHECK)).toHaveCount(COUNT);
  const both = [page, whole];
  const select = async (on: Page, line: number, how: "collapse" | "extend") => {
    await scrollToRow(on, CHECK, line);
    await row(on, CHECK, line).locator(".checklist-title-text").evaluate((el, to) => getSelection()![to](el.firstChild!, 3), how);
    await frames(on);
  };
  const fold = async (group: number, open: boolean) => {
    const header = (on: Page) => on.locator(".checklist-group-header button").nth(group);
    await header(page).focus();
    await page.keyboard.press("Enter");
    for (const on of both) await expect(header(on)).toHaveAttribute("aria-expanded", String(open), { timeout: 15_000 });
    for (const on of both) await frames(on);
  };
  for (const [from, group, to] of [[1100, 1, 100], [500, 1, 1100]] as const) {
    for (const on of both) await select(on, from, "collapse");
    for (const on of both) await scrollPane(on, from > 600 ? "start" : "end");
    await fold(group, false);
    const lines: string[] = [];
    for (const on of both) {
      await select(on, to, "extend");
      lines.push(await on.evaluate(() => (getSelection()!.getRangeAt(0).cloneContents().textContent!.match(/(?:^|Zei)le \d{4}/g) ?? []).join()));
      await on.evaluate(() => getSelection()!.removeAllRanges());
    }
    expect(lines[0] === lines[1], `${from}, ${group}, ${to}: ${lines[0].length} characters, ${lines[1].length} in a list drawn whole`).toBe(true);
    expect(lines[1].length).toBeGreaterThan(500);
    await fold(group, true);
  }
  expect(app.errors).toEqual([]);
});

test("unfolding a group past the limit keeps the selected text, the next opening draws the visible part", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Aufklappen", { type: "checklist", groupBy: "area" });
  await open(page, id, CHECK);
  const header = page.locator(".checklist-group-header button").nth(1);
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.ok());
  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await saved;
  await page.reload();
  await expect(page.locator(CHECK)).toHaveCount(800);
  const line = (n: number) => row(page, CHECK, n).locator(".checklist-title-text");
  await line(100).evaluate((el) => getSelection()!.collapse(el.firstChild!, 3));
  await line(300).evaluate((el) => getSelection()!.extend(el.firstChild!, 3));
  const lines = () => page.evaluate(() => getSelection()!.getRangeAt(0).cloneContents().textContent!.match(/(?:^|Zei)le \d{4}/g)?.length ?? 0);
  const before = await lines();
  await header.focus();
  await page.keyboard.press("Enter");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(CHECK)).toHaveCount(COUNT);
  expect(before).toBeGreaterThan(198);
  expect(await lines()).toBe(before);
  await page.evaluate(() => getSelection()!.removeAllRanges());
  await row(page, CHECK, 5).getByRole("checkbox").click();
  await expect(row(page, CHECK, 5)).toHaveCount(0);
  await drawn(page, CHECK, "whole");
  await page.reload();
  await expect(page.locator(CHECK).first()).toBeVisible();
  await drawn(page, CHECK, "visible");
  expect(app.errors).toEqual([]);
});

const listHeight = (page: Page) => page.locator(".checklist-items").evaluateAll((lists) => lists.reduce((sum, el) => sum + el.getBoundingClientRect().height, 0));
const firstSeen = (page: Page) =>
  page.evaluate((rows) => {
    const pane = document.querySelector(".main-scroll")!.getBoundingClientRect();
    const first = [...document.querySelectorAll(rows)].find((el) => el.getBoundingClientRect().bottom > pane.top);
    return { n: Number(first?.textContent?.match(/Zeile (\d{4})/)?.[1]), top: first?.getBoundingClientRect().top ?? NaN };
  }, CHECK);
async function measureAll(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  await expect(page.locator(CHECK)).toHaveCount(COUNT);
  const height = await listHeight(page);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect.poll(() => page.locator(CHECK).count()).toBeLessThan(BOUND);
  return height;
}
test("a copy right after the selection holds every record", async ({ page, context }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const app = await start(page);
  await open(page, await sprints(app, "Kopie"), SPRINT);
  const copied = () => page.evaluate(async () => (await navigator.clipboard.readText()).match(/false/g)?.length ?? 0);
  const pane = (await page.locator(".main-scroll").boundingBox())!;
  await page.mouse.click(pane.x + 5, pane.y + pane.height / 2);
  await Promise.all([page.keyboard.press("ControlOrMeta+a"), page.keyboard.press("ControlOrMeta+c")]);
  await expect.poll(copied).toBe(COUNT);
  await page.evaluate(() => {
    getSelection()!.removeAllRanges();
    return navigator.clipboard.writeText("leer");
  });
  await expect.poll(() => page.locator(SPRINT).count()).toBeLessThan(BOUND);
  await page.locator(".sprints").evaluate((el) => {
    getSelection()!.selectAllChildren(el);
    document.execCommand("copy");
  });
  await expect.poll(copied).toBe(COUNT);
  expect(app.errors).toEqual([]);
});

test("lists drawn for a key are let go inside one record and on another page", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const first = await twoSprints(app, "Tasten");
  const second = await sprints(app, "Danach");
  await open(page, first, SPRINT);
  const drawn = () => page.locator(SPRINT).count();
  const pressed = async (key: string) => {
    await row(page, SPRINT, 4).locator(".sprint-row-status").dblclick();
    await page.keyboard.press(key);
    await frames(page);
  };
  await pressed("Alt+Shift+ArrowLeft");
  await expect.poll(drawn).toBeLessThan(BOUND);
  await pressed("Shift+ArrowDown");
  await expect.poll(drawn).toBe(COUNT);
  await page.evaluate((id) => {
    location.hash = `#page=${id}`;
  }, second);
  await expect(page.getByRole("region", { name: "Backlog" }).getByText("1200 Einträge")).toBeVisible();
  await expect.poll(drawn).toBeLessThan(BOUND);
  expect(app.errors).toEqual([]);
});

for (const what of ["width", "text size"])
  test(`another ${what} counts the lines anew, the line being read stays and a record leads back to it`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Window and find bar of the desktop.");
    await page.setViewportSize({ width: what === "width" ? 780 : 1000, height: 800 });
    const app = await start(page);
    const id = await app.database("Breite", { type: "checklist", recordOpen: "full" }, { long: (n) => n % 3 === 0, text: " mit einem Titel, der nur in der schmalen Spalte umbricht" });
    await open(page, id, CHECK);
    const narrow = await measureAll(page);
    await scrollToRow(page, CHECK, 300);
    const was = await firstSeen(page);
    if (what === "width") await page.setViewportSize({ width: 1300, height: 800 });
    else {
      const { textSizeCss } = await import("../../modules/appearance/text-size-css");
      await page.addStyleTag({ content: textSizeCss("x-large") });
    }
    await expect.poll(async () => Math.abs((await listHeight(page)) - narrow)).toBeGreaterThan(narrow / 20);
    const now = await firstSeen(page);
    expect(now.n).toBe(was.n);
    expect(Math.abs(now.top - was.top)).toBeLessThan(15);
    const counted = await listHeight(page);
    await scrollToRow(page, CHECK, 600);
    await row(page, CHECK, 600).locator(".checklist-title").hover();
    await frames(page);
    const { n } = await firstSeen(page);
    await row(page, CHECK, 600).locator(".checklist-title").click();
    await expect(page.locator(".record-page")).toBeVisible();
    await page.goBack();
    await expect(page.locator(CHECK).first()).toBeAttached();
    await expect.poll(async () => Math.abs((await firstSeen(page)).n - n)).toBeLessThan(6);
    const whole = await measureAll(page);
    expect(Math.abs(counted - whole)).toBeLessThan(whole / 20);
    expect(app.errors).toEqual([]);
  });

for (const [what, groups] of [["width", false], ["text size", false], ["width", true], ["text size", true]] as const)
  test(`a scroll in the moment of another ${what} moves the line being read only by itself${groups ? ", with groups" : ""}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Window of the desktop.");
    await page.setViewportSize({ width: 1000, height: 800 });
    const app = await start(page);
    const view = groups ? { type: "checklist", groupBy: "area" } : { type: "checklist" };
    const id = await app.database("Moment", view, { long: (n) => n % 3 === 0, text: " mit einem Titel, der nur in der schmalen Spalte umbricht" });
    await open(page, id, CHECK);
    await measureAll(page);
    const { textSizeCss } = await import("../../modules/appearance/text-size-css");
    const css = what === "width" ? ".main-scroll { padding-right: 200px !important; }" : textSizeCss("x-large");
    for (const line of groups ? [410, 700, 820, 1100] : [300, 820])
      for (const by of [0, 1, "event", "top"] as const) {
        await scrollToRow(page, CHECK, line);
        await frames(page);
        await frames(page);
        const was = await firstSeen(page);
        const style = await page.evaluateHandle(
          ({ css, by }) => {
            const main = document.querySelector(".main-scroll")!;
            const style = document.head.appendChild(document.createElement("style"));
            style.textContent = css;
            if (by === "event") main.dispatchEvent(new Event("scroll"));
            else if (by === "top") main.scrollTop = 0;
            else if (by) main.scrollTop += by;
            return style;
          },
          { css, by },
        );
        for (let n = 0; n < 4; n++) await frames(page);
        const now = await firstSeen(page);
        const told = `line ${line}, scrolled by ${by}`;
        expect(now.n, told).toBe(by === "top" ? 1 : was.n);
        if (by !== "top") expect(Math.abs(now.top - was.top), told).toBeLessThan(15);
        await style.evaluate((el) => el.remove());
        for (let n = 0; n < 4; n++) await frames(page);
      }
    expect(app.errors).toEqual([]);
  });

for (const away of [0, 1000])
  test(`text below groups that get shorter stays where it is, ${away} px before the end of the page`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
    const app = await start(page);
    const id = await app.database("Kürzer", { type: "checklist", groupBy: "area" }, { long: (n) => (n - 1) % 400 < 60 });
    const text = Array.from({ length: 200 }, (_, n) => `<p>Absatz ${n}</p>`).join("");
    await open(page, await inDocument(page, app, id, text), CHECK);
    await drawn(page, CHECK, "visible");
    await page.locator(".page-title").first().click();
    await page.keyboard.press("ControlOrMeta+f");
    await expect(page.locator(".find-bar").getByRole("searchbox")).toBeFocused();
    await scrollPane(page, "end");
    await frames(page);
    await page.locator(".main-scroll").evaluate((el, by) => {
      el.scrollTop -= by;
    }, away);
    await frames(page);
    await frames(page);
    const seen = () =>
      page.evaluate(() => {
        const pane = document.querySelector(".main-scroll")!;
        const { top } = pane.getBoundingClientRect();
        const first = [...pane.querySelectorAll("p")].find((el) => el.textContent?.startsWith("Absatz") && el.getBoundingClientRect().top > top + 100);
        return `${first?.textContent} ${Math.round(first?.getBoundingClientRect().top ?? 0)}`;
      });
    const before = await seen();
    expect(before).toContain("Absatz");
    const long = await listHeight(page);
    await page.locator(".find-bar").getByRole("searchbox").fill("gibt es nicht");
    await expect(page.locator(CHECK)).toHaveCount(COUNT);
    await frames(page);
    await frames(page);
    expect(await listHeight(page)).toBeLessThan(long - 1000);
    expect(await seen()).toBe(before);
    expect(app.errors).toEqual([]);
  });

for (const away of [0, 300])
  test(`find on the page keeps the line being read when the group above grows and its own group shrinks, ${away} px before the end`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
    const app = await start(page);
    const id = await app.database("Gegenläufig", { type: "checklist", groupBy: "area" }, { areas: ["Nord", "Süd"], long: (n) => (n > 100 && n <= 950) || n > 1198 });
    await open(page, await inDocument(page, app, id), CHECK);
    await drawn(page, CHECK, "visible");
    await page.locator(".page-title").first().click();
    await page.keyboard.press("ControlOrMeta+f");
    await expect(page.locator(".find-bar").getByRole("searchbox")).toBeFocused();
    await reachEnd(page, row(page, CHECK, COUNT));
    await page.locator(".main-scroll").evaluate((el, by) => {
      el.scrollTop -= by;
    }, away);
    await frames(page);
    await frames(page);
    const before = await firstSeen(page);
    const heights = () => page.locator(".checklist-items").evaluateAll((lists) => lists.map((el) => el.getBoundingClientRect().height));
    const [above, own] = await heights();
    await page.locator(".find-bar").getByRole("searchbox").fill("gibt es nicht");
    await expect(page.locator(CHECK)).toHaveCount(COUNT);
    await frames(page);
    await frames(page);
    const [aboveNow, ownNow] = await heights();
    expect(aboveNow - above).toBeGreaterThan(1000);
    expect(ownNow - own).toBeLessThan(-1000);
    const now = await firstSeen(page);
    expect(now.n).toBe(before.n);
    expect(Math.abs(now.top - before.top)).toBeLessThan(3);
    expect(app.errors).toEqual([]);
  });

test("another width leaves the line being read in place with several groups", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Window of the desktop.");
  await page.setViewportSize({ width: 790, height: 800 });
  const app = await start(page);
  await open(page, await app.database("Gruppenbreite", { type: "checklist", groupBy: "area" }, { long: (n) => n % 2 === 0 }), CHECK);
  for (const [from, to, line] of [[790, 1350, 980], [1350, 790, 980], [790, 1350, 500], [790, 1350, 1150]] as const) {
    await page.setViewportSize({ width: from, height: 800 });
    await measureAll(page);
    await scrollToRow(page, CHECK, line);
    await frames(page);
    const was = await firstSeen(page);
    await page.setViewportSize({ width: to, height: 800 });
    await frames(page);
    await frames(page);
    expect((await firstSeen(page)).n).toBe(was.n);
  }
  expect(app.errors).toEqual([]);
});

test("a hundred groups: scrolling compares each list with the focus once, not with every other list", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const areas = Array.from({ length: 100 }, (_, i) => `Gruppe ${i + 1}`);
  const id = await app.database("Gruppen", { type: "checklist", groupBy: "area" }, { areas });
  await open(page, id, CHECK);
  await expect(page.locator(".virtual-spacer").first()).toBeAttached();
  await page.locator(".checklist-group-header button").nth(2).focus();
  await frames(page);
  const compared = await page.evaluate(async () => {
    const next = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const contains = Node.prototype.contains;
    let calls = 0;
    Node.prototype.contains = function (other) {
      calls++;
      return contains.call(this, other);
    };
    document.querySelector(".main-scroll")!.scrollTop += 40;
    await next();
    Node.prototype.contains = contains;
    return calls;
  });
  expect(compared).toBeGreaterThan(0);
  expect(compared).toBeLessThan(1000);
  await page.locator(".checklist-group-header button").nth(49).focus();
  await scrollPane(page, "start");
  await frames(page);
  await page.keyboard.press("Tab");
  expect(await page.evaluate((line) => document.activeElement?.closest(line)?.textContent, CHECK)).toContain(name(589));
  expect(app.errors).toEqual([]);
});

test("a record opened as a page leads back to the same place, also with titles of several lines", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Phones open records differently.");
  const app = await start(page);
  const id = await app.database("Zurück", { type: "checklist", recordOpen: "full" }, { long: (n) => n < 200 || n % 3 === 0 });
  await open(page, id, CHECK);
  await scrollToRow(page, CHECK, 700);
  const seen = () =>
    page.evaluate((rows) => {
      const pane = document.querySelector(".main-scroll")!.getBoundingClientRect();
      const first = [...document.querySelectorAll(rows)].find((el) => el.getBoundingClientRect().bottom > pane.top);
      return Number(first?.textContent?.match(/Zeile (\d{4})/)?.[1]);
    }, CHECK);
  const height = () => page.locator(".checklist-items").evaluate((el) => el.getBoundingClientRect().height);
  await row(page, CHECK, 700).locator(".checklist-title").hover();
  await frames(page);
  const was = await seen();
  const counted = await height();
  await row(page, CHECK, 700).locator(".checklist-title").click();
  await expect(page.locator(".record-page")).toBeVisible();
  await expect(page.locator(CHECK)).toHaveCount(0);
  await page.goBack();
  await expect(page.locator(CHECK).first()).toBeAttached();
  await expect.poll(async () => Math.abs((await seen()) - was)).toBeLessThan(6);
  expect(Math.abs((await height()) - counted)).toBeLessThan(200);
  expect(app.errors).toEqual([]);
});

test("the find bar counts right and stays in place while records are ticked and added", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
  const app = await start(page);
  const id = await app.database("Mitlesen", { type: "checklist", groupBy: "area" }, { long: (n) => n % 5 === 0 });
  await open(page, await inDocument(page, app, id), CHECK);
  await page.locator(".page-title").first().click();
  await page.keyboard.press("ControlOrMeta+f");
  const count = page.locator(".find-count");
  await page.locator(".find-bar").getByRole("searchbox").fill("Zeile 0");
  await expect(count).toHaveText("1/999");
  await page.keyboard.press("Shift+Enter");
  await expect(count).toHaveText("999/999");
  await expect(row(page, CHECK, 999)).toBeInViewport();
  const top = async () => (await row(page, CHECK, 995).boundingBox())!.y;
  await row(page, CHECK, 998).locator("input[type=checkbox]").click();
  await expect(count).toHaveText("998/998");
  const was = await top();
  const { rows } = z.object({ rows: z.array(z.object({ id: z.string(), version: z.number(), cells: z.object({ title: z.string() }) })) }).parse(await (await page.request.get(`/api/pages/${id}`)).json());
  const other = rows.find((r) => r.cells.title.startsWith(name(10)))!;
  await app.command({ action: "row.update", pageId: id, rowId: other.id, version: other.version, cells: { done: true } });
  await expect(count).toHaveText("997/997", { timeout: 15_000 });
  await app.command({ action: "rows.import", pageId: id, rows: Array.from({ length: 5 }, () => ({ title: "Zeile 0000 neu", done: false, area: "Nord" })) });
  await expect(count).toHaveText("1002/1002", { timeout: 15_000 });
  expect(Math.abs((await top()) - was)).toBeLessThan(3);
  expect(app.errors).toEqual([]);
});

test("a change of the page is searched while walking through the matches, the match one is at stays", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
  const app = await start(page);
  const id = await app.database("Schritte", { type: "checklist" });
  await open(page, await inDocument(page, app, id), CHECK);
  await page.locator(".page-title").first().click();
  await page.keyboard.press("ControlOrMeta+f");
  const find = page.locator(".find-bar");
  await find.getByRole("searchbox").fill("Zeile 11");
  await expect(find.locator(".find-count")).toHaveText("1/100");
  await expect(row(page, CHECK, 1100)).toBeInViewport();
  for (let n = 2; n <= 6; n++) {
    await page.keyboard.press("Enter");
    await expect(find.locator(".find-count")).toHaveText(`${n}/100`);
  }
  await row(page, CHECK, 1150).locator(".checklist-title-text").evaluate((el) => {
    el.firstChild!.nodeValue = "Anders";
  });
  await expect(find.locator(".find-count")).toHaveText("6/99");
  await row(page, CHECK, 1101).locator(".checklist-title-text").evaluate((el) => {
    el.firstChild!.nodeValue = "Anders";
  });
  await expect(find.locator(".find-count")).toHaveText("5/98");
  expect(app.errors).toEqual([]);
});

const open800 = "800 offen · 0 erledigt";
const openAll = "1200 offen · 0 erledigt";
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return `${el?.closest("li")?.textContent?.match(/Zeile (\d{4})/)?.[1] ?? "-"} ${el?.matches("input") ? "tick" : el?.matches(".checklist-title, .sprint-row-title") ? "title" : (el?.tagName ?? "")}`;
  });
const selectedLines = (page: Page) => page.evaluate(() => (getSelection()!.rangeCount ? (getSelection()!.getRangeAt(0).cloneContents().textContent!.match(/(?:^|Zei)le \d{4}/g)?.length ?? 0) : 0));
async function selectLines(page: Page, rows: string, from: number, to: number) {
  await page.evaluate(
    ([rows, from, to]) => {
      const text = (n: string) => [...document.querySelectorAll(`${rows} .checklist-title-text, ${rows} .sprint-row-title`)].find((el) => el.textContent!.includes(n))!.firstChild!;
      getSelection()!.setBaseAndExtent(text(from), 3, text(to), 10);
    },
    [rows, name(from), name(to)] as const,
  );
}

test("a filter changed by somebody else keeps the focus where it is: Tab and Space open the same record", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Fokus", { type: "checklist" });
  await open(page, id, CHECK);
  await row(page, CHECK, 5).getByRole("checkbox").focus();
  await change(app, id, only(["Nord", "Süd"]));
  await expect(page.getByText(open800)).toBeVisible();
  await frames(page);
  expect(await focused(page)).toBe("0005 tick");
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("0005 title");
  await page.keyboard.press("Space");
  await expect(page.getByRole("dialog").getByText(name(5)).first()).toBeVisible();
  expect((await app.read(id)).rows.filter((r) => r.cells.done)).toEqual([]);
  expect(app.errors).toEqual([]);
});

const holdFrames = (page: Page) =>
  page.evaluate(() => {
    const real = window.requestAnimationFrame;
    const late: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (run) => late.push(run);
    const again = () => {
      window.requestAnimationFrame = real;
      for (const run of late) real(run);
    };
    window.addEventListener("frames-again", again, { once: true });
  });
const releaseFrames = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("frames-again")));

test("a record focused far down stays focused when the filter changes before the next frame", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Sofort", { type: "checklist" });
  await open(page, id, CHECK);
  for (const [line, areas] of [[790, ["Süd", "West"]], [1190, ["Nord", "West"]]] as const) {
    await scrollToRow(page, CHECK, line);
    await holdFrames(page);
    await row(page, CHECK, line).getByRole("checkbox").focus();
    await change(app, id, only([...areas]));
    await expect(page.getByText(open800)).toBeAttached({ timeout: 20_000 });
    await releaseFrames(page);
    await frames(page);
    expect(await focused(page)).toBe(`${name(line).slice(6)} tick`);
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe(`${name(line).slice(6)} title`);
    await change(app, id, { filters: [] });
    await expect(page.getByText(openAll)).toBeAttached({ timeout: 20_000 });
  }
  expect(app.errors).toEqual([]);
});

test("Tab goes on from the place of a focused record that somebody else filters out with its neighbours", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Verschwunden", { type: "checklist" });
  await open(page, id, CHECK);
  const cases = [
    [965, ["Nord", "Süd"], "Shift+Tab", 800],
    [600, ["Nord", "West"], "Tab", 801],
    [965, ["Nord", "Süd"], "Shift+Tab", 400],
    [200, ["Süd", "West"], "Tab", 401],
  ] as const;
  for (const [line, areas, key, next] of cases) {
    await scrollToRow(page, CHECK, line);
    await row(page, CHECK, line).getByRole("checkbox").focus();
    await change(app, id, only([...areas]));
    await expect(row(page, CHECK, line)).toHaveCount(0, { timeout: 20_000 });
    await idle(page);
    expect(await focused(page)).toBe("- BODY");
    await page.keyboard.press(key);
    expect(await focused(page), `${line} ${key}`).toContain(name(next).slice(6));
    await expect(row(page, CHECK, next)).toBeInViewport();
  }
  expect(app.errors).toEqual([]);
});

test("Tab goes on from a record whose handle was clicked again before somebody else filters it out", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Mouse and keyboard of the desktop.");
  const app = await start(page);
  const id = await sprints(app, "Griff");
  await open(page, id, SPRINT);
  for (const [key, next] of [["Tab", 801], ["Shift+Tab", 400]] as const) {
    await scrollToRow(page, SPRINT, 600);
    for (let n = 0; n < 2; n++) await row(page, SPRINT, 600).locator(".sprint-row-handle").click();
    expect(await focused(page)).toBe("0600 BUTTON");
    await change(app, id, only(["Nord", "West"]));
    await expect(row(page, SPRINT, 600)).toHaveCount(0, { timeout: 20_000 });
    await idle(page);
    expect(await focused(page)).toBe("- BODY");
    await page.keyboard.press(key);
    expect(await focused(page), key).toContain(name(next).slice(6));
    await change(app, id, { filters: [] });
    await expect(page.getByText("1200 Einträge")).toBeAttached({ timeout: 20_000 });
  }
  expect(app.errors).toEqual([]);
});

const hide = async (app: App, id: string, from: number, to: number) => {
  const { rows } = planned.pick({ rows: true }).parse(await (await app.page.request.get(`/api/pages/${id}`)).json());
  const list = rows.filter((r) => lineOf(r) >= from && lineOf(r) <= to);
  for (let at = 0; at < list.length; at += 200)
    await app.command({ action: "rows.bulk", pageId: id, operation: "update", rows: list.slice(at, at + 200).map(({ id, version }) => ({ id, version })), cells: { area: "West" } });
};
async function threeLists(app: App, title: string) {
  const id = await sprints(app, title);
  await app.command({ action: "sprint.create", pageId: id });
  const { sprints: made } = z.object({ database: z.object({ settings: z.object({ sprints: z.array(z.object({ id: z.string() })) }) }) }).parse(await (await app.page.request.get(`/api/pages/${id}`)).json()).database.settings;
  const { rows, field } = await plan(app, id);
  for (let at = 0; at < COUNT; at += 200) {
    const list = rows.filter((r) => lineOf(r) > at && lineOf(r) <= at + 200).map(({ id, version }) => ({ id, version }));
    await app.command({ action: "rows.bulk", pageId: id, operation: "update", rows: list, cells: { area: "Nord", [field]: at < 400 ? made[0].id : at < 800 ? made[1].id : "" } });
  }
  const { database } = await plan(app, id);
  await app.command({ action: "database.update", pageId: id, version: database.version, fields: database.fields, views: database.views.map((v) => ({ ...v, filters: without(["West"]) })) });
  return id;
}
const readOnly = (page: Page, id: string) =>
  page.route(`**/api/pages/${id}*`, async (route) => {
    const headers = { ...route.request().headers() };
    delete headers["if-none-match"];
    const response = await route.fetch({ headers });
    await route.fulfill({ response, status: 200, json: { ...(await response.json()), role: "viewer" } });
  });

test("Tab goes on from a record that is filtered out in the frame of a second click on it", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Mouse and keyboard of the desktop.");
  const app = await start(page);
  const id = await sprints(app, "Im selben Bild");
  await open(page, id, SPRINT);
  for (const [key, next] of [["Tab", 801], ["Shift+Tab", 400]] as const) {
    await scrollToRow(page, SPRINT, 600);
    const handle = row(page, SPRINT, 600).locator(".sprint-row-handle");
    await handle.focus();
    const box = (await handle.boundingBox())!;
    await holdFrames(page);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await change(app, id, only(["Nord", "West"]));
    await expect(row(page, SPRINT, 600)).toHaveCount(0, { timeout: 20_000 });
    await releaseFrames(page);
    await idle(page);
    await scrollPane(page, "end");
    await idle(page);
    await page.keyboard.press(key);
    expect(await focused(page), key).toContain(name(next).slice(6));
    await change(app, id, { filters: [] });
    await expect(page.getByText("1200 Einträge")).toBeAttached({ timeout: 20_000 });
  }
  expect(app.errors).toEqual([]);
});

test("Tab goes on from a record that was filtered out before a swipe", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "Touch of the phone.");
  const app = await start(page);
  const id = await app.database("Wischen", { type: "checklist" });
  await open(page, id, CHECK);
  const cdp = await page.context().newCDPSession(page);
  const finger = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x: 190, y }] });
  for (const [key, next] of [["Tab", 801], ["Shift+Tab", 400]] as const) {
    await scrollToRow(page, CHECK, 600);
    await row(page, CHECK, 600).getByRole("checkbox").focus();
    await change(app, id, only(["Nord", "West"]));
    await expect(row(page, CHECK, 600)).toHaveCount(0, { timeout: 20_000 });
    await idle(page);
    const top = () => page.locator(".main-scroll").evaluate((el) => el.scrollTop);
    const before = await top();
    for (let swipe = 0; swipe < 4; swipe++) {
      await finger("touchStart", 300);
      for (let y = 330; y <= 750; y += 30) await finger("touchMove", y);
      await frames(page);
      await frames(page);
      await finger("touchMove", 751);
      await finger("touchEnd");
    }
    await expect.poll(top).toBeLessThan(before - 1000);
    await idle(page);
    await page.keyboard.press(key);
    expect(await focused(page), key).toContain(name(next).slice(6));
    await change(app, id, { filters: [] });
    await expect(page.getByText(openAll)).toBeAttached({ timeout: 20_000 });
  }
  expect(app.errors).toEqual([]);
});

for (const rights of ["write", "read"] as const)
  test(`Tab goes on to the next sprint when the last record or all of a sprint goes away, with the right to ${rights}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
    const app = await start(page);
    const id = await threeLists(app, "Grenzen");
    if (rights === "read") await readOnly(page, id);
    await open(page, id, SPRINT);
    const cases = [
      [800, 800, 800, 0.85, "Tab", 801],
      [401, 401, 401, 0, "Shift+Tab", 400],
      [600, 402, 799, 0.9, "Tab", 801],
      [801, 801, 1000, 0, "Tab", 1001],
    ] as const;
    for (const [line, from, to, share, key, next] of cases) {
      await scrollToRow(page, SPRINT, line);
      await row(page, SPRINT, line).locator(".sprint-row-title").focus();
      await hide(app, id, from, to);
      await expect(row(page, SPRINT, line)).toHaveCount(0, { timeout: 20_000 });
      await idle(page);
      await page.locator(".main-scroll").evaluate((el, share) => {
        el.scrollTop = el.scrollHeight * share;
      }, share);
      await idle(page);
      await page.keyboard.press(key);
      if (rights === "read" || key === "Tab") expect(await focused(page), `${line} ${key}`).toContain(name(next).slice(6));
      else expect(await focused(page)).toBe("- BUTTON");
      await page.locator(".page-title").first().focus();
    }
    expect(app.errors).toEqual([]);
  });

test("Tab goes on from the last match after the find bar is closed and the page scrolled", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
  const app = await start(page);
  await open(page, await app.database("Gefunden", { type: "checklist" }), CHECK);
  for (const [key, control] of [["Tab", "0900 BUTTON"], ["Shift+Tab", "0900 title"]] as const) {
    await openFind(page);
    await page.locator(".find-bar").getByRole("searchbox").fill(name(900));
    await expect(page.locator(".find-count")).toHaveText("1/1");
    await expect(row(page, CHECK, 900)).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(page.locator(".find-bar")).toHaveCount(0);
    await scrollPane(page, "start");
    await idle(page);
    await page.keyboard.press(key);
    expect(await focused(page), key).toBe(control);
  }
  expect(app.errors).toEqual([]);
});

test("a step in the find bar waits for the search after the bar is opened again or its text is typed again", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
  const app = await start(page);
  const id = await app.database("Noch einmal", { type: "checklist" });
  await open(page, await inDocument(page, app, id), CHECK);
  await page.evaluate(() => {
    const wait = window.setTimeout.bind(window);
    const stop = window.clearTimeout.bind(window);
    const stopped = new Set<number>();
    window.setTimeout = ((run: () => void, ms?: number) => {
      if (ms !== 120 && ms !== 250) return wait(run, ms);
      const id: number = wait(function search() {
        if (stopped.has(id)) return;
        if (document.documentElement.hasAttribute("data-hold")) wait(search, 30);
        else run();
      }, ms);
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id: number) => {
      stopped.add(id);
      stop(id);
    }) as typeof window.clearTimeout;
  });
  const hold = (on: boolean) => page.evaluate((on) => document.documentElement.toggleAttribute("data-hold", on), on);
  const bar = page.locator(".find-bar");
  const box = bar.getByRole("searchbox");
  const count = bar.locator(".find-count");
  const openBar = async () => {
    await page.locator(".page-title").first().click();
    await expect(async () => {
      await page.keyboard.press("ControlOrMeta+f");
      await expect(box).toBeFocused({ timeout: 1000 });
    }).toPass();
  };
  const steps = [
    () => box.press("Enter"),
    () => box.press("Shift+Enter"),
    () => bar.getByRole("button", { name: "Nächster Treffer" }).click(),
    () => bar.getByRole("button", { name: "Vorheriger Treffer" }).click(),
  ];
  const found = () => page.evaluate(() => [...(CSS.highlights.get("find-current") ?? [])].map(String).join());
  const walks = async (of: number) => {
    await expect.poll(found).toBe("Zeile 099");
    await expect(count).toHaveText(`1/${of}`);
    for (const [i, at] of [2, 1, 2, 1].entries()) {
      await steps[i]();
      await expect(count).toHaveText(`${at}/${of}`);
    }
  };
  await openBar();
  await box.fill("Zeile 099");
  await walks(10);
  for (let n = 0; n < 2; n++) await box.press("Enter");
  await expect(count).toHaveText("3/10");
  await box.press("Escape");
  await expect(bar).toHaveCount(0);
  const { id: rowId, version } = (await app.read(id)).rows[990];
  await app.command({ action: "row.update", pageId: id, rowId, version, cells: { title: "Anders" } });
  await scrollPane(page, "start");
  await idle(page);

  await hold(true);
  await openBar();
  for (const step of steps) {
    await step();
    await frames(page);
    await expect(count).toHaveText("3/10");
  }
  await hold(false);
  await walks(9);

  await box.press("Escape");
  await hold(true);
  await openBar();
  await box.press("Enter");
  await box.press("Escape");
  await expect(bar).toHaveCount(0);
  await openBar();
  await box.press("Enter");
  await hold(false);
  await walks(9);

  await hold(true);
  await box.fill("");
  await box.press("Enter");
  await expect(count).toHaveText("");
  await box.fill("gibt es nicht");
  await box.press("Enter");
  await hold(false);
  await expect(count).toHaveText("Keine Treffer");
  await box.press("Enter");
  await hold(true);
  await box.fill("Zeile 099");
  await box.press("Enter");
  await hold(false);
  await walks(9);
  expect(app.errors).toEqual([]);
});

test("Enter right after the text of the find bar is cleared leaves this list and the next one bounded", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Find bar of the desktop.");
  const app = await start(page);
  const next = await app.database("Danach", { type: "checklist" });
  await open(page, await app.database("Geleert", { type: "checklist" }), CHECK);
  await openFind(page);
  const box = page.locator(".find-bar").getByRole("searchbox");
  await box.fill("Zeile 099");
  await expect(page.locator(".find-count")).toHaveText("1/10");
  await box.evaluate(async (el: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => queueMicrotask(() => queueMicrotask(() => r(null))));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await idle(page);
  expect(await page.locator(CHECK).count()).toBeLessThan(BOUND);
  await page.keyboard.press("Escape");
  await expect(page.locator(".find-bar")).toHaveCount(0);
  const { rows } = await app.read(next);
  await page.goto(`/#page=${next}`);
  await expect(page.locator(`[data-row-id="${rows[0].id}"]`)).toBeVisible({ timeout: 30_000 });
  await idle(page);
  expect(await page.locator(CHECK).count()).toBeLessThan(BOUND);
  expect(app.errors).toEqual([]);
});

test("Tab goes on from a press that the page cancels, also after the focused record was filtered out", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Mouse and keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Abgebrochen", { type: "checklist" });
  await open(page, id, CHECK);
  await page.evaluate(() => {
    addEventListener("mousedown", (event) => event.preventDefault(), { capture: true });
    addEventListener("click", (event) => event.stopPropagation(), { capture: true });
  });
  for (const [key, control] of [["Tab", "0900 BUTTON"], ["Shift+Tab", "0900 tick"]] as const) {
    await scrollToRow(page, CHECK, 600);
    await row(page, CHECK, 600).getByRole("checkbox").focus();
    await change(app, id, only(["Nord", "West"]));
    await expect(row(page, CHECK, 600)).toHaveCount(0, { timeout: 20_000 });
    await scrollToRow(page, CHECK, 900);
    await row(page, CHECK, 900).locator(".checklist-title").click();
    expect(await focused(page)).toBe("- BODY");
    await idle(page);
    await scrollPane(page, "start");
    await idle(page);
    await page.keyboard.press(key);
    expect(await focused(page), key).toBe(control);
    await change(app, id, { filters: [] });
    await expect(page.getByText(openAll)).toBeAttached({ timeout: 20_000 });
  }
  expect(app.errors).toEqual([]);
});

test("a tick focuses the next record before Tab, also when somebody else moved one above it before", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Verschoben", { type: "checklist" });
  await open(page, id, CHECK);
  await row(page, CHECK, 5).getByRole("checkbox").focus();
  const { database, rows } = await app.read(id);
  const find = (n: number) => rows.find((r) => r.cells.title === name(n))!;
  await app.command({ action: "row.move", pageId: id, viewId: "view", version: database.version, rowId: find(1000).id, rowVersion: find(1000).version, targetId: find(5).id, placement: "before" });
  await expect(row(page, CHECK, 1000)).toBeInViewport({ timeout: 20_000 });
  await idle(page);
  expect(await focused(page)).toBe("0005 tick");
  await page.keyboard.press("Space");
  await expect(row(page, CHECK, 5)).toHaveCount(0);
  await idle(page);
  expect(await focused(page)).toBe("0006 tick");
  await page.keyboard.press("Tab");
  expect(await focused(page)).toBe("0006 title");
  expect(app.errors).toEqual([]);
});

test("an open record that changes its group gets the focus back when it closes", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  const id = await app.database("Gruppe", { type: "checklist", groupBy: "area" });
  await open(page, id, CHECK);
  for (const [line, area, counts] of [[200, "Süd", ["399", "401", "400"]], [1000, "Nord", ["400", "401", "399"]]] as const) {
    await scrollToRow(page, CHECK, line);
    await row(page, CHECK, line).locator(".checklist-title").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    const { id: rowId, version } = (await app.read(id)).rows.find((r) => r.cells.title.startsWith(name(line)))!;
    await app.command({ action: "rows.bulk", pageId: id, operation: "update", rows: [{ id: rowId, version }], cells: { area } });
    await expect(page.locator(".checklist-group-count")).toHaveText([...counts], { timeout: 20_000 });
    await idle(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await idle(page);
    expect(await focused(page)).toBe(`${name(line).slice(6)} title`);
    await expect(row(page, CHECK, line)).toBeInViewport();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe(`${name(line).slice(6)} BUTTON`);
  }
  expect(await page.locator(CHECK).count()).toBeLessThan(BOUND);
  expect(app.errors).toEqual([]);
});

test("the panel beside a long checklist gives the focus back to the record that opened it", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Panel of the desktop.");
  const app = await start(page);
  await open(page, await app.database("Daneben", { type: "checklist", recordOpen: "side" }), CHECK);
  const title = (n: number) => row(page, CHECK, n).locator(".checklist-title");
  const panel = page.locator(".side-panel-record");
  for (const close of ["button", "Escape"] as const) {
    await scrollToRow(page, CHECK, 20);
    await title(20).focus();
    await page.keyboard.press("Enter");
    await expect(panel).toContainText(name(20));
    await scrollToRow(page, CHECK, 900);
    await title(900).click();
    await expect(panel).toContainText(name(900));
    await idle(page);
    const button = panel.getByRole("button", { name: /schließen/i }).first();
    if (close === "button") await button.click();
    else {
      await button.focus();
      await page.keyboard.press("Escape");
    }
    await expect(panel).toHaveCount(0);
    await idle(page);
    expect(await focused(page), close).toBe("0020 title");
    expect(await page.locator(CHECK).count()).toBeLessThan(BOUND);
  }
  expect(app.errors).toEqual([]);
});

test("a record of a long checklist opened by key after scrolling away gets the focus back when it closes", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
  const app = await start(page);
  await open(page, await app.database("Zurück", { type: "checklist" }), CHECK);
  for (const line of [5, 500]) {
    await scrollToRow(page, CHECK, line);
    await row(page, CHECK, line).locator(".checklist-title").focus();
    await scrollPane(page, "end");
    await idle(page);
    await page.keyboard.press("Space");
    await expect(page.getByRole("dialog").getByText(name(line)).first()).toBeVisible();
    await idle(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe(`${name(line).slice(6)} title`);
    await page.keyboard.press("Shift+Tab");
    expect(await focused(page)).toBe(`${name(line).slice(6)} tick`);
  }
  expect(app.errors).toEqual([]);
});

test("text selected while a wider search is still being drawn stays selected", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Search of the desktop.");
  const app = await start(page);
  const areas = Array.from({ length: 100 }, (_, i) => `Gruppe ${i + 1}`);
  const id = await app.database("Suche", { type: "checklist", groupBy: "area", filters: [] }, { areas, long: (n) => n <= 800, text: " mit Titel" });
  await open(page, id, CHECK);
  await page.locator(".page-title").first().focus();
  await page.keyboard.press("ControlOrMeta+f");
  const search = page.locator(".toolbar-chip-search input");
  await expect(search).toBeFocused();
  await search.fill("mit Titel");
  await expect(page.getByText(open800)).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const widen = (slice: number) =>
    page.evaluate(
      ([slice, rows, from, to]) =>
        new Promise<boolean>((done) => {
          const input = document.querySelector<HTMLInputElement>(".toolbar-chip-search input")!;
          const texts = [...document.querySelectorAll(`${rows} .checklist-title-text`)];
          const text = (n: string) => texts.find((el) => el.textContent!.includes(n))!.firstChild!;
          const status = [...document.querySelectorAll("[role=status]")].find((el) => /\d+ offen/.test(el.textContent!))!;
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Zeile");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          const { port1, port2 } = new MessageChannel();
          let seen = 0;
          let before = performance.now();
          port1.onmessage = () => {
            const now = performance.now();
            if (now - before > 3) seen++;
            before = now;
            if (status.isConnected && status.textContent!.startsWith("800") && seen < slice) return port2.postMessage(0);
            const early = status.isConnected && status.textContent!.startsWith("800");
            if (early) getSelection()!.setBaseAndExtent(text(from), 3, text(to), 10);
            done(early);
          };
          port2.postMessage(0);
        }),
      [slice, CHECK, name(2), name(8)] as const,
    );
  let early = 0;
  for (const slice of [2, 4, 7]) {
    const during = await widen(slice);
    await expect(page.getByText(openAll)).toBeVisible();
    await idle(page);
    if (during) expect(await selectedLines(page), `${slice}`).toBe(7);
    early += Number(during);
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await search.fill("mit Titel");
    await expect(page.getByText(open800)).toBeVisible();
    await idle(page);
  }
  expect(early).toBeGreaterThan(0);
  expect(app.errors).toEqual([]);
});

test("text stays selected when completed records are unfolded after the grouping was removed", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Mouse of the desktop.");
  const app = await start(page);
  const id = await app.database("Gruppierung", { type: "checklist", groupBy: "area" }, { done: (n) => n % 4 === 0 });
  await open(page, id, CHECK);
  await expect(page.locator(CHECK)).toHaveCount(900);
  await page.getByRole("button", { name: "Erledigt (100)" }).first().click();
  await expect(page.locator(CHECK)).toHaveCount(1000);
  await change(app, id, { groupBy: undefined });
  await expect(page.locator(".checklist-group-header")).toHaveCount(0);
  await selectLines(page, CHECK, 1, 199);
  const before = await selectedLines(page);
  expect(before).toBeGreaterThan(140);
  await page.getByRole("button", { name: "Erledigt (300)" }).evaluate((el: HTMLElement) => el.click());
  await expect(page.locator(CHECK)).toHaveCount(COUNT);
  await idle(page);
  expect(await selectedLines(page)).toBe(before);
  expect(app.errors).toEqual([]);
});

for (const [what, steps] of [["1,200", [[], AREAS.slice(0, 2), AREAS]], ["800", [AREAS, AREAS.slice(0, 2)]]] as const)
  for (const use of ["a half-typed record", "the focus", "selected text"] as const)
    test(`a checklist opened with ${what} lines keeps its way of drawing and ${use} until it is opened again`, async ({ page }, info) => {
      test.skip(info.project.name !== "desktop", "Keyboard of the desktop.");
      const app = await start(page);
      const id = await app.database("Wechsel", { type: "checklist", ...only(what === "800" ? ["Nord", "Süd"] : AREAS) });
      await open(page, id, CHECK);
      const part = what === "800" ? "whole" : "visible";
      await drawn(page, CHECK, part);
      const add = page.getByRole("textbox", { name: "Eintrag hinzufügen" });
      const typing = use === "a half-typed record";
      if (typing) await add.fill("Halb fertig");
      if (use === "the focus") await row(page, CHECK, 5).getByRole("checkbox").focus();
      if (use === "selected text") await selectLines(page, CHECK, 3, 9);
      for (const areas of steps.filter((s) => typing || s.length)) {
        await change(app, id, only([...areas]));
        await expect(page.getByText(`${areas.length * 400} offen · 0 erledigt`)).toBeAttached({ timeout: 20_000 });
        await idle(page);
        if (typing) {
          await expect(add).toHaveValue("Halb fertig");
          await expect(add).toBeFocused();
        }
        if (use === "the focus") expect(await focused(page)).toBe("0005 tick");
        if (use === "selected text") expect(await selectedLines(page)).toBe(7);
        else if (areas.length) await drawn(page, CHECK, part);
      }
      await page.evaluate(() => getSelection()!.removeAllRanges());
      await drawn(page, CHECK, part);
      if (typing) return;
      const last = part === "whole" ? AREAS : AREAS.slice(0, 2);
      await change(app, id, only(last));
      await expect(page.getByText(`${last.length * 400} offen · 0 erledigt`)).toBeAttached({ timeout: 20_000 });
      await page.reload();
      await expect(page.locator(CHECK).first()).toBeVisible();
      await drawn(page, CHECK, part === "whole" ? "visible" : "whole");
      expect(app.errors).toEqual([]);
    });

const NAMED = (value: string) => ({ filters: [{ field: "title", op: "contains", value }] });
const lines = (page: Page, rows: string) => page.locator(rows).evaluateAll((els) => els.map((el) => Number(el.textContent!.match(/Zeile (\d{4})/)?.[1])));
const FEW = Array.from({ length: 9 }, (_, i) => i + 1);

test("a long checklist that a filter leaves with few lines or none is found, printed, selected and walked whole", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Keyboard and print menu of the desktop.");
  const app = await start(page);
  await page.addInitScript(() => {
    window.print = () => {};
  });
  const id = await app.database("Wenige", { type: "checklist" });
  await open(page, id, CHECK);
  await drawn(page, CHECK, "visible");
  await change(app, id, NAMED("Zeile 000"));
  await expect(page.getByText("9 offen · 0 erledigt")).toBeVisible({ timeout: 20_000 });
  expect(await lines(page, CHECK)).toEqual(FEW);

  await row(page, CHECK, 1).getByRole("checkbox").focus();
  for (const n of FEW) {
    expect(await focused(page)).toBe(`${name(n).slice(6)} tick`);
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe(`${name(n).slice(6)} title`);
    if (n < 9) await expect.poll(async () => (await page.keyboard.press("Tab"), focused(page))).toBe(`${name(n + 1).slice(6)} tick`);
  }

  const pane = (await page.locator(".main-scroll").boundingBox())!;
  await page.mouse.click(pane.x + 5, pane.y + pane.height / 2);
  await page.keyboard.press("ControlOrMeta+a");
  await expect.poll(() => selectedLines(page)).toBe(9);
  await page.evaluate(() => getSelection()!.removeAllRanges());

  await openFind(page);
  await page.locator(".find-bar").getByRole("searchbox").fill(name(9));
  await expect(page.locator(".find-count")).toHaveText("1/1");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Seitenaktionen" }).click();
  await searchPageMenu(page, "Drucken / PDF");
  await menuLevel(page);
  await page.getByRole("menuitem", { name: "Drucken / PDF" }).click();
  await page.getByRole("dialog", { name: "Drucken / PDF" }).getByRole("button", { name: "Drucken", exact: true }).click();
  await expect(page.frameLocator("iframe.print-frame").locator(CHECK).filter({ hasText: "Zeile" })).toHaveCount(9, { timeout: 60_000 });

  await change(app, id, NAMED("gibt es nicht"));
  await expect(page.getByText("0 offen · 0 erledigt")).toBeAttached({ timeout: 20_000 });
  await expect(page.locator(CHECK)).toHaveCount(0);
  await change(app, id, { filters: [] });
  await expect(page.getByText(openAll)).toBeAttached({ timeout: 20_000 });
  await drawn(page, CHECK, "visible");
  expect(app.errors).toEqual([]);
});

test("a record is dropped into an empty sprint of a long view that a filter leaves with few lines", async ({ page, context }, info) => {
  const app = await start(page);
  const id = await sprints(app, "Leerer Sprint");
  await open(page, id, SPRINT);
  await drawn(page, SPRINT, "visible");
  const { view } = await plan(app, id);
  await change(app, id, NAMED("Zeile 000"), view.id);
  await expect(page.getByRole("region", { name: "Backlog" }).getByText("9 Einträge")).toBeAttached({ timeout: 20_000 });
  const near = await lines(page, SPRINT);
  expect(near).toEqual(FEW.slice(0, near.length));
  expect(near.length).toBeGreaterThan(4);
  if (info.project.name === "desktop") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const pane = (await page.locator(".main-scroll").boundingBox())!;
    await page.mouse.click(pane.x + 5, pane.y + pane.height / 2);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+c");
    expect(await page.evaluate(async () => (await navigator.clipboard.readText()).match(/false/g)?.length)).toBe(9);
    await page.evaluate(() => getSelection()!.removeAllRanges());
  }
  const sprint = page.getByRole("region", { name: "Sprint 1" });
  await row(page, SPRINT, 2).scrollIntoViewIfNeeded();
  const drag = await lift(page, row(page, SPRINT, 2).locator(".sprint-row-handle"), info.project.name === "mobile");
  await expect(async () => {
    const to = (await sprint.locator("header").boundingBox())!;
    await drag.move({ x: to.x + to.width / 2, y: to.y + to.height / 2 });
    await expect(sprint).toHaveClass(/ drop/, { timeout: 300 });
  }).toPass({ timeout: 20_000 });
  await drag.drop();
  await expect(sprint.locator(SPRINT)).toHaveText([new RegExp(name(2))]);
  await expect.poll(() => sprintOf(app, id, 2)).toBe(true);
  expect((await lines(page, SPRINT)).slice(0, 5)).toEqual([2, 1, 3, 4, 5]);
  expect(app.errors).toEqual([]);
});

test("each sprint view decides for itself how it is drawn", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Tabs of the desktop.");
  const app = await start(page);
  const id = await sprints(app, "Ansichten");
  const { database, view } = await plan(app, id);
  await app.command({ action: "database.update", pageId: id, version: database.version, fields: database.fields, views: [{ ...view, name: "Alles" }, { ...view, id: "kurz", name: "Kurz", ...only(["Nord", "Süd"]) }] });
  await open(page, id, SPRINT);
  const backlog = page.getByRole("region", { name: "Backlog" });
  for (const round of [1, 2]) {
    await drawn(page, SPRINT, "visible");
    await viewTabs(page).getByText("Kurz", { exact: true }).click();
    await expect(backlog.getByText("800 Einträge")).toBeVisible();
    await drawn(page, SPRINT, "whole");
    if (round === 1) {
      await change(app, id, only(AREAS), "kurz");
      await expect(backlog.getByText("1200 Einträge")).toBeVisible({ timeout: 20_000 });
      await drawn(page, SPRINT, "whole");
      await change(app, id, only(["Nord", "Süd"]), "kurz");
      await expect(backlog.getByText("800 Einträge")).toBeVisible({ timeout: 20_000 });
    }
    await viewTabs(page).getByText("Alles", { exact: true }).click();
    await expect(backlog.getByText("1200 Einträge")).toBeVisible();
  }
  expect(app.errors).toEqual([]);
});

test("a checklist in a document keeps focus, selection and drawing while others complete and reopen records", async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  const app = await start(page);
  const id = await app.database("Eingebettet", { type: "checklist" });
  await open(page, await inDocument(page, app, id), CHECK);
  await drawn(page, CHECK, "visible");
  const complete = async (done: boolean) => {
    const { rows } = z.object({ rows: z.array(z.object({ id: z.string(), version: z.number(), cells: z.object({ title: z.string() }) })) }).parse(await (await page.request.get(`/api/pages/${id}`)).json());
    const last = rows.filter((r) => Number(r.cells.title.slice(6)) > 800);
    for (let at = 0; at < last.length; at += 200) await app.command({ action: "rows.bulk", pageId: id, operation: "update", rows: last.slice(at, at + 200).map(({ id, version }) => ({ id, version })), cells: { done } });
    await expect(page.getByText(done ? "800 offen · 400 erledigt" : openAll)).toBeAttached({ timeout: 20_000 });
    await idle(page);
  };
  for (const done of [true, false]) {
    await row(page, CHECK, 5).getByRole("checkbox").focus();
    await complete(done);
    expect(await focused(page)).toBe("0005 tick");
    if (phone) await page.setViewportSize(done ? { width: 740, height: 390 } : { width: 390, height: 740 });
    await idle(page);
    expect(await focused(page)).toBe("0005 tick");
    await drawn(page, CHECK, "visible");
  }
  for (const done of [true, false]) {
    await selectLines(page, CHECK, 3, 9);
    await complete(done);
    expect(await selectedLines(page)).toBe(7);
    await page.evaluate(() => getSelection()!.removeAllRanges());
  }
  expect(app.errors).toEqual([]);
});

test("a view opened long and left short by a filter is drawn whole after the way back from a record", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Phones open records differently.");
  const app = await start(page);
  const id = await app.database("Rückweg", { type: "checklist", recordOpen: "full" });
  await open(page, id, CHECK);
  await change(app, id, only(["Nord", "Süd"]));
  await expect(page.getByText(open800)).toBeAttached({ timeout: 20_000 });
  await drawn(page, CHECK, "visible");
  await scrollToRow(page, CHECK, 400);
  await row(page, CHECK, 400).locator(".checklist-title").click();
  await expect(page.locator(".record-page")).toBeVisible();
  await page.goBack();
  await expect(page.locator(CHECK)).toHaveCount(800);
  await drawn(page, CHECK, "whole");
  await expect.poll(async () => Math.abs((await firstSeen(page)).n - 390)).toBeLessThan(15);
  expect(app.errors).toEqual([]);
});

test("999 lines are all drawn as ever", async ({ page }) => {
  const app = await start(page);
  await open(page, await app.database("Darunter", { type: "checklist", groupBy: "area" }, { count: 999 }), CHECK);
  await expect(page.locator(CHECK)).toHaveCount(999);
  await expect(page.locator(".virtual-spacer")).toHaveCount(0);
  await open(page, await sprints(app, "Darunter", 999), SPRINT);
  await expect(page.locator(SPRINT)).toHaveCount(999);
  await expect(page.locator(".virtual-spacer")).toHaveCount(0);
  await expect(page.locator("[data-virtual-row], .sprint-rows[data-long]")).toHaveCount(0);
  expect(await page.locator(".sprint-row-move .fp-select-value").first().evaluate((el) => getComputedStyle(el, "::before").content)).toBe("none");
  expect(app.errors).toEqual([]);
});
