import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Window } from "happy-dom";
import type { LiveEvent } from "../modules/ui/ui/workspace-live";

const win = new Window({ url: "https://flowplan.test/" });
const browser = {
  window: win, document: win.document, location: win.location, localStorage: win.localStorage,
  Node: win.Node, HTMLElement: win.HTMLElement, Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
after(() => win.happyDOM.close());

class Stream {
  static all: Stream[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;
  constructor() {
    Stream.all.push(this);
  }
  close() {
    this.readyState = 2;
  }
}
Object.defineProperty(globalThis, "EventSource", { configurable: true, value: Stream });

const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BOOT_GAP_MS, useWorkspaceSignals } = await import("../modules/ui/ui/use-workspace-signals");
const { CONTENT_CHANGED_EVENT } = await import("../modules/ui/ui/content-changes");
const { showEditedTimes } = await import("../modules/ui/ui/edited-times");

test("what an edit and a favourite of somebody else tell the open views", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  win.setTimeout = Object.assign((run: () => void, ms?: number) => setTimeout(run, ms), { __promisify__: undefined });
  win.clearTimeout = (timer) => clearTimeout(timer);
  const heard = { live: 0, content: 0, workspace: 0 };
  window.addEventListener("flowplan:workspace-changed", () => heard.live++);
  window.addEventListener(CONTENT_CHANGED_EVENT, () => heard.content++);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  t.after(() => act(async () => root.unmount()));
  const refresh = async (wanted: { boot?: boolean }) => {
    if (wanted.boot) heard.workspace++;
  };
  await act(async () => root.render(h(function Probe() {
    useWorkspaceSignals("me", "w1", { current: null }, refresh);
    return null;
  })));
  const settle = () => act(async () => {
    t.mock.timers.tick(BOOT_GAP_MS + 1000);
    await setImmediate();
  });
  await settle();
  const says = async (event: LiveEvent) => {
    Object.assign(heard, { live: 0, content: 0, workspace: 0 });
    await act(async () => Stream.all[0].onmessage?.({ data: JSON.stringify(event) }));
    await settle();
    return { ...heard };
  };
  const edit: LiveEvent = { type: "changed", parts: ["pages", "contents"] };
  const favourite: LiveEvent = { type: "changed", parts: ["pages"], pages: ["p1"] };
  const hide = showEditedTimes();
  assert.deepEqual(await says(favourite), { live: 1, content: 0, workspace: 0 }, "a list with edited times loads nothing for a favourite");
  assert.deepEqual(await says(edit), { live: 1, content: 0, workspace: 1 }, "but the workspace for an edit");
  hide();
  assert.deepEqual(await says(favourite), { live: 1, content: 0, workspace: 0 });
  assert.deepEqual(await says(edit), { live: 1, content: 1, workspace: 0 }, "embeds, query blocks and lists of recent pages follow an edit");
});
