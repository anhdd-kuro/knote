import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Window } from "happy-dom";
import { act, createElement as h, useCallback, useRef, useState } from "react";

const win = new Window();
const browser = { window: win, document: win.document, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true };
for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
after(() => win.happyDOM.close());

const { createRoot } = await import("react-dom/client");
const { useWidgetLoads } = await import("../modules/home/ui/use-widget-loads");
const { useAbortableTask } = await import("../modules/ui/ui/use-abortable-task");
const { useInterval } = await import("../modules/ui/ui/browser-effects");
const { CONTENT_CHANGED_EVENT } = await import("../modules/ui/ui/content-changes");
const { untilAnswered } = await import("../modules/ui/until-answered");

type Shown = { version: number };
function slowServer(answerMs: number, hangs: (request: number) => boolean = () => false) {
  const server = { version: 1, requests: 0, running: 0, most: 0, aborted: 0, shown: 0, finished: 0 };
  const ask = (signal: AbortSignal) =>
    new Promise<Shown>((resolve, reject) => {
      const request = ++server.requests;
      server.most = Math.max(server.most, ++server.running);
      const { version } = server;
      const timer = hangs(request) ? undefined : setTimeout(() => {
        server.running--;
        resolve({ version });
      }, answerMs);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        server.running--;
        server.aborted++;
        reject(new Error("aborted"));
      });
    });
  const load = (signal: AbortSignal) => untilAnswered(ask, signal);
  const onSuccess = ({ version }: Shown) => {
    server.shown = version;
    server.finished++;
  };
  return { server, load, onSuccess };
}
const onError = (error: Error) => assert.fail(error);

async function mounted(t: TestContext, Probe: () => null) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  win.setTimeout = Object.assign((run: () => void, ms?: number) => setTimeout(run, ms), { __promisify__: undefined });
  win.clearTimeout = (id) => clearTimeout(id);
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(h(Probe)));
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 500)
      await act(async () => {
        t.mock.timers.tick(500);
        for (let i = 0; i < 3; i++) await setImmediate();
      });
  };
  return { pass, unmount: () => act(async () => root.unmount()) };
}

test("the start page finishes its loads when the workspace changes every 15 s and an answer takes 25 s", async (t) => {
  const { server, load, onSuccess } = slowServer(25_000);
  let change = () => {};
  const { pass, unmount } = await mounted(t, function Probe() {
    const [data, setData] = useState({});
    change = () => setData({});
    useWidgetLoads({ boot: data, load, delay: 0, onSuccess, onError });
    return null;
  });
  for (let i = 0; i < 12; i++) {
    await pass(15_000);
    server.version++;
    await act(async () => change());
  }
  assert.ok(server.finished >= 6, `${server.finished} loads finished in 180 s, as many as before`);
  assert.deepEqual([server.aborted, server.most], [0, 1]);
  await pass(75_000);
  assert.equal(server.shown, server.version, "the last change is not lost");
  const { requests } = server;
  await pass(40_000);
  assert.equal(server.requests, requests, "and it ends");
  await unmount();
});

test("the start page: new workspace data stops a load older than 20 s; its answer never shows, also when the next one fails", async (t) => {
  const { server, load, onSuccess } = slowServer(25_000);
  let change = () => {};
  const failed: string[] = [];
  const { pass, unmount } = await mounted(t, function Probe() {
    const [data, setData] = useState({});
    change = () => setData({});
    useWidgetLoads({
      boot: data, delay: 0, onSuccess, onError: (error) => failed.push(error.message),
      load: useCallback(async (signal: AbortSignal) => {
        const answer = await load(signal);
        if (answer.version === 2) throw new Error("no");
        return answer;
      }, []),
    });
    return null;
  });
  await pass(21_000);
  server.version = 2;
  await act(async () => change());
  await pass(30_000);
  assert.deepEqual([server.shown, server.aborted, server.requests, failed], [0, 1, 2, ["no"]]);
  await unmount();
});

function useLoadsOfMain({ load, delay, onSuccess, onError }: Parameters<typeof useWidgetLoads<Shown>>[0]) {
  const [version, setVersion] = useState(0);
  const last = useRef(0);
  const task = useCallback((signal: AbortSignal) => {
    last.current = Date.now();
    return load(signal);
  }, [load]);
  useAbortableTask(task, { delay, reload: version, onSuccess, onError });
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useInterval(reload, 5 * 60_000);
  return () => {
    if (Date.now() - last.current > 20_000) reload();
  };
}
function useLoadsNow(options: Parameters<typeof useWidgetLoads<Shown>>[0]) {
  useWidgetLoads(options);
  return () => {};
}

for (const [seconds, edits] of [[10, false], [11, false], [13, false], [15, false], [21, false], [24, false], [10, true], [11, true], [13, true]] as const)
  test(`the start page, answers of 25 s, one hour: new workspace data every ${seconds} s${edits ? " and an edit in between" : ""}`, async (t) => {
    t.mock.method(Math, "random", () => 0.5);
    const ends: Record<string, { finished: number; longest: number }> = {};
    for (const [name, useLoads] of [["main", useLoadsOfMain], ["now", useLoadsNow]] as const) {
      const { server, load, onSuccess } = slowServer(25_000);
      let change = () => {};
      let last = 0;
      let longest = 0;
      const { pass, unmount } = await mounted(t, function Probe() {
        const [data, setData] = useState({});
        const changed = useLoads({
          boot: data, load, delay: 0, onError,
          onSuccess: (shown) => {
            longest = Math.max(longest, Date.now() - last);
            last = Date.now();
            onSuccess(shown);
          },
        });
        change = () => {
          setData({});
          changed();
        };
        return null;
      });
      last = Date.now();
      for (let at = 0; at < 3600; at += seconds) {
        await pass((seconds - 4) * 1000);
        if (edits) win.dispatchEvent(new win.Event(CONTENT_CHANGED_EVENT));
        await pass(4000);
        await act(async () => change());
      }
      ends[name] = { finished: server.finished, longest: Math.max(longest, Date.now() - last) / 1000 };
      await unmount();
      t.mock.timers.reset();
    }
    t.diagnostic(JSON.stringify(ends));
    if (edits) assert.ok(ends.now.finished >= ends.main.finished * 0.75 && ends.now.longest <= ends.main.longest + 45, JSON.stringify(ends));
    else assert.deepEqual(ends.now, ends.main);
  });

test("the start page: two changes in a row stop both loads older than 20 s, no answer from before the second shows", async (t) => {
  const { server, load, onSuccess } = slowServer(25_000);
  let change = () => {};
  const { pass, unmount } = await mounted(t, function Probe() {
    const [data, setData] = useState({});
    change = () => setData({});
    useWidgetLoads({ boot: data, load, delay: 0, onSuccess, onError });
    return null;
  });
  for (const version of [2, 3]) {
    await pass(21_000);
    server.version = version;
    await act(async () => change());
  }
  await pass(24_000);
  assert.deepEqual([server.finished, server.aborted, server.requests], [0, 2, 3]);
  await pass(2000);
  assert.deepEqual([server.finished, server.shown], [1, 3]);
  await unmount();
});

test("the start page: a load younger than 20 s goes on, and one more follows", async (t) => {
  const { server, load, onSuccess } = slowServer(25_000);
  let change = () => {};
  const { pass, unmount } = await mounted(t, function Probe() {
    const [data, setData] = useState({});
    change = () => setData({});
    useWidgetLoads({ boot: data, load, delay: 0, onSuccess, onError });
    return null;
  });
  await pass(15_000);
  server.version = 2;
  await act(async () => change());
  await pass(12_000);
  assert.deepEqual([server.shown, server.aborted], [1, 0]);
  await pass(45_000);
  assert.deepEqual([server.shown, server.aborted, server.requests], [2, 0, 2]);
  await unmount();
});

test("the same for changed content, and an answer that never comes does not end the loads", async (t) => {
  const { server, load, onSuccess } = slowServer(25_000, (request) => request === 2);
  const { pass, unmount } = await mounted(t, function Probe() {
    const [data] = useState({});
    useWidgetLoads({ boot: data, load, delay: 0, onSuccess, onError });
    return null;
  });
  await pass(30_000);
  server.version = 2;
  win.dispatchEvent(new win.Event(CONTENT_CHANGED_EVENT));
  await pass(50_000);
  assert.deepEqual([server.shown, server.aborted], [1, 0]);
  await pass(50_000);
  assert.deepEqual([server.shown, server.aborted, server.requests], [2, 1, 3]);
  await unmount();
});

test("an own action still replaces the running load", async (t) => {
  const { server, load, onSuccess } = slowServer(25_000);
  let reload = () => {};
  const { pass, unmount } = await mounted(t, function Probe() {
    const [data] = useState({});
    reload = useWidgetLoads({ boot: data, load, delay: 0, onSuccess, onError });
    return null;
  });
  await pass(10_000);
  server.version = 2;
  await act(async () => reload());
  await pass(26_000);
  assert.deepEqual([server.shown, server.aborted, server.requests], [2, 1, 2]);
  await unmount();
});

test("a task that follows a signal ends first; a new task replaces it and is not asked twice", async (t) => {
  const { server, load, onSuccess } = slowServer(10_000);
  let signal = () => {},
    open = () => {};
  const { pass, unmount } = await mounted(t, function Probe() {
    const [follow, setFollow] = useState(0);
    const [task, setTask] = useState(() => load);
    signal = () => setFollow((n) => n + 1);
    open = () => setTask(() => (ended: AbortSignal) => load(ended));
    useAbortableTask(task, { follow, onSuccess, onError });
    return null;
  });
  for (let i = 0; i < 10; i++) {
    await pass(5000);
    server.version++;
    await act(async () => signal());
  }
  assert.ok(server.finished >= 4, `${server.finished} finished`);
  assert.deepEqual([server.aborted, server.most], [0, 1]);
  await pass(25_000);
  assert.equal(server.shown, server.version);
  const { requests } = server;
  await act(async () => {
    open();
    signal();
  });
  await pass(30_000);
  assert.deepEqual([server.requests, server.aborted], [requests + 1, 0]);
  await unmount();
});
