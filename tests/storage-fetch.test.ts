import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import type { TestContext } from "node:test";
import type { Identity } from "../modules/shared/types";
import { startFakeS3 } from "./helpers/fake-s3";

const s3 = await startFakeS3();
after(() => s3.close());
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-storage-fetch-"));
process.env.S3_ENDPOINT = s3.endpoint;
process.env.S3_BUCKET = "bucket";
process.env.S3_ACCESS_KEY_ID = "key";
process.env.S3_SECRET_ACCESS_KEY = "secret";
process.env.S3_LOCAL_CACHE = "1GB";
process.env.FLOWPLAN_OCR = "0";
process.env.FLOWPLAN_PG_POOL = "3";
delete process.env.FLOWPLAN_CLUSTER;
delete process.env.FLOWPLAN_ENCRYPTION_KEY;
const { id, one, run, sql, transaction } = await import("../modules/platform/db");
const { createWorkspace, createPage } = await import("../modules/workspaces/seed");
await import("../modules/api/api");
const { storeUpload } = await import("../modules/files/page-upload");
const { purgeFiles } = await import("../modules/files/file-trash");
const { replaceFileContent } = await import("../modules/file-versions/file-versions");
const storage = await import("../modules/platform/storage");

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Kim", "kim@example.test");
const user: Identity = { id: uid, name: "Kim", email: "kim@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" };
const wid = await createWorkspace(uid, "Speicher");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const pageId = await createPage(wid, space, uid, "Dateien");
const uploads = join(process.env.FLOWPLAN_DATA_DIR, "uploads");
const local = (key: string) => join(uploads, key);
const object = (key: string) => `/bucket/flowplan/uploads/${key}`;
async function until(reached: () => boolean) {
  for (let turns = 0; turns < 100_000 && !reached(); turns++) await turn();
  assert.ok(reached());
}
async function upload(content: string, fid: string = id()) {
  await storeUpload(user, { id: pageId, workspace_id: wid }, { id: fid, name: "a.txt", mime: "text/plain", content: Buffer.from(content) });
  return fid;
}
async function stored(content: string) {
  const fid = await upload(content);
  await until(() => s3.objects.has(object(fid)));
  await storage.storageSettled();
  return fid;
}
async function purge(fid: string) {
  await transaction(async () => {
    await purgeFiles([{ id: fid, page_id: pageId }]);
    await run("UPDATE storage_queue SET next_at=? WHERE key=? AND op='delete'", Date.now() + 3_600_000, fid);
  });
  await until(() => !existsSync(local(fid)));
}
function whileFetched(t: TestContext, meanwhile: () => Promise<void>) {
  const request = globalThis.fetch;
  const mock = t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    mock.mock.restore();
    const response = await request(...args);
    const body = await response.arrayBuffer();
    await meanwhile();
    return new Response(body, { status: response.status, headers: response.headers });
  });
}
const text = async (key: string) => (await storage.readUpload(key))?.toString("utf8");
const partial = () => readdirSync(uploads).filter((name) => /\.(part|raw)$/.test(name));

test("a slow fetch never puts purged bytes over a new upload under the same id", async (t) => {
  const fid = await stored("alt");
  rmSync(local(fid));
  whileFetched(t, async () => {
    await purge(fid);
    await upload("neu", fid);
  });
  assert.equal(await text(fid), "neu");
  assert.equal(readFileSync(local(fid), "utf8"), "neu");
  assert.deepEqual(partial(), []);
});

test("a content purged while it is fetched never appears in the uploads folder", async (t) => {
  const fid = await stored("weg");
  rmSync(local(fid));
  whileFetched(t, async () => await purge(fid));
  assert.equal(await storage.localUpload(fid), null);
  assert.equal(existsSync(local(fid)), false);
  assert.deepEqual(partial(), []);
});

test("a content purged while it is fetched and already gone from the bucket is not kept", async (t) => {
  const fid = await stored("ganz weg");
  rmSync(local(fid));
  whileFetched(t, async () => {
    await purge(fid);
    s3.objects.delete(object(fid));
    await run("DELETE FROM storage_queue WHERE key=?", fid);
  });
  assert.equal(await storage.localUpload(fid), null);
  assert.equal(existsSync(local(fid)), false);
});

test("an id that another file took on another instance meanwhile: its own bytes are fetched", async (t) => {
  const fid = await stored("alt");
  rmSync(local(fid));
  await stored("eine andere Datei");
  whileFetched(t, async () => {
    await purge(fid);
    s3.objects.set(object(fid), { body: Buffer.from("neu"), at: Date.now() });
    await run("INSERT INTO files(id,page_id,name,mime,size,created_by) VALUES(?,?,?,?,?,?)", fid, pageId, "a.txt", "text/plain", 3, uid);
  });
  assert.equal(await text(fid), "neu");
});

test("contents in use are fetched: queued, in the chat, an earlier version, one without a file", async () => {
  const queued = await stored("wartet");
  await run("DELETE FROM storage_sealed WHERE key=?", queued);
  await run("INSERT INTO storage_queue(key,op,next_at) VALUES(?,'put',?) ON CONFLICT(key) DO UPDATE SET op='put',next_at=excluded.next_at", queued, Date.now() + 3_600_000);
  const chat = await stored("Chat");
  await run("UPDATE files SET page_id=NULL,chat_channel_id=? WHERE id=?", id(), chat);
  const versioned = await stored("erste");
  const next = local(`${id()}.tmp`);
  writeFileSync(next, "zweite");
  await replaceFileContent(user, versioned, { path: next, name: "a.txt", mime: "text/plain", size: 6 });
  const current = (await one<{ content_key: string }>("SELECT content_key FROM files WHERE id=?", versioned))!.content_key;
  await until(() => s3.objects.has(object(current)));
  await storage.storageSettled();
  const bundle = "flowlet-abc";
  s3.objects.set(object(bundle), { body: Buffer.from("Paket"), at: Date.now() });
  for (const key of [queued, chat, versioned, current, bundle]) rmSync(local(key), { force: true });
  const read = async (key: string) => readFileSync((await storage.localContent(key))!, "utf8");
  assert.deepEqual([await read(queued), await read(chat), await read(versioned), await read(current), await read(bundle)], ["wartet", "Chat", "erste", "zweite", "Paket"]);
});

test("a content moved to the earlier versions while it is fetched is still that content", async (t) => {
  const fid = await stored("erste");
  rmSync(local(fid));
  whileFetched(t, async () => {
    const next = local(`${id()}.tmp`);
    writeFileSync(next, "zweite");
    await replaceFileContent(user, fid, { path: next, name: "a.txt", mime: "text/plain", size: 6 });
  });
  assert.equal(readFileSync((await storage.localContent(fid))!, "utf8"), "erste");
  assert.equal(await text(fid), "zweite");
});

const waiting = 8_000;
const inTime = async <T>(work: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("nobody gets on any more")), waiting)));
  return await Promise.race([work, late]).finally(() => clearTimeout(timer));
};
function heldFetch(t: TestContext) {
  const request = globalThis.fetch;
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const mock = t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    mock.mock.restore();
    asked.resolve();
    await answer.promise;
    return await request(...args);
  });
  return { asked: asked.promise, answer: answer.resolve };
}

test("somebody outside does not wait for the fetch of a transaction that is still open", async (t) => {
  const fid = await stored("Kopie");
  rmSync(local(fid));
  const held = heldFetch(t);
  const inside = transaction(async () => {
    await run("UPDATE pages SET title='x' WHERE id=?", pageId);
    assert.equal(await text(fid), "Kopie");
    throw new Error("zurueck");
  });
  await held.asked;
  const outside = text(fid);
  held.answer();
  await inTime(assert.rejects(inside, /zurueck/));
  assert.equal(await inTime(outside), "Kopie");
  assert.deepEqual(partial(), []);
});

test("transactions that need a file somebody outside is fetching do not wait for that fetch", async (t) => {
  const fid = await stored("Kopie");
  rmSync(local(fid));
  const held = heldFetch(t);
  const outside = text(fid);
  await held.asked;
  const takers = sql.name === "postgres" ? Number(process.env.FLOWPLAN_PG_POOL) : 1;
  let holding = 0;
  const all = Promise.withResolvers<void>();
  const inside = Promise.all(Array.from({ length: takers }, async () => await transaction(async () => {
    await one("SELECT id FROM pages WHERE id=?", pageId);
    if (++holding === takers) all.resolve();
    await all.promise;
    held.answer();
    return await text(fid);
  })));
  assert.deepEqual(await inTime(inside), Array.from({ length: takers }, () => "Kopie"));
  assert.equal(await inTime(outside), "Kopie");
  assert.deepEqual(partial(), []);
});
