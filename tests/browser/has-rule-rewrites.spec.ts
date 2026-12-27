import { test, expect, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { z } from "zod";
import { createdResult } from "../helpers/created-result";
import { docx } from "../helpers/office.fixture";
import { fakeOfficeServer } from "../helpers/office-server";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";

async function setup(page: Page) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await command({ action: "profile.onboarded" });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const create = async (title: string, html = "", parentId?: string) => {
    const { id } = createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, parentId, kind: "document", title }));
    if (html) {
      const { htmlState } = await import("../../modules/document-model/document-server");
      const { generation } = await (await page.request.get(`/api/pages/${id}`)).json();
      await command({ action: "document.sync", pageId: id, generation, update: Buffer.from(htmlState(html)).toString("base64") });
    }
    return id;
  };
  return { create, command, boot };
}
const editorOf = (page: Page) => page.getByLabel("Dokumentinhalt", { exact: true });

test("a task's line keeps room for its people and date, the lines below it their own width", async ({ page }) => {
  const { create } = await setup(page);
  const people = (n: number) => `data-assignees='${JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `person-${i}`, name: `Person ${i}` })))}'`;
  const due = 'data-due="2030-05-06"';
  const task = (text: string, attributes: string, below = "") => `<li data-type="taskItem" data-checked="false" ${attributes}><p>${text}</p>${below}</li>`;
  const html = `<ul data-type="taskList">${[
    task("plain", ""),
    task("date", due, `<p>second line</p><ul><li><p>bullet</p></li></ul><ul data-type="taskList">${task("nested plain", "")}${task("nested date", due)}</ul>`),
    task("person and date", `${due} ${people(1)}`),
    task("two and date", `${due} ${people(2)}`),
    task("person", people(1)),
    task("two", people(2)),
  ].join("")}</ul>`;
  await page.goto(`/#page=${await create(`Rand ${Date.now()}`, html)}`);
  await expect(editorOf(page).locator(".task-meta")).toHaveCount(6, { timeout: 30_000 });
  const rooms = await editorOf(page).locator("li p").evaluateAll((lines) => Object.fromEntries(lines.map((p) => [p.textContent, getComputedStyle(p).paddingRight])));
  expect(rooms).toEqual({
    plain: "0px", date: "96px", "second line": "0px", bullet: "0px", "nested plain": "0px", "nested date": "96px",
    "person and date": "122px", "two and date": "150px", person: "64px", two: "64px",
  });
});

test("the docked keyboard moves the banner, the top bar and the main tab bar, in one frame and in two", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Splits need a wide window.");
  const { create } = await setup(page);
  const stamp = Date.now();
  const [a, b] = [await create(`Haupt ${stamp}`), await create(`Rechts ${stamp}`)];
  await page.goto(`/#page=${a}`);
  await expect(editorOf(page)).toBeVisible({ timeout: 30_000 });
  await page.locator(`.page-nav[data-page-id="${b}"] .page-nav-title`).first().click({ modifiers: ["ControlOrMeta"] });
  const tab = page.locator('.frame-tabs[data-tab-frame="0"]').getByRole("tab").filter({ hasText: `Rechts ${stamp}` });
  await expect(tab).toBeVisible();
  const moved = () =>
    page.evaluate(() => {
      const banner = document.createElement("div");
      banner.className = "offline-banner";
      document.querySelector(".main > .topbar")!.before(banner);
      document.documentElement.classList.add("keyboard-docked");
      document.documentElement.style.setProperty("--keyboard-visible-top", "33px");
      const shell = document.querySelector(".app-shell")!;
      shell.classList.add("keyboard-open");
      const main = document.querySelector(".main")!;
      const out = [main, ...main.querySelectorAll(":scope > *, .split-row > *, .split-row > * > *")]
        .filter((el) => getComputedStyle(el).top === "33px")
        .map((el) => ["offline-banner", "topbar", "frame-tabs"].find((name) => el.classList.contains(name)) ?? el.className);
      const still = [".split-row", ".main-scroll"].map((s) => getComputedStyle(document.querySelector(s)!).top);
      banner.remove();
      document.documentElement.classList.remove("keyboard-docked");
      shell.classList.remove("keyboard-open");
      return { bars: [...new Set(out)].filter((name) => ["offline-banner", "topbar", "frame-tabs"].includes(name)), tabBars: out.filter((name) => name === "frame-tabs").length, still };
    });
  const expected = { bars: ["offline-banner", "topbar", "frame-tabs"], tabBars: 1, still: ["0px", "auto"] };
  expect(await moved()).toEqual(expected);

  const first = page.locator('.frame-tabs[data-tab-frame="0"]').getByRole("tab").filter({ hasText: `Haupt ${stamp}` });
  await first.click();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await page.waitForFunction(() => !document.documentElement.dataset.viewTransition);
  const from = (await tab.boundingBox())!;
  const room = (await page.locator('.split-row [data-split-frame="0"]').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(room.x + room.width - 20, room.y + room.height / 2, { steps: 12 });
  await expect(page.locator(".frame-drop-zone")).toHaveAttribute("data-side", "right");
  await page.mouse.up();
  await expect(page.locator('.frame-tabs[data-tab-frame="1"]')).toBeVisible();
  expect(await moved()).toEqual(expected);
});

test("the arrow takes a page's icon's place on hover and for the keyboard only", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Touch screens show the arrow all the time.");
  const { create } = await setup(page);
  const parent = await create(`Oben ${Date.now()}`);
  await create("Darunter", "", parent);
  await page.goto(`/#page=${parent}`);
  await expect(editorOf(page)).toBeVisible({ timeout: 30_000 });
  const row = page.locator(`.sidebar .page-nav[data-page-id="${parent}"]`).first();
  const icon = row.locator(".page-nav-title > :first-child");
  const arrow = row.locator("button.tree-toggle");
  await editorOf(page).hover();
  await expect(icon).toHaveCSS("opacity", "1");
  await expect(arrow).toHaveCSS("opacity", "0");
  await row.hover();
  await expect(icon).toHaveCSS("opacity", "0");
  await expect(arrow).toHaveCSS("opacity", "1");
  await editorOf(page).hover();
  await expect(icon).toHaveCSS("opacity", "1");
  for (const target of [row, arrow]) {
    await page.keyboard.press("Tab");
    await target.focus();
    await expect(icon).toHaveCSS("opacity", "0");
    await target.blur();
    await expect(icon).toHaveCSS("opacity", "1");
  }
});

test("typing keeps the handle of the block, also of one that is there twice", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The same handles on touch screens.");
  const { create } = await setup(page);
  await page.goto(`/#page=${await create(`Griffe ${Date.now()}`, "<p>Gleich</p><p>Gleich</p><p>Ende</p>")}`);
  const lines = editorOf(page).locator(":scope > p");
  await expect(lines).toHaveCount(3, { timeout: 30_000 });
  const handles = page.locator(".document-block-handle");
  await expect(handles).toHaveCount(3);
  await lines.nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" ganz");
  await expect(page.getByRole("button", { name: "Blockaktionen: Absatz · Gleich ganz", exact: true })).toBeAttached();
  const marked = await handles.evaluateAll((all) => all.map((handle, i) => (handle.dataset.marked = String(i))));
  await page.keyboard.type(" neu", { delay: 60 });
  const typed = page.getByRole("button", { name: "Blockaktionen: Absatz · Gleich ganz neu", exact: true });
  await expect(typed).toBeAttached();
  expect(await handles.evaluateAll((all) => all.map((handle) => handle.getAttribute("data-marked")))).toEqual(marked);
  await typed.click();
  await page.getByRole("menuitem", { name: /^Löschen/ }).click();
  await expect(lines).toHaveText(["Gleich", "Ende"]);
});

test("a letter right after Enter leaves the next block its handle", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The same handles on touch screens.");
  const { create } = await setup(page);
  await page.goto(`/#page=${await create(`Enter ${Date.now()}`, "<p>Anna</p><p>Berta</p><p>Clara</p>")}`);
  const lines = editorOf(page).locator(":scope > p");
  await expect(lines).toHaveCount(3, { timeout: 30_000 });
  await lines.first().click();
  await page.keyboard.press("End");
  await page.keyboard.type("s");
  const handle = (text: string) => page.getByRole("button", { name: `Blockaktionen: Absatz · ${text}`, exact: true });
  for (const text of ["Annas", "Berta", "Clara"]) await expect(handle(text)).toBeAttached();
  for (const text of ["Berta", "Clara"]) await handle(text).evaluate((el, mark) => (el.dataset.marked = mark), text);
  const { before, seen } = await editorOf(page).evaluate(async (dom: HTMLElement & { editor: Editor }) => {
    const { editor } = dom;
    const handles = () => [...document.querySelectorAll<HTMLElement>(".document-block-handle")];
    const positions = () => handles().map((el) => el.dataset.blockPos).join();
    const before = positions();
    editor.commands.splitBlock();
    editor.view.dispatch(editor.state.tr.insertText("X"));
    const seen: { positions: string; blocks: string[] }[] = [];
    for (let frame = 0; frame < 60; frame++) {
      await new Promise((done) => requestAnimationFrame(done));
      const now = positions();
      const blocks = handles().map((el) => {
        const node = editor.state.doc.nodeAt(Number(el.dataset.blockPos));
        return `${el.dataset.marked ?? "-"} at ${node?.isBlock ? node.textContent : "no block"}`;
      });
      const last = seen.at(-1);
      if (last?.positions !== now || last.blocks.join() !== blocks.join()) seen.push({ positions: now, blocks });
    }
    return { before, seen };
  });
  const drawn = seen.filter((picture, i) => i > 0 || picture.positions !== before);
  expect(drawn.length).toBeGreaterThan(0);
  for (const { blocks } of drawn) expect(blocks).toEqual(["- at Annas", "- at X", "Berta at Berta", "Clara at Clara"]);
  await expect(lines).toHaveText(["Annas", "X", "Berta", "Clara"]);
  for (const text of ["Annas", "X", "Berta", "Clara"]) await expect(handle(text)).toBeAttached();
});

test("a letter right after a change that shortens the document throws nothing", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The same handles on touch screens.");
  const { create } = await setup(page);
  await page.goto(`/#page=${await create(`Kürzer ${Date.now()}`, "<p>Ein **fetter*</p><p></p>")}`);
  const lines = editorOf(page).locator(":scope > p");
  await expect(lines).toHaveCount(2, { timeout: 30_000 });
  await lines.first().click();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Blockaktionen: Absatz · Ein **fetter*", exact: true })).toBeAttached();
  const thrown = await editorOf(page).evaluate((dom: HTMLElement & { editor: Editor }) => {
    const { view } = dom.editor;
    const { from } = view.state.selection;
    const tr = view.state.tr.delete(from - 1, from).delete(from - 9, from - 7);
    view.dispatch(tr.addMark(from - 9, from - 3, view.state.schema.marks.bold.create()));
    try {
      view.dispatch(view.state.tr.insertText(" "));
      return "";
    } catch (error) {
      return String(error);
    }
  });
  expect(thrown).toBe("");
  await expect(lines.first()).toHaveText("Ein fetter ");
  await expect(page.getByRole("button", { name: "Blockaktionen: Absatz · Ein fetter", exact: true })).toBeAttached();
});

test("a date edited in a record lines its name up with the field, and with a time the rest goes below", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Phones edit a date in a sheet of its own.");
  const { command, boot } = await setup(page);
  const db = await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Termine ${Date.now()}`, kind: "database" });
  await command({
    action: "database.update",
    pageId: db.id,
    version: (await (await page.request.get(`/api/pages/${db.id}`)).json()).database.version,
    fields: [{ id: "title", name: "Titel", type: "text" }, { id: "date", name: "Datum", type: "date" }],
    views: [{ id: "table", name: "Tabelle", type: "table", filters: [], sorts: [] }],
  });
  const row = await command({ action: "row.create", pageId: db.id, cells: { title: "Mietvertrag", date: "2026-05-01" } });
  await page.goto(`/#page=${db.id}&row=${row.id}`);
  const dialog = page.locator(".record-dialog");
  const value = dialog.getByRole("button", { name: /^Datum: .+, ändern$/ });
  await value.click({ timeout: 60_000 });
  const input = page.locator(".date-input");
  const columns = () => input.evaluate((el) => [...el.children].map((child) => [child.classList.contains("date-part"), getComputedStyle(child).gridColumn]));
  await expect(input).not.toHaveAttribute("data-timed");
  for (const [, column] of await columns()) expect(column).not.toBe("1 / -1");
  await input.getByRole("button", { name: "Uhrzeit hinzufügen: Datum", exact: true }).click();
  await expect(input).toHaveAttribute("data-timed", "true");
  const timed = await columns();
  expect(timed.filter(([part]) => part)).toHaveLength(2);
  for (const [part, column] of timed) expect(column === "1 / -1").toBe(!part);
  const name = await input.evaluate((el) => {
    const row = document.querySelector(".record-dialog .row-property")!;
    const label = row.querySelector(":scope > .row-property-name")!;
    const before = getComputedStyle(label).minHeight;
    row.querySelector(":scope > .row-property-value")!.append(el.cloneNode(true));
    const style = getComputedStyle(label);
    return { before, after: parseFloat(style.minHeight), line: parseFloat(style.fontSize) * 1.5 + 22 };
  });
  expect(name.before).toBe("38px");
  expect(name.after).toBeCloseTo(name.line, 1);
  expect(name.after).toBeGreaterThan(38);
});

test("typing, pointing and scrolling in a long document do not restyle its blocks", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The same style sheets on phones.");
  const { create } = await setup(page);
  const html = Array.from({ length: 1500 }, (_, i) => `<p>Absatz ${i} mit ein paar Worten</p>`).join("");
  await page.goto(`/#page=${await create(`Lang ${Date.now()}`, html)}`);
  const line = editorOf(page).locator(":scope > p", { hasText: "Absatz 700 " });
  await expect(line).toBeAttached({ timeout: 60_000 });
  await line.click();
  await page.waitForTimeout(3000);
  const box = (await line.boundingBox())!;

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const styleTime = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "RecalcStyleDuration")!.value * 1000;
  const cost = async (action: (i: number) => Promise<void>) => {
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const before = await styleTime();
      await action(i);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestIdleCallback(done)))));
      times.push((await styleTime()) - before);
    }
    return times.sort((x, y) => x - y)[2];
  };
  const everything = await cost(async (i) => {
    const seen = await page.evaluate((step) => {
      const sheet = document.createElement("style");
      sheet.textContent = `.document-editor * { outline-offset: ${step}px }`;
      document.head.append(sheet);
      const offset = getComputedStyle(document.querySelector(".document-editor")!.lastElementChild!).outlineOffset;
      sheet.remove();
      return offset;
    }, i + 1);
    expect(seen).toBe(`${i + 1}px`);
  });
  const text = (await line.textContent())!.length;
  const shares = {
    key: (await cost((i) => page.keyboard.press("abcde"[i]))) / everything,
    hover: (await cost((i) => page.mouse.move(box.x + 60, box.y + (i % 2 ? 40 : 160)))) / everything,
    wheel: (await cost(() => page.mouse.wheel(0, 300))) / everything,
  };
  expect((await line.textContent())!.length, "the keys reached the document").toBe(text + 5);
  for (const [action, share] of Object.entries(shares)) expect(share, action).toBeLessThan(0.4);
});

test("one more record in a long checklist does not restyle the others", async ({ page, browser }) => {
  const { command, boot } = await setup(page);
  const { id } = createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Liste ${Date.now()}`, kind: "database" }));
  await command({
    action: "database.update",
    pageId: id,
    version: (await (await page.request.get(`/api/pages/${id}`)).json()).database.version,
    fields: [{ id: "title", name: "Titel", type: "text" }, { id: "done", name: "Fertig", type: "checkbox" }],
    views: [{ id: "check", name: "Liste", type: "checklist", filters: [], sorts: [] }],
  });
  await command({ action: "rows.import", pageId: id, rows: Array.from({ length: 300 }, (_, i) => ({ title: `Eintrag ${i}`, done: false })) });
  await page.goto(`/#page=${id}`);
  await expect(page.locator(".checklist-item")).toHaveCount(300, { timeout: 60_000 });
  await page.waitForTimeout(1500);
  const cdp = await browser.newBrowserCDPSession();
  const update = z.object({ name: z.literal("UpdateLayoutTree"), args: z.object({ elementCount: z.number() }) });
  const counts: number[] = [];
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) {
      const parsed = update.safeParse(event);
      if (parsed.success) counts.push(parsed.data.args.elementCount);
    }
  });
  await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline"] } });
  const seen = await page.evaluate(async () => {
    const row = document.querySelectorAll(".checklist-item")[3];
    const copy = document.importNode(row, true);
    row.after(copy);
    const color = getComputedStyle(copy).color;
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    return color;
  });
  expect(seen).toBeTruthy();
  const complete = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
  await cdp.send("Tracing.end");
  await complete;
  expect(counts.length).toBeGreaterThan(0);
  expect(Math.max(...counts), "elements restyled for one record").toBeLessThan(300);
});

test("the Edit link beside a file's card is no card itself", async ({ page }, info) => {
  const { create, command } = await setup(page);
  const office = await fakeOfficeServer();
  try {
    await command({ action: "admin.settings", settings: { officeServerUrl: office.url } });
    const stamp = `${info.project.name} ${Date.now()}`;
    const home = await create(`Dateien ${stamp}`);
    const upload = async (name: string, mimeType: string, buffer: Buffer) => {
      const response = await page.request.post("/api/upload", { headers: { origin }, multipart: { pageId: home, file: { name, mimeType, buffer } } });
      expect(response.ok(), await response.text()).toBe(true);
      return z.object({ url: z.string() }).parse(await response.json()).url;
    };
    const file = await docx([{ text: "Hallo" }]);
    const table = await upload("Liste.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", file);
    const letter = await upload("Brief.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", file);
    const blocks = ["", ' data-display="full"'].flatMap((display) => [
      `<div data-sheet-file="true" data-title="Liste.xlsx" class="sheet-block"${display}><a href="${table}">Liste.xlsx</a></div>`,
      `<div data-office-file="true" data-title="Brief.docx" class="office-block"${display}><a href="${letter}">Brief.docx</a></div>`,
    ]);
    await page.goto(`/#page=${await create(`Karten ${stamp}`, blocks.join(""))}`);
    const links = editorOf(page).locator(".model-card + a[data-office-edit]");
    await expect(links).toHaveCount(4, { timeout: 30_000 });
    const looks = await links.evaluateAll((list) => list.map((a) => ({ icon: getComputedStyle(a, "::before").content, wide: a.getBoundingClientRect().width > 160, tall: a.getBoundingClientRect().height > 60 })));
    expect(looks).toEqual(Array(4).fill({ icon: "none", wide: false, tall: false }));
  } finally {
    await command({ action: "admin.settings", settings: { officeServerUrl: "" } });
    await office.close();
  }
});
