import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { z } from "zod";
import type { SmallPicture as Picture } from "../modules/files/ui/small-picture";
import { installWorker } from "./helpers/offline-worker";

type Worker = { postMessage: (data: { type: string }, ports: MessagePort[]) => void };
const win = new Window({ url: "https://flowplan.test/", settings: { enableImageFileLoading: false } });
const serviceWorker = Object.assign(new EventTarget(), { controller: null as Worker | null });
const noMarker = async (): Promise<Response | undefined> => undefined;
const read = { marker: noMarker };
const caches = {
  open: async (name: string) => ({
    match: (key: string) => {
      assert.deepEqual([name, key], ["flowplan-settings", "/__flowplan-offline"]);
      return read.marker();
    },
  }),
};
for (const [name, value] of Object.entries({ window: win, document: win.document, navigator: { userAgent: "test", serviceWorker }, caches, MutationObserver: win.MutationObserver, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true })) {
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
const pageModule = z.object({ SmallPicture: z.custom<typeof Picture>((value) => value instanceof Function) });

const [own, next, shared] = ["/api/files/a", "/api/files/b", "/api/share/t/files/a"];
const small = (url: string) => `${url}?w=640`;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};
const older: Worker = { postMessage: (_, ports) => ports.forEach((port) => port.close()) };
function current(): Worker {
  const worker = installWorker(async () => new Response());
  return { postMessage: (data, ports) => worker.message({ data, ports }) };
}
let pages = 0;
async function openPage(controller: Worker | null, marker = noMarker) {
  serviceWorker.controller = controller;
  read.marker = marker;
  const { SmallPicture } = pageModule.parse(await import(`../modules/files/ui/small-picture.tsx?page=${++pages}`));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const tiles = (urls: string[]) => h("div", null, urls.map((url) => h(SmallPicture, { key: url, url })));
  return {
    html: (...urls: string[]) => renderToString(tiles(urls)),
    show: (...urls: string[]) => act(async () => {
      root.render(tiles(urls));
      await settle();
    }),
    load: (index: number) => act(async () => {
      host.querySelectorAll("img")[index].dispatchEvent(z.custom<Event>().parse(new win.Event("load")));
    }),
    shown: () => [...host.querySelectorAll("img")].map((image) => image.getAttribute("src")),
    takeover: (worker: Worker) => act(async () => {
      serviceWorker.controller = worker;
      serviceWorker.dispatchEvent(new Event("controllerchange"));
      await settle();
    }),
    close: () => act(async () => root.unmount()),
  };
}

test("without offline use the tiles ask for small pictures, also after the current worker took over", async () => {
  const page = await openPage(null);
  assert.doesNotMatch(page.html(own), /src=/);
  assert.match(page.html(shared), /src="\/api\/share\/t\/files\/a\?w=640"/);
  await page.show(own, shared);
  assert.deepEqual(page.shown(), [small(own), small(shared)]);
  await page.takeover(current());
  await page.show(own, next, shared);
  assert.deepEqual(page.shown(), [small(own), small(next), small(shared)]);
  await page.close();
});

test("a page that a current worker controls asks for small pictures", async () => {
  const page = await openPage(current());
  await page.show(own);
  assert.deepEqual(page.shown(), [small(own)]);
  await page.close();
});

test("with offline use on the tiles ask for the original, whichever worker answers", async () => {
  for (const worker of [null, older, current()]) {
    const page = await openPage(worker, async () => new Response("{}"));
    await page.show(own, shared);
    assert.deepEqual(page.shown(), [own, small(shared)]);
    await page.close();
  }
});

test("a marker that cannot be read counts as offline use", async () => {
  const page = await openPage(null, async () => {
    throw new Error("Storage is broken");
  });
  await page.show(own);
  assert.deepEqual(page.shown(), [own]);
  await page.close();
});

for (const [name, worker, marker] of [
  ["a worker that does not know small pictures", older, noMarker],
  ["a storage that does not answer", null, () => new Promise<undefined>(() => {})],
] as const)
  test(`${name}: the tiles wait half a second and then ask for the original for good`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const ticks = (count: number) => act(async () => {
      for (let i = 0; i < count; i++) {
        t.mock.timers.tick(50);
        await settle();
      }
    });
    const page = await openPage(worker, marker);
    await page.show(own, shared);
    await ticks(9);
    assert.deepEqual(page.shown(), [null, small(shared)]);
    await ticks(1);
    assert.deepEqual(page.shown(), [own, small(shared)]);
    read.marker = noMarker;
    await page.takeover(current());
    await page.show(own, next);
    assert.deepEqual(page.shown(), [own, next]);
    await page.close();
  });

test("a current worker that takes over while an older one is asked decides", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = await openPage(older);
  await page.show(own);
  assert.deepEqual(page.shown(), [null]);
  await page.takeover(current());
  assert.deepEqual(page.shown(), [small(own)]);
  await act(async () => {
    for (let i = 0; i < 20; i++) {
      t.mock.timers.tick(50);
      await settle();
    }
  });
  assert.deepEqual(page.shown(), [small(own)]);
  await page.close();
});

test("when a worker takes over, loaded tiles stay and the others wait for its answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = (ms: number) => act(async () => {
    t.mock.timers.tick(ms);
    await settle();
  });
  const page = await openPage(null);
  await page.show(own, next, shared);
  await page.load(0);
  await page.load(2);
  await page.takeover(older);
  assert.deepEqual(page.shown(), [small(own), null, small(shared)]);
  await tick(10_000);
  assert.deepEqual(page.shown(), [small(own), null, small(shared)], "a busy page is not a worker that does not answer");
  for (let i = 0; i < 9; i++) await tick(50);
  assert.deepEqual(page.shown(), [small(own), next, small(shared)]);
  await page.show(`${own}?v=2`, next, shared);
  assert.deepEqual(page.shown(), [`${own}?v=2`, next, small(shared)], "a new version of a loaded picture");
  await page.close();
});

test("a replaced photo is loaded as the original, in loaded, new and waiting tiles", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { fileContentChanged } = await import("../modules/ui/ui/file-content");
  const [photo, other] = ["1", "2"].map((digit) => `/api/files/${digit.repeat(8)}-0000-4000-8000-000000000000`);
  const page = await openPage(null);
  await page.show(photo, other);
  await page.load(0);
  await act(async () => fileContentChanged(photo.slice("/api/files/".length)));
  const [marked] = page.shown();
  assert.match(marked ?? "", new RegExp(`^${photo}\\?v=[^&]+$`));
  assert.deepEqual(page.shown(), [marked, small(other)]);
  await page.show(photo, other, `${photo}?v=1`);
  assert.deepEqual(page.shown(), [marked, small(other), marked]);
  await page.load(0);
  await page.takeover(older);
  assert.deepEqual(page.shown().slice(0, 2), [marked, null]);
  await act(async () => fileContentChanged(other.slice("/api/files/".length)));
  const waited = page.shown()[1];
  assert.match(waited ?? "", new RegExp(`^${other}\\?v=[^&]+$`), "without waiting for the worker");
  for (let i = 0; i < 10; i++)
    await act(async () => {
      t.mock.timers.tick(50);
      await settle();
    });
  assert.deepEqual(page.shown(), [marked, waited, marked]);
  await page.close();
});

test("loaded tiles keep their picture when a current worker takes over", async () => {
  const page = await openPage(current());
  await page.show(own, next);
  await page.load(0);
  await page.takeover(current());
  assert.deepEqual(page.shown(), [small(own), small(next)]);
  await page.close();
});

test("an error while the page asks the worker gives the originals", async () => {
  const page = await openPage({ postMessage: () => { throw new Error("The worker is gone"); } });
  await page.show(own);
  assert.deepEqual(page.shown(), [own]);
  await page.close();
});

test("a page that may not use service workers asks for small pictures", async (t) => {
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, get: () => { throw new Error("SecurityError"); } });
  t.after(() => Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker }));
  const page = await openPage(null);
  await page.show(own);
  assert.deepEqual(page.shown(), [small(own)]);
  await page.close();
});
