import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { onPostgres } from "./helpers/backend";
import { tcpAddress } from "./helpers/tcp-address";

const objects = new Map<string, Buffer>();
const answered = new EventEmitter();
let paused: ServerResponse | null = null;
const bucket = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const path = decodeURIComponent(req.url ?? ""),
      url = new URL(req.url ?? "", "http://bucket"),
      source = z.string().safeParse(req.headers["x-amz-copy-source"]).data;
    if (path === "/copied") {
      paused = res;
      return answered.emit("copied");
    }
    res.on("finish", () => answered.emit("request"));
    if (url.searchParams.has("list-type")) {
      const prefix = `/bucket/${url.searchParams.get("prefix") ?? ""}`;
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => `<Key>${key.slice("/bucket/".length)}</Key>`);
      return res.end(`<ListBucketResult>${keys.join("")}</ListBucketResult>`);
    }
    if (req.method === "DELETE") objects.delete(path);
    if (req.method === "PUT") {
      const body = source === undefined ? Buffer.concat(chunks) : objects.get(decodeURIComponent(source));
      if (!body) return res.writeHead(404).end();
      objects.set(path, body);
    }
    return res.end();
  });
});
await new Promise<void>((resolve) => bucket.listen(0, "127.0.0.1", resolve));
bucket.unref();

const dir = mkdtempSync(join(tmpdir(), "flowplan-backup-bucket-"));
Object.assign(process.env, {
  FLOWPLAN_DATA_DIR: dir,
  FLOWPLAN_WORKERS: "1",
  S3_ENDPOINT: `http://127.0.0.1:${tcpAddress(bucket.address()).port}`,
  S3_BUCKET: "bucket",
  S3_ACCESS_KEY_ID: "key",
  S3_SECRET_ACCESS_KEY: "secret",
});
delete process.env.FLOWPLAN_ENCRYPTION_KEY;
const { run, id } = await import("../modules/platform/db");
const { kickStorage, storageSettled } = await import("../modules/platform/storage");
const { runScheduledBackup } = await import("../modules/admin/scheduled-backup");
after(() => rmSync(dir, { recursive: true, force: true }));

const backups = (on: boolean) =>
  run("INSERT INTO instance_settings(key,value) VALUES('backupSchedule',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", String(on));
const kept = (file: string) => [...objects.keys()].filter((key) => key.includes(`/.deleted/uploads/${file}.`)).length;
async function until(done: () => boolean) {
  while (!done()) {
    const request = once(answered, "request");
    kickStorage();
    await request;
  }
  await storageSettled();
}
async function mirrored() {
  const file = id();
  mkdirSync(join(dir, "uploads"), { recursive: true });
  writeFileSync(join(dir, "uploads", file), "mirrored");
  await run("INSERT INTO files(id,name,mime,size) VALUES(?,?,?,?)", file, "brief.txt", "text/plain", 8);
  await until(() => objects.has(`/bucket/flowplan/uploads/${file}`));
  return file;
}
async function remove(file: string) {
  await run("DELETE FROM files WHERE id=?", file);
  await until(() => !objects.has(`/bucket/flowplan/uploads/${file}`));
}

test("a file deleted while a backup runs stays for it, also when the schedule is off at that moment", { skip: onPostgres && "PostgreSQL is copied by pg_dump", timeout: 60_000 }, async () => {
  const file = await mirrored();
  const elsewhere = mkdtempSync(join(tmpdir(), "flowplan-bucket-cwd-")),
    cwd = process.cwd();
  mkdirSync(join(elsewhere, "modules/platform/workers"), { recursive: true });
  writeFileSync(
    join(elsewhere, "modules/platform/workers/snapshot-worker.mjs"),
    `import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
parentPort.postMessage("started");
const database = new DatabaseSync(workerData.file, { readOnly: true });
database.exec("VACUUM INTO '" + workerData.path + "'");
database.close();
await fetch(${JSON.stringify(`${process.env.S3_ENDPOINT}/copied`)});
parentPort.postMessage("done");`,
  );
  process.chdir(elsewhere);
  try {
    const copied = once(answered, "copied");
    const backup = runScheduledBackup(Date.now());
    await copied;
    await backups(false);
    await remove(file);
    await backups(true);
    paused!.end();
    const result = await backup;
    assert.equal(result.error, null);
    const stored = join(dir, "stored.sqlite");
    writeFileSync(stored, objects.get(`/bucket/flowplan/backups/${result.name}`)!);
    const copy = new DatabaseSync(stored, { readOnly: true });
    try {
      assert.ok(copy.prepare("SELECT 1 FROM files WHERE id=?").get(file));
    } finally {
      copy.close();
    }
    assert.equal(kept(file), 1, "the backup lists a file the bucket no longer has");
  } finally {
    process.chdir(cwd);
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("with the schedule off and no backup running, or one that died, a deleted file goes at once", { timeout: 60_000 }, async () => {
  await backups(false);
  const first = await mirrored();
  await remove(first);
  assert.equal(kept(first), 0);
  await run("DELETE FROM instance_state WHERE key='scheduledBackupRun'");
  await run("INSERT INTO instance_state(key,value) VALUES('scheduledBackupRun',?)", JSON.stringify({ id: "dead", running: true, heartbeat: Date.now() - 180_000 }));
  const second = await mirrored();
  await remove(second);
  assert.equal(kept(second), 0);
});
