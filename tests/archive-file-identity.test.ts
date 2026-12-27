import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
import { readExportZip } from "./helpers/read-export-zip";
import { rejectionMessage, rejectionStatus } from "./helpers/rejection";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-archive-identity-"));
process.env.FLOWPLAN_WORKERS = "1";
process.env.FLOWPLAN_OCR = "0";
const { all, id, one, run, transaction } = await import("../modules/platform/db");
const { createWorkspace, createPage } = await import("../modules/workspaces/seed");
const { command } = await import("../modules/api/api");
const { storeUpload } = await import("../modules/files/page-upload");
const { purgeFiles } = await import("../modules/files/file-trash");
const { replaceFileContent } = await import("../modules/file-versions/file-versions");
const { archiveEntries, archiveSnapshot, exportArchiveStream } = await import("../modules/import-export/archive");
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
const refused = async <T>(work: Promise<T>) => await assert.rejects(work, (cause) => rejectionStatus(cause) === 409);
const handle = await open(import.meta.filename);
const fileHandle: FileHandle = Object.getPrototypeOf(handle);
await handle.close();

test("an id used again in another workspace never brings its bytes into the ZIP", async () => {
  const early = await upload("alt.txt", "alter Inhalt");
  const snapshot = await archiveSnapshot(user, wid);
  await purge(early);
  await upload("fremd.txt", "fremder Inhalt", other, early);
  await refused(archiveEntries(user, snapshot));
  const late = await upload("alt.txt", "alter Inhalt");
  const entries = await archiveEntries(user, await archiveSnapshot(user, wid));
  await purge(late);
  await upload("fremd.txt", "fremder Inhalt", other, late);
  await refused(writeZip(entries));
});

test("a new upload under the id of a purged file on the same page is not that file", async () => {
  const fid = await upload("alt.txt", "alter Inhalt");
  await run("UPDATE files SET created_at='2026-01-01 00:00:00' WHERE id=?", fid);
  const snapshot = await archiveSnapshot(user, wid);
  const entries = await archiveEntries(user, snapshot);
  await purge(fid);
  await upload("neu.txt", "neuer Inhalt", page, fid);
  await refused(archiveEntries(user, snapshot));
  await refused(writeZip(entries));
  await save(fid, "noch neuer", null);
  await refused(archiveEntries(user, snapshot));
  await refused(writeZip(entries));
  await purge(fid);
});

test("the same for a file that is sent as a stream: no byte of the new one, nothing left open", async () => {
  const fid = await upload("alt.bin", "alt ".repeat(200_000));
  const snapshot = await archiveSnapshot(user, wid);
  assert.equal(await fileIn(await writeZip(await archiveEntries(user, snapshot)), fid), "alt ".repeat(200_000));
  const entry = (await archiveEntries(user, snapshot)).get(`files/${fid}`)!;
  assert.ok("open" in entry);
  await purge(fid);
  await upload("fremd.bin", "neu ".repeat(200_000), other, fid);
  await refused(entry.open());
  await purge(fid, other.id);
});

test("a file that another page has by now is not exported from the page it was on", async () => {
  const fid = await upload("umzug.txt", "Inhalt");
  const snapshot = await archiveSnapshot(user, wid);
  await run("UPDATE files SET page_id=? WHERE id=?", other.id, fid);
  await refused(archiveEntries(user, snapshot));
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
  const entries = await archiveEntries(user, snapshot);
  assert.equal((await readExportZip(await writeZip(entries))).get(`chat-files/${fid}`)?.toString("utf8"), "Aus dem Chat");
  await run("DELETE FROM chat_attachments WHERE file_id=?", fid);
  await purge(fid, null);
  await upload("fremd.txt", "fremder Inhalt", other, fid);
  await refused(archiveEntries(user, snapshot));
  await refused(writeZip(entries));
});

test("an id and a name used again on the same page, then a new version, is not that file", async () => {
  const fid = await upload("notiz.txt", "alter Inhalt");
  await run("UPDATE files SET created_at='2020-01-01 00:00:00' WHERE id=?", fid);
  const snapshot = await archiveSnapshot(user, wid);
  const entries = await archiveEntries(user, snapshot);
  await purge(fid);
  await upload("notiz.txt", "neuer Inhalt", page, fid);
  await save(fid, "noch neuer", null);
  await refused(archiveEntries(user, snapshot));
  await refused(writeZip(entries));
  await save(fid, "am neuesten", null);
  await run("DELETE FROM file_versions WHERE file_id=? AND content_key=?", fid, fid);
  await refused(archiveEntries(user, snapshot));
  await purge(fid);
});

test("a new version after the snapshot: the ZIP has the content that belongs to the annotations and the name", async () => {
  const fid = await upload("notiz.txt", "alter Inhalt");
  await annotate(fid);
  const snapshot = await archiveSnapshot(user, wid);
  await save(fid, "neuer Inhalt", null);
  const listed = await listedIn(await writeZip(await archiveEntries(user, snapshot)), fid);
  assert.equal(listed.content, "alter Inhalt");
  assert.ok(listed.ink);
  const now = await listedIn(await writeZip(await archiveEntries(user, await archiveSnapshot(user, wid))), fid);
  assert.equal(now.content, "neuer Inhalt");
  assert.equal(now.ink, undefined);
  await purge(fid);
});

test("the content is gone and a newer one is taken: without the annotations of the old one, with its own name and type", async () => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", null);
  await annotate(fid);
  const snapshot = await archiveSnapshot(user, wid);
  const old = (await one<{ content_key: string }>("SELECT content_key FROM files WHERE id=?", fid))!.content_key;
  await save(fid, "dritte", null);
  await run("DELETE FROM file_versions WHERE content_key=?", old);
  await run("UPDATE files SET name='notiz.md',mime='text/markdown',former_names=? WHERE id=?", JSON.stringify(["notiz.txt"]), fid);
  const { content, ink, name, mime, former_names } = await listedIn(await writeZip(await archiveEntries(user, snapshot)), fid);
  assert.deepEqual({ content, ink, name, mime, former_names }, { content: "dritte", ink: undefined, name: "notiz.md", mime: "text/markdown", former_names: ["notiz.txt"] });
  await purge(fid);
});

test("a newer content is not taken for somebody who may no longer read the page", async () => {
  const guest = await person("Gerda");
  await run("INSERT INTO members VALUES(?,?,?)", wid, guest.id, "editor");
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", "sitzung");
  const snapshot = await archiveSnapshot(guest, wid);
  await save(fid, "dritte", "sitzung");
  await run("DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, guest.id);
  await refused(archiveEntries(guest, snapshot));
  await purge(fid);
});

test("saves that are faster than hashing end the export after three tries", async (t) => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", "sitzung");
  const snapshot = await archiveSnapshot(user, wid);
  const read: (...args: [Buffer, number, number, null]) => ReturnType<FileHandle["read"]> = fileHandle.read;
  let saves = 0;
  let saving = false;
  t.mock.method(fileHandle, "read", async function (this: FileHandle, chunk: Buffer, offset: number, length: number, position: null) {
    const result = await read.call(this, chunk, offset, length, position);
    if (saving || !result.bytesRead || saves === 10) return result;
    saving = true;
    await save(fid, `Fassung ${++saves}`, "sitzung");
    saving = false;
    return result;
  });
  await assert.rejects(archiveEntries(user, snapshot), (cause) => rejectionStatus(cause) === 409 && /noch einmal/.test(rejectionMessage(cause)));
  t.mock.restoreAll();
  assert.ok(saves <= 6, `${saves} saves`);
  await purge(fid);
});

test("a second autosave before the file is hashed: the ZIP has the new content with its size and hash", async () => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", "sitzung");
  const snapshot = await archiveSnapshot(user, wid);
  await save(fid, "dritte, laengere Fassung", "sitzung");
  assert.equal(await fileIn(await writeZip(await archiveEntries(user, snapshot)), fid), "dritte, laengere Fassung");
  await purge(fid);
});

test("a second autosave while the file is hashed: size, hash and bytes are of one content", async (t) => {
  const fid = await upload("notiz.txt", "erste Fassung");
  await save(fid, "zweite", "sitzung");
  const snapshot = await archiveSnapshot(user, wid);
  let saved = false;
  const first = t.mock.method(fileHandle, "read", async function (this: FileHandle, chunk: Buffer, offset: number, length: number, position: null) {
    first.mock.restore();
    await save(fid, "dritte, laengere Fassung", "sitzung");
    saved = true;
    return await this.read(chunk, offset, length, position);
  });
  const entries = await archiveEntries(user, snapshot);
  assert.ok(saved);
  assert.equal(await fileIn(await writeZip(entries), fid), "dritte, laengere Fassung");
  await purge(fid);
});

test("a new version after hashing: the hashed one is sent while it is kept, else the download breaks off", async () => {
  const fid = await upload("notiz.txt", "erste Fassung");
  const kept = await archiveEntries(user, await archiveSnapshot(user, wid));
  await save(fid, "zweite", "sitzung");
  assert.equal(await fileIn(await writeZip(kept), fid), "erste Fassung");
  const replaced = await archiveEntries(user, await archiveSnapshot(user, wid));
  await save(fid, "dritte", "sitzung");
  await assert.rejects(writeZip(replaced), /ENOENT|fehlt auf dem Server/);
  await purge(fid);
});

test("a file only renamed or trashed meanwhile is exported as it was", async () => {
  const fid = await upload("notiz.txt", "Inhalt");
  const snapshot = await archiveSnapshot(user, wid);
  await run("UPDATE files SET name='anders.txt',former_names=?,deleted_at='2026-01-01 00:00:00' WHERE id=?", JSON.stringify(["notiz.txt"]), fid);
  assert.equal(await fileIn(await writeZip(await archiveEntries(user, snapshot)), fid), "Inhalt");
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
