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
  assert.equal(await get(file(kept, "?w=640&v=2")), "small");
  assert.deepEqual(await keys(), [file(kept)]);

  online = false;
  for (const query of ["", "?w=640", "?w=640&v=2", "?v=2&w=640"]) assert.equal(await get(file(kept, query)), "original", query);
  await assert.rejects(get(file(tile, "?w=640")), /Failed to fetch/);

  online = true;
  noCopy = true;
  assert.equal(await get(file(kept, "?w=640")), "small");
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

const NO_COPY = "X-Flowplan-No-Copy";
type Server = { content: string; noCopy: boolean; failing: boolean; online: boolean; before?: () => Promise<void> | void; asked: string[] };
type Device = { get: (path: string) => Promise<string>; keep: (path: string, response: Response) => Promise<void>; kept: () => Promise<Record<string, string>>; mark: (path: string) => Promise<string | null | undefined>; settled: () => Promise<void> };
function answering(server: Server) {
  return async (request: Request) => {
    if (!server.online) throw new TypeError("Failed to fetch");
    const small = new URL(request.url).searchParams.has("w");
    const { content } = server;
    const headers = { ETag: `"${small ? "t" : "f"}-${content}"`, "X-Flowplan-Content": content, ...(server.noCopy && { [NO_COPY]: "1" }) };
    if (small) return picture(`small ${content}`, headers);
    const same = request.headers.get("If-None-Match") === headers.ETag;
    server.asked.push(same ? "304" : content);
    await server.before?.();
    if (server.failing) throw new TypeError("Failed to fetch");
    return same ? new Response(null, { status: 304, headers }) : picture(`original ${content}`, headers);
  };
}
async function browserDevice(server: Server): Promise<Device> {
  const worker = installWorker(answering(server));
  await worker.use("u1");
  const data = await worker.caches.open(DATA);
  return {
    get: async (path) => await (await worker.fetch(new Request(`https://flowplan.test${path}`))).text(),
    keep: data.put,
    kept: async () => Object.fromEntries(await Promise.all((await data.keys()).map(async (key) => [key.replace("https://flowplan.test", ""), (await (await data.match(key))?.text()) ?? ""]))),
    mark: async (path) => (await data.match(path))?.headers.get("X-Flowplan-Content"),
    settled: worker.settled,
  };
}
async function appDevice(server: Server): Promise<Device> {
  const origin = "https://flowplan.example";
  const bridge = new Bridge();
  await bridge.put("flowplan-settings", "/__flowplan-offline", await responseEntry(Response.json({ user: "u1", since: 1 })));
  const network = answering(server);
  const shim = appOfflineFetch(bridge, async (input, init) => await network(input instanceof Request ? input : new Request(new URL(input, origin), init)), origin);
  const data = appStore(bridge);
  return {
    get: async (path) => await (await shim.fetch(`${origin}${path}`)).text(),
    keep: async (path, response) => await (await data.open(DATA)).put(path, response),
    kept: async () => Object.fromEntries(await Promise.all((await bridge.keys(DATA)).map(async (key) => [key, (await (await data.match(key))?.text()) ?? ""]))),
    mark: async (path) => (await data.match(path))?.headers.get("X-Flowplan-Content"),
    settled: async () => {
      for (let i = 0; i < 200; i++) await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

for (const [name, device] of [["the service worker", browserDevice], ["the iPhone app", appDevice]] as const) {
  const start = async () => {
    const server: Server = { content: "A", noCopy: false, failing: false, online: true, asked: [] };
    return { server, ...(await device(server)) };
  };
  const old = (content: string) => picture(`original ${content}`, { ETag: `"f-${content}"` });
  const small = file(kept, "?w=640");

  test(`${name}: a small picture of new content replaces the kept original`, async () => {
    const { server, get, keep, kept: copy, settled } = await start();
    assert.equal(await get(file(kept)), "original A");
    await settled();
    server.asked = [];
    for (let i = 0; i < 3; i++) await get(small);
    await settled();
    assert.deepEqual(server.asked, [], "the same content is not asked for again");
    server.content = "B";
    assert.deepEqual(await Promise.all([get(small), get(small), get(`${small}&v=2`)]), ["small B", "small B", "small B"]);
    await settled();
    assert.deepEqual(server.asked, ["B"]);
    assert.deepEqual(await copy(), { [file(kept)]: "original B" });
    await keep(file(gone), picture("other"));
    server.online = false;
    for (const query of ["", "?w=640", "?w=640&v=2"]) assert.equal(await get(file(kept, query)), "original B", query);
  });

  test(`${name}: the old original does not stay when the new one cannot be loaded`, async () => {
    const { server, get, kept: copy, settled } = await start();
    await get(file(kept));
    await settled();
    server.content = "B";
    server.failing = true;
    let during: Record<string, string> | undefined;
    server.before = async () => {
      during = await copy();
    };
    await get(small);
    await settled();
    assert.deepEqual(during, {}, "it is gone before the load starts");
    assert.deepEqual(await copy(), {});
    server.online = false;
    await assert.rejects(get(small), TypeError);
  });

  test(`${name}: originals kept by the version before are checked once and not loaded again`, async () => {
    const { server, get, keep, kept: copy, mark, settled } = await start();
    const ids = Array.from({ length: 50 }, (_, i) => `f1f1f1f1-f1f1-4f1f-8f1f-${String(i).padStart(12, "0")}`);
    for (const id of ids) await keep(file(id), old("A"));
    for (let round = 0; round < 2; round++) {
      await Promise.all(ids.map((id) => get(file(id, "?w=640"))));
      await settled();
    }
    assert.deepEqual(server.asked, ids.map(() => "304"));
    assert.deepEqual(await copy(), Object.fromEntries(ids.map((id) => [file(id), "original A"])));
    assert.equal(await mark(file(ids[0])), "A");
  });

  test(`${name}: an outdated original of the version before is replaced, and stays only while nobody can tell`, async () => {
    const { server, get, keep, kept: copy, settled } = await start();
    await keep(file(kept), old("A"));
    server.content = "B";
    server.failing = true;
    await get(small);
    await settled();
    assert.deepEqual(await copy(), { [file(kept)]: "original A" });
    server.failing = false;
    await get(small);
    await settled();
    assert.deepEqual(await copy(), { [file(kept)]: "original B" });
  });

  test(`${name}: content that changes while the original loads is loaded again`, async () => {
    const { server, get, kept: copy, settled } = await start();
    await get(file(kept));
    await settled();
    server.asked = [];
    server.content = "B";
    server.before = async () => {
      server.before = undefined;
      server.content = "C";
      await get(small);
    };
    await get(small);
    await settled();
    assert.deepEqual(server.asked, ["B", "C"]);
    assert.deepEqual(await copy(), { [file(kept)]: "original C" });
  });

  test(`${name}: the original of a protected page leaves the device, also while it loads`, async () => {
    const { server, get, kept: copy, settled } = await start();
    await get(file(kept));
    await settled();
    server.noCopy = true;
    assert.equal(await get(small), "small A");
    await settled();
    assert.deepEqual(await copy(), {});
    assert.equal(await get(file(kept)), "original A");
    await settled();
    assert.deepEqual(await copy(), {}, "the original is not kept either");

    server.noCopy = false;
    await get(file(kept));
    await settled();
    server.content = "B";
    server.before = async () => {
      server.before = undefined;
      server.noCopy = true;
      await get(small);
    };
    await get(small);
    await settled();
    assert.deepEqual(await copy(), {});
  });

  test(`${name}: a file that is not on the device is not loaded for its small picture`, async () => {
    const { server, get, kept: copy, settled } = await start();
    await get(small);
    await settled();
    assert.deepEqual([server.asked, await copy()], [[], {}]);
  });
}

test("the service worker says that it knows small pictures", () => {
  const worker = installWorker(async () => new Response());
  const answers: boolean[] = [];
  worker.message({ data: { type: "flowplan-small-pictures" }, ports: [{ postMessage: (message) => answers.push(message) }] });
  assert.deepEqual(answers, [true]);
});
