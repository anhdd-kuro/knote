// "Aufgabe erstellen" of a database rule (modules/workflows/ui/automation-task.tsx):
// the link back to the record is filled in for a database just chosen, and
// only then – a saved rule that links nothing keeps that when it is opened
// again and when the task database changes meanwhile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import type { TaskAction } from "../modules/database-model/database-settings-schema";

registerHooks({
  resolve: (specifier, context, next) => (specifier === "next/error" ? { url: "stub:next-error", shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => {
    const source = url === "stub:next-error" ? "export const catchError = (view) => view; export default null;" : /\.css(\?|$)/.test(url) ? "" : null;
    return source === null ? next(url, context) : { format: "module", shortCircuit: true, source };
  },
});
const win = new Window({ url: "https://flowplan.test/" });
const NAMES = ["localStorage", "sessionStorage", "HTMLElement", "HTMLInputElement", "HTMLSelectElement", "SVGElement", "Element", "Node", "NodeFilter", "Event", "CustomEvent", "MouseEvent", "PointerEvent", "KeyboardEvent", "FocusEvent", "MutationObserver", "DOMRect"] as const;
Object.assign(globalThis, {
  window: win,
  EventTarget: win.EventTarget,
  document: win.document,
  location: win.location,
  ...Object.fromEntries(NAMES.map((name) => [name, win[name]])),
  matchMedia: win.matchMedia.bind(win),
  getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
});
const TICKETS = "11111111-1111-4111-8111-111111111111",
  TODOS = "22222222-2222-4222-8222-222222222222";
globalThis.fetch = async () =>
  Response.json({
    page: { id: TODOS, kind: "database" },
    role: "editor",
    database: {
      fields: [
        { id: "title", name: "Titel", type: "text" },
        { id: "who", name: "Person", type: "person" },
        { id: "due", name: "Fällig", type: "date" },
        { id: "ticket", name: "Ticket", type: "relation", relationPage: TICKETS },
      ],
    },
  });
const { act, createElement: h, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { LocaleProvider } = await import("../modules/i18n/ui/i18n");
const { TaskActionFields, taskAction } = await import("../modules/workflows/ui/automation-task");

const flush = () => act(async () => { await new Promise<void>((done) => setImmediate(done)); });
async function rule(first: Partial<TaskAction>) {
  type RuleState = { action: TaskAction };
  const view: RuleState = { action: { ...taskAction([], false, (de) => de), target: "database", ...first } };
  const Rule = () => {
    const [action, setAction] = useState(view.action);
    view.action = action;
    return h(TaskActionFields, { action, fields: [], members: [], databases: [{ id: TODOS, title: "Aufgaben" }], pageId: TICKETS, scheduled: false, typeSelect: null, onChange: setAction });
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(h(LocaleProvider, { locale: "de", children: h(Rule) })));
  await flush();
  const choose = async (name: string, value: string) => {
    const select = host.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!;
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
  };
  return { view, host, choose, close: () => act(async () => root.unmount()) };
}

test("a database just chosen gets its person, due date and link back; not linking is kept", async (t) => {
  const r = await rule({});
  await r.choose("Datenbank der Aufgabe", TODOS);
  assert.deepEqual([r.view.action.personField, r.view.action.dueField, r.view.action.relation], ["who", "due", "ticket"]);
  await r.choose("Verknüpfen über", "");
  assert.equal(r.view.action.relation, "");
  // Somebody changes the task database while the rule is open.
  let asked = 0;
  const answer = globalThis.fetch;
  globalThis.fetch = async (...args: Parameters<typeof fetch>) => (asked++, answer(...args));
  const schedule = win.setTimeout;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  Object.assign(win, { setTimeout });
  try {
    await act(async () => {
      window.dispatchEvent(new CustomEvent("flowplan:workspace-changed", { detail: [TODOS] }));
      t.mock.timers.tick(0);
    });
    await flush();
  } finally {
    win.setTimeout = schedule;
    t.mock.timers.reset();
  }
  globalThis.fetch = answer;
  assert.ok(asked, "its properties were read again");
  assert.equal(r.view.action.relation, "");
  await r.close();
});

test("a saved rule that links nothing still does after it is opened again", async () => {
  const r = await rule({ database: TODOS, personField: "who", dueField: "due", relation: "" });
  assert.ok(r.host.querySelector('select[aria-label="Verknüpfen über"]'), "the task database's properties are there");
  assert.equal(r.view.action.relation, "");
  await r.close();
});
