import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { Window } from "happy-dom";
import type { LiveEvent } from "../modules/ui/ui/workspace-live";

const win = new Window({ url: "https://flowplan.test/" });
const browser = {
  window: win, document: win.document, location: win.location, localStorage: win.localStorage,
  Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, Event: win.Event, CustomEvent: win.CustomEvent,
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
Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
after(() => Reflect.deleteProperty(navigator, "onLine"));
after(() => win.happyDOM.close());

const hooks = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { shortCircuit: true, format: "module", source: "" } : next(url, context);
  },
});
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useLiveSignals } = await import("../modules/app-shell/ui/shell-data/use-live-signals");
hooks.deregister();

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
  say(event: LiveEvent) {
    return act(async () => this.onmessage?.({ data: JSON.stringify(event) }));
  }
  drop() {
    return act(async () => this.onerror?.());
  }
}
Object.defineProperty(globalThis, "EventSource", { configurable: true, value: Stream });
after(() => Reflect.deleteProperty(globalThis, "EventSource"));

type Input = Parameters<typeof useLiveSignals>[0];
let serial = 0;
const settle = () => act(async () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve))));

async function open(t: TestContext, { signedOut = false } = {}) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  Stream.all.length = 0;
  const workspace = `work-${++serial}`;
  const input = {
    core: { boot: { user: { id: "me" }, workspace: { id: workspace }, notifications: [] as Input["core"]["boot"]["notifications"] }, currentId: { current: null }, refresh: async () => {}, signedOut },
    taskDay: { backgroundRefresh: { current: false } },
  } as Input;
  const heard = { tasks: 0, workspace: 0 };
  const tasks = () => heard.tasks++;
  const changed = () => heard.workspace++;
  window.addEventListener("flowplan:my-tasks-changed", tasks);
  window.addEventListener("flowplan:workspace-changed", changed);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  function Shell() {
    useLiveSignals(input);
    return null;
  }
  t.after(async () => {
    await act(async () => root.unmount());
    window.removeEventListener("flowplan:my-tasks-changed", tasks);
    window.removeEventListener("flowplan:workspace-changed", changed);
  });
  const start = async () => {
    await act(async () => root.render(h(Shell)));
    await settle();
  };
  const pass = async (ms: number) => {
    clock += ms;
    await act(async () => t.mock.timers.tick(ms));
  };
  const news = () => {
    const now = { ...heard };
    heard.tasks = heard.workspace = 0;
    return now;
  };
  return { room: `flowplan-live:me:${workspace}`, start, pass, news };
}

test("without a live channel an open list is told once a minute, and nobody else", async (t) => {
  const tab = await open(t);
  await tab.start();
  await tab.pass(59_000);
  assert.deepEqual(tab.news(), { tasks: 0, workspace: 0 });
  await tab.pass(1000);
  assert.deepEqual(tab.news(), { tasks: 1, workspace: 0 });
  await tab.pass(60_000);
  assert.deepEqual(tab.news(), { tasks: 1, workspace: 0 });
});

test("with a live channel nothing is told by the clock", async (t) => {
  const tab = await open(t);
  await tab.start();
  await Stream.all[0].say({ type: "ready" });
  tab.news();
  await tab.pass(600_000);
  assert.deepEqual(tab.news(), { tasks: 0, workspace: 0 });
});

test("a signed-out tab is not told by the clock", async (t) => {
  const tab = await open(t, { signedOut: true });
  await tab.start();
  await tab.pass(600_000);
  assert.equal(tab.news().tasks, 0);
});

for (const after of [0, 3000, 30_000])
  test(`a channel that opens after ${after / 1000} s tells the list once, and again when it is back`, async (t) => {
    const tab = await open(t);
    await tab.start();
    await tab.pass(after);
    await Stream.all[0].say({ type: "ready" });
    assert.deepEqual(tab.news(), { tasks: 1, workspace: 0 });
    await Stream.all[0].drop();
    await Stream.all[0].say({ type: "ready" });
    assert.deepEqual(tab.news(), { tasks: 1, workspace: 1 });
  });

test("a second tab hears of the first reconnect of the stream it joined, but not of a third tab", async (t) => {
  const tab = await open(t);
  const lead = new BroadcastChannel(tab.room);
  const free = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const lock = navigator.locks.request(tab.room, () => (held.resolve(), free.promise));
  t.after(async () => {
    lead.close();
    free.resolve();
    await lock;
  });
  await held.promise;
  const say = async (message: { kind: "state"; live: boolean } | { kind: "event"; event: LiveEvent }) => {
    lead.postMessage(message);
    await settle();
    await settle();
  };
  await tab.start();
  await say({ kind: "state", live: true });
  await say({ kind: "state", live: true });
  assert.equal(Stream.all.length, 0);
  assert.equal(tab.news().tasks, 1);
  await say({ kind: "state", live: false });
  await say({ kind: "state", live: true });
  await say({ kind: "event", event: { type: "ready" } });
  assert.equal(tab.news().tasks, 1);
});

test("a change of the person's own settings tells the list, and only it", async (t) => {
  const tab = await open(t);
  await tab.start();
  await Stream.all[0].say({ type: "ready" });
  tab.news();
  await Stream.all[0].say({ type: "changed", parts: ["profile"] });
  assert.deepEqual(tab.news(), { tasks: 1, workspace: 0 });
  await Stream.all[0].say({ type: "changed", parts: ["notifications"] });
  assert.deepEqual(tab.news(), { tasks: 0, workspace: 0 });
});
