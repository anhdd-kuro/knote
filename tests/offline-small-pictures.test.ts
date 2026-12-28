import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { z } from "zod";
import { appOfflineFetch } from "../modules/offline/offline-app";
import { cachedFileIds, planFiles } from "../modules/offline/offline-plan";
import { asksForThumb } from "../modules/files/file-thumb-url";
import { originalOfSmall } from "../modules/shared/offline-keys";
import { appStore, responseEntry, type AppOfflineBridge, type StoredEntry } from "../modules/ui/offline-store";
import { installWorker } from "./helpers/offline-worker";

const [kept, tile, gone] = ["f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1", "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", "f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3"];
const file = (id: string, query = "") => `/api/files/${id}${query}`;
const DATA = "flowplan-data-v1";
const picture = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers: { "content-type": "image/jpeg", ...headers } });

class WorkerScope extends EventTarget {
  location = { origin: "https://flowplan.test" };
  offlinePlan?: { planFiles: typeof planFiles };
  smallPicture?: typeof originalOfSmall;
}

test("only a small picture's address names its original", () => {
  for (const query of ["?w=640", "?w=640&v=2", "?v=2&w=640"]) assert.equal(originalOfSmall(file(tile, query)), file(tile), query);
  for (const query of ["", "?v=2", "?download=1", "?crop=0,0,1,1&w=640", "?w=640&fileVersion=x", "?w=360", "?w=%36%34%30", "?W=640", "?w=640&w=640", "?w=640&", "?v=1&w=640&v=2"]) assert.equal(originalOfSmall(file(tile, query)), null, query);
});

test("the server, the page and the service worker take the same addresses for small pictures", () => {
  const scope = new WorkerScope();
  runInNewContext(`${readFileSync("public/sw.js", "utf8")}\nself.smallPicture = smallPicture;`, { self: scope, URL });
  for (const query of ["", "?", "?w=640", "?w=640&v=2", "?v=2&w=640", "?v=&w=640", "?w=%36%34%30", "?%77=640", "?W=640", "?w=640&w=640", "?w=640&", "?v=1&w=640&v=2", "?w=360", "?w=6400", "?crop=1&w=640"]) {
    const small = asksForThumb(query);
    assert.equal(originalOfSmall(file(tile, query)), small ? file(tile) : null, query);
    assert.equal(scope.smallPicture?.(file(tile, query)), small ? file(tile) : null, query);
  }
});

test("both planners fetch the original of a file that is only there as a small picture", () => {
  const scope = new WorkerScope();
  runInNewContext(`${readFileSync("public/sw.js", "utf8")}\nself.offlinePlan = offlinePlan;`, { self: scope, URL });
  const worker = scope.offlinePlan;
  assert.ok(worker);
  const keys = [file(kept), file(kept, "?w=640"), file(tile, "?w=640"), file(gone, "?w=640&v=3")];
  for (const input of [
    { keys, referenced: [kept, tile], includeRecords: true },
    { keys, referenced: [tile], includeRecords: false, kept: [kept] },
  ]) {
    const ours = planFiles(input);
    assert.deepEqual(JSON.parse(JSON.stringify(worker.planFiles(input))), JSON.parse(JSON.stringify(ours)));
    for (const query of [file(kept, "?w=640"), file(tile, "?w=640"), file(gone, "?w=640&v=3")]) assert.ok(ours.drop.includes(query), query);
    assert.ok(!ours.drop.includes(file(kept)));
  }
  assert.deepEqual(planFiles({ keys, referenced: [kept, tile], includeRecords: true }).add, [file(tile)]);
  assert.deepEqual([...cachedFileIds(keys)], [kept]);
});

test("the service worker never keeps a small picture and shows the kept original in its place", async () => {
  let online = true;
  let noCopy = false;
  const worker = installWorker(async (request) => {
    if (!online) throw new TypeError("Failed to fetch");
    const small = new URL(request.url).searchParams.has("w");
    return picture(small ? "small" : "original", noCopy ? { "X-Flowplan-No-Copy": "1" } : {});
  });
  await worker.use("u1");
  const get = async (path: string) => await (await worker.fetch(new Request(`https://flowplan.test${path}`))).text();
  const keys = async () => (await (await worker.caches.open(DATA)).keys()).map((key) => key.replace("https://flowplan.test", ""));

  assert.equal(await get(file(tile, "?w=640")), "small");
  assert.deepEqual(await keys(), []);
  assert.equal(await get(file(kept)), "original");
  assert.equal(await get(file(kept, "?w=640&v=2")), "original");
  assert.deepEqual(await keys(), [file(kept)]);

  online = false;
  for (const query of ["", "?w=640", "?w=640&v=2", "?v=2&w=640"]) assert.equal(await get(file(kept, query)), "original", query);
  await assert.rejects(get(file(tile, "?w=640")), /Failed to fetch/);

  online = true;
  noCopy = true;
  assert.equal(await get(file(kept, "?w=640")), "original");
  assert.deepEqual(await keys(), [], "a protected page's file leaves the copy");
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

test("the iPhone app keeps no small picture and shows the kept original in its place", async (t) => {
  const origin = "https://flowplan.example";
  const bridge = new Bridge();
  await bridge.put("flowplan-settings", "/__flowplan-offline", await responseEntry(Response.json({ user: "u1", since: 1 })));
  await bridge.put(DATA, file(kept), await responseEntry(picture("original")));
  let online = true;
  const network: typeof fetch = async () => {
    if (!online) throw new TypeError("Failed to fetch");
    return picture("small");
  };
  const shim = appOfflineFetch(bridge, network, origin, () => "blob:flowplan/1");
  assert.equal(await (await shim.fetch(`${origin}${file(tile, "?w=640")}`)).text(), "small");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await bridge.keys(DATA), [file(kept)]);

  online = false;
  assert.equal(await (await shim.fetch(`${origin}${file(kept, "?w=640")}`)).text(), "original");
  await assert.rejects(shim.fetch(`${origin}${file(tile, "?w=640")}`));

  const win = new Window({ url: origin, settings: { enableImageFileLoading: false } });
  t.after(() => win.happyDOM.close());
  const image = z.custom<HTMLImageElement>((node) => node instanceof win.HTMLImageElement);
  const shown = image.parse(win.document.createElement("img"));
  shown.src = `${origin}${file(kept, "?w=640")}`;
  assert.equal(await shim.image(shown), true);
  assert.equal(shown.src, "blob:flowplan/1");
});

type Asked = { path: string; content: string; body: "whole" | "broken"; release: () => void };
type Server = { content: string; status: 200 | 304 | 404 | 500; noCopy: boolean; online: boolean };
type Shown = { text?: string };
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve));
};
function broken(content: string) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(content));
      controller.error(new TypeError("Failed to fetch"));
    },
  });
}

async function device(server: Server, tileQuery: string, source?: string) {
  const asked: Asked[] = [];
  const downloads: string[] = [];
  const shown: Shown[] = [];
  const worker = installWorker(async (request) => {
    const { pathname, search } = new URL(request.url);
    downloads.push(pathname + search);
    const { content, status, noCopy, online } = server;
    if (!online) throw new TypeError("Failed to fetch");
    const { promise, resolve } = Promise.withResolvers<void>();
    const waiting: Asked = { path: pathname + search, content, body: "whole", release: resolve };
    asked.push(waiting);
    await promise;
    const headers = { "content-type": "image/gif", ...(noCopy && { "X-Flowplan-No-Copy": "1" }) };
    if (status !== 200) return new Response(null, { status, headers });
    const text = `${search.includes("w=") ? "small" : "original"} ${content}`;
    return new Response(waiting.body === "broken" ? broken(text) : text, { headers });
  }, source);
  await worker.use("u1");
  const show = (path: string) => {
    const picture: Shown = {};
    shown.push(picture);
    const load = async () => await (await worker.fetch(new Request(`https://flowplan.test${path}`))).text();
    load().then(
      (text) => (picture.text = text),
      () => (picture.text = "failed"),
    );
  };
  return {
    asked,
    downloads,
    shown,
    use: worker.use,
    tile: () => show(file(kept, tileQuery)),
    open: () => show(file(kept)),
    release: async (index: number, body: Asked["body"] = "whole") => {
      const [waiting] = asked.splice(index, 1);
      waiting.body = body;
      waiting.release();
    },
    kept: async () => await (await worker.caches.match(file(kept), { cacheName: DATA }))?.text(),
  };
}
type Device = Awaited<ReturnType<typeof device>>;

test("a tile asks for the original while that is still loading for the first time", async () => {
  const server: Server = { content: "A", status: 200, noCopy: false, online: true };
  for (const order of [[0, 0], [1, 0]]) {
    server.content = "A";
    const small = await device(server, "?w=640");
    small.open();
    await settle();
    server.content = "B";
    small.tile();
    await settle();
    assert.deepEqual(small.downloads, [file(kept), file(kept)]);
    for (const index of order) {
      await small.release(index);
      await settle();
    }
    assert.equal(await small.kept(), order[0] ? "original A" : "original B");
    assert.equal(small.shown[1].text, "original B");
  }
  const fresh = await device(server, "?w=640");
  fresh.open();
  await settle();
  await fresh.release(0, "broken");
  await settle();
  fresh.tile();
  await settle();
  assert.equal(fresh.downloads.at(-1), file(kept, "?w=640"), "a load that failed no longer counts");
});

async function devices() {
  const server: Server = { content: "A", status: 200, noCopy: false, online: true };
  const [plain, small] = [await device(server, ""), await device(server, "?w=640")];
  const both = async (step: (each: Device) => Promise<void> | void) => {
    await Promise.all([plain, small].map(async (each) => await step(each)));
    await settle();
    const copy = await plain.kept();
    assert.equal(await small.kept(), copy, "the same original is kept");
    assert.deepEqual(small.shown, plain.shown, "the same picture is shown");
    assert.deepEqual(small.downloads, plain.downloads, "the same addresses are asked for");
    return copy;
  };
  await both((each) => each.open());
  assert.equal(await both((each) => each.release(0)), "original A");
  return { server, small, both };
}

test("a tile brings the kept original up to date, also for offline", async () => {
  const { server, small, both } = await devices();
  server.content = "B";
  await both((each) => each.tile());
  assert.equal(await both((each) => each.release(0)), "original B");
  server.online = false;
  await both((each) => each.tile());
  assert.equal(small.shown.at(-1)?.text, "original B");
});

test("a tile takes the kept original of a protected page off the device", async () => {
  for (const status of [200, 304] as const) {
    const { server, both } = await devices();
    server.content = "B";
    await both((each) => each.tile());
    await both((each) => each.release(0));
    server.noCopy = true;
    server.status = status;
    await both((each) => each.tile());
    assert.equal(await both((each) => each.release(0)), undefined, String(status));
  }
});

test("late and interrupted answers leave what the original's own address leaves", async () => {
  const { server, small, both } = await devices();
  await both((each) => each.tile());
  server.content = "B";
  await both((each) => each.tile());
  await both((each) => each.release(1));
  await both((each) => each.release(0));
  const before = small.downloads.length;
  server.content = "C";
  await both((each) => each.tile());
  const copy = await small.kept();
  assert.equal(await both((each) => each.release(0, "broken")), copy);
  await both((each) => each.tile());
  assert.equal(await both((each) => each.release(0)), "original C");
  assert.deepEqual(small.downloads.slice(before), [file(kept), file(kept)], "one download for each time it is shown");
});

test("signing out or another account while a tile loads ends as with the original's own address", async () => {
  for (const user of [null, "u2"]) {
    const { server, both } = await devices();
    server.content = "B";
    await both((each) => each.tile());
    assert.equal(await both((each) => each.use(user)), undefined);
    await both((each) => each.release(0));
  }
});

test("random steps keep the same original as with the original's own address", async () => {
  const ends = { kept: 0, gone: 0 };
  for (let seed = 1; seed <= 150; seed++) {
    let state = seed * 2654435761;
    const random = (below: number) => {
      state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
      return (state >>> 8) % below;
    };
    const { server, small, both } = await devices();
    const steps: string[] = [];
    let signedIn = true;
    try {
      for (let step = 0; step < 40; step++) {
        const there = signedIn && (await small.kept()) !== undefined;
        const choice = random(100);
        if (choice < 34 && there) {
          steps.push("tile");
          await both((each) => each.tile());
        } else if (choice < 38) {
          steps.push("open");
          await both((each) => each.open());
        } else if (choice < 72 && small.asked.length) {
          const index = random(small.asked.length);
          const body = random(5) ? "whole" : "broken";
          steps.push(`release ${index} ${body}`);
          await both((each) => each.release(index, body));
        } else if (choice < 82) {
          server.content = `${step}`;
          steps.push(`content ${step}`);
        } else if (choice < 88) {
          server.online = !server.online;
          steps.push(`online ${server.online}`);
        } else if (choice < 94) {
          server.status = ([200, 200, 304, 404, 500] as const)[random(5)];
          steps.push(`status ${server.status}`);
        } else if (choice < 97) {
          server.noCopy = !server.noCopy;
          steps.push(`protected ${server.noCopy}`);
        } else if (choice === 97) {
          const user = random(2) ? "u2" : null;
          signedIn = user !== null;
          steps.push(`account ${user}`);
          await both((each) => each.use(user));
        }
      }
    } catch (error) {
      throw new Error(`seed ${seed}: ${steps.join(", ")}`, { cause: error });
    }
    ends[(await small.kept()) === undefined ? "gone" : "kept"]++;
  }
  assert.ok(ends.kept > 20 && ends.gone > 20, JSON.stringify(ends));
});

test("the iPhone app asks for the original of a kept file and keeps the new one", async () => {
  const origin = "https://flowplan.example";
  const bridge = new Bridge();
  await bridge.put("flowplan-settings", "/__flowplan-offline", await responseEntry(Response.json({ user: "u1", since: 1 })));
  await bridge.put(DATA, file(kept), await responseEntry(picture("original A")));
  const asked: string[] = [];
  const network: typeof fetch = async (input) => {
    asked.push(input instanceof Request ? input.url : String(input));
    return picture("original B");
  };
  const shim = appOfflineFetch(bridge, network, origin);
  assert.equal(await (await shim.fetch(`${origin}${file(kept, "?w=640")}`)).text(), "original B");
  await settle();
  assert.deepEqual(asked, [`${origin}${file(kept)}`]);
  assert.equal(await (await appStore(bridge).match(file(kept)))?.text(), "original B");
});

test("the service worker says that it knows small pictures", () => {
  const worker = installWorker(async () => new Response());
  const answers: boolean[] = [];
  worker.message({ data: { type: "flowplan-small-pictures" }, ports: [{ postMessage: (message) => answers.push(message) }] });
  assert.deepEqual(answers, [true]);
});
