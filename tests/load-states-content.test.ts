// A failed or running load is not an empty result (#2027): what pages,
// records and their dialogs show while they load, when it failed – with
// "Erneut versuchen" – and only then when there really is nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { win } from "./helpers/react-page";
import type { Database, Field, Page, Row } from "../modules/shared/types";
import { recordLayoutSchema } from "../modules/shared/record-layout-schema";
import { sprintSchema } from "../modules/shared/database-settings-schema";
import { workflowGraphSchema } from "../modules/workflows/graph";

for (const key of ["history", "HTMLSelectElement"] as const)
  Object.assign(globalThis, { [key]: win[key] });

type Answer = object | null;
// What the server says; an Error is an answer with status 500.
const requestBody = z.object({ action: z.string().optional() });
let server: (url: string, body: z.infer<typeof requestBody>) => Answer | Promise<Answer> = () => ({});
globalThis.fetch = async (url, init) => {
  const answer = await server(String(url), requestBody.parse(init?.body ? JSON.parse(String(init.body)) : {}));
  const failed = answer instanceof Error;
  const status = failed && "status" in answer ? z.number().parse(answer.status) : 500;
  return new Response(JSON.stringify(failed ? { error: answer.message } : answer), { status: failed ? status : 200, headers: { "Content-Type": "application/json" } });
};
const boom = new Error("boom");

const React = await import("react");
const { act, createElement: h } = React;
const { createRoot } = await import("react-dom/client");
const { Modal } = await import("../modules/ui/ui/ui");

const { QueryBoundary } = await import("../modules/ui/ui/query-boundary");
const withQueries = (children: React.ReactElement) => h(QueryBoundary, { accountId: "u", children });

async function show(element: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(withQueries(element)));
  await settle();
  return {
    render: async (next: React.ReactElement) => {
      await act(async () => root.render(withQueries(next)));
      await settle();
    },
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}
const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 20)));
const text = () => document.body.textContent || "";
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent!.trim() === name);
const press = async (name: string) => {
  assert.ok(button(name), `no button "${name}" in: ${text()}`);
  await act(async () => button(name)!.click());
  await settle();
};
const type = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const AGAIN = "Erneut versuchen";
const PAGE = "1b7c6a4e-1d2f-4a3b-9c8d-7e6f5a4b3c2d";
const row = (id: string, cells: Row["cells"], position = 0): Row => ({
  id, page_id: PAGE, cells, position, version: 1, created_by: "u", updated_by: "u",
  created_at: "2026-03-02 10:00:00", updated_at: "2026-03-02 10:00:00",
});

test("the mention search says that it searches, that it failed and that nothing was found", async () => {
  const { MentionPicker } = await import("../modules/editor-kit/ui/mention-picker");
  let answer: () => Answer | Promise<Answer> = () => new Promise(() => {});
  let searched = Promise.withResolvers<void>();
  server = (url) => {
    if (!url.includes("/api/")) return {};
    searched.resolve();
    return answer();
  };
  function Picker() {
    const [query, onQuery] = React.useState("");
    return h(MentionPicker, { open: true, query, onQuery, onPick: () => {}, onClose: () => {}, pages: [], members: [], workspaceId: "w" });
  }
  const view = await show(h(Picker));
  const search = document.querySelector("input[role=combobox]")!;
  await type(search, "xyz");
  await searched.promise;
  await settle();
  assert.match(text(), /Wird gesucht …/);
  assert.doesNotMatch(text(), /Nichts gefunden/);
  searched = Promise.withResolvers<void>();
  answer = () => boom;
  await type(search, "xyzz");
  await searched.promise;
  await settle();
  assert.doesNotMatch(text(), /Nichts gefunden/);
  searched = Promise.withResolvers<void>();
  answer = () => [];
  await press(AGAIN);
  await searched.promise;
  await settle();
  assert.match(text(), /Nichts gefunden\./);
  assert.equal(button(AGAIN), undefined);
  await view.close();
});

test("moving a record: target databases that did not load are not „no database“", async () => {
  const { TransferDialog } = await import("../modules/databases/ui/record-transfer");
  let answer: Answer = boom;
  server = () => answer;
  const view = await show(h(TransferDialog, { pageId: PAGE, rowIds: ["r"], initialMode: "move", canMove: true, act: async () => null, onDone: () => {}, onClose: () => {} }));
  assert.doesNotMatch(text(), /keine andere Datenbank/);
  answer = Array.from({ length: 8 }, (_, i) => ({ id: `d${i}`, title: `Liste ${i}`, icon: null, spaceId: "s", space: "Bereich" }));
  await press(AGAIN);
  assert.equal(document.querySelectorAll(".transfer-target").length, 8);
  await type(document.querySelector("input[type=search]")!, "gibt es nicht");
  assert.match(text(), /Keine passende Datenbank\./);
  await view.close();
  answer = [];
  const none = await show(h(TransferDialog, { pageId: PAGE, rowIds: ["r"], initialMode: "move", canMove: true, act: async () => null, onDone: () => {}, onClose: () => {} }));
  assert.match(text(), /keine andere Datenbank/);
  await none.close();
});

test("publishing a space: a state that did not load is said in the dialog", async () => {
  const { default: SpacePublishDialog } = await import("../modules/publishing/ui/space-publish-dialog");
  const errors: string[] = [];
  let failing = true;
  server = (_url, body) =>
    body.action !== "space.publication"
      ? {}
      : failing
        ? boom
        : { spaceId: "s", name: "Team", editable: true, encrypted: false, pages: [{ id: PAGE, title: "Start", icon: null, kind: "document" }], published: false, token: null, startPageId: null, startMissing: false, settings: null };
  const view = await show(h(SpacePublishDialog, { spaceId: "s", onClose: () => {}, onError: (m: string) => { errors.push(m); } }));
  assert.ok(document.querySelector(".space-publish-dialog .load-failed"));
  failing = false;
  await press(AGAIN);
  assert.equal(document.querySelector(".load-failed"), null);
  assert.match(text(), /Jeder mit dem Link kann alle Seiten des Bereichs lesen/);
  assert.deepEqual(errors, []);
  await view.close();
});

test("study statistics: a later load clears the error, a failed refresh keeps the numbers", async () => {
  const { StudyStatsPanel } = await import("../modules/study/ui/stats");
  const stats = { day: "2026-03-02", scope: "deck", decks: 1, today: { reviews: 7, new: 1, minutes: 2, correct: 1 }, streak: 3, studiedDays: 3, heatmap: [], forecast: [], overdue: 0, retention: [], target: null, states: { new: 1, learning: 0, young: 2, mature: 0, suspended: 0 } };
  let answer: Answer = boom;
  server = () => answer;
  const view = await show(h(StudyStatsPanel, { pageId: PAGE, version: 0 }));
  assert.ok(button(AGAIN));
  assert.equal(document.querySelector(".study-stats"), null);
  answer = stats;
  await view.render(h(StudyStatsPanel, { pageId: PAGE, version: 1 }));
  assert.ok(document.querySelector(".study-stats"));
  assert.equal(button(AGAIN), undefined);
  answer = boom;
  await view.render(h(StudyStatsPanel, { pageId: PAGE, version: 2 }));
  assert.ok(document.querySelector(".study-stats"));
  assert.ok(button(AGAIN));
  answer = stats;
  await press(AGAIN);
  assert.equal(document.querySelector(".load-failed"), null);
  await view.close();
});

test("time and commits of a record stay with another try instead of vanishing", async () => {
  const { RecordTime } = await import("../modules/timetracking/ui/record-time");
  const { RecordGit } = await import("../modules/databases/ui/record-git");
  let failing = true;
  server = (url) => (failing ? boom : url.includes("/api/time-entries") ? { total: 3600, running: null, others: [], people: [], entries: [{ id: "e", name: "Mia", mine: true, deletable: true, addedBy: null, start: 0, end: 3_600_000, seconds: 3600, note: "" }] } : [{ id: "c", kind: "commit", ref: "abcdef1234", title: "Fix", url: "https://git.test/c", author: "Mia", state: "", at: 0 }]);
  const time = h(RecordTime, { key: "time", pageId: PAGE, row: row("r", {}), field: { id: "f", name: "Zeit", type: "time" }, estimate: null, editable: true, onChanged: () => {}, onError: () => {} });
  const view = await show(h("div", null, time, h(RecordGit, { key: "git", pageId: PAGE, rowId: "r" })));
  const section = (name: string) => document.querySelector(`section[aria-label="${name}"]`);
  for (const name of ["Zeit", "Entwicklung"]) assert.ok(section(name)?.querySelector(".load-failed"), name);
  failing = false;
  for (const name of ["Zeit", "Entwicklung"])
    await act(async () => section(name)!.querySelector<HTMLButtonElement>(".load-failed button")!.click());
  await settle();
  assert.equal(document.querySelector(".load-failed"), null);
  assert.match(section("Entwicklung")!.textContent!, /Fix/);
  const shown = document.querySelector(".record-time-head strong")!.textContent;
  failing = true;
  const { TIMER_CHANGED } = await import("../modules/ui/ui/row-timer");
  await act(async () => { window.dispatchEvent(new CustomEvent(TIMER_CHANGED)); });
  await settle();
  assert.equal(document.querySelector(".record-time-head strong")?.textContent, shown);
  await view.close();
});

test("the activity of a record that did not load offers another try", async () => {
  const { RecordActivity } = await import("../modules/screens/ui/record-activity");
  localStorage.clear();
  let failing = true;
  server = (url) => (failing ? boom : url.includes("/activity") ? { entries: [], next: null } : { entries: [], sent: [] });
  const view = await show(h(RecordActivity, { pageId: PAGE, rowId: "r", refreshKey: 1, comments: [], renderComment: () => null, composer: null }));
  for (const name of ["Aktivität", "Verlauf"]) {
    failing = true;
    const tab = [...document.querySelectorAll("button, [role=tab], [role=radio]")].find((b) => b.textContent!.trim() === name);
    assert.ok(tab instanceof HTMLElement, `${name} in: ${text()}`);
    await act(async () => tab.click());
    await settle();
    if (name === "Aktivität") assert.ok(document.querySelector(".load-failed"));
    assert.ok(document.querySelectorAll(".load-failed").length <= 1, name);
    failing = false;
    if (button(AGAIN)) await press(AGAIN);
    assert.equal(document.querySelector(".load-failed"), null, name);
  }
  await view.close();
});

test("a filter over a part of the records says that it counts the loaded ones", async () => {
  const { default: DatabaseFilterEditor } = await import("../modules/databases/ui/database-filter-editor");
  const props: React.ComponentProps<typeof DatabaseFilterEditor> = { view: { id: "v", name: "Tabelle", type: "table", filters: [], sorts: [] }, version: 1, fields: [{ id: "title", name: "Name", type: "text" }], rows: [row("a", { title: "A" }), row("b", { title: "B" }, 1)], related: {}, members: [], editable: true, onSave: async () => null, onClose: () => {} };
  const view = await show(h(DatabaseFilterEditor, { ...props, partial: true }));
  assert.match(document.querySelector(".filter-preview")!.textContent!, /^2 von 2 geladenen Einträgen passen/);
  await view.render(h(DatabaseFilterEditor, props));
  assert.match(document.querySelector(".filter-preview")!.textContent!, /^2 von 2 Einträgen passen/);
  await view.close();
});

test("the runs of a workflow say when only the newest are shown", async () => {
  const { RunList } = await import("../modules/workflows/ui/runs");
  let count = 100;
  server = () => ({ runs: Array.from({ length: count }, (_, i) => ({ id: `r${i}`, status: "succeeded", mode: "live", triggerNodeId: "n", createdAt: 0, startedAt: 0, finishedAt: 0, error: null })) });
  const list = (key: string) => h(RunList, { key, pageId: PAGE, graph: null, onOpen: () => {}, onError: () => assert.fail("unexpected run error") });
  const view = await show(list("full"));
  assert.match(text(), /Nur die neuesten 100 Läufe\./);
  count = 99;
  await view.render(list("rest"));
  assert.equal(document.querySelectorAll(".wf-run-list li").length, 99);
  assert.doesNotMatch(text(), /Nur die neuesten/);
  await view.close();
});

test("runs that did not load offer another try, and the last ones stay when a refresh fails", async (context) => {
  const { RunList } = await import("../modules/workflows/ui/runs");
  const run = { id: "r", status: "succeeded", mode: "live", triggerNodeId: "n", createdAt: 0, startedAt: 0, finishedAt: 0, error: null };
  context.mock.timers.enable({ apis: ["setInterval"] });
  const poll = async () => {
    await act(async () => context.mock.timers.tick(5000));
    await settle();
  };
  let asked = 0;
  server = () => (asked++, boom);
  const view = await show(h(RunList, { pageId: PAGE, graph: null, onOpen: () => {}, onError: (error) => assert.ok(error instanceof Error) }));
  context.after(view.close);
  assert.ok(button(AGAIN));
  assert.doesNotMatch(text(), /Läufe werden geladen|Noch keine Läufe/);
  await poll();
  assert.equal(asked, 1, "a failed list waits for the person");
  server = () => ({ runs: [run] });
  await press(AGAIN);
  assert.equal(document.querySelectorAll(".wf-run-list li").length, 1);
  server = () => (asked++, boom);
  await poll();
  assert.equal(asked, 2);
  assert.equal(document.querySelectorAll(".wf-run-list li").length, 1);
  assert.equal(button(AGAIN), undefined);
});

test("a meeting's calendar events that did not load are not a day without events", async () => {
  const { EventPicker } = await import("../modules/meetings/ui/meeting-pickers");
  server = () => boom;
  const view = await show(h(EventPicker, { workspaceId: "w", date: "2026-03-02", dateLabel: "2. März", onPick: () => {} }));
  assert.doesNotMatch(text(), /keine Termine/);
  server = () => ({ events: [] });
  await press(AGAIN);
  assert.match(text(), /An diesem Tag gibt es keine Termine\./);
  await view.close();
});

test("a record layout that was not saved shows the stored one again", async () => {
  const { RecordLayoutEditor } = await import("../modules/databases/ui/record-layout-editor");
  const layout = recordLayoutSchema.parse({ open: "side" });
  let saved = false;
  const view = await show(h(RecordLayoutEditor, { layout, fields: [{ id: "title", name: "Name", type: "text" }], save: async () => saved ? {} : null }));
  const box = () => [...document.querySelectorAll("label")].find((l) => /Leere Eigenschaften einklappen/.test(l.textContent!))!.querySelector("input")!;
  await act(async () => box().click());
  await settle();
  assert.equal(box().checked, false);
  saved = true;
  await act(async () => box().click());
  await settle();
  assert.equal(box().checked, true);
  await view.close();
});

test("a workflow that is only looked at has rows, no buttons", async () => {
  const { ListView } = await import("../modules/workflows/ui/list-view");
  const graph = workflowGraphSchema.parse({ nodes: [{ id: "n_trigger1", type: "trigger.manual", typeVersion: 1, label: "Start", note: "", position: { x: 0, y: 0 }, disabled: false, config: {} }], edges: [] });
  const props = { graph, ws: { pages: [], members: [], fields: new Map(), spaces: [] }, issues: [], statuses: new Map(), selected: null, editable: false };
  const view = await show(h(ListView, props));
  assert.equal(document.querySelectorAll(".wf-list-node").length, 1);
  assert.equal(document.querySelectorAll(".wf-list-view button").length, 0);
  await view.render(h(ListView, { ...props, onSelect: () => {} }));
  assert.equal(document.querySelectorAll(".wf-list-view button.wf-list-node").length, 1);
  await view.close();
});

test("pasting many lines into a checklist says how many were left out", async () => {
  const { default: DatabaseChecklist } = await import("../modules/screens/ui/database-checklist");
  const fields: Field[] = [{ id: "title", name: "Name", type: "text" }, { id: "done", name: "Erledigt", type: "checkbox" }];
  const { checklistRule } = await import("../modules/database-model/checklist-view");
  const rule = checklistRule(fields)!;
  const added: string[] = [];
  const { rowMemory } = await import("../modules/ui/ui/virtual-rows");
  const list = h(DatabaseChecklist, { listKey: "list", memory: rowMemory(), keep: [], databaseId: PAGE, view: { id: "v", name: "Liste", type: "checklist", filters: [], sorts: [] }, fields, rows: [], rule, members: [], related: {}, editable: true, titleText: () => "", display: () => null, onOpen: () => {}, onTick: () => {}, onAdd: (title: string) => { added.push(title); }, onBulk: async () => {}, orderHandle: () => null, rowEvents: () => ({}) });
  const view = await show(h(Modal, { open: true, onClose: () => {}, title: "Liste", children: list }));
  const paste = async (count: number) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => Array.from({ length: count }, (_, i) => `- Zeile ${i + 1}`).join("\n") } });
    await act(async () => { document.querySelector('input[placeholder="Hinzufügen"]')!.dispatchEvent(event); });
  };
  await paste(50);
  assert.equal(added.length, 50);
  assert.doesNotMatch(text(), /von 50 Zeilen/);
  added.length = 0;
  await paste(60);
  assert.equal(added.length, 50);
  assert.match(text(), /50 von 60 Zeilen hinzugefügt, 10 nicht/);
  await view.close();
});

test("a planned sprint says which sprint keeps it from starting", async () => {
  const { DatabaseSprints } = await import("../modules/databases/ui/database-sprints");
  const sprints = sprintSchema.array().parse([
    { id: "a", name: "Sprint 1", start: "2026-03-02", end: "2026-03-13", state: "active" },
    { id: "b", name: "Sprint 2", start: "2026-03-16", end: "2026-03-27", state: "planned" },
  ]);
  server = () => ({ sprint: sprints[0], unit: null, days: [], remaining: [], ideal: [], total: 0, velocity: [] });
  const props = (list: typeof sprints): React.ComponentProps<typeof DatabaseSprints> => ({ pageId: PAGE, database: { page_id: PAGE, version: 1, fields: [{ id: "title", name: "Name", type: "text" }, { id: "s", name: "Sprint", type: "sprint" }], views: [], settings: { sprints: list } }, rows: [], allRows: [], members: [], editable: true, titleText: () => "", act: async () => null, onOpen: () => {} });
  const view = await show(h(DatabaseSprints, props(sprints)));
  const start = () => document.querySelector<HTMLButtonElement>('section[aria-label="Sprint 2"] .sprint-actions button')!;
  assert.equal(start().disabled, true);
  assert.match(document.getElementById(start().getAttribute("aria-describedby")!)!.textContent!, /„Sprint 1“ abgeschlossen/);
  await view.render(h(DatabaseSprints, props([sprints[1]])));
  assert.equal(start().disabled, false);
  assert.equal(start().getAttribute("aria-describedby"), null);
  await view.close();
});

test("a redirect address that does not work is explained at its field", async () => {
  const { FormFollowUpSettings } = await import("../modules/forms/ui/form-logic-editor");
  const value = { redirectUrl: "example", redirectDelay: 0, confirmation: { enabled: false, subject: "", message: "" }, notifyMembers: [] };
  const view = await show(h(FormFollowUpSettings, { value, members: [], onChange: () => {} }));
  const field = document.querySelector("input[type=url]")!;
  assert.equal(field.getAttribute("aria-invalid"), "true");
  assert.match(document.getElementById(field.getAttribute("aria-describedby")!)!.textContent!, /https:\/\//);
  await view.close();
});

test("issue sync: saving the mapping is confirmed, a failed one is not", async (context) => {
  const { DONE_MS } = await import("../modules/ui/confirmation");
  const { IssueSyncDialog } = await import("../modules/issues/ui/issue-sync-database");
  const { pageLocationHash } = await import("../modules/ui/page-location");
  const page: Page = {
    id: PAGE, workspace_id: "w", space_id: "s", parent_id: null, title: "Aufgaben", kind: "database",
    icon: "", cover: "", position: 0, deleted_at: null, created_by: "u", updated_at: "2026-03-02 10:00:00",
    locked: 0, public_token: null, full_width: 0, font: "",
  };
  const database: Database = { page_id: PAGE, version: 1, fields: [{ id: "title", name: "Name", type: "text" }], views: [], settings: {} };
  let loading = false,
    saving = true;
  server = (url, body) => {
    if (url.startsWith("/api/issue-sync?")) return loading ? { manage: true, connections: [{ id: "c", provider: "github", repo: "acme/app" }], map: { connectionId: "c", provider: "github", repo: "acme/app", repos: ["acme/app"], config: { title: "title" }, links: 1, state: {} } } : boom;
    if (body.action === "issueSync.map") return saving ? { ok: true } : boom;
    return { labels: [] };
  };
  const view = await show(h(IssueSyncDialog, { page, database, editable: true }));
  await act(async () => {
    win.location.hash = pageLocationHash({ pageId: PAGE, issueSync: true });
    win.dispatchEvent(new win.Event("hashchange"));
  });
  await settle();
  assert.ok(document.querySelector(":is(dialog, [role=dialog]) .load-failed"), text());
  loading = true;
  await press(AGAIN);
  const save = () => document.querySelector<HTMLButtonElement>(":is(dialog, [role=dialog]) .confirm-button.primary")!;
  assert.equal(save().dataset.confirm, "idle");
  context.mock.timers.enable({ apis: ["setTimeout"] });
  await act(async () => save().click());
  assert.equal(save().dataset.confirm, "done");
  saving = false;
  await act(async () => context.mock.timers.tick(DONE_MS));
  context.mock.timers.reset();
  assert.equal(save().dataset.confirm, "idle");
  await act(async () => save().click());
  await settle();
  assert.equal(save().dataset.confirm, "idle");
  assert.ok(document.querySelector(":is(dialog, [role=dialog]) [role=alert]"));
  await view.close();
});

test("offline use without a copy stays open with its reason and is not counted as switched on", async () => {
  const stored = new Map<string, Response>();
  const cache = {
    match: async (key: string) => stored.get(key)?.clone(),
    put: async (key: string, value: Response) => { stored.set(key, value); },
    delete: async (key: string) => stored.delete(key),
    keys: async () => [],
  };
  const caches = { open: async () => cache, delete: async () => true, keys: async () => [], has: async () => true };
  const worker = { register: async () => ({}), ready: Promise.resolve({}), getRegistration: async () => undefined, controller: null };
  Object.assign(globalThis, { caches });
  Object.assign(win, { caches, isSecureContext: true });
  for (const nav of new Set<object>([globalThis.navigator, win.navigator])) Object.defineProperty(nav, "serviceWorker", { value: worker, configurable: true });
  const { OfflineOfferPanel } = await import("../modules/offline/ui/offline-offer");
  server = () => Object.assign(new Error("Nicht angemeldet."), { status: 401 });
  const answers: string[] = [];
  const view = await show(h(OfflineOfferPanel, { userId: "u", workspaceId: "w", onAnswered: (a: string) => { answers.push(a); } }));
  await press("Offline nutzen");
  await settle();
  assert.match(text(), /Du wurdest abgemeldet/);
  assert.ok(button(AGAIN));
  assert.equal(button("Später"), undefined);
  assert.deepEqual(answers, []);
  await view.close();
});
