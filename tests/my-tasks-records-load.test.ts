import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { Window } from "happy-dom";
import type { MyTasksFilters } from "../modules/tasks/my-tasks-filter";
import type { Task } from "../modules/tasks/ui/my-tasks-data";

const win = new Window({ url: "https://flowplan.test/" });
win.document.documentElement.lang = "en";
const browser = {
  window: win, document: win.document, location: win.location, localStorage: win.localStorage,
  Node: win.Node, NodeFilter: win.NodeFilter, Element: win.Element, HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement, HTMLSelectElement: win.HTMLSelectElement, HTMLOptGroupElement: win.HTMLOptGroupElement,
  Event: win.Event, CustomEvent: win.CustomEvent, MouseEvent: win.MouseEvent, KeyboardEvent: win.KeyboardEvent,
  PointerEvent: win.PointerEvent, FocusEvent: win.FocusEvent, MutationObserver: win.MutationObserver,
  ResizeObserver: win.ResizeObserver, CSS: win.CSS, getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(browser)) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  });
}
after(() => win.happyDOM.close());
const hooks = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { shortCircuit: true, format: "module", source: "" } : next(url, context);
  },
});
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryBoundary } = await import("../modules/ui/ui/query-boundary");
const { currentToast, dismissToast, showToast } = await import("../modules/ui/ui/toast");
const { reportError, setErrorToaster } = await import("../modules/ui/ui/ui");
const { MyTasks } = await import("../modules/tasks/ui/my-tasks");
const { default: SidebarTasks } = await import("../modules/tasks/ui/sidebar-tasks");
hooks.deregister();

const record = {
  pageId: "db", database: "Parts", icon: "", rowId: "row", key: "P-1", title: "Doors", rowIcon: "", status: "Open", due: null,
  done: false, tracked: true, people: [], version: 1, editable: true, doneState: { field: "status", value: "Open" },
  titleField: "title", titleEditable: true, statusEditable: true, dueField: "due", dueEditable: true, repeatEditable: true,
};
type ServerRecord = Omit<typeof record, "due"> & { due: string | null };
type ServerState = { records: ServerRecord[]; tasks: Task[]; others: { workspaceId: string; name: string; tasks: Task[] }[] };
const statuses = [{ databaseId: "db", field: "status", options: [{ name: "Open", color: null }, { name: "Doing", color: null }] }];
const FILTERS: MyTasksFilters = { source: "all", person: "mine", range: "any", done: false };

type Held = { tick?: PromiseWithResolvers<void>; add?: PromiseWithResolvers<void>; records?: PromiseWithResolvers<void> };

async function mount(t: TestContext, { records = [record], random = 0, ...props }: { records?: ServerRecord[]; random?: number; workspaces?: { id: string; name: string }[] } = {}) {
  t.mock.method(Math, "random", () => random);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const asked: { databases: string[]; query: string; mine: boolean; open: boolean; due: string; today: string }[] = [];
  const paths: string[] = [];
  const sent: { cells?: Record<string, string> }[] = [];
  const held: Held = {};
  const lost = new Set<string>();
  const slow = { on: false, answers: [] as (() => void)[] };
  const errors: string[] = [];
  const server: ServerState = { records, tasks: [], others: [] };
  t.mock.method(globalThis, "fetch", async (address: string, init?: { body?: string }) => {
    const url = new URL(address, "https://flowplan.test/");
    const action: string = init?.body ? JSON.parse(init.body).action : url.pathname;
    paths.push(action);
    if (action === "/api/records") asked.push(JSON.parse(url.searchParams.get("filter")!));
    if (lost.has(action)) throw new TypeError("Connection lost");
    if (action === "/api/records") await held.records?.promise;
    if (action === "/api/records" && slow.on) await new Promise<void>((resolve) => slow.answers.push(resolve));
    if (action === "/api/records") return Response.json({ records: server.records, databases: [{ id: "db", title: "Parts" }], limited: false, views: [], statuses });
    if (action === "/api/tasks") return Response.json({ tasks: server.tasks, others: server.others, personal: { pageId: null, target: { kind: "page" } } });
    if (action === "/api/tasks/all") return Response.json({ tasks: [], records: server.records, workspaces: props.workspaces, personal: { pageId: null, canAdd: true, target: { kind: "page" } } });
    if (action === "pageReminder.list") return Response.json({ reminders: [] });
    if (action === "tasks.batch") return Response.json({ done: 1, skipped: 0, undo: [{ kind: "row.cells" }] });
    if (action === "task.complete") await held.tick?.promise;
    if (action === "task.add") {
      await held.add?.promise;
      server.records = [...server.records, { ...record, rowId: "new", title: "Windows" }];
      return Response.json({ target: "database", pageId: "db", rowId: "new", title: "Parts" });
    }
    if (action === "task.update") return Response.json({ error: "Changed meanwhile" }, { status: 409 });
    if (action === "row.update") sent.push(JSON.parse(init!.body!));
    if (action === "row.update" || action === "row.repeat") {
      const [current] = server.records;
      if (JSON.parse(init!.body!).version !== current.version) return Response.json({ error: "Changed meanwhile" }, { status: 409 });
      server.records = [{ ...current, version: current.version + 1 }];
    }
    return Response.json({});
  });
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
    dismissToast();
    localStorage.clear();
    assert.deepEqual(errors, []);
  });
  t.after(setErrorToaster((view) => showToast({ text: view.title, detail: view.detail, tone: "error" })));
  const routing = { real: false };
  const onError = (message: string) => {
    if (routing.real) reportError(message);
    else errors.push(message);
  };
  const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 400)));
  const show = async (child: React.ReactElement) => {
    await act(async () => root.render(h(QueryBoundary, { accountId: "member", children: child })));
    await settle();
  };
  const render = (widget?: MyTasksFilters, refresh = 0) =>
    show(h(MyTasks, {
      workspaceId: "work", onOpen() {}, onError, onChanged() {}, workspaces: props.workspaces,
      ...(widget && { widget: { filters: widget, onFilters() {}, max: 6, heading: () => null, placeholder: null, refresh } }),
    }));
  const renderSidebar = () => show(h(SidebarTasks, { workspaceId: "work", onOpen() {}, onAll() {}, onError, onChanged() {} }));
  let seen = 0;
  const requests = () => {
    const n = asked.length - seen;
    seen = asked.length;
    return n;
  };
  const click = async (name: string) => {
    const button = [...host.querySelectorAll("button"), ...document.body.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || b.textContent) === name);
    assert.ok(button, `${name}: ${document.body.textContent}`);
    await act(async () => button.click());
  };
  return { host, asked, paths, sent, held, lost, slow, routing, errors, server, render, renderSidebar, settle, requests, click };
}
async function type(field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null, value: string) {
  assert.ok(field, document.body.textContent);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}

for (const [state, records] of [["empty", []], ["with records", [record]]] as const)
  test(`an open list asks for its records once and then rests – ${state}`, async (t) => {
    const { render, settle, requests, host } = await mount(t, { records: [...records] });
    await render();
    assert.equal(requests(), 1);
    assert.equal(host.querySelectorAll("li[data-task-key]").length, records.length);
    await settle();
    await render();
    assert.equal(requests(), 0);
  });

test("the compact list asks once, again for each other filter and for the start page's reload", async (t) => {
  const { render, requests, asked } = await mount(t);
  await render(FILTERS);
  assert.equal(requests(), 1);
  await render({ ...FILTERS });
  assert.equal(requests(), 0);
  await render({ ...FILTERS, person: "all" });
  assert.equal(requests(), 1);
  assert.equal(asked.at(-1)?.mine, false);
  await render({ ...FILTERS, person: "all", range: "today" });
  assert.equal(requests(), 1);
  assert.equal(asked.at(-1)?.due, "today");
  await render({ ...FILTERS, person: "all", range: "today", done: true });
  assert.equal(requests(), 1);
  assert.equal(asked.at(-1)?.open, false);
  await render({ ...FILTERS, person: "all", range: "today", done: true }, 1);
  assert.equal(requests(), 1);
  await render({ ...FILTERS, person: "all", range: "today", done: true }, 1);
  assert.equal(requests(), 0);
});

test("the sidebar's list asks once and then rests", async (t) => {
  const { renderSidebar, requests, asked } = await mount(t);
  await renderSidebar();
  assert.equal(requests(), 1);
  assert.equal(asked[0].due, "week");
  await renderSidebar();
  assert.equal(requests(), 0);
});

test("the database and the search of the records each ask once", async (t) => {
  const { render, settle, requests, asked, click } = await mount(t);
  await render();
  await click("Filters");
  assert.equal(requests(), 1);
  await type(document.querySelector<HTMLSelectElement>('select[aria-label="Database"]'), "db");
  await settle();
  assert.equal(requests(), 1);
  assert.deepEqual(asked.at(-1)?.databases, ["db"]);
  const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Search records"]');
  await type(search(), "d");
  await type(search(), "do");
  await settle();
  assert.equal(requests(), 1);
  assert.equal(asked.at(-1)?.query, "do");
});

test("a tick-off answered after another filter was chosen reloads the records of that filter", async (t) => {
  const { render, settle, host, asked, held } = await mount(t);
  await render({ ...FILTERS, done: true });
  held.tick = Promise.withResolvers<void>();
  const box = host.querySelector<HTMLInputElement>("li[data-task-key] input[type=checkbox]");
  assert.ok(box);
  await act(async () => box.click());
  await render({ ...FILTERS, done: true, range: "today" });
  const before = asked.length;
  held.tick.resolve();
  await settle();
  assert.equal(asked.length, before + 1);
  assert.equal(asked.at(-1)?.due, "today");
});

async function undoBatchAfter(list: Awaited<ReturnType<typeof mount>>, between: () => Promise<void>) {
  const row = list.host.querySelector("li[data-task-key]");
  assert.ok(row, list.host.textContent);
  await act(async () => {
    row.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await list.click("Delete");
  await list.settle();
  const undo = currentToast()?.action;
  assert.ok(undo);
  await between();
  await list.settle();
  list.paths.length = 0;
  await act(async () => undo.run());
  await list.settle();
}

test("undoing a batch after another filter was chosen reloads the records of that filter", async (t) => {
  localStorage.setItem("flowplan.myTasks.filters", JSON.stringify({ ...FILTERS, done: true }));
  const list = await mount(t);
  await list.render();
  await undoBatchAfter(list, () => list.click("Remove filter: Show completed"));
  assert.deepEqual(list.paths.filter((path) => path.startsWith("/api/")), ["/api/tasks", "/api/records"]);
  assert.equal(list.asked.at(-1)?.open, true);
});

test("undoing a batch of all workspaces after going back to this one reloads its tasks and records", async (t) => {
  localStorage.setItem("flowplan.myTasks.scope", "all");
  const list = await mount(t, { workspaces: [{ id: "work", name: "Work" }, { id: "home", name: "Home" }] });
  await list.render();
  await undoBatchAfter(list, () => list.click("Remove filter: All workspaces"));
  assert.deepEqual(list.paths.filter((path) => path.startsWith("/api/")), ["/api/tasks", "/api/records"]);
});

const failure = "Could not load. Please try again.";
const rowsOf = (host: HTMLElement) => host.querySelectorAll("li[data-task-key]").length;
const WORKSPACES = [{ id: "work", name: "Work" }, { id: "home", name: "Home" }];

for (const [view, widget] of [["page", undefined], ["widget", FILTERS]] as const)
  for (const path of ["/api/tasks", "/api/records"])
    test(`the first ${path} lost on the ${view}: "Try again" loads both, nothing asks by itself`, async (t) => {
      const list = await mount(t);
      list.lost.add(path);
      await list.render(widget);
      assert.deepEqual(list.errors.splice(0), ["Connection lost"]);
      assert.match(list.host.textContent, new RegExp(failure));
      list.paths.length = 0;
      await list.settle();
      assert.equal(list.paths.length, 0);
      await list.click("Try again");
      await list.settle();
      assert.deepEqual(list.errors.splice(0), ["Connection lost"]);
      assert.match(list.host.textContent, new RegExp(failure));
      list.lost.clear();
      await list.click("Try again");
      await list.settle();
      assert.deepEqual(list.paths.filter((path) => path.startsWith("/api/")), ["/api/tasks", "/api/records", "/api/tasks", "/api/records"]);
      assert.doesNotMatch(list.host.textContent, new RegExp(failure));
      assert.equal(rowsOf(list.host), 1);
    });

test("the first answer of all workspaces lost: \"Try again\" loads them", async (t) => {
  localStorage.setItem("flowplan.myTasks.scope", "all");
  const list = await mount(t, { workspaces: WORKSPACES });
  list.lost.add("/api/tasks/all");
  await list.render();
  assert.deepEqual(list.errors.splice(0), ["Connection lost"]);
  assert.match(list.host.textContent, new RegExp(failure));
  list.lost.clear();
  await list.click("Try again");
  await list.settle();
  assert.doesNotMatch(list.host.textContent, new RegExp(failure));
  assert.equal(rowsOf(list.host), 1);
});

test("another filter whose request is lost does not show the rows of the old one", async (t) => {
  const list = await mount(t);
  await list.render(FILTERS);
  assert.equal(rowsOf(list.host), 1);
  list.lost.add("/api/records");
  await list.render({ ...FILTERS, person: "all" });
  assert.deepEqual(list.errors.splice(0), ["Connection lost"]);
  assert.equal(rowsOf(list.host), 0);
  assert.match(list.host.textContent, new RegExp(failure));
  list.lost.clear();
  await list.render({ ...FILTERS, person: "all", range: "today" });
  assert.doesNotMatch(list.host.textContent, new RegExp(failure));
  assert.equal(rowsOf(list.host), 1);
});

test("a failed reload after a change keeps the list", async (t) => {
  const list = await mount(t);
  await list.render(FILTERS);
  list.lost.add("/api/tasks").add("/api/records");
  await list.render(FILTERS, 1);
  assert.deepEqual(list.errors.splice(0), ["Connection lost", "Connection lost"]);
  assert.equal(rowsOf(list.host), 1);
  assert.doesNotMatch(list.host.textContent, new RegExp(failure));
});

test("a reload that fails while the new filter's request runs does not leave the old filter's rows", async (t) => {
  const list = await mount(t);
  await list.render({ ...FILTERS, done: true });
  list.held.tick = Promise.withResolvers<void>();
  const box = list.host.querySelector<HTMLInputElement>("li[data-task-key] input[type=checkbox]");
  assert.ok(box);
  await act(async () => box.click());
  list.held.records = Promise.withResolvers<void>();
  await list.render({ ...FILTERS, done: true, range: "today" });
  assert.equal(list.asked.at(-1)?.due, "today");
  list.lost.add("/api/records");
  const before = list.asked.length;
  list.held.tick.resolve();
  await list.settle();
  assert.equal(list.asked.length, before + 1);
  assert.deepEqual(list.errors.splice(0), ["Connection lost"]);
  assert.equal(rowsOf(list.host), 0);
  assert.match(list.host.textContent, new RegExp(failure));
  list.held.records.resolve();
  await list.settle();
  assert.equal(rowsOf(list.host), 0);
  assert.match(list.host.textContent, new RegExp(failure));
});

async function choose(list: Awaited<ReturnType<typeof mount>>, ...names: string[]) {
  const row = list.host.querySelector("li[data-task-key]");
  assert.ok(row, list.host.textContent);
  await act(async () => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  for (const name of names) {
    const item = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => el.textContent.startsWith(name));
    assert.ok(item, `${name}: ${document.body.textContent}`);
    await act(async () => item.click());
    await list.settle();
  }
}
type Step = (list: Awaited<ReturnType<typeof mount>>) => Promise<void>;
const rename: Step = async (list) => {
  await choose(list, "Edit title");
  const field = list.host.querySelector<HTMLTextAreaElement>("textarea.my-task-title-edit");
  await type(field, "Gates");
  await act(async () => {
    field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
};
const setDate: Step = (list) => choose(list, "Move to …", "Tomorrow");
const setStatus: Step = (list) => choose(list, "Doing");
for (const [name, step] of [["title", rename], ["date", setDate], ["status", setStatus]] as const)
  test(`a record's ${name} refused after a colleague's change is saved at the second try`, async (t) => {
    const list = await mount(t);
    await list.render();
    list.server.records = [{ ...record, version: 2 }];
    list.paths.length = 0;
    await step(list);
    await list.settle();
    assert.deepEqual(list.errors.splice(0), ["Changed meanwhile"]);
    assert.deepEqual(list.paths.filter((path) => path !== "pageReminder.list"), ["row.update", "/api/records"]);
    await step(list);
    await list.settle();
    assert.equal(list.server.records[0].version, 3);
  });

const refusedInToast = () => {
  const toast = currentToast();
  assert.equal(toast?.tone, "error");
  assert.match(`${toast?.text} ${toast?.detail}`, /Changed meanwhile/);
};
const repeatDialogOpen = () => document.querySelector(".my-task-repeat-dialog") !== null;
const daily = () => type(document.querySelector<HTMLSelectElement>('.my-task-repeat-dialog select[aria-label="Repeat"]'), "daily");

test("a repeat rule does not overwrite a colleague's change loaded since the dialog opened; opened again it saves", async (t) => {
  const list = await mount(t, { records: [{ ...record, due: "2030-06-03" }] });
  await list.render(FILTERS);
  await choose(list, "Repeat …");
  await daily();
  list.server.records = [{ ...list.server.records[0], version: 2 }];
  await list.render(FILTERS, 1);
  await list.click("Save");
  await list.settle();
  refusedInToast();
  assert.equal(list.server.records[0].version, 2);
  assert.equal(repeatDialogOpen(), false);
  await choose(list, "Repeat …");
  await daily();
  await list.click("Save");
  await list.settle();
  assert.equal(list.server.records[0].version, 3);
  assert.equal(repeatDialogOpen(), false);
});

test("a task's repeat rule refused because its line moved closes the dialog and loads the list again", async (t) => {
  const list = await mount(t, { records: [] });
  list.server.tasks = [{ pageId: "notes", rowId: null, index: 0, text: "Plan", checked: false, due: "2030-06-03", assigned: true, title: "Notes", icon: "" }];
  await list.render();
  await choose(list, "Repeat …");
  await daily();
  list.paths.length = 0;
  await list.click("Save");
  await list.settle();
  refusedInToast();
  assert.deepEqual(list.paths.filter((path) => path !== "pageReminder.list"), ["task.update", "/api/tasks"]);
  assert.equal(repeatDialogOpen(), false);
});

test("with only the databases shown, a lost request for the tasks does not hide the records", async (t) => {
  const databases: MyTasksFilters = { ...FILTERS, source: "databases" };
  const list = await mount(t);
  await list.render(databases);
  list.lost.add("/api/tasks");
  await list.render({ ...databases, person: "all", done: true });
  assert.deepEqual(list.errors.splice(0), ["Connection lost"]);
  assert.equal(list.asked.at(-1)?.mine, false);
  assert.equal(rowsOf(list.host), 1);
  assert.doesNotMatch(list.host.textContent, new RegExp(failure));
  await list.render({ ...databases, source: "all", person: "all", done: true });
  assert.match(list.host.textContent, new RegExp(failure));
});

test("a record added in all workspaces shows after going back to this one before it was saved", async (t) => {
  localStorage.setItem("flowplan.myTasks.scope", "all");
  const list = await mount(t, { workspaces: WORKSPACES });
  await list.render();
  list.held.add = Promise.withResolvers<void>();
  const input = list.host.querySelector<HTMLInputElement>(".my-tasks-add input[type=text]");
  await type(input, "Windows");
  await act(async () => {
    input!.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await list.click("Remove filter: All workspaces");
  await list.settle();
  assert.equal(rowsOf(list.host), 1);
  list.held.add.resolve();
  await list.settle();
  assert.equal(rowsOf(list.host), 2);
});

const changedElsewhere = () => act(async () => {
  window.dispatchEvent(new CustomEvent("flowplan:workspace-changed", { detail: ["db"] }));
});
const show = (state: "hidden" | "visible") => act(async () => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
});

for (const [view, widget] of [["page", undefined], ["widget", FILTERS]] as const)
  test(`a colleague's change shows in the open list of the ${view}, with one request`, async (t) => {
    const list = await mount(t);
    await list.render(widget);
    list.requests();
    list.server.records = [{ ...record, title: "Gates", version: 2 }];
    await changedElsewhere();
    await list.settle();
    assert.match(list.host.textContent, /Gates/);
    assert.equal(list.requests(), 1);
  });

test("a colleague who writes without a pause costs one request, and one more after the gap", { timeout: 30_000 }, async (t) => {
  const list = await mount(t);
  await list.render();
  list.requests();
  for (let i = 0; i < 5; i++) {
    await changedElsewhere();
    await list.settle();
  }
  assert.equal(list.requests(), 1);
  const before = list.asked.length;
  while (list.asked.length === before) await list.settle();
  assert.equal(list.requests(), 1);
  await list.settle();
  assert.equal(list.requests(), 0);
});

test("a list whose device was offline asks when the connection is back", async (t) => {
  const list = await mount(t);
  await list.render();
  list.requests();
  list.server.records = [];
  await act(async () => window.dispatchEvent(new Event("online")));
  await list.settle();
  assert.equal(list.requests(), 1);
  assert.equal(rowsOf(list.host), 0);
});

test("a hidden tab asks when it is shown again", async (t) => {
  t.after(() => Reflect.deleteProperty(document, "visibilityState"));
  const list = await mount(t);
  await list.render();
  list.requests();
  await show("hidden");
  list.server.records = [];
  await changedElsewhere();
  await list.settle();
  assert.equal(list.requests(), 0);
  await show("visible");
  await list.settle();
  assert.equal(list.requests(), 1);
  assert.equal(rowsOf(list.host), 0);
});

test("a title being edited is not overwritten: the list waits, and the save meets the colleague's version", async (t) => {
  const list = await mount(t);
  await list.render();
  list.requests();
  list.held.records = Promise.withResolvers<void>();
  await changedElsewhere();
  await list.settle();
  assert.equal(list.requests(), 1);
  await choose(list, "Edit title");
  list.server.records = [{ ...record, title: "Gates", version: 2 }];
  list.held.records.resolve();
  await list.settle();
  const field = list.host.querySelector<HTMLTextAreaElement>("textarea.my-task-title-edit");
  await type(field, "Walls");
  await act(async () => {
    field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await list.settle();
  assert.deepEqual(list.errors.splice(0), ["Changed meanwhile"]);
  assert.equal(list.server.records[0].title, "Gates");
  assert.match(list.host.textContent, /Gates/);
});

test("a reload after a colleague's change that fails says nothing and keeps the list", async (t) => {
  const list = await mount(t);
  await list.render();
  list.lost.add("/api/records");
  list.requests();
  await changedElsewhere();
  await list.settle();
  assert.equal(list.requests(), 1);
  assert.equal(rowsOf(list.host), 1);
  assert.doesNotMatch(list.host.textContent, new RegExp(failure));
});

test("after midnight the records of the new day are asked for once", async (t) => {
  localStorage.setItem("flowplan.myTasks.filters", JSON.stringify({ ...FILTERS, range: "today" }));
  const list = await mount(t);
  await list.render();
  const before = list.asked.at(-1)?.today;
  list.requests();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 86_400_000 });
  await list.render();
  await list.settle();
  assert.equal(list.requests(), 1);
  assert.notEqual(list.asked.at(-1)?.today, before);
  await list.render();
  assert.equal(list.requests(), 0);
});

const answer = (list: Awaited<ReturnType<typeof mount>>) => act(async () => list.slow.answers.shift()?.());
const waitFor = async (list: Awaited<ReturnType<typeof mount>>, done: () => boolean) => {
  while (!done()) await list.settle();
};
const away = async (state: "online" | "offline") => {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => state === "online" });
  await act(async () => window.dispatchEvent(new Event(state)));
};

test("a slow first list shows although changes keep coming, and the change is asked for after it", async (t) => {
  const list = await mount(t);
  list.slow.on = true;
  await list.render();
  for (let i = 0; i < 3; i++) {
    await changedElsewhere();
    await list.settle();
  }
  assert.equal(list.requests(), 1);
  await answer(list);
  assert.equal(rowsOf(list.host), 1);
  list.server.records = [];
  await list.settle();
  assert.equal(list.requests(), 1);
  await answer(list);
  await list.settle();
  assert.equal(rowsOf(list.host), 0);
  assert.equal(list.requests(), 0);
});

test("the slow answer to a new filter shows although changes keep coming", async (t) => {
  const list = await mount(t);
  await list.render(FILTERS);
  list.slow.on = true;
  await list.render({ ...FILTERS, person: "all" });
  list.requests();
  await changedElsewhere();
  await list.settle();
  assert.equal(list.requests(), 0);
  list.server.records = [{ ...record, title: "Gates" }];
  await answer(list);
  assert.match(list.host.textContent, /Gates/);
  await list.settle();
  assert.equal(list.requests(), 1);
  assert.equal(list.asked.at(-1)?.mine, false);
  await answer(list);
});

test("a filter chosen during a live reload wins over its late answer", async (t) => {
  const list = await mount(t);
  await list.render(FILTERS);
  list.slow.on = true;
  await changedElsewhere();
  await list.settle();
  await list.render({ ...FILTERS, person: "all" });
  assert.equal(list.slow.answers.length, 2);
  const [live, filter] = list.slow.answers.splice(0);
  list.server.records = [{ ...record, title: "Gates" }];
  await act(async () => filter());
  assert.match(list.host.textContent, /Gates/);
  list.server.records = [];
  await act(async () => live());
  await list.settle();
  assert.match(list.host.textContent, /Gates/);
});

test("a live reload that takes longer than the gap is not thrown away by the next change", { timeout: 30_000 }, async (t) => {
  const list = await mount(t);
  await list.render();
  list.slow.on = true;
  list.requests();
  for (let i = 0; i < 16; i++) {
    await changedElsewhere();
    await list.settle();
  }
  assert.equal(list.requests(), 1);
  list.server.records = [{ ...record, title: "Gates", version: 2 }];
  await answer(list);
  assert.match(list.host.textContent, /Gates/);
});

test("the edited row goes with another reload: the next change shows, and the row comes back without the field", async (t) => {
  const list = await mount(t);
  await list.render(FILTERS);
  await choose(list, "Edit title");
  assert.ok(list.host.querySelector("textarea.my-task-title-edit"));
  list.server.records = [];
  await list.render(FILTERS, 1);
  assert.equal(rowsOf(list.host), 0);
  list.requests();
  list.server.records = [{ ...record, version: 2 }];
  await changedElsewhere();
  await list.settle();
  assert.equal(list.requests(), 1);
  assert.equal(rowsOf(list.host), 1);
  assert.equal(list.host.querySelector("textarea.my-task-title-edit"), null);
});

test("the dragged row goes with another reload: the next change shows", { timeout: 30_000 }, async (t) => {
  const list = await mount(t);
  await list.render();
  const row = list.host.querySelector("li[data-task-key]");
  assert.ok(row);
  const drag = new Event("dragstart", { bubbles: true, cancelable: true });
  Object.defineProperty(drag, "dataTransfer", { value: { setData() {}, setDragImage() {}, effectAllowed: "", types: [] } });
  await act(async () => row.dispatchEvent(drag));
  await list.settle();
  list.requests();
  await changedElsewhere();
  await list.settle();
  assert.equal(list.requests(), 0);
  await list.click("Filters");
  list.server.records = [];
  await type(document.querySelector<HTMLSelectElement>('select[aria-label="Database"]'), "db");
  await list.settle();
  await list.settle();
  assert.equal(rowsOf(list.host), 0);
  assert.equal(list.requests(), 2);
  list.server.records = [{ ...record, title: "Gates", version: 2 }];
  await changedElsewhere();
  for (let i = 0; i < 25 && !list.host.textContent.includes("Gates"); i++) await list.settle();
  assert.equal(rowsOf(list.host), 1);
  assert.equal(list.requests(), 1);
});

for (const kind of ["record", "task"] as const)
  test(`the refusal of a ${kind}'s repeat rule is still readable after its dialog has closed`, async (t) => {
    const list = await mount(t, { records: kind === "record" ? [{ ...record, due: "2030-06-03" }] : [] });
    if (kind === "task") list.server.tasks = [{ pageId: "notes", rowId: null, index: 0, text: "Plan", checked: false, due: "2030-06-03", assigned: true, title: "Notes", icon: "" }];
    list.routing.real = true;
    await list.render(FILTERS);
    await choose(list, "Repeat …");
    await daily();
    if (kind === "record") list.server.records = [{ ...list.server.records[0], version: 2 }];
    await list.click("Save");
    await list.settle();
    assert.equal(repeatDialogOpen(), false);
    refusedInToast();
  });

test("a lost live reload is asked again after the gap; lost twice the list says so, and the next change brings it back", { timeout: 60_000 }, async (t) => {
  const list = await mount(t);
  await list.render();
  list.lost.add("/api/records");
  const before = list.asked.length;
  await changedElsewhere();
  await list.settle();
  assert.equal(list.asked.length, before + 1);
  assert.equal(rowsOf(list.host), 1);
  await waitFor(list, () => list.asked.length === before + 2);
  await list.settle();
  assert.equal(rowsOf(list.host), 0);
  assert.match(list.host.textContent, new RegExp(failure));
  for (let i = 0; i < 15; i++) await list.settle();
  assert.equal(list.asked.length, before + 2);
  list.lost.clear();
  await changedElsewhere();
  await list.settle();
  assert.equal(rowsOf(list.host), 1);
  assert.doesNotMatch(list.host.textContent, new RegExp(failure));
});

test("an offline device does not ask, and asks once when it is online again", async (t) => {
  t.after(() => Reflect.deleteProperty(navigator, "onLine"));
  const list = await mount(t);
  await list.render();
  list.requests();
  await away("offline");
  await changedElsewhere();
  await list.settle();
  assert.equal(list.requests(), 0);
  assert.equal(rowsOf(list.host), 1);
  await away("online");
  await list.settle();
  assert.equal(list.requests(), 1);
});

test("a hidden tab asks neither at midnight nor when an edit ends, but when it is shown", async (t) => {
  t.after(() => Reflect.deleteProperty(document, "visibilityState"));
  const list = await mount(t);
  await list.render();
  await choose(list, "Edit title");
  await changedElsewhere();
  list.requests();
  await show("hidden");
  await act(async () => {
    list.host.querySelector("textarea.my-task-title-edit")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  await list.settle();
  assert.equal(list.requests(), 0);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 86_400_000 });
  await list.render();
  await list.settle();
  assert.equal(list.requests(), 0);
  await show("visible");
  await list.settle();
  assert.equal(list.requests(), 1);
});

test("open lists spread the same change over a second", async (t) => {
  const list = await mount(t, { random: 0.9 });
  await list.render();
  list.requests();
  await changedElsewhere();
  await list.settle();
  assert.equal(list.requests(), 0);
  await list.settle();
  await list.settle();
  assert.equal(list.requests(), 1);
});

test("a device clock set back by an hour does not delay the next reload", { timeout: 30_000 }, async (t) => {
  const list = await mount(t);
  await list.render();
  await changedElsewhere();
  await list.settle();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() - 3_600_000 });
  list.requests();
  await changedElsewhere();
  for (let i = 0; i < 14; i++) await list.settle();
  assert.equal(list.requests(), 1);
});

for (const [name, lost] of [["the right to edit", { titleEditable: false }], ["its version", { version: undefined }]] as const)
  test(`an edited row that loses ${name} ends the edit, and the next change shows`, async (t) => {
    const list = await mount(t);
    await list.render(FILTERS);
    await choose(list, "Edit title");
    list.server.records = [{ ...record, ...lost } as ServerRecord];
    await list.render(FILTERS, 1);
    assert.equal(list.host.querySelector("textarea.my-task-title-edit"), null);
    list.requests();
    list.server.records = [];
    await changedElsewhere();
    await list.settle();
    assert.equal(list.requests(), 1);
    assert.equal(rowsOf(list.host), 0);
  });

async function typeWhileTheAnswerIsLost(list: Awaited<ReturnType<typeof mount>>) {
  const field = () => list.host.querySelector<HTMLTextAreaElement>("textarea.my-task-title-edit");
  await list.render(FILTERS);
  const answer = (list.held.records = Promise.withResolvers<void>());
  await list.render({ ...FILTERS, person: "all" });
  await choose(list, "Edit title");
  await type(field(), "Gates");
  answer.reject(new TypeError("Connection lost"));
  list.held.records = undefined;
  await list.settle();
  assert.deepEqual(list.errors.splice(0), ["Connection lost"]);
  assert.equal(field()?.value, "Gates");
  assert.doesNotMatch(list.host.textContent, new RegExp(failure));
  return (key: string) =>
    act(async () => {
      field()?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
}

test("a title typed while the new filter's answer is lost stays, and is saved", async (t) => {
  const list = await mount(t);
  const press = await typeWhileTheAnswerIsLost(list);
  await press("Enter");
  await list.settle();
  assert.deepEqual(list.sent.at(-1)?.cells, { title: "Gates" });
  assert.equal(list.server.records[0].version, 2);
  assert.equal(rowsOf(list.host), 1);
  assert.doesNotMatch(list.host.textContent, new RegExp(failure));
});

test("the message about the lost answer shows when the edit is left", async (t) => {
  const list = await mount(t);
  const press = await typeWhileTheAnswerIsLost(list);
  await press("Escape");
  assert.match(list.host.textContent, new RegExp(failure));
  assert.equal(rowsOf(list.host), 0);
});

for (const [name, both] of [["alone", false], ["with the workspace's signal", true]] as const)
  test(`the list's own signal asks once – ${name}`, async (t) => {
    const list = await mount(t);
    await list.render();
    list.requests();
    await act(async () => window.dispatchEvent(new Event("flowplan:my-tasks-changed")));
    if (both) await changedElsewhere();
    await list.settle();
    assert.equal(list.requests(), 1);
  });

for (const layout of ["list", "board"] as const)
  test(`the title of another workspace's task can be edited below the ${layout}`, async (t) => {
    localStorage.setItem("flowplan.myTasks.layout", layout);
    const list = await mount(t);
    list.server.others = [{ workspaceId: "home", name: "Home", tasks: [{ pageId: "notes", rowId: null, index: 0, text: "Plan", checked: false, due: null, assigned: true, title: "Notes", icon: "" }] }];
    await list.render();
    assert.equal([...list.host.querySelectorAll(".my-tasks-group li")].some((row) => !row.closest(".my-tasks-others")), layout === "list");
    const title = list.host.querySelector(".my-tasks-others .my-task-text");
    assert.ok(title, list.host.textContent);
    await act(async () => {
      title.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    });
    assert.equal(list.host.querySelector<HTMLTextAreaElement>(".my-tasks-others textarea.my-task-title-edit")?.value, "Plan");
  });
