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
let refusesBackups = false,
  refusesLists = false;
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
      if (refusesLists) return res.writeHead(403).end();
      const prefix = `/bucket/${url.searchParams.get("prefix") ?? ""}`;
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => `<Key>${key.slice("/bucket/".length)}</Key>`);
      return res.end(`<ListBucketResult>${keys.join("")}</ListBucketResult>`);
    }
    if (req.method === "DELETE") objects.delete(path);
    if (req.method === "PUT") {
      if (refusesBackups && path.includes("/backups/")) return res.writeHead(403).end();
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
const { one, run, id, transaction } = await import("../modules/platform/db");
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
const deleteLate = (file: string) =>
  transaction(async () => {
    await run("DELETE FROM files WHERE id=?", file);
    await run("UPDATE storage_queue SET next_at=? WHERE key=?", Date.now() + 600_000, file);
  });
async function deletedDuring(options: { now: number; schedule: boolean; scheduleAfter: boolean; late?: boolean; fails?: "upload" | "listing" }) {
  await backups(options.schedule);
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
  refusesBackups = options.fails === "upload";
  refusesLists = options.fails === "listing";
  try {
    const copied = once(answered, "copied");
    const backup = runScheduledBackup(options.now);
    await copied;
    if (options.late) await deleteLate(file);
    else await run("DELETE FROM files WHERE id=?", file);
    kickStorage();
    await storageSettled();
    await backups(options.scheduleAfter);
    paused!.end();
    const result = await backup;
    assert.equal(!!result.error, !!options.fails, result.error ?? "");
    await run("UPDATE storage_queue SET next_at=0 WHERE key=?", file);
    kickStorage();
    await storageSettled();
    assert.equal(await one("SELECT 1 FROM storage_queue WHERE key=?", file), undefined);
    assert.ok(!objects.has(`/bucket/flowplan/uploads/${file}`));
    return { file, result };
  } finally {
    refusesBackups = false;
    refusesLists = false;
    process.chdir(cwd);
    rmSync(elsewhere, { recursive: true, force: true });
  }
}
const inThread = { skip: onPostgres && "PostgreSQL is copied by pg_dump", timeout: 60_000 };

for (const [what, now, scheduleAfter] of [
  ["and stays off", Date.UTC(2026, 11, 2, 1, 0), false],
  ["and is on again before the end", Date.UTC(2026, 11, 2, 2, 0), true],
] as const)
  test(`a file deleted while a backup runs stays for it when the schedule is off ${what}`, inThread, async () => {
    const { file, result } = await deletedDuring({ now, schedule: false, scheduleAfter });
    const stored = join(dir, `${file}.sqlite`);
    writeFileSync(stored, objects.get(`/bucket/flowplan/backups/${result.name}`)!);
    const copy = new DatabaseSync(stored, { readOnly: true });
    try {
      assert.ok(copy.prepare("SELECT 1 FROM files WHERE id=?").get(file));
    } finally {
      copy.close();
    }
    assert.equal(kept(file), 1, "the backup lists a file the bucket no longer has");
  });

test("a file deleted while a backup runs that fails leaves the bucket when the schedule is off", inThread, async () => {
  const { file } = await deletedDuring({ now: Date.UTC(2026, 11, 2, 3, 0), schedule: false, scheduleAfter: false, fails: "upload" });
  assert.equal(kept(file), 0, "no backup needs the file, and it stays for good");
});

test("a file deleted while a backup runs that fails stays when the schedule is on", inThread, async () => {
  const { file } = await deletedDuring({ now: Date.UTC(2026, 11, 2, 4, 0), schedule: true, scheduleAfter: true, fails: "upload" });
  assert.equal(kept(file), 1);
});

for (const [what, minute, name] of [
  ["another backup of the same minute", 10, "flowplan-2026-12-02-05-10.sqlite"],
  ["an object somebody renamed", 20, "flowplan-2026-12-02-05-20.sqlite.old"],
] as const)
  test(`a file deleted while a backup runs that fails leaves the bucket beside ${what}`, inThread, async () => {
    objects.set(`/bucket/flowplan/backups/${name}`, Buffer.from("other"));
    const { file } = await deletedDuring({ now: Date.UTC(2026, 11, 2, 5, minute), schedule: false, scheduleAfter: false, fails: "upload" });
    assert.equal(kept(file), 0);
  });

test("a file deleted while a backup runs stays for it when only the listing after the upload fails", inThread, async () => {
  const { file } = await deletedDuring({ now: Date.UTC(2026, 11, 2, 5, 30), schedule: false, scheduleAfter: false, fails: "listing" });
  assert.equal(kept(file), 1);
});

const backupRow = (row: { id: string; running: boolean; ago?: number; stored?: boolean }) =>
  run(
    "INSERT INTO instance_state(key,value) VALUES('scheduledBackupRun',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    JSON.stringify({ id: row.id, running: row.running, heartbeat: Date.now() - (row.ago ?? 0), stored: !!row.stored, backup: "flowplan-2026-12-02-06-00" }),
  );
for (const [what, later, stays] of [
  ["was stored", { id: "first", running: false, stored: true }, 1],
  ["failed", { id: "first", running: false }, 0],
  ["died", { id: "first", running: true, ago: 180_000 }, 0],
  ["a later one has replaced", { id: "second", running: false }, 1],
  ["a later one has replaced that still runs", { id: "second", running: true }, 1],
] as const)
  test(`a deletion that waited for a backup that ${what} ${stays ? "keeps the file for it" : "removes the file"}`, { timeout: 60_000 }, async () => {
    objects.delete("/bucket/flowplan/backups/flowplan-2026-12-02-06-00.sqlite");
    if (!stays) objects.set("/bucket/flowplan/backups/flowplan-2026-12-02-06-00.sqlite", Buffer.from("of another run"));
    await backups(false);
    const file = await mirrored();
    await backupRow({ id: "first", running: true });
    await run("DELETE FROM files WHERE id=?", file);
    kickStorage();
    await storageSettled();
    assert.ok(objects.has(`/bucket/flowplan/uploads/${file}`), "the deletion does not wait");
    await backupRow(later);
    await run("UPDATE storage_queue SET next_at=0 WHERE key=?", file);
    kickStorage();
    await storageSettled();
    assert.ok(!objects.has(`/bucket/flowplan/uploads/${file}`));
    assert.equal(kept(file), stays);
  });

for (const [what, minute, stays] of [
  ["stored", 0, 1],
  ["did not store", 10, 0],
] as const)
  test(`a real backup that ${what} its copy ${stays ? "keeps" : "removes"} a file whose deletion waited for it`, { timeout: 60_000 }, async () => {
    await backups(false);
    await run("DELETE FROM instance_state WHERE key='scheduledBackupRun'");
    const file = await mirrored();
    refusesBackups = !stays;
    try {
      const { error } = await runScheduledBackup(Date.UTC(2026, 11, 2, 7, minute));
      assert.equal(!error, !!stays, error ?? "");
    } finally {
      refusesBackups = false;
    }
    const { value } = (await one<{ value: string }>("SELECT value FROM instance_state WHERE key='scheduledBackupRun'"))!;
    await run("INSERT INTO storage_queue(key,op) VALUES(?,?)", file, `delete:${z.object({ id: z.string() }).parse(JSON.parse(value)).id}`);
    await until(() => !objects.has(`/bucket/flowplan/uploads/${file}`));
    assert.equal(kept(file), stays);
  });

for (const [what, minute, fails, stays] of [
  ["stored", 20, undefined, 1],
  ["did not store", 30, "upload", 0],
] as const)
  test(`a deletion whose turn comes only after a backup that ${what} its copy ${stays ? "keeps" : "removes"} the file`, inThread, async () => {
    const { file } = await deletedDuring({ now: Date.UTC(2026, 11, 2, 7, minute), schedule: false, scheduleAfter: false, late: true, fails });
    assert.equal(kept(file), stays);
  });

test("a file deleted before a backup starts, whose turn comes after it, leaves the bucket for good", { timeout: 60_000 }, async () => {
  await backups(false);
  await run("DELETE FROM instance_state WHERE key='scheduledBackupRun'");
  const file = await mirrored();
  await deleteLate(file);
  assert.equal((await runScheduledBackup(Date.UTC(2026, 11, 2, 7, 40))).error, null);
  await run("UPDATE storage_queue SET next_at=0 WHERE key=?", file);
  await until(() => !objects.has(`/bucket/flowplan/uploads/${file}`));
  assert.equal(kept(file), 0);
});

test("a file version deleted while a backup runs carries the backup too", { timeout: 60_000 }, async () => {
  await backups(false);
  const file = await mirrored(),
    version = id();
  await backupRow({ id: "first", running: true });
  await transaction(async () => {
    await run("INSERT INTO file_versions(id,file_id,version,content_key,name,mime,created_at,replaced_at) VALUES(?,?,1,?,?,?,'2026-12-02 00:00:00',0)", id(), file, version, "brief.txt", "text/plain");
    await run("DELETE FROM file_versions WHERE content_key=?", version);
    assert.equal((await one<{ op: string }>("SELECT op FROM storage_queue WHERE key=?", version))?.op, "delete:first");
    await run("DELETE FROM storage_queue WHERE key=?", version);
  });
});

test("with the schedule off and no backup running, or one that died, a deleted file goes at once", { timeout: 60_000 }, async () => {
  await backups(false);
  await run("DELETE FROM instance_state WHERE key='scheduledBackupRun'");
  const first = await mirrored();
  await remove(first);
  assert.equal(kept(first), 0);
  for (const stored of [false, true]) {
    await backupRow({ id: "dead", running: true, ago: 180_000, stored });
    const second = await mirrored();
    await remove(second);
    assert.equal(kept(second), 0);
  }
});

test("a backup made after the clock was set back stays beside the later one, and a file deleted meanwhile with it", inThread, async (t) => {
  const keep = (value: string) => run("INSERT INTO instance_settings(key,value) VALUES('backupKeep',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", value);
  t.after(() => run("DELETE FROM instance_settings WHERE key='backupKeep'"));
  await keep("1");
  const later = "/bucket/flowplan/backups/flowplan-2026-12-02-11-00.sqlite";
  objects.set(later, Buffer.from("later"));
  const { file, result } = await deletedDuring({ now: Date.UTC(2026, 11, 2, 10, 58), schedule: false, scheduleAfter: false });
  assert.deepEqual([...objects.keys()].filter((key) => key.includes("/backups/") && key.endsWith(".sqlite")).sort(), [`/bucket/flowplan/backups/${result.name}`, later]);
  assert.equal(kept(file), 1);
});
