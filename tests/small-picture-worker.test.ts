import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { installWorker } from "./helpers/offline-worker";

const win = new Window({ url: "https://flowplan.test/", settings: { enableImageFileLoading: false } });
type Controller = { postMessage: (data: { type: string }, ports: MessagePort[]) => void };
const serviceWorker = Object.assign(new EventTarget(), { controller: null as Controller | null });
for (const [name, value] of Object.entries({ window: win, document: win.document, navigator: { userAgent: "test", serviceWorker }, IS_REACT_ACT_ENVIRONMENT: true })) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  });
}
after(() => win.happyDOM.close());
const { act, createElement: h } = await import("react");
const { renderToString } = await import("react-dom/server");
const { createRoot } = await import("react-dom/client");
const { SmallPicture } = await import("../modules/files/ui/small-picture");

test("tiles ask for the original until a service worker that knows small pictures controls the page", async (t) => {
  const own = "/api/files/a",
    shared = "/api/share/t/files/a";
  const tiles = h("div", null, h(SmallPicture, { url: own }), h(SmallPicture, { url: shared }));
  const asked: string[] = [];
  serviceWorker.controller = {
    postMessage: ({ type }, ports) => {
      asked.push(type);
      for (const port of ports) port.close();
    },
  };
  assert.match(renderToString(tiles), /src="\/api\/files\/a\?w=640".*src="\/api\/share\/t\/files\/a\?w=640"/);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const shown = () => [...host.querySelectorAll("img")].map((image) => image.getAttribute("src"));
  await act(async () => root.render(tiles));
  assert.deepEqual(shown(), [null, `${shared}?w=640`], "nothing is loaded before the worker had time to answer");
  await act(async () => t.mock.timers.tick(500));
  assert.deepEqual(shown(), [own, `${shared}?w=640`]);
  assert.deepEqual(asked, ["flowplan-small-pictures"]);

  const worker = installWorker(async () => new Response());
  const answered = Promise.withResolvers<void>();
  serviceWorker.controller = {
    postMessage: (data, ports) => {
      worker.message({ data, ports });
      setImmediate(answered.resolve);
    },
  };
  await act(async () => {
    serviceWorker.dispatchEvent(new Event("controllerchange"));
    await answered.promise;
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(shown(), [`${own}?w=640`, `${shared}?w=640`]);
  await act(async () => root.unmount());
});

test("a worker that takes over later is asked before new tiles load", async (t) => {
  const old = "/api/files/b",
    fresh = "/api/files/c";
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const shown = () => [...host.querySelectorAll("img")].map((image) => image.getAttribute("src"));
  const show = (...urls: string[]) => act(async () => root.render(h("div", null, urls.map((url) => h(SmallPicture, { key: url, url })))));
  const change = (controller: Controller | null) => act(async () => {
    serviceWorker.controller = controller;
    serviceWorker.dispatchEvent(new Event("controllerchange"));
  });

  await change(null);
  await show(old);
  assert.deepEqual(shown(), [`${old}?w=640`]);

  const ports: MessagePort[] = [];
  t.after(() => ports.forEach((port) => port.close()));
  await change({ postMessage: (_, given) => ports.push(...given) });
  await show(old, fresh);
  assert.deepEqual(shown(), [`${old}?w=640`, null], "a new tile waits, the one on the screen stays");
  await act(async () => t.mock.timers.tick(500));
  assert.deepEqual(shown(), [old, fresh]);

  await change({ postMessage: (_, given) => given.forEach((port) => port.close()) });
  ports[0].postMessage(true);
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)); });
  assert.deepEqual(shown(), [old, fresh], "the answer of the worker before does not count");
  await act(async () => root.unmount());
});
