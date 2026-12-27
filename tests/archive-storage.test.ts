import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import type { Identity } from "../modules/shared/types";
import { startFakeS3 } from "./helpers/fake-s3";
import { readExportZip } from "./helpers/read-export-zip";
import { rejectionStatus } from "./helpers/rejection";

const s3 = await startFakeS3();
after(() => s3.close());
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-archive-storage-"));
process.env.S3_ENDPOINT = s3.endpoint;
process.env.S3_BUCKET = "bucket";
process.env.S3_ACCESS_KEY_ID = "key";
process.env.S3_SECRET_ACCESS_KEY = "secret";
process.env.S3_LOCAL_CACHE = "1GB";
process.env.FLOWPLAN_OCR = "0";
process.env.FLOWPLAN_WORKERS = "1";
delete process.env.FLOWPLAN_CLUSTER;
delete process.env.FLOWPLAN_ENCRYPTION_KEY;
const { id, one, run, transaction } = await import("../modules/platform/db");
const { createWorkspace, createPage } = await import("../modules/workspaces/seed");
await import("../modules/api/api");
const { storeUpload } = await import("../modules/files/page-upload");
const { purgeFiles } = await import("../modules/files/file-trash");
const { archiveEntries, archiveSnapshot } = await import("../modules/import-export/archive");
const { writeZip } = await import("../modules/platform/zip-write");
const storage = await import("../modules/platform/storage");

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Kim", "kim@example.test");
const user: Identity = { id: uid, name: "Kim", email: "kim@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" };
const wid = await createWorkspace(uid, "Archiv");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const pageId = await createPage(wid, space, uid, "Dateien");
const local = (key: string) => join(process.env.FLOWPLAN_DATA_DIR!, "uploads", key);
const object = (key: string) => `/bucket/flowplan/uploads/${key}`;
async function until(reached: () => boolean) {
  for (let turns = 0; turns < 100_000 && !reached(); turns++) await turn();
  assert.ok(reached());
}
async function stored(name: string) {
  const fid = id();
  await storeUpload(user, { id: pageId, workspace_id: wid }, { id: fid, name, mime: "text/plain", content: Buffer.from(name) });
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
const nothingLeft = (fid: string) => {
  assert.ok(s3.objects.has(object(fid)), "the copy in the bucket is still there");
  assert.equal(existsSync(local(fid)), false, "the deleted file is not in the uploads folder again");
};

test("a file purged before it is hashed is not fetched from the bucket again", async () => {
  const fid = await stored("vorher.txt");
  const snapshot = await archiveSnapshot(user, wid);
  await purge(fid);
  await assert.rejects(archiveEntries(snapshot), (cause) => rejectionStatus(cause) === 409);
  nothingLeft(fid);
});

test("a file purged between hashing and sending is not fetched from the bucket again", async () => {
  const fid = await stored("dazwischen.txt");
  const entries = await archiveEntries(await archiveSnapshot(user, wid));
  await purge(fid);
  await assert.rejects(writeZip(entries), (cause) => rejectionStatus(cause) === 409);
  nothingLeft(fid);
});

test("a file purged while it is fetched does not stay in the uploads folder", async (t) => {
  const fid = await stored("waehrend.txt");
  const snapshot = await archiveSnapshot(user, wid);
  rmSync(local(fid));
  const request = globalThis.fetch;
  const fetched = t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    const response = await request(...args);
    fetched.mock.restore();
    await purge(fid);
    return response;
  });
  await assert.rejects(archiveEntries(snapshot), (cause) => rejectionStatus(cause) === 409);
  assert.equal(fetched.mock.callCount(), 1);
  nothingLeft(fid);
});

test("a file that only the bucket has is still exported", async () => {
  const fid = await stored("eimer.txt");
  const snapshot = await archiveSnapshot(user, wid);
  rmSync(local(fid));
  const entries = await archiveEntries(snapshot);
  rmSync(local(fid));
  assert.equal((await readExportZip(await writeZip(entries))).get(`files/${fid}`)?.toString("utf8"), "eimer.txt");
});

test("files over 4 GB are refused at the first one too many, without fetching the rest", async (t) => {
  const fids: string[] = [];
  for (let i = 0; i < 20; i++) fids.push(await stored(`gross ${i}.txt`));
  const snapshot = await archiveSnapshot(user, wid);
  for (const fid of fids) rmSync(local(fid));
  const stat = fsPromises.stat;
  t.mock.method(fsPromises, "stat", async (path: string) => Object.assign(await stat(path), { size: 1024 ** 3 }));
  syncBuiltinESMExports();
  const before = s3.requests.length;
  try {
    await assert.rejects(archiveEntries(snapshot), (cause) => rejectionStatus(cause) === 413);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  const fetched = s3.requests.slice(before).filter((request) => request.startsWith("GET") && fids.some((fid) => request.includes(fid))).length;
  assert.ok(fetched >= 4 && fetched <= 8, `${fetched} files fetched`);
});
