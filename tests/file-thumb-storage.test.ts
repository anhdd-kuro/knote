import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { startFakeS3 } from "./helpers/fake-s3";
import { rejectionStatus } from "./helpers/rejection";
import { within } from "./helpers/within";
import type { Identity } from "../modules/shared/types";

const s3 = await startFakeS3();
after(() => s3.close());
const dir = mkdtempSync(join(tmpdir(), "flowplan-thumb-storage-"));
process.env.FLOWPLAN_DATA_DIR = dir;
process.env.S3_ENDPOINT = s3.endpoint;
process.env.S3_BUCKET = "bucket";
process.env.S3_ACCESS_KEY_ID = "key";
process.env.S3_SECRET_ACCESS_KEY = "secret";
process.env.S3_LOCAL_CACHE = "1GB";
process.env.FLOWPLAN_OCR = "0";
delete process.env.FLOWPLAN_CLUSTER;
delete process.env.FLOWPLAN_ENCRYPTION_KEY;
const { run, id, one } = await import("../modules/platform/db");
const storage = await import("../modules/platform/storage");
const { storeUpload } = await import("../modules/files/page-upload");
const { createWorkspace, createPage } = await import("../modules/workspaces/seed");
const { shownFileResponse } = await import("../modules/files/file-thumb-response");

test("a small picture of a file that is only in the bucket", async () => {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Kim", "kim@example.test");
  const user: Identity = { id: uid, name: "Kim", email: "kim@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" };
  const workspace = await createWorkspace(uid, "Cache");
  const space = await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", workspace);
  assert.ok(space);
  const pageId = await createPage(workspace, space.id, uid, "Dateien");
  const content = await sharp(randomBytes(1600 * 1200 * 3), { raw: { width: 1600, height: 1200, channels: 3 } }).jpeg().toBuffer();
  const file = { id: id(), name: "foto.jpg", mime: "image/jpeg", content };
  const reached = new Promise<void>((resolve) => {
    s3.events.on("answered", () => {
      if (s3.requests.includes(`PUT /bucket/flowplan/uploads/${file.id}`)) resolve();
    });
  });
  await storeUpload(user, { id: pageId, workspace_id: workspace }, file);
  await within(reached.then(() => storage.storageSettled()), 5000, "the upload reaches the bucket");
  const path = join(dir, "uploads", file.id);
  const old = new Date(Date.now() - 86_400_000);
  utimesSync(path, old, old);
  await storage.pruneUploadCache(Date.now(), 1);
  assert.ok(!existsSync(path), "the original left this server");

  const ask = () => shownFileResponse(new Request(`https://app.example.org/api/files/${file.id}?w=640`), { id: file.id, name: file.name, mime: file.mime, content_key: null });
  s3.down.value = true;
  const before = s3.requests.length;
  await assert.rejects(ask(), (cause) => rejectionStatus(cause) === 404);
  assert.deepEqual(s3.requests.slice(before), [`GET /bucket/flowplan/uploads/${file.id}`]);
  s3.down.value = false;
  const answer = await ask();
  assert.equal(answer.status, 200);
  const { width, height } = await sharp(Buffer.from(await answer.arrayBuffer())).metadata();
  assert.deepEqual([width, height], [640, 480]);
});

test("a download from the bucket that hangs does not keep others from their small pictures", async () => {
  const fetching: typeof globalThis & { flowplanFetching?: Map<string, Promise<boolean>> } = globalThis;
  const hanging = Promise.withResolvers<boolean>();
  const downloads = (fetching.flowplanFetching ??= new Map());
  const picture = () => ({ id: id(), name: "foto.jpg", mime: "image/jpeg", content_key: null });
  const ask = (file: ReturnType<typeof picture>) => shownFileResponse(new Request(`https://app.example.org/api/files/${file.id}?w=640`), file);
  const stuck = [picture(), picture(), picture()];
  for (const { id: key } of stuck) downloads.set(key, hanging.promise);
  const waiting = Promise.allSettled(stuck.map(ask));
  await new Promise((resolve) => setImmediate(resolve));
  const local = picture();
  writeFileSync(join(dir, "uploads", local.id), await sharp(randomBytes(1600 * 1200 * 3), { raw: { width: 1600, height: 1200, channels: 3 } }).jpeg().toBuffer());
  const answer = await within(ask(local), 5000, "the small picture of a file on this server");
  assert.match(answer.headers.get("etag") ?? "", /^"t-/);
  await answer.arrayBuffer();
  for (const { id: key } of stuck) downloads.delete(key);
  hanging.resolve(false);
  for (const result of await waiting) assert.equal(result.status, "rejected");
});
