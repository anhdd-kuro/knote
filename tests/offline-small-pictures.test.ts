import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { z } from "zod";
import { appOfflineFetch } from "../modules/offline/offline-app";
import { asksForThumb } from "../modules/files/file-thumb-url";
import { originalOfSmall } from "../modules/shared/offline-keys";
import { responseEntry, type AppOfflineBridge, type StoredEntry } from "../modules/ui/offline-store";
import { installWorker } from "./helpers/offline-worker";

const [photo, other] = ["f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1", "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2"];
const folder = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
const file = (id: string, query = "") => `/api/files/${id}${query}`;
const DATA = "flowplan-data-v1";

class WorkerScope extends EventTarget {
  location = { origin: "https://flowplan.test" };
  originalOfSmall?: typeof originalOfSmall;
}

test("the server, the page and the service worker take the same addresses for small pictures", () => {
  const scope = new WorkerScope();
  runInNewContext(`${readFileSync("public/sw.js", "utf8")}\nself.originalOfSmall = originalOfSmall;`, { self: scope, URL });
  for (const [query, original] of [["?w=640", ""], ["?w=640&v=2", "?v=2"], ["?v=2&w=640", "?v=2"], ["?v=&w=640", "?v="], ["?v=w=640&w=640", "?v=w=640"]]) {
    assert.ok(asksForThumb(query), query);
    assert.equal(originalOfSmall(file(photo, query)), file(photo, original), query);
    assert.equal(scope.originalOfSmall?.(file(photo, query)), file(photo, original), query);
  }
  for (const query of ["", "?", "?v=2", "?download=1", "?crop=0,0,1,1&w=640", "?w=640&fileVersion=x", "?w=%36%34%30", "?%77=640", "?W=640", "?w=640&w=640", "?w=640&", "?v=1&w=640&v=2", "?w=360", "?w=6400"]) {
    assert.ok(!asksForThumb(query), query);
    assert.equal(originalOfSmall(file(photo, query)), null, query);
    assert.equal(scope.originalOfSmall?.(file(photo, query)), null, query);
  }
  for (const path of [`/api/files/${photo}/pages?w=640`, `/api/share/token/files/${photo}?w=640`, "/api/files/x?w=640"]) {
    assert.equal(originalOfSmall(path), null, path);
    assert.equal(scope.originalOfSmall?.(path), null, path);
  }
});

class Bridge implements AppOfflineBridge {
  version = 1;
  copy = false;
  unreachable = false;
  caches = new Map<string, Map<string, StoredEntry>>();
  async names() {
    return [...this.caches.keys()];
  }
  async keys(cache: string) {
    return [...(this.caches.get(cache)?.keys() ?? [])];
  }
  async match(cache: string | null, key: string) {
    const stores = cache === null ? [...this.caches.values()] : [this.caches.get(cache)];
    return stores.find((entries) => entries?.has(key))?.get(key) ?? null;
  }
  async put(cache: string, key: string, entry: StoredEntry) {
    this.caches.set(cache, (this.caches.get(cache) ?? new Map<string, StoredEntry>()).set(key, entry));
    return true;
  }
  async delete(cache: string, key: string) {
    return !!this.caches.get(cache)?.delete(key);
  }
  async remove(cache: string) {
    return this.caches.delete(cache);
  }
  async estimate() {
    return { quota: 1e9, usage: 0 };
  }
}

test("the iPhone app looks a failed small picture up under the address main has for it", async (t) => {
  const origin = "https://flowplan.example";
  const bridge = new Bridge();
  await bridge.put("flowplan-settings", "/__flowplan-offline", await responseEntry(Response.json({ user: "u1", since: 1 })));
  await bridge.put(DATA, file(photo), await responseEntry(new Response("original")));
  const shim = appOfflineFetch(bridge, async () => new Response(), origin, () => "blob:flowplan/1");
  const win = new Window({ url: origin, settings: { enableImageFileLoading: false } });
  t.after(() => win.happyDOM.close());
  const image = z.custom<HTMLImageElement>((node) => node instanceof win.HTMLImageElement);
  const shown = async (query: string) => {
    const img = image.parse(win.document.createElement("img"));
    img.src = `${origin}${file(photo, query)}`;
    return (await shim.image(img)) ? img.src : null;
  };
  assert.equal(await shown(""), "blob:flowplan/1");
  assert.equal(await shown("?w=640"), "blob:flowplan/1");
  for (const query of ["?v=2", "?w=640&v=2", "?v=2&w=640"]) assert.equal(await shown(query), null, `${query}: the kept picture is an older version`);
});

type Body = "whole" | "broken";
type Asked = { release: (body: Body) => void };
type Server = { content: Record<string, string>; replaced: Set<string>; listed: Set<string>; status: 200 | 304 | 404 | 500; noCopy: boolean; online: boolean; offlineUse: boolean };
type Shown = { text?: string };
const newServer = (): Server => ({ content: { [photo]: "A", [other]: "A" }, replaced: new Set(), listed: new Set([photo, other]), status: 200, noCopy: false, online: true, offlineUse: true });
const settle = async () => {
  for (let i = 0; i < 25; i++) await new Promise((resolve) => setImmediate(resolve));
};
function broken(content: string) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(content));
      controller.error(new TypeError("Failed to fetch"));
    },
  });
}

async function device(server: Server, smallTiles: boolean) {
  let user: string | null = null;
  const asked: Asked[] = [];
  const requests: string[] = [];
  const shown: Shown[] = [];
  const worker = installWorker(async (request) => {
    const { pathname, search } = new URL(request.url);
    const { status, noCopy, online } = server;
    requests.push(`${pathname}${search} ${request.cache} ${request.credentials} ${request.headers.get("accept")}`);
    if (!online) throw new TypeError("Failed to fetch");
    if (pathname === "/api/bootstrap") return Response.json({ user: { id: user } });
    if (pathname === "/api/offline/changes") return Response.json({ pages: [folder], changed: [folder], rows: {}, files: [...server.replaced], now: "1" });
    if (pathname === "/api/offline/assets") return Response.json({});
    if (pathname === `/api/pages/${folder}`) return Response.json({ files: [...server.listed].map((id) => file(id)) });
    const content = server.content[pathname.slice("/api/files/".length)];
    const { promise, resolve } = Promise.withResolvers<Body>();
    asked.push({ release: resolve });
    const body = await promise;
    const headers = { "content-type": "image/jpeg", ...(noCopy && { "X-Flowplan-No-Copy": "1" }) };
    if (status !== 200) return new Response(null, { status, headers });
    const text = `${search.includes("w=") ? "small" : "original"} ${content}`;
    return new Response(body === "broken" ? broken(text) : text, { headers });
  });
  const data = async () => await worker.caches.open(DATA);
  const work: Promise<PromiseSettledResult<void>[]>[] = [];
  const background = (job: () => Promise<void>) => work.push(Promise.allSettled([job()]));
  const show = (path: string) => {
    const picture: Shown = {};
    shown.push(picture);
    const load = async () => await (await worker.fetch(new Request(`https://flowplan.test${path}`, { headers: { accept: "image/webp,*/*" } }))).text();
    load().then(
      (text) => (picture.text = text),
      () => (picture.text = "failed"),
    );
  };
  const use = async (next: string | null) => {
    user = next;
    await worker.use(next);
    if (next) await (await worker.caches.open("flowplan-settings")).put("/__flowplan-offline", Response.json({ user: next, workspace: "w1" }));
  };
  await use("u1");
  return {
    asked,
    requests,
    shown,
    use,
    tile: (id = photo, version = "", first = false) => {
      const small = [first && version, "w=640", !first && version].filter(Boolean).join("&");
      show(file(id, smallTiles ? `?${small}` : version && `?${version}`));
    },
    open: (id = photo) => show(file(id)),
    list: () => show(`/api/pages/${folder}`),
    refresh: () => {
      background(worker.refresh);
    },
    copy: (id = photo) => {
      background(async () => {
        const owner = user;
        const answer = await worker.fetch(new Request(`https://flowplan.test${file(id)}`, { cache: "no-store", headers: { "x-flowplan-offline": "1" } }));
        if (!answer.ok || answer.headers.get("X-Flowplan-No-Copy")) return;
        const body = await answer.blob();
        if (owner && owner === user) await (await data()).put(file(id), new Response(body, { headers: answer.headers }));
      });
    },
    release: (index = 0, body: Body = "whole") => asked.splice(index, 1).forEach((waiting) => waiting.release(body)),
    kept: async () => {
      const cache = await data();
      const entries = await Promise.all((await cache.keys()).map(async ({ url }) => [new URL(url).pathname + new URL(url).search, (await cache.match(url)) ?? new Response()] as const));
      return Object.fromEntries(await Promise.all(entries.map(async ([key, entry]) => [key, await entry.text()] as const)));
    },
  };
}
type Device = Awaited<ReturnType<typeof device>>;

async function devices() {
  const server = newServer();
  const [plain, small] = [await device(server, false), await device(server, true)];
  let [seen, asked] = [0, 0];
  const withoutOffline = new Set<number>();
  const both = async (step: (each: Device) => Promise<void> | void) => {
    await Promise.all([plain, small].map(async (each) => await step(each)));
    await settle();
    for (; seen < small.shown.length; seen++) if (!server.offlineUse) withoutOffline.add(seen);
    const copy = await plain.kept();
    assert.deepEqual(await small.kept(), copy, "the same copy");
    assert.deepEqual(small.shown.map(({ text }, i) => (withoutOffline.has(i) ? text?.replace("small", "original") : text)), plain.shown.map(({ text }) => text), "the same pictures");
    const tiles = small.requests.slice(asked).map((request) => (server.offlineUse ? request : request.replace(/\?w=640&(v=)|[?&]w=640/, (_, version) => (version ? "?v=" : ""))));
    assert.deepEqual(tiles, plain.requests.slice(asked), "the same requests");
    assert.equal(small.asked.length, plain.asked.length);
    asked = small.requests.length;
    return copy[file(photo)];
  };
  return { server, small, both };
}

test("with offline use on, a tile shows and keeps what the original's address does", async () => {
  const { server, small, both } = await devices();
  await both((each) => each.tile());
  assert.equal(await both((each) => each.release()), "original A");
  server.content[photo] = "B";
  await both((each) => each.tile(photo, "v=2"));
  assert.equal(await both((each) => each.release()), "original B");
  assert.ok(small.requests.at(-1)?.startsWith(`${file(photo, "?v=2")} `), small.requests.at(-1));
  server.online = false;
  await both((each) => each.tile());
  assert.equal(small.shown.at(-1)?.text, "original B");
});

test("a photo of a folder stays in the copy, and one of no page leaves it", async () => {
  const { server, both, small } = await devices();
  await both((each) => each.list());
  for (const id of [photo, other]) {
    await both((each) => each.tile(id));
    await both((each) => each.release());
  }
  server.listed.delete(other);
  await both((each) => each.refresh());
  assert.deepEqual(Object.keys(await small.kept()).filter((key) => key.startsWith("/api/files/")), [file(photo)]);
});

test("a file replaced while an update of the copy loads it ends the same way", async () => {
  for (const order of [[0, 0], [1, 0]]) {
    const { server, both } = await devices();
    await both((each) => each.copy());
    server.content[photo] = "B";
    await both((each) => each.tile());
    await both((each) => each.release(order[0]));
    assert.equal(await both((each) => each.release(order[1])), order[0] ? "original A" : "original B");
  }
});

test("a tile takes the original of a protected page off the device", async () => {
  for (const status of [200, 304] as const) {
    const { server, both } = await devices();
    await both((each) => each.tile());
    assert.equal(await both((each) => each.release()), "original A");
    server.noCopy = true;
    server.status = status;
    await both((each) => each.tile());
    assert.equal(await both((each) => each.release()), undefined, String(status));
  }
});

test("without offline use a tile gets the small picture and nothing is kept", async () => {
  const { server, both, small } = await devices();
  server.offlineUse = false;
  await both((each) => each.use(null));
  await both((each) => each.tile());
  await both((each) => each.tile(photo, "v=2", true));
  await both((each) => each.release());
  await both((each) => each.release());
  assert.deepEqual(small.shown.map(({ text }) => text), ["small A", "small A"]);
  assert.deepEqual(await small.kept(), {});
});

test("random steps end as with the original's address", async () => {
  const seen = { steps: 0, kept: 0, gone: 0, tilesOn: 0, tilesOff: 0, refreshes: 0 };
  for (let seed = 1; seed <= 50; seed++) {
    let state = seed * 2654435761;
    const random = (below: number) => {
      state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
      return (state >>> 8) % below;
    };
    const { server, small, both } = await devices();
    const steps: string[] = [];
    try {
      for (let step = 0; step < 40; step++) {
        const choice = random(100);
        const id = random(4) ? photo : other;
        const act = async (name: string, run: (each: Device) => Promise<void> | void) => {
          steps.push(name);
          await both(run);
        };
        if (choice < 26) {
          const [version, first] = [random(3) ? "" : `v=${random(3)}`, !random(2)];
          seen[server.offlineUse ? "tilesOn" : "tilesOff"]++;
          await act(`tile ${id.slice(0, 2)} ${version}`, (each) => each.tile(id, version, first));
        } else if (choice < 31) await act(`open ${id.slice(0, 2)}`, (each) => each.open(id));
        else if (choice < 60 && small.asked.length) {
          const index = random(small.asked.length);
          const body = random(5) ? "whole" : "broken";
          await act(`release ${index} ${body}`, (each) => each.release(index, body));
        } else if (choice < 70) {
          server.content[id] = `${step}`;
          server.replaced.add(id);
          steps.push(`content ${id.slice(0, 2)} ${step}`);
        } else if (choice < 74) await act("list", (each) => each.list());
        else if (choice < 79) {
          seen.refreshes++;
          await act("refresh", (each) => each.refresh());
        } else if (choice < 83) await act(`copy ${id.slice(0, 2)}`, (each) => each.copy(id));
        else if (choice < 86) {
          if (!server.listed.delete(id)) server.listed.add(id);
          steps.push(`listed ${[...server.listed].map((one) => one.slice(0, 2)).join()}`);
        } else if (choice < 90) {
          server.online = !server.online;
          steps.push(`online ${server.online}`);
        } else if (choice < 94) {
          server.status = ([200, 200, 304, 404, 500] as const)[random(5)];
          steps.push(`status ${server.status}`);
        } else if (choice < 96) {
          server.noCopy = !server.noCopy;
          steps.push(`protected ${server.noCopy}`);
        } else {
          const user = server.offlineUse ? [null, "u2"][random(2)] : ["u1", "u2"][random(2)];
          server.offlineUse = user !== null;
          await act(`offline use ${user}`, async (each) => await each.use(user));
        }
        seen.steps++;
      }
    } catch (error) {
      throw new Error(`seed ${seed}: ${steps.join(", ")}`, { cause: error });
    }
    seen[Object.keys(await small.kept()).some((key) => key.startsWith("/api/files/")) ? "kept" : "gone"]++;
  }
  assert.ok(Object.values(seen).every((count) => count > 5), JSON.stringify(seen));
});

test("the service worker says that it knows small pictures", () => {
  const worker = installWorker(async () => new Response());
  const answers: boolean[] = [];
  worker.message({ data: { type: "flowplan-small-pictures" }, ports: [{ postMessage: (message) => answers.push(message) }] });
  assert.deepEqual(answers, [true]);
});
