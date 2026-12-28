import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import { z } from "zod";
import { appOfflineFetch } from "../modules/offline/offline-app";
import { cachedFileIds, planFiles } from "../modules/offline/offline-plan";
import { originalOfSmall } from "../modules/shared/offline-keys";
import { responseEntry, type AppOfflineBridge, type StoredEntry } from "../modules/ui/offline-store";
import { installWorker } from "./helpers/offline-worker";

const [kept, tile, gone] = ["f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1", "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", "f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3"];
const file = (id: string, query = "") => `/api/files/${id}${query}`;
const DATA = "flowplan-data-v1";
const picture = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers: { "content-type": "image/jpeg", ...headers } });

class WorkerScope extends EventTarget {
  location = { origin: "https://flowplan.test" };
  offlinePlan?: { planFiles: typeof planFiles };
}

test("only a small picture's address names its original", () => {
  for (const query of ["?w=640", "?w=360", "?w=640&v=2", "?v=2&w=640"]) assert.equal(originalOfSmall(file(tile, query)), file(tile), query);
  for (const query of ["", "?v=2", "?download=1", "?crop=0,0,1,1&w=640", "?w=640&fileVersion=x"]) assert.equal(originalOfSmall(file(tile, query)), null, query);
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
