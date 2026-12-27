import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onPostgres } from "./helpers/backend";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-file-numbers-"));
const { id, migrateFile, one, run } = await import("../modules/platform/db");
const { snapshotDatabase } = await import("../modules/platform/db-snapshot");
const { loadSqliteFile } = await import("../modules/platform/db-restore");

async function added(fid: string = id()) {
  await run("INSERT INTO files(id,name,mime,size) VALUES(?,?,?,?)", fid, "a.txt", "text/plain", 1);
  return { id: fid, seq: Number((await one<{ seq: number }>("SELECT seq FROM files WHERE id=?", fid))!.seq) };
}
const removed = async (fid: string) => await run("DELETE FROM files WHERE id=?", fid);
const numberIn = (d: DatabaseSync, fid: string) => {
  d.prepare("INSERT INTO files(id,name,mime,size) VALUES(?,?,?,?)").run(fid, "a.txt", "text/plain", 1);
  return Number(d.prepare("SELECT seq FROM files WHERE id=?").get(fid)!.seq);
};
let copies = 0;
async function copy() {
  const path = join(process.env.FLOWPLAN_DATA_DIR!, `copy-${++copies}.sqlite`);
  await snapshotDatabase(path);
  return path;
}

test("the number of a deleted file is never given to another one", async () => {
  const first = await added();
  await removed(first.id);
  const again = await added(first.id);
  assert.ok(again.seq > first.seq);
  await removed(again.id);
  assert.ok((await added()).seq > again.seq);
});

test("a copy of the database goes on after its highest number, opened once or twice", async () => {
  const last = await added();
  const d = new DatabaseSync(await copy());
  migrateFile(d);
  const next = numberIn(d, id());
  assert.ok(next > last.seq);
  d.exec("DELETE FROM files");
  migrateFile(d);
  assert.ok(numberIn(d, id()) > next);
  d.close();
});

test("a database from before the counter, or with one that fell behind, starts above its largest number", async () => {
  const fid = id();
  const d = new DatabaseSync(await copy());
  d.exec(`DROP TRIGGER files_seq; DROP TABLE file_numbers; DELETE FROM files;
    CREATE TRIGGER files_seq AFTER INSERT ON files WHEN NEW.seq IS NULL BEGIN UPDATE files SET seq=NEW.rowid WHERE rowid=NEW.rowid; END;
    INSERT INTO files(id,name,mime,size,seq) VALUES('${fid}','a.txt','text/plain',1,900)`);
  migrateFile(d);
  assert.equal(numberIn(d, id()), 901);
  d.exec("UPDATE file_numbers SET last=3");
  migrateFile(d);
  assert.equal(numberIn(d, id()), 902);
  d.exec("DELETE FROM file_numbers");
  migrateFile(d);
  assert.equal(numberIn(d, id()), 903);
  d.close();
});

function withOldTrigger(path: string) {
  const d = new DatabaseSync(path);
  d.exec(`DROP TRIGGER files_seq; DROP TABLE file_numbers;
    CREATE TRIGGER files_seq AFTER INSERT ON files WHEN NEW.seq IS NULL BEGIN UPDATE files SET seq=NEW.rowid WHERE rowid=NEW.rowid; END;`);
  return d;
}

test("another process that adds files during the migration never gets a number twice", async (t) => {
  const path = await copy();
  const d = withOldTrigger(path);
  const other = new DatabaseSync(path, { timeout: 0 });
  const insert = other.prepare("INSERT INTO files(id,name,mime,size) VALUES(?,'a.txt','text/plain',1)");
  let written = 0, refused = 0;
  const addFromOther = () => {
    try {
      insert.run(id());
      written++;
    } catch (error) {
      assert.match(String(error), /database is locked/);
      refused++;
    }
  };
  const exec = d.exec.bind(d);
  t.mock.method(d, "exec", (statement: string) => {
    exec(statement);
    if (/file_numbers/.test(statement) || d.isTransaction) addFromOther();
  });
  migrateFile(d);
  t.mock.restoreAll();
  assert.ok(refused > 0);
  addFromOther();
  addFromOther();
  assert.ok(written >= 2);
  numberIn(d, id());
  const counts = d.prepare("SELECT COUNT(*) files,COUNT(DISTINCT seq) numbers,MAX(seq) highest,(SELECT last FROM file_numbers) last FROM files").get()!;
  assert.equal(counts.numbers, counts.files);
  assert.equal(counts.last, counts.highest);
  other.close();
  d.close();
});

for (const nested of [false, true])
  test(`a migration that fails halfway leaves the old trigger and no counter${nested ? ", inside a transaction" : ""}`, async (t) => {
    const d = withOldTrigger(await copy());
    const exec = d.exec.bind(d);
    t.mock.method(d, "exec", (statement: string) => {
      exec(statement);
      if (/DROP TRIGGER IF EXISTS files_seq/.test(statement)) throw new Error("disk full");
    });
    if (nested) exec("BEGIN IMMEDIATE");
    assert.throws(() => migrateFile(d), /disk full/);
    t.mock.restoreAll();
    assert.equal(d.isTransaction, nested);
    if (nested) exec("COMMIT");
    assert.equal(d.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='file_numbers'").get()!.n, 0);
    assert.doesNotMatch(String(d.prepare("SELECT sql FROM sqlite_master WHERE name='files_seq'").get()!.sql), /file_numbers/);
    migrateFile(d);
    assert.match(String(d.prepare("SELECT sql FROM sqlite_master WHERE name='files_seq'").get()!.sql), /file_numbers/);
    d.close();
  });

test("a SQLite backup loaded into PostgreSQL goes on after its highest number", { skip: !onPostgres }, async () => {
  const last = await added();
  await loadSqliteFile(await copy());
  const next = await added();
  assert.ok(next.seq > last.seq);
  await removed(next.id);
  assert.ok((await added(next.id)).seq > next.seq);
});
