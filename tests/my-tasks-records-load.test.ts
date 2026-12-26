// When My tasks asks for its records (/api/records): once for each choice of
// filters, never by itself while the list is only open. The React Compiler
// transforms the component here as in the build (scripts/react-compiler.mjs):
// it leaves the records' filter uncached, so without its useMemo every answer
// makes a new filter, and that filter the next request. What that loop
// repaired by accident has its own way here: a lost first answer offers "Try
// again", a conflict loads the record's new version.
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
const { currentToast, dismissToast } = await import("../modules/ui/ui/toast");
const { MyTasks } = await import("../modules/tasks/ui/my-tasks");
const { default: SidebarTasks } = await import("../modules/tasks/ui/sidebar-tasks");
hooks.deregister();

const record = {
  pageId: "db", database: "Parts", icon: "", rowId: "row", key: "P-1", title: "Doors", rowIcon: "", status: "Open", due: null,
  done: false, tracked: true, people: [], version: 1, editable: true, doneState: { field: "status", value: "Open" },
  titleField: "title", titleEditable: true, statusEditable: true, dueField: "due", dueEditable: true, repeatEditable: true,
};
type ServerRecord = Omit<typeof record, "due"> & { due: string | null };
type ServerState = { records: ServerRecord[]; tasks: Task[] };
const statuses = [{ databaseId: "db", field: "status", options: [{ name: "Open", color: null }, { name: "Doing", color: null }] }];
const FILTERS: MyTasksFilters = { source: "all", person: "mine", range: "any", done: false };

// While set, a tick-off, an added task or a request for the records waits for its answer.
type Held = { tick?: PromiseWithResolvers<void>; add?: PromiseWithResolvers<void>; records?: PromiseWithResolvers<void> };

async function mount(t: TestContext, { records = [record], ...props }: { records?: ServerRecord[]; workspaces?: { id: string; name: string }[] } = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  // The filters /api/records was asked with, in order.
  const asked: { databases: string[]; query: string; mine: boolean; open: boolean; due: string }[] = [];
  const paths: string[] = [];
  const held: Held = {};
  // Requests to these addresses get no answer (the connection is lost).
  const lost = new Set<string>();
  // The messages shown; a test takes out those it expects.
  const errors: string[] = [];
  const server: ServerState = { records, tasks: [] };
  t.mock.method(globalThis, "fetch", async (address: string, init?: { body?: string }) => {
    const url = new URL(address, "https://flowplan.test/");
    const action: string = init?.body ? JSON.parse(init.body).action : url.pathname;
    paths.push(action);
    if (action === "/api/records") asked.push(JSON.parse(url.searchParams.get("filter")!));
    if (lost.has(action)) throw new TypeError("Connection lost");
    if (action === "/api/records") await held.records?.promise;
    if (action === "/api/records") return Response.json({ records: server.records, databases: [{ id: "db", title: "Parts" }], limited: false, views: [], statuses });
    if (action === "/api/tasks") return Response.json({ tasks: server.tasks, others: [], personal: { pageId: null, target: { kind: "page" } } });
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
    // Refused with a version that is not the record's present one, as by the server.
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
  // Stable, as the app shell's own.
  const onError = (message: string) => {
    errors.push(message);
  };
  // Longer than the pause the search waits for.
  const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 400)));
  const show = async (child: React.ReactElement) => {
    await act(async () => root.render(h(QueryBoundary, { accountId: "member", children: child })));
    await settle();
  };
  // `widget`: the compact list with these filters (the start page, the sidebar).
  const render = (widget?: MyTasksFilters, refresh = 0) =>
    show(h(MyTasks, {
      workspaceId: "work", onOpen() {}, onError, onChanged() {}, workspaces: props.workspaces,
      ...(widget && { widget: { filters: widget, onFilters() {}, max: 6, heading: () => null, placeholder: null, refresh } }),
    }));
  const renderSidebar = () => show(h(SidebarTasks, { workspaceId: "work", onOpen() {}, onAll() {}, onError, onChanged() {} }));
  // How often the records were asked for since the last look.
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
  return { host, asked, paths, held, lost, errors, server, render, renderSidebar, settle, requests, click };
}
// Past React's own value property, as typing does.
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
    // Rendered anew by its parent, with nothing chosen differently.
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
  // With completed ones shown the row does not fold away before the reload.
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

// The batch of a selection, then its "Undo" after `between`.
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
      // Still no connection: the message stays.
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
  // The filter's request still runs when the tick-off's reload fails.
  list.lost.add("/api/records");
  const before = list.asked.length;
  list.held.tick.resolve();
  await list.settle();
  assert.equal(list.asked.length, before + 1);
  assert.deepEqual(list.errors.splice(0), ["Connection lost"]);
  assert.equal(rowsOf(list.host), 0);
  assert.match(list.host.textContent, new RegExp(failure));
  // Its late answer is older than the reload: "Try again" loads the list.
  list.held.records.resolve();
  await list.settle();
  assert.equal(rowsOf(list.host), 0);
  assert.match(list.host.textContent, new RegExp(failure));
});

// Chosen in the menu of the record's row (and its submenu).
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

const repeatDialogOpen = () => document.querySelector(".my-task-repeat-dialog") !== null;
const daily = () => type(document.querySelector<HTMLSelectElement>('.my-task-repeat-dialog select[aria-label="Repeat"]'), "daily");

test("a repeat rule does not overwrite a colleague's change loaded since the dialog opened; opened again it saves", async (t) => {
  const list = await mount(t, { records: [{ ...record, due: "2030-06-03" }] });
  await list.render(FILTERS);
  await choose(list, "Repeat …");
  await daily();
  list.server.records = [{ ...list.server.records[0], version: 2 }];
  // The start page loads its widgets again: the list has the new version.
  await list.render(FILTERS, 1);
  await list.click("Save");
  await list.settle();
  assert.deepEqual(list.errors.splice(0), ["Changed meanwhile"]);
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
  assert.deepEqual(list.errors.splice(0), ["Changed meanwhile"]);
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
  // The tasks shown as well: theirs are still those of the old filter.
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
