import { test, expect, type Page } from "@playwright/test";
import { chooseSource } from "./my-tasks-filters";
import { createdResult } from "../helpers/created-result";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const shots = process.env.MY_TASKS_SHOTS;
type Listed = { pageId: string; text: string; checked: boolean; status?: string };

const createdPages: string[] = [];

test.skip(({ viewport }) => (viewport?.width ?? 0) < 700, "mouse drag and right click");

// The account is shared with the specs that follow: tasks left due today make
// their board column taller than the window, and a drag there scrolls the page.
test.afterEach(async ({ page }) => {
  for (const pageId of createdPages.splice(0)) {
    const response = await page.request.post("/api/command", { headers: { origin }, data: { action: "page.delete", pageId } });
    expect(response.ok(), await response.text()).toBe(true);
  }
});

async function signIn(page: Page) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const today = await page.evaluate(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const place = { workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id };
  const item = (text: string, inner = "", checked = false) =>
    `<li data-type="taskItem" data-checked="${checked}" data-due="${today}"><p>${text} <span data-mention="${boot.user.id}" class="mention">@${boot.user.name}</span></p>${inner}</li>`;
  const list = (...items: string[]) => `<ul data-type="taskList">${items.join("")}</ul>`;
  const createPage = async <Input extends { action: string }>(data: Input) => {
    const { id } = createdResult(await command({ ...place, ...data }));
    createdPages.push(id);
    return id;
  };
  const document = (title: string, content: string) => createPage({ action: "page.import", title, content, format: "html" });
  const tasksOf = async (pageId: string) => {
    const { tasks }: { tasks: Listed[] } = await (await page.request.get(`/api/tasks?workspace=${boot.workspace.id}&done=1`)).json();
    return tasks.filter((t) => t.pageId === pageId);
  };
  return { boot, command, today, createPage, item, list, document, tasksOf };
}
const row = (page: Page, text: string) => page.locator(".my-tasks-group li", { hasText: text });

test("undoing a cancelled parent brings its subtasks back", async ({ page }) => {
  const { item, list, document, tasksOf } = await signIn(page);
  const stamp = Date.now();
  const parent = `Messe ${stamp}`;
  const pageId = await document(`Reisen ${stamp}`, list(item(parent, list(item(`Hotel ${stamp}`), item(`Bahn ${stamp}`)))));
  await page.goto("/#tasks");
  await chooseSource(page, "Alle");
  await row(page, parent).locator(".my-task-text").click({ button: "right" });
  await page.getByRole("menuitemradio", { name: "Abgebrochen" }).click();
  await expect.poll(async () => (await tasksOf(pageId)).map((t) => t.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
  await expect(row(page, `Hotel ${stamp}`)).toHaveCount(0);
  await page.locator(".toast").getByRole("button", { name: "Rückgängig" }).click();
  await expect.poll(async () => (await tasksOf(pageId)).map((t) => t.checked)).toEqual([false, false, false]);
  await expect(row(page, `Hotel ${stamp}`)).toBeVisible();
  if (shots) await page.locator(".my-tasks-group", { hasText: parent }).screenshot({ path: `${shots}-cancel.png`, animations: "disabled" });
});

test("a tick refused because the task moved says so and unticks it", async ({ page }) => {
  const { command, item, list, document, tasksOf } = await signIn(page);
  const stamp = Date.now();
  const text = `Rechnung prüfen ${stamp}`;
  const pageId = await document(`Büro ${stamp}`, list(item(`Kaffee ${stamp}`), item(text), item(`Ablage ${stamp}`, "", true)));
  await page.goto("/#tasks");
  await chooseSource(page, "Alle");
  await expect(row(page, text)).toBeVisible();
  const first = (await tasksOf(pageId)).find((t) => t.text.startsWith("Kaffee"))!;
  await command({ action: "task.delete", pageId, index: 0, text: first.text });
  await row(page, text).getByRole("checkbox").click();
  await expect(page.getByText("Die Aufgabe wurde inzwischen geändert. Bitte neu laden.")).toBeVisible();
  await expect(row(page, text).getByRole("checkbox")).not.toBeChecked();
  if (shots) await page.screenshot({ path: `${shots}-moved.png`, animations: "disabled" });
});

test("a record dragged to another day keeps its time", async ({ page }) => {
  const { boot, command, today, createPage } = await signIn(page);
  const stamp = Date.now();
  const title = `Kundentermin ${stamp}`;
  const pageId = await createPage({ action: "page.create", kind: "database", title: `Termine ${stamp}` });
  const { database } = await (await page.request.get(`/api/pages/${pageId}`)).json();
  await command({
    action: "database.update", pageId, version: database.version, views: database.views,
    fields: [
      { id: "title", name: "Aufgabe", type: "text" },
      { id: "status", name: "Status", type: "select", options: ["Offen", "Erledigt"] },
      { id: "who", name: "Person", type: "person" },
      { id: "due", name: "Fällig", type: "date" },
    ],
  });
  const rowId = createdResult(await command({ action: "row.create", pageId, cells: { title, status: "Offen", who: boot.user.id, due: `${today}T14:30` } })).id;
  const due = async () => {
    const { rows }: { rows: { id: string; cells: { due: string } }[] } = await (await page.request.get(`/api/pages/${pageId}`)).json();
    return rows.find((r) => r.id === rowId)?.cells.due;
  };
  await page.goto("/#tasks");
  await chooseSource(page, "Alle");
  const from = (await row(page, title).locator(".my-record-title").boundingBox())!;
  await page.mouse.move(from.x + 10, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + from.height / 2 + 12, { steps: 4 });
  const target = page.locator('.my-tasks-group[data-group="Nächste 7 Tage"]');
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const to = (await target.locator("h2").boundingBox())!;
  await page.mouse.move(to.x + 60, to.y + to.height + 8, { steps: 6 });
  await page.mouse.move(to.x + 64, to.y + to.height + 10, { steps: 2 });
  await expect(target).toHaveClass(/\bover\b/);
  await page.mouse.up();
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  await expect.poll(due).toBe(`${tomorrow}T14:30`);
  await expect(target.locator("li", { hasText: title })).toBeVisible();
  if (!shots) return;
  await page.goto(`/#page=${pageId}`);
  const table = page.locator("table", { hasText: title });
  await expect(table).toContainText("14:30");
  await table.screenshot({ path: `${shots}-time.png`, animations: "disabled" });
});
