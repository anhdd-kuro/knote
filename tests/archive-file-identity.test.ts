import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import pg from "pg";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
import { readExportZip } from "./helpers/read-export-zip";
import { rejectionMessage, rejectionStatus } from "./helpers/rejection";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-archive-identity-"));
process.env.FLOWPLAN_WORKERS = "1";
process.env.FLOWPLAN_OCR = "0";
const { all, id, one, run, sql, transaction } = await import("../modules/platform/db");
const { createWorkspace, createPage } = await import("../modules/workspaces/seed");
const { command } = await import("../modules/api/api");
const { storeUpload } = await import("../modules/files/page-upload");
const { purgeFiles } = await import("../modules/files/file-trash");
const { replaceFileContent } = await import("../modules/file-versions/file-versions");
const { archiveEntries, archiveSnapshot, exportArchive, exportArchiveStream } = await import("../modules/import-export/archive");
const { writeZip } = await import("../modules/platform/zip-write");

const uploads = join(process.env.FLOWPLAN_DATA_DIR, "uploads");
async function person(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${uid}@example.test`);
  return { id: uid, name, email: `${uid}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const user = await person("Kim");
async function place(name: string) {
  const workspace_id = await createWorkspace(user.id, name);
  const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", workspace_id))!.id;
  return { id: await createPage(workspace_id, space, user.id, "Dateien"), workspace_id, space };
}
const page = await place("Archiv");
const other = await place("Anderswo");
const wid = page.workspace_id;

async function upload(name: string, content: string, target = page, fid: string = id()) {
  await storeUpload(user, target, { id: fid, name, mime: "text/plain", content: Buffer.from(content) });
  return fid;
}
async function purge(fid: string, pageId: string | null = page.id) {
  const key = (await one<{ content_key: string | null }>("SELECT content_key FROM files WHERE id=?", fid))?.content_key ?? fid;
  await transaction(async () => await purgeFiles([{ id: fid, page_id: pageId }]));
  for (let turns = 0; turns < 100_000 && existsSync(join(uploads, key)); turns++) await turn();
  assert.equal(existsSync(join(uploads, key)), false);
}
async function save(fid: string, content: string, session: string | null) {
  const path = join(uploads, `${id()}.tmp`);
  writeFileSync(path, content);
  const before = (await one<{ content_key: string | null }>("SELECT content_key FROM files WHERE id=?", fid))?.content_key;
  await replaceFileContent(user, fid, { path, name: "notiz.txt", mime: "text/plain", size: Buffer.byteLength(content) }, { session });
  if (!before || (await one("SELECT 1 FROM file_versions WHERE content_key=?", before))) return;
  for (let turns = 0; turns < 100_000 && existsSync(join(uploads, before)); turns++) await turn();
  assert.equal(existsSync(join(uploads, before)), false);
}
type Listed = { id: string; name: string; mime: string; size: number; sha256: string; former_names?: string[]; ink?: { data: string } };
async function listedIn(zip: Buffer, fid: string) {
  const entries = await readExportZip(zip);
  const manifest: { files: Listed[] } = JSON.parse(entries.get("flowplan.json")!.toString("utf8"));
  const content = entries.get(`files/${fid}`)!;
  const listed = manifest.files.find((file) => file.id === fid)!;
  assert.equal(listed.size, content.length);
  assert.equal(listed.sha256, createHash("sha256").update(content).digest("hex"));
  return { ...listed, content: content.toString("utf8") };
}
const fileIn = async (zip: Buffer, fid: string) => (await listedIn(zip, fid)).content;
const annotations = JSON.stringify({ format: "flowplan-ink", version: 1, unit: "pt", pages: { "1": [{ id: "a1", type: "pen", color: "#1f1f1f", width: 2, points: [10, 10, 0.5, 40, 40, 0.5] }] } });
const annotate = async (fid: string) => await run("INSERT INTO file_ink(file_id,data,text,version,updated_at) VALUES(?,?,?,?,?)", fid, annotations, "", 1, Date.now());
const outside = AsyncLocalStorage.snapshot();
const refused = async <T>(work: Promise<T>) => await assert.rejects(work, (cause) => rejectionStatus(cause) === 409 && /geändert oder gelöscht/.test(rejectionMessage(cause)));
const handle = await open(import.meta.filename);
const fileHandle: FileHandle = Object.getPrototypeOf(handle);
await handle.close();

test("an id used again in another workspace never brings its bytes into the ZIP", async () => {
  const early = await upload("alt.txt", "alter Inhalt");
  const snapshot = await archiveSnapshot(user, wid);
  await purge(early);
  await upload("fremd.txt", "fremder Inhalt", other, early);
  await refused(archiveEntries(snapshot));
  const late = await upload("alt.txt", "alter Inhalt");
  const entries = await archiveEntries(await archiveSnapshot(user, wid));
  await purge(late);
  await upload("fremd.txt", "fremder Inhalt", other, late);
  await refused(writeZip(entries));
});

test("a new upload under the id of a purged file on the same page is not that file", async () => {
  const fid = await upload("alt.txt", "alter Inhalt");
  const snapshot = await archiveSnapshot(user, wid);
  const entries = await archiveEntries(snapshot);
  await purge(fid);
  await upload("neu.txt", "neuer Inhalt", page, fid);
  await refused(archiveEntries(snapshot));
  await refused(writeZip(entries));
  await save(fid, "noch neuer", null);
  await refused(archiveEntries(snapshot));
  await refused(writeZip(entries));
  await purge(fid);
});

test("the same for a file that is sent as a stream: no byte of the new one, nothing left open", async () => {
  const fid = await upload("alt.bin", "alt ".repeat(200_000));
  const snapshot = await archiveSnapshot(user, wid);
  assert.equal(await fileIn(await writeZip(await archiveEntries(snapshot)), fid), "alt ".repeat(200_000));
  const entry = (await archiveEntries(snapshot)).get(`files/${fid}`)!;
  assert.ok("open" in entry);
  await purge(fid);
  await upload("fremd.bin", "neu ".repeat(200_000), other, fid);
  await refused(entry.open());
  await purge(fid, other.id);
});

test("a file moved to another page meanwhile is exported as it was", async () => {
  const fid = await upload("umzug.txt", "Inhalt");
  const snapshot = await archiveSnapshot(user, wid);
  await run("UPDATE files SET page_id=? WHERE id=?", other.id, fid);
  assert.equal(await fileIn(await writeZip(await archiveEntries(snapshot)), fid), "Inhalt");
  await purge(fid, other.id);
});

test("a chat file purged and its id used again is never sent", async () => {
  await command(user, { action: "workspace.modules", workspaceId: wid, turnOn: ["chat"] });
  const channel = createdResult(await command(user, { action: "chat.channel.create", workspaceId: wid, spaceId: page.space, name: "runde" })).id;
  const message = id();
  await run("INSERT INTO chat_messages(id,seq,channel_id,author_id,text,created_at) VALUES(?,?,?,?,?,?)", message, 1, channel, user.id, "Hallo", Date.now());
  const fid = await upload("chat.txt", "Aus dem Chat");
  await run("UPDATE files SET page_id=NULL,chat_channel_id=? WHERE id=?", channel, fid);
  await run("INSERT INTO chat_attachments(message_id,file_id,position) VALUES(?,?,?)", message, fid, 0);
  const snapshot = await archiveSnapshot(user, wid);
  const entries = await archiveEntries(snapshot);
  assert.equal((await readExportZip(await writeZip(entries))).get(`chat-files/${fid}`)?.toString("utf8"), "Aus dem Chat");
  await run("DELETE FROM chat_attachments WHERE file_id=?", fid);
  await purge(fid, null);
  await upload("fremd.txt", "fremder Inhalt", other, fid);
  await refused(archiveEntries(snapshot));
  await refused(writeZip(entries));
});

test("an id and a name used again on the same page, then a new version, is not that file", async () => {
  const fid = await upload("notiz.txt", "alter Inhalt");
  const snapshot = await archiveSnapshot(user, wid);
  const entries = await archiveEntries(snapshot);
  await purge(fid);
  await upload("notiz.txt", "neuer Inhalt", page, fid);
  await save(fid, "noch neuer", null);
  await refused(archiveEntries(snapshot));
  await refused(writeZip(entries));
  await save(fid, "am neuesten", null);
  await run("DELETE FROM file_versions WHERE file_id=? AND content_key=?", fid, fid);
  await refused(archiveEntries(snapshot));
  await purge(fid);
});

test("a new version after the snapshot: the ZIP has the content that belongs to the annotations and the name", async () => {
  const fid = await upload("notiz.txt", "alter Inhalt");
  await annotate(fid);
  const snapshot = await archiveSnapshot(user, wid);
  await save(fid, "neuer Inhalt", null);
  const listed = await listedIn(await writeZip(await archiveEntries(snapshot)), fid);
  assert.equal(listed.content, "alter Inhalt");
  assert.ok(listed.ink);
  const now = await listedIn(await writeZip(await archiveEntries(await archiveSnapshot(user, wid))), fid);
  assert.equal(now.content, "neuer Inhalt");
  assert.equal(now.ink, undefined);
  await purge(fid);
});

test("the content is gone after a second save of one session: 409, never a newer content", async (t) => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", "sitzung");
  const snapshot = await archiveSnapshot(user, wid);
  const first = t.mock.method(fileHandle, "read", async function (this: FileHandle, chunk: Buffer, offset: number, length: number, position: null) {
    first.mock.restore();
    await save(fid, "dritte", "sitzung");
    return await this.read(chunk, offset, length, position);
  });
  await refused(archiveEntries(snapshot));
  await refused(archiveEntries(snapshot));
  assert.equal(await fileIn(await writeZip(await archiveEntries(await archiveSnapshot(user, wid))), fid), "dritte");
  await purge(fid);
});

test("one save in the first session of a new file: 409", async () => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await run("UPDATE files SET version_session='sitzung' WHERE id=?", fid);
  const snapshot = await archiveSnapshot(user, wid);
  await save(fid, "zweite", "sitzung");
  await refused(archiveEntries(snapshot));
  await purge(fid);
});

test("a new version after hashing: the hashed one is sent while it is kept, else the download breaks off", async () => {
  const fid = await upload("notiz.txt", "erste Fassung");
  const kept = await archiveEntries(await archiveSnapshot(user, wid));
  await save(fid, "zweite", "sitzung");
  assert.equal(await fileIn(await writeZip(kept), fid), "erste Fassung");
  const replaced = await archiveEntries(await archiveSnapshot(user, wid));
  await save(fid, "dritte", "sitzung");
  await refused(writeZip(replaced));
  await purge(fid);
});

const exports = async () => (await all("SELECT id FROM audit WHERE action='workspace.archive.export' AND resource_id=?", wid)).length;
function whileHashing(t: TestContext, work: (turn: number) => Promise<void>) {
  let turns = 0;
  let working = false;
  const read: (this: FileHandle, chunk: Buffer, offset: number, length: number, position: null) => Promise<{ bytesRead: number; buffer: Buffer }> = fileHandle.read;
  t.mock.method(fileHandle, "read", async function (this: FileHandle, chunk: Buffer, offset: number, length: number, position: null) {
    const { bytesRead, buffer } = await read.call(this, chunk, offset, length, position);
    if (!bytesRead || working) return { bytesRead, buffer };
    working = true;
    await work(++turns).finally(() => {
      working = false;
    });
    return { bytesRead, buffer };
  });
  return { turns: () => turns };
}

test("content gone before the first byte: read once more, the new content comes with its own annotations", async (t) => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", "sitzung");
  const before = await exports();
  const hashed = whileHashing(t, async (turns) => {
    if (turns > 1) return;
    await save(fid, "dritte", "sitzung");
    await annotate(fid);
  });
  const listed = await listedIn(await exportArchive(user, wid), fid);
  t.mock.restoreAll();
  assert.equal(hashed.turns(), 2);
  assert.equal(listed.content, "dritte");
  assert.ok(listed.ink);
  assert.equal(await exports(), before + 1);
  await purge(fid);
});

test("content gone in both tries: 409 after the second, no audit entry", async (t) => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", "sitzung");
  const before = await exports();
  const hashed = whileHashing(t, async (turns) => await save(fid, `Fassung ${turns}`, "sitzung"));
  await refused(exportArchiveStream(user, wid));
  t.mock.restoreAll();
  assert.equal(hashed.turns(), 2);
  assert.equal(await exports(), before);
  await purge(fid);
});

test("cancelled, or a file missing on the disk: no second try", async (t) => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", "sitzung");
  const cancel = new AbortController();
  const hashed = whileHashing(t, async () => {
    await save(fid, "dritte", "sitzung");
    cancel.abort();
  });
  await assert.rejects(exportArchiveStream(user, wid, { signal: cancel.signal }));
  assert.equal(hashed.turns(), 1);
  t.mock.restoreAll();
  const lost = await upload("weg.txt", "Inhalt");
  rmSync(join(uploads, lost));
  const again = whileHashing(t, async () => {});
  await assert.rejects(exportArchiveStream(user, wid), (cause) => rejectionStatus(cause) === 409 && /fehlt auf dem Server/.test(rejectionMessage(cause)));
  assert.equal(again.turns(), 1);
  t.mock.restoreAll();
  await purge(lost);
  await purge(fid);
});

test("a file only renamed or trashed meanwhile is exported as it was", async () => {
  const fid = await upload("notiz.txt", "Inhalt");
  const snapshot = await archiveSnapshot(user, wid);
  await run("UPDATE files SET name='anders.txt',former_names=?,deleted_at='2026-01-01 00:00:00' WHERE id=?", JSON.stringify(["notiz.txt"]), fid);
  assert.equal(await fileIn(await writeZip(await archiveEntries(snapshot)), fid), "Inhalt");
  await purge(fid);
});

test("an account disabled while its export is read gets no archive", async (t) => {
  const guest = await person("Gerd");
  await run("INSERT INTO members VALUES(?,?,?)", wid, guest.id, "editor");
  const fid = await upload("notiz.txt", "Inhalt");
  const first = t.mock.method(fileHandle, "read", async function (this: FileHandle, chunk: Buffer, offset: number, length: number, position: null) {
    first.mock.restore();
    await run("UPDATE users SET disabled=1 WHERE id=?", guest.id);
    return await this.read(chunk, offset, length, position);
  });
  await assert.rejects(exportArchiveStream(guest, wid), (cause) => rejectionStatus(cause) === 403);
  assert.equal((await all("SELECT id FROM audit WHERE action='workspace.archive.export' AND actor_id=?", guest.id)).length, 0);
  await purge(fid);
});

test("a new version while the workspace is read on the request thread: content and annotations of one version", { skip: sql.name !== "postgres" }, async (t) => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await annotate(fid);
  const query: (...args: unknown[]) => Promise<pg.QueryResult> = pg.Client.prototype.query;
  let saved = false;
  t.mock.method(pg.Client.prototype, "query", function (this: pg.Client, ...args: unknown[]) {
    const { text } = Object(args[0]);
    if (saved || !/from "file_ink"/.test(String(text))) return query.apply(this, args);
    saved = true;
    return outside(async () => await save(fid, "zweite", null)).then(() => query.apply(this, args));
  });
  const snapshot = await archiveSnapshot(user, wid).finally(() => t.mock.restoreAll());
  assert.ok(saved);
  const listed = await listedIn(await writeZip(await archiveEntries(snapshot)), fid);
  assert.equal(listed.content, "erste Fassung");
  assert.ok(listed.ink);
  await purge(fid);
});
