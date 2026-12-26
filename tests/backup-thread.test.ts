// The scheduled backup copies the SQLite database in a worker thread
// (modules/platform/snapshot-thread.ts): the server answers and saves while
// the copy is made, which on the request thread held everything for as long
// as the copy took. What must not change with it: the copy holds every
// acknowledged edit, a failed copy is a failed backup, and nothing is left.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import threads from "node:worker_threads";
import { setImmediate as nextTurn } from "node:timers/promises";
import { onPostgres } from "./helpers/backend";

const dir = mkdtempSync(join(tmpdir(), "flowplan-backup-thread-"));
process.env.FLOWPLAN_DATA_DIR = dir;
process.env.FLOWPLAN_WORKERS = "1";
delete process.env.S3_ENDPOINT;
delete process.env.S3_BUCKET;
delete process.env.FLOWPLAN_ENCRYPTION_KEY;
const { run, one, id, transaction } = await import("../modules/platform/db");
const { snapshotInThread } = await import("../modules/platform/snapshot-thread");
const { runScheduledBackup } = await import("../modules/admin/scheduled-backup");
after(() => rmSync(dir, { recursive: true, force: true }));

const sqlite = { skip: onPostgres && "PostgreSQL is copied by pg_dump" };
const MB = 1024 * 1024;
const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Ada", "ada@example.test");
const setting = (key: string, value: string) =>
  run("INSERT INTO instance_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, value);
const read = (file: string, key: string) => {
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(copy.prepare("PRAGMA quick_check").get()!.quick_check, "ok");
    return copy.prepare("SELECT value FROM instance_state WHERE key=?").get(key)?.value;
  } finally {
    copy.close();
  }
};
// Enough data that a copy takes far longer than a timer's turn.
if (!onPostgres) for (let i = 0; i < 12; i++) await setting(`filler${i}`, "x".repeat(8 * MB));

// What a killed run left in the backups folder, last written `age` ms ago.
function halfCopy(name: string, age: number) {
  mkdirSync(join(dir, "backups"), { recursive: true });
  const path = join(dir, "backups", name);
  writeFileSync(path, "half a copy");
  const at = (Date.now() - age) / 1000;
  utimesSync(path, at, at);
  return path;
}

// Runs `script` as the current directory's worker, or without one.
async function withWorker(script: string | null, work: () => Promise<void>) {
  const cwd = process.cwd();
  const elsewhere = mkdtempSync(join(tmpdir(), "flowplan-backup-cwd-"));
  if (script !== null) {
    mkdirSync(join(elsewhere, "modules/platform/workers"), { recursive: true });
    writeFileSync(join(elsewhere, "modules/platform/workers/snapshot-worker.mjs"), script);
  }
  process.chdir(elsewhere);
  try {
    await work();
  } finally {
    process.chdir(cwd);
    rmSync(elsewhere, { recursive: true, force: true });
  }
}

test("saves go through while the copy is made; the copy holds what was saved before it", sqlite, async () => {
  await setting("before", "saved");
  const file = join(dir, "it's a copy.sqlite");
  let done = false;
  const copy = snapshotInThread(file).finally(() => (done = true));
  let during = 0;
  while (!done) {
    await nextTurn();
    if (done) break;
    await setting("during", String(++during));
  }
  await copy;
  assert.ok(during >= 5, `${during} saves while the copy was made`);
  assert.equal(read(file, "before"), "saved");
  rmSync(file);
});

test("a transaction that is open when the backup starts is in the copy", sqlite, async () => {
  const file = join(dir, "open.sqlite");
  let commit!: () => void;
  const waits = new Promise<void>((resolve) => (commit = resolve));
  const edit = transaction(async () => {
    await setting("open", "acknowledged");
    await waits;
  });
  const copy = snapshotInThread(file);
  // As long as a copy takes: one that had not waited would be made by now.
  await nextTurn();
  const early = join(dir, "early.sqlite");
  const other = new DatabaseSync(join(dir, "flowplan.sqlite"), { readOnly: true });
  other.exec(`VACUUM INTO '${early}'`);
  other.close();
  assert.equal(read(early, "open"), undefined);
  rmSync(early);
  commit();
  await Promise.all([edit, copy]);
  assert.equal(read(file, "open"), "acknowledged");
  rmSync(file);
});

test("an error of the copy is the backup's error, not a second try on the request thread", sqlite, async () => {
  const file = join(dir, "taken.sqlite");
  writeFileSync(file, "not empty");
  await assert.rejects(snapshotInThread(file), /output file already exists|not a database/);
  rmSync(file);
  await assert.rejects(snapshotInThread(join(dir, "missing", "copy.sqlite")), /unable to open database/);
});

test("a thread that ends in the middle fails the backup and leaves no copy", sqlite, async () => {
  const dies = `import { parentPort, workerData } from "node:worker_threads";
import { writeFileSync } from "node:fs";
parentPort.postMessage("started");
writeFileSync(workerData.path, "half a copy");
process.exit(0);`;
  await withWorker(dies, async () => {
    const result = await runScheduledBackup(Date.UTC(2026, 11, 1, 3, 0));
    assert.match(result.error ?? "", /Sicherungs-Thread/);
  });
  assert.deepEqual(readdirSync(join(dir, "tmp")).filter((name) => name.startsWith("backup-")), []);
  assert.ok(!existsSync(join(dir, "backups", "flowplan-2026-12-01-03-00.sqlite")));
  // The run is released: the next backup works. It also removes the half copy
  // of a run that was killed while it wrote into the folder.
  halfCopy("flowplan-2026-11-30-03-00.sqlite.7.part", 3 * 60_000);
  writeFileSync(join(dir, "tmp", "backup-scheduled-dead.sqlite"), "half a copy");
  writeFileSync(join(dir, "tmp", "backup-scheduled-dead.sqlite-journal"), "its journal");
  assert.equal((await runScheduledBackup(Date.UTC(2026, 11, 1, 4, 0))).error, null);
  assert.deepEqual(readdirSync(join(dir, "backups")), ["flowplan-2026-12-01-04-00.sqlite"]);
  assert.deepEqual(readdirSync(join(dir, "tmp")), []);
});

test("without its worker file, or with FLOWPLAN_WORKERS=0, the copy is made on the request thread", sqlite, async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  await withWorker(null, async () => {
    const file = join(dir, "fallback.sqlite");
    await snapshotInThread(file);
    assert.equal(read(file, "before"), "saved");
    rmSync(file);
  });
  assert.equal(logged.mock.callCount(), 1);
  assert.match(String(logged.mock.calls[0].arguments[0]), /Backup thread failed to start/);
  // The same when it fails while loading, after writing something.
  const broken = `import { workerData } from "node:worker_threads";
import { writeFileSync } from "node:fs";
writeFileSync(workerData.path, "half a copy");
throw new Error("broken build");`;
  await withWorker(broken, async () => {
    const file = join(dir, "broken.sqlite");
    await snapshotInThread(file);
    assert.equal(read(file, "before"), "saved");
    rmSync(file);
  });
  // It ends without a word: what it left is not taken for a copy.
  const silent = `import { workerData } from "node:worker_threads";
import { writeFileSync } from "node:fs";
writeFileSync(workerData.path, "half a copy");`;
  await withWorker(silent, async () => {
    const file = join(dir, "silent.sqlite");
    await snapshotInThread(file);
    assert.equal(read(file, "before"), "saved");
    rmSync(file);
  });
  // The system has no thread left: the constructor itself throws.
  t.mock.method(threads, "Worker", function () {
    throw Object.assign(new Error("Worker initialization failure: EAGAIN"), { code: "ERR_WORKER_INIT_FAILED" });
  });
  syncBuiltinESMExports();
  try {
    const file = join(dir, "limit.sqlite");
    await snapshotInThread(file);
    assert.equal(read(file, "before"), "saved");
    rmSync(file);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(logged.mock.callCount(), 4);
  process.env.FLOWPLAN_WORKERS = "0";
  try {
    await withWorker("throw new Error('no thread may start')", async () => {
      const file = join(dir, "none.sqlite");
      await snapshotInThread(file);
      assert.equal(read(file, "before"), "saved");
    });
  } finally {
    process.env.FLOWPLAN_WORKERS = "1";
  }
});

test("a killed run's half copy goes before the space is checked; one still being written stays", sqlite, async (t) => {
  // Entries by such a name that are no copies do not keep the sweep from the rest.
  mkdirSync(join(dir, "backups"), { recursive: true });
  const link = join(dir, "backups", "flowplan-2026-11-28-03-00.sqlite.5.part"),
    folder = join(dir, "backups", "flowplan-2026-11-28-04-00.sqlite.6.part");
  symlinkSync(join(dir, "nowhere"), link);
  mkdirSync(folder);
  utimesSync(folder, 1, 1);
  const abandoned = halfCopy("flowplan-2026-11-29-03-00.sqlite.7.part", 3 * 60_000);
  const written = halfCopy("flowplan-2026-11-29-04-00.sqlite.8.part", 0);
  // The disk is full for as long as the abandoned one is there.
  const statfs = fs.statfsSync;
  t.mock.method(fs, "statfsSync", (path: string) => ({ ...statfs(path), ...(existsSync(abandoned) && { bavail: 0 }) }));
  syncBuiltinESMExports();
  try {
    assert.equal((await runScheduledBackup(Date.UTC(2026, 11, 1, 6, 0))).error, null);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.ok(!existsSync(abandoned));
  assert.ok(existsSync(written));
  rmSync(written);
  rmSync(link);
  rmSync(folder, { recursive: true });
});

test("the scheduled backup answers while it runs", sqlite, async () => {
  let done = false;
  const backup = runScheduledBackup(Date.UTC(2026, 11, 1, 5, 0)).finally(() => (done = true));
  let longest = 0;
  while (!done) {
    const start = performance.now();
    await nextTurn();
    await one("SELECT value FROM instance_state WHERE key='before'");
    longest = Math.max(longest, performance.now() - start);
  }
  const result = await backup;
  assert.equal(result.error, null);
  assert.ok(longest < result.ms! / 2, `held for ${Math.round(longest)} ms of ${result.ms} ms`);
});
