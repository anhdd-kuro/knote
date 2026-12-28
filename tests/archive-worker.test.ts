import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, ReadStream, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, type FileHandle } from "node:fs/promises";
import { setImmediate as turn } from "node:timers/promises";
import { once } from "node:events";
import type { Readable } from "node:stream";
import * as Y from "yjs";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
import { readExportZip } from "./helpers/read-export-zip";
import { rejectionMessage, rejectionStatus } from "./helpers/rejection";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-archive-worker-"));
process.env.FLOWPLAN_WORKERS = "2";
const { all, id, one, run, sql, transaction } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command, database } = await import("../modules/api/api");
const { writeWhiteboard } = await import("../modules/whiteboards/whiteboard");
const { archiveEntries, archiveSnapshot, exportArchive, exportArchiveStream, importArchive } = await import("../modules/import-export/archive");
const { trackStream } = await import("../modules/platform/background-jobs");
const pool = await import("../modules/platform/worker-pool");

const uploads = join(process.env.FLOWPLAN_DATA_DIR, "uploads");
mkdirSync(uploads, { recursive: true });
async function person(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${uid}@example.test`);
  return { id: uid, name, email: `${uid}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
async function store(pageId: string | null, name: string, content: string | Buffer) {
  const fid = id();
  writeFileSync(join(uploads, fid), content);
  await run("INSERT INTO files(id,page_id,name,mime,size,created_by) VALUES(?,?,?,?,?,?)", fid, pageId, name, "text/plain", Buffer.byteLength(content), owner.id);
  return fid;
}
const owner: Identity = { ...(await person("Olga")), unlockKey: "session-of-olga" };
const editor = await person("Ed");
const wid = await createWorkspace(owner.id, "Werkstatt");
await run("INSERT INTO members VALUES(?,?,?)", wid, editor.id, "editor");
await command(owner, { action: "workspace.modules", workspaceId: wid, turnOn: ["chat"] });
const newSpace = async (name: string, closed: boolean) => createdResult(await command(owner, { action: "space.create", workspaceId: wid, name, private: closed })).id;
const team = await newSpace("Team", false);
const hidden = await newSpace("Privat", true);
const page = async (spaceId: string, title: string, kind = "document") => createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId, title, kind })).id;
const text = await page(team, "Text");
const secret = await page(team, "Geschützt");
const table = await page(team, "Tabelle", "database");
const board = await page(team, "Skizze", "whiteboard");
const unopened = await page(team, "Leer", "whiteboard");
const inner = await page(hidden, "Intern");
await run("UPDATE pages SET protected_at=? WHERE id=?", "2026-01-01 00:00:00", secret);
await run("INSERT INTO space_unlocks(session_key,space_id,user_id,until) VALUES(?,?,?,?)", owner.unlockKey!, team, owner.id, Date.now() + 3_600_000);
const schema = await database(table);
await command(owner, { action: "rows.import", pageId: table, rows: Array.from({ length: 600 }, (_, i) => ({ [schema.fields[0].id]: `Eintrag ${i}` })) });
const [mine] = await all<{ id: string }>("SELECT id FROM rows WHERE page_id=? ORDER BY position LIMIT 1", table);
await command(owner, { action: "row.access", pageId: table, rowId: mine.id, access: "private", grants: [] });
{
  const doc = new Y.Doc();
  const note = new Y.Map<unknown>();
  for (const [key, value] of Object.entries({ type: "note", x: 1, y: 2, w: 160, h: 90, text: "Idee", color: "yellow" })) note.set(key, value);
  doc.getMap<Y.Map<unknown>>("items").set("n1", note);
  await writeWhiteboard(board, Y.encodeStateAsUpdate(doc));
  doc.destroy();
}
const attachment = await store(text, "anhang.txt", "Anhang");
const internal = await store(inner, "intern.txt", "Intern");
const guarded = await store(secret, "geheim.txt", "Geheim");
const channel = (await one<{ id: string }>("SELECT id FROM chat_channels WHERE workspace_id=? AND space_id=? AND general=1", wid, team))?.id ?? createdResult(await command(owner, { action: "chat.channel.create", workspaceId: wid, spaceId: team, name: "runde" })).id;
const message = id();
await run("INSERT INTO chat_messages(id,seq,channel_id,author_id,text,created_at) VALUES(?,?,?,?,?,?)", message, 1, channel, owner.id, "Hallo", Date.now());
const chatFile = await store(null, "chat.txt", "Aus dem Chat");
await run("UPDATE files SET chat_channel_id=? WHERE id=?", channel, chatFile);
await run("INSERT INTO chat_attachments(message_id,file_id,position) VALUES(?,?,?)", message, chatFile, 0);

async function here<T>(fn: () => Promise<T>): Promise<T> {
  process.env.FLOWPLAN_WORKERS = "0";
  try {
    return await fn();
  } finally {
    process.env.FLOWPLAN_WORKERS = "2";
  }
}
async function there<T>(fn: () => Promise<T>): Promise<T> {
  const before = pool.workerPoolState().completed;
  const value = await fn();
  assert.equal(pool.workerPoolState().completed, before + 1, "the snapshot was read in a worker thread");
  return value;
}
async function bytesOf(stream: Readable | NodeJS.ReadableStream) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
const contents = async (zip: Buffer) => {
  const entries = await readExportZip(zip);
  const { exportedAt, ...manifest } = JSON.parse(entries.get("flowplan.json")!.toString("utf8"));
  assert.ok(exportedAt);
  entries.delete("flowplan.json");
  return { manifest, files: Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)).map(([name, data]) => [name, data.toString("utf8")])) };
};
const audits = async (workspaceId = wid) => (await all("SELECT id FROM audit WHERE action='workspace.archive.export' AND resource_id=?", workspaceId)).length;
const refusal = async <T>(work: Promise<T>) => {
  try {
    await work;
    return null;
  } catch (cause) {
    return { status: rejectionStatus(cause), message: rejectionMessage(cause) };
  }
};

test("the archive read in a worker thread equals the one read on the request thread, without a write", async (t) => {
  const warned = t.mock.method(console, "warn");
  for (const user of [owner, { ...owner, unlockKey: undefined }, editor]) {
    const count = await audits();
    const worker = await contents(await there(async () => await bytesOf(await exportArchiveStream(user, wid))));
    assert.equal(await audits(), count + 1, "one audit entry");
    const local = await contents(await here(async () => await bytesOf(await exportArchiveStream(user, wid))));
    assert.deepEqual(worker, local);
    const pages = new Map<string, { whiteboard?: string; database?: { rows: { id: string }[] } }>(worker.manifest.pages.map((p: { id: string }) => [p.id, p]));
    const all = user.id === owner.id;
    assert.equal(pages.has(inner), all, "a private space only for its members");
    assert.equal(pages.has(secret), !!user.unlockKey, "a protected page only while it is unlocked");
    assert.equal(pages.get(table)!.database!.rows.some((r) => r.id === mine.id), all, "a private record only for its author");
    assert.equal(pages.get(unopened)!.whiteboard, "AAA=");
    assert.ok(pages.get(board)!.whiteboard!.length > 20);
    assert.equal(worker.manifest.chat.channels.length > 0, true);
    assert.equal(worker.files[`chat-files/${chatFile}`], "Aus dem Chat");
    assert.equal(worker.files[`files/${attachment}`], "Anhang");
    assert.equal(worker.files[`files/${internal}`], all ? "Intern" : undefined);
    assert.equal(worker.files[`files/${guarded}`], user.unlockKey ? "Geheim" : undefined);
  }
  assert.equal(await one("SELECT page_id FROM whiteboards WHERE page_id=?", unopened), undefined, "nothing stored for a board nobody opened");
  assert.deepEqual(warned.mock.calls.map((call) => String(call.arguments[0])).filter((line) => /tried to write/.test(line)), []);
});

test("a dashboard leaves the server without what its reader may not know, in a worker thread too", async () => {
  const dashboard = await page(team, "Übersicht", "dashboard");
  const tiles = [
    { id: "l", type: "links", size: "medium", title: "", links: [{ page: text, label: "Offen" }, { page: inner, label: "Übernahme" }, { page: secret, label: "Gehälter" }] },
    { id: "n", type: "number", size: "medium", title: "", source: inner, view: "", aggregate: "sum", field: "umsatz", target: 5 },
  ];
  await run("INSERT INTO dashboards(page_id,tiles) VALUES(?,?) ON CONFLICT(page_id) DO UPDATE SET tiles=excluded.tiles", dashboard, JSON.stringify(tiles));
  const labels = { owner: ["Offen", "Übernahme", "Gehälter"], editor: ["Offen"] };
  for (const [user, shown] of [[owner, labels.owner], [editor, labels.editor]] as const)
    for (const where of [there, here]) {
      const { manifest } = await contents(await where(async () => await bytesOf(await exportArchiveStream(user, wid))));
      const [links, number] = manifest.pages.find((p: { id: string }) => p.id === dashboard).dashboard;
      assert.deepEqual(links.links.map((l: { label: string }) => l.label), shown);
      assert.equal(number.field, user === owner ? "umsatz" : "");
      assert.equal(number.target, user === owner ? 5 : null);
    }
});
test("an archive made in a worker thread is imported with its files", async () => {
  const zip = await there(() => exportArchive(owner, wid));
  const target = await createWorkspace(owner.id, "Ziel");
  const result = await importArchive(owner, target, zip);
  assert.equal(result.files, 3);
});

test("inside a transaction the export sees the uncommitted writes", async () => {
  const before = pool.workerPoolState().completed;
  const zip = await transaction(async () => {
    await run("UPDATE pages SET title=? WHERE id=?", "Ungespeichert", text);
    const snapshot = await archiveSnapshot(owner, wid);
    await run("UPDATE pages SET title=? WHERE id=?", "Text", text);
    return snapshot;
  });
  assert.match(Buffer.from(zip.manifest).toString("utf8"), /Ungespeichert/);
  assert.equal(pool.workerPoolState().completed, before);
});

test("a file purged after the snapshot refuses the export with 409 and writes no audit entry", async (t) => {
  const failed = t.mock.method(process.stderr, "write");
  const fid = await store(text, "weg.txt", "gleich weg");
  const snapshot = await archiveSnapshot(owner, wid);
  rmSync(join(uploads, fid));
  assert.deepEqual(await refusal(archiveEntries(snapshot)), { status: 409, message: "Datei „weg.txt“ fehlt auf dem Server. Sicherung abgebrochen." });
  const count = await audits();
  assert.equal((await refusal(exportArchiveStream(owner, wid)))?.status, 409);
  assert.equal(await audits(), count);
  await run("DELETE FROM files WHERE id=?", fid);
  await run("INSERT INTO pending_file_deletions(id) VALUES(?) ON CONFLICT DO NOTHING", fid);
  await there(() => archiveSnapshot(owner, wid));
  for (let turns = 0; turns < 10; turns++) await turn();
  assert.doesNotMatch(failed.mock.calls.map((call) => String(call.arguments[0])).join(""), /Upload cleanup failed/);
});

test("a file purged while the ZIP is sent ends the download with an error, never a ZIP without it", async () => {
  const large = await store(text, "a.bin", Buffer.alloc(8 * 1024 * 1024, 1));
  const fid = await store(text, "b.txt", "gleich weg");
  const job = await trackStream(owner, "archive", "K-Note", await exportArchiveStream(owner, wid));
  for (const file of [large, fid]) rmSync(join(uploads, file), { force: true });
  await assert.rejects(bytesOf(job), /fehlt auf dem Server/);
  const status = async () => (await one<{ status: string }>("SELECT status FROM background_jobs WHERE user_id=? ORDER BY started_at DESC LIMIT 1", owner.id))!.status;
  for (let turns = 0; turns < 1000 && (await status()) === "running"; turns++) await turn();
  assert.equal(await status(), "failed");
  await run("DELETE FROM files WHERE id IN (?,?)", large, fid);
});

test("a cancelled export stops and leaves no file open", async () => {
  const stopped = new AbortController();
  stopped.abort();
  const count = await audits();
  assert.equal((await refusal(exportArchiveStream(owner, wid, { signal: stopped.signal })))?.status, 499);
  const snapshot = await archiveSnapshot(owner, wid);
  assert.equal((await refusal(archiveEntries(snapshot, stopped.signal)))?.status, 499);
  assert.equal(await audits(), count);
  const fid = await store(text, "gross.bin", Buffer.from(Array.from({ length: 6 * 1024 * 1024 }, (_, i) => (i * 2654435761) >>> 24)));
  const entries = await archiveEntries(await archiveSnapshot(owner, wid));
  const entry = entries.get(`files/${fid}`)!;
  assert.ok("open" in entry);
  const { zipFile } = await import("../modules/platform/zip-write");
  let source: Readable | undefined;
  const { outputStream } = zipFile(new Map([["gross.bin", { ...entry, open: async () => (source = await entry.open()) }]]));
  await new Promise((resolve) => outputStream.once("readable", resolve));
  if (!("destroy" in outputStream) || typeof outputStream.destroy !== "function") throw new TypeError("Expected a stream that can be cancelled");
  outputStream.destroy();
  for (let turns = 0; turns < 100_000 && !source; turns++) await turn();
  assert.ok(source);
  if (!source.closed) await once(source, "close");
  await run("DELETE FROM files WHERE id=?", fid);
});

const handle = await open(import.meta.filename);
const fileHandle: FileHandle = Object.getPrototypeOf(handle);
await handle.close();
test("a large file is hashed in large pieces, a small one without a large buffer", async (t) => {
  const large = await store(text, "foto.bin", Buffer.alloc(8 * 1024 * 1024, 5));
  const small = await store(text, "klein.txt", "klein");
  const snapshot = await archiveSnapshot(owner, wid);
  const reads = [t.mock.method(ReadStream.prototype, "_read"), t.mock.method(fileHandle, "read")];
  const buffers = t.mock.method(Buffer, "allocUnsafeSlow");
  await archiveEntries(snapshot);
  const count = reads.reduce((total, read) => total + read.mock.callCount(), 0);
  assert.ok(count > 0 && count <= 30, `${count} reads for 8 MB`);
  const reserved = buffers.mock.calls.filter((call) => call.arguments[0] >= 1024 * 1024).length;
  assert.ok(reserved <= 9, `${reserved} buffers of 1 MB`);
  await run("DELETE FROM files WHERE id IN (?,?)", large, small);
});

test("someone removed from the workspace while the files are read gets no archive", async (t) => {
  const guest = await person("Gerd");
  await run("INSERT INTO members VALUES(?,?,?)", wid, guest.id, "editor");
  const count = await audits();
  let removed: Promise<unknown> | undefined;
  const first = t.mock.method(fileHandle, "read", async function (this: FileHandle, chunk: Buffer, offset: number, length: number, position: null) {
    first.mock.restore();
    await (removed = run("DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, guest.id));
    return await this.read(chunk, offset, length, position);
  });
  assert.equal((await refusal(exportArchiveStream(guest, wid)))?.status, 403);
  assert.ok(removed, "the snapshot was read before the removal");
  assert.equal(await audits(), count);
});

test("too many readable files are refused before any is looked at, hidden ones do not count", async () => {
  const crowded = await createWorkspace(owner.id, "Viele Dateien");
  await run("INSERT INTO members VALUES(?,?,?)", crowded, editor.id, "editor");
  const closed = createdResult(await command(owner, { action: "space.create", workspaceId: crowded, name: "Zu", private: true })).id;
  const full = createdResult(await command(owner, { action: "page.create", workspaceId: crowded, spaceId: closed, title: "Voll" })).id;
  const digits = "(SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)";
  const number = "a.n+10*b.n+100*c.n+1000*d.n+10000*e.n";
  const uuid = sql.name === "sqlite" ? `printf('00000000-0000-4000-8000-%012d',${number})` : `'00000000-0000-4000-8000-' || lpad((${number})::text,12,'0')`;
  for (let from = 0; from <= 20000; from += 1000)
    await run(`INSERT INTO files(id,page_id,name,mime,size,created_by) SELECT ${uuid},?,'x.txt','text/plain',1,? FROM ${digits} a,${digits} b,${digits} c,${digits} d,${digits} e WHERE ${number} BETWEEN ${from} AND ${Math.min(from + 999, 20000)}`, full, owner.id);
  assert.deepEqual(await refusal(exportArchive(owner, crowded)), { status: 413, message: "Höchstens 20.000 Dateien pro Inhaltsarchiv." });
  assert.ok((await exportArchive(editor, crowded)).length > 0);
});

test("a flowplan.json over its limit is refused before the files are looked at", async () => {
  const heavy = await createWorkspace(owner.id, "Schwer");
  const space = createdResult(await command(owner, { action: "space.create", workspaceId: heavy, name: "Bereich" })).id;
  const list = createdResult(await command(owner, { action: "page.create", workspaceId: heavy, spaceId: space, title: "Liste", kind: "database" })).id;
  const fields = await database(list);
  await command(owner, { action: "rows.import", pageId: list, rows: Array.from({ length: 40 }, (_, i) => ({ [fields.fields[0].id]: `Eintrag ${i}` })) });
  await run("UPDATE rows SET content=? WHERE page_id=?", `<p>${"x".repeat(1_900_000)}</p>`, list);
  await run("INSERT INTO files(id,page_id,name,mime,size,created_by) VALUES(?,?,?,?,?,?)", id(), list, "fehlt.txt", "text/plain", 1, owner.id);
  const refused = await refusal(exportArchive(owner, heavy));
  assert.equal(refused?.status, 413);
  assert.match(refused?.message ?? "", /64 MB/);
});

test("the event loop keeps turning while a large workspace is exported", async () => {
  const busy = await createWorkspace(owner.id, "Betrieb");
  const space = createdResult(await command(owner, { action: "space.create", workspaceId: busy, name: "Bereich" })).id;
  const list = createdResult(await command(owner, { action: "page.create", workspaceId: busy, spaceId: space, title: "Liste", kind: "database" })).id;
  const fields = await database(list);
  await command(owner, { action: "rows.import", pageId: list, rows: Array.from({ length: 3000 }, (_, i) => ({ [fields.fields[0].id]: `Eintrag ${i}` })) });
  await store(list, "gross.bin", Buffer.alloc(64 * 1024 * 1024, 3));
  await exportArchive(editor, wid);
  let longest = 0,
    last = performance.now(),
    watching = true;
  const watch = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (watching) setImmediate(watch);
  };
  setImmediate(watch);
  const started = performance.now();
  const zip = await bytesOf(await exportArchiveStream(owner, busy));
  const took = performance.now() - started;
  watching = false;
  assert.ok(zip.length > 1000 && existsSync(uploads));
  assert.ok(longest < Math.max(150, took / 4), `event loop held ${longest.toFixed(0)} ms of ${took.toFixed(0)} ms`);
});
