import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { z } from "zod";
import type { SmallPicture as Picture } from "../modules/files/ui/small-picture";

const win = new Window({ url: "https://flowplan.test/", settings: { enableImageFileLoading: false } });
const read = { count: 0, marker: async (): Promise<Response | undefined> => undefined };
const caches = {
  open: async (name: string) => ({
    match: (key: string) => {
      assert.deepEqual([name, key], ["flowplan-settings", "/__flowplan-offline"]);
      read.count++;
      return read.marker();
    },
  }),
};
for (const [name, value] of Object.entries({ window: win, document: win.document, navigator: { userAgent: "test" }, caches, IS_REACT_ACT_ENVIRONMENT: true })) {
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
let pages = 0;
async function openPage() {
  read.count = 0;
  const { SmallPicture } = pageModule.parse(await import(`../modules/files/ui/small-picture.tsx?page=${++pages}`));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const tiles = (urls: string[]) => h("div", null, urls.map((url) => h(SmallPicture, { key: url, url })));
  return {
    html: (...urls: string[]) => renderToString(tiles(urls)),
    show: (...urls: string[]) => act(async () => {
      root.render(tiles(urls));
      await new Promise((resolve) => setImmediate(resolve));
    }),
    shown: () => [...host.querySelectorAll("img")].map((image) => image.getAttribute("src")),
    close: () => act(async () => root.unmount()),
  };
}

test("without offline use the tiles ask for small pictures, and the marker is read once per page", async () => {
  read.marker = async () => undefined;
  const page = await openPage();
  assert.doesNotMatch(page.html(own), /src=/);
  assert.match(page.html(shared), /src="\/api\/share\/t\/files\/a\?w=640"/);
  await page.show(own, shared);
  assert.deepEqual(page.shown(), [`${own}?w=640`, `${shared}?w=640`]);
  read.marker = async () => new Response("{}");
  await page.show(own, next, shared);
  assert.deepEqual(page.shown(), [`${own}?w=640`, `${next}?w=640`, `${shared}?w=640`]);
  assert.equal(read.count, 1);
  await page.close();
});

test("with offline use on the tiles ask for the original, whichever service worker answers", async () => {
  read.marker = async () => new Response("{}");
  const page = await openPage();
  await page.show(own, shared);
  assert.deepEqual(page.shown(), [own, `${shared}?w=640`]);
  await page.close();
});

test("a marker that cannot be read counts as offline use", async () => {
  read.marker = async () => {
    throw new Error("Storage is broken");
  };
  const page = await openPage();
  await page.show(own);
  assert.deepEqual(page.shown(), [own]);
  await page.close();
});

test("a storage that does not answer holds the tiles up for half a second, and its late answer changes nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const late = Promise.withResolvers<Response | undefined>();
  read.marker = () => late.promise;
  const page = await openPage();
  await page.show(own, shared);
  assert.deepEqual(page.shown(), [null, `${shared}?w=640`]);
  await act(async () => t.mock.timers.tick(499));
  assert.deepEqual(page.shown(), [null, `${shared}?w=640`]);
  await act(async () => t.mock.timers.tick(1));
  assert.deepEqual(page.shown(), [own, `${shared}?w=640`]);
  late.resolve(undefined);
  await page.show(own, next);
  assert.deepEqual(page.shown(), [own, next]);
  await page.close();
});
