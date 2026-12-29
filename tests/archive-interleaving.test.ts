import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import type { Identity } from "../modules/shared/types";
import type { ZipEntry } from "../modules/platform/zip-write";
import { readExportZip } from "./helpers/read-export-zip";
import { rejectionMessage, rejectionStatus } from "./helpers/rejection";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-archive-interleaving-"));
process.env.FLOWPLAN_WORKERS = "0";
process.env.FLOWPLAN_OCR = "0";
const { all, id, one, run, transaction } = await import("../modules/platform/db");
const { createWorkspace, createPage } = await import("../modules/workspaces/seed");
const { command } = await import("../modules/api/api");
const { storeUpload } = await import("../modules/files/page-upload");
const { purgeFiles } = await import("../modules/files/file-trash");
const { replaceFileContent, restoreFileVersion, deleteFileVersion } = await import("../modules/file-versions/file-versions");
const { saveInstanceSettings } = await import("../modules/instance/instance-settings");
const { archiveEntries, archiveSnapshot } = await import("../modules/import-export/archive");
const { writeZip } = await import("../modules/platform/zip-write");

const uploads = join(process.env.FLOWPLAN_DATA_DIR, "uploads");
const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Kim", `${uid}@example.test`);
const user: Identity = { id: uid, name: "Kim", email: `${uid}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const ink = JSON.stringify({ format: "flowplan-ink", version: 1, unit: "pt", pages: { "1": [{ id: "a1", type: "pen", color: "#1f1f1f", width: 2, points: [10, 10, 0.5, 40, 40, 0.5] }] } });
const handle = await open(import.meta.filename);
const fileHandle: FileHandle = Object.getPrototypeOf(handle);
await handle.close();

function randomOf(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}
type Stored = { id: string; page_id: string; content_key: string | null; sha256: string | null };

class Interruption {
  act: (() => Promise<void>) | null = null;
}
async function round(seed: number, read: Interruption) {
  const random = randomOf(seed);
  const wid = await createWorkspace(user.id, `Runde ${seed}`);
  const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
  const pages = [await createPage(wid, space, user.id, "Eins"), await createPage(wid, space, user.id, "Zwei")];
  await saveInstanceSettings({ fileVersionsMax: random(4) ? 20 : 0 });
  const gone: { id: string; page: string }[] = [];
  const done: string[] = [];
  let texts = 0;
  const pick = <T>(items: T[]) => items[random(items.length)];
  const files = async () =>
    await all<Stored>("SELECT f.id,f.page_id,f.content_key,f.sha256 FROM files f JOIN pages p ON p.id=f.page_id WHERE p.workspace_id=? AND p.deleted_at IS NULL AND f.deleted_at IS NULL ORDER BY f.seq", wid);
  const content = () => Buffer.from(`${seed} ${++texts} `.repeat(random(5) ? 1 + random(50) : 60_000));
  const upload = async (page: string, fid: string = id(), bytes = content()) => await storeUpload(user, { id: page, workspace_id: wid }, { id: fid, name: "notiz.txt", mime: "text/plain", content: bytes });
  const save = async (fid: string, session: string | null) => {
    const bytes = content();
    const path = join(uploads, `${id()}.tmp`);
    writeFileSync(path, bytes);
    await replaceFileContent(user, fid, { path, name: "notiz.txt", mime: "text/plain", size: bytes.length }, { session });
  };
  const again = async () => {
    const last = gone.pop();
    if (last && !existsSync(join(uploads, last.id))) await upload(last.page, last.id);
  };
  const actions = {
    upload: async () => await upload(pick(pages)),
    again,
    purge: async () => {
      const file = pick(await files());
      if (!file) return;
      await transaction(async () => await purgeFiles([{ id: file.id, page_id: file.page_id }]));
      const key = file.content_key ?? file.id;
      for (let turns = 0; turns < 100_000 && existsSync(join(uploads, key)); turns++) await turn();
      gone.push({ id: file.id, page: file.page_id });
      if (random(2)) await again();
    },
    replace: async () => {
      const file = pick(await files());
      if (file) await save(file.id, null);
    },
    autosave: async () => {
      const file = pick(await files());
      if (file) await save(file.id, "sitzung");
    },
    restore: async () => {
      const version = pick(await all<{ id: string; file_id: string }>("SELECT v.id,v.file_id FROM file_versions v JOIN files f ON f.id=v.file_id JOIN pages p ON p.id=f.page_id WHERE p.workspace_id=? AND f.deleted_at IS NULL ORDER BY v.replaced_at,v.version", wid));
      if (version) await restoreFileVersion(user, version.file_id, version.id);
    },
    forget: async () => {
      const version = pick(await all<{ id: string; file_id: string }>("SELECT v.id,v.file_id FROM file_versions v JOIN files f ON f.id=v.file_id JOIN pages p ON p.id=f.page_id WHERE p.workspace_id=? AND f.deleted_at IS NULL ORDER BY v.replaced_at,v.version", wid));
      if (version) await deleteFileVersion(user, version.file_id, version.id);
    },
    duplicate: async () => await command(user, { action: "page.duplicate", pageId: pick(pages) }),
    merge: async () => {
      const bytes = content();
      const [first, second] = [id(), id()];
      await upload(pages[0], first, bytes);
      await upload(pages[1], second, bytes);
      await command(user, { action: "files.merge", fileIds: [first, second], keepId: first });
    },
    annotate: async () => {
      const file = pick(await files());
      if (file) await run("INSERT INTO file_ink(file_id,data,text,version,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(file_id) DO NOTHING", file.id, ink, "", 1, Date.now());
    },
    move: async () => {
      const file = pick(await files());
      if (file) await run("UPDATE files SET page_id=? WHERE id=?", pick(pages), file.id);
    },
    rename: async () => {
      const file = pick(await files());
      if (file) await run("UPDATE files SET name=? WHERE id=?", `neu ${texts}.txt`, file.id);
    },
    hash: async () => {
      const file = pick(await files());
      if (file) await run("UPDATE files SET sha256=NULL WHERE id=?", file.id);
    },
  };
  const steps = Object.entries(actions);
  const act = async (most: number) => {
    for (let count = random(most + 1); count > 0; count--) {
      const [name, action] = pick(steps);
      done.push(name);
      await action();
    }
  };
  for (let count = 0; count < 4; count++) await upload(pick(pages));
  await act(8);

  const snapshot = await archiveSnapshot(user, wid);
  const expected = new Map<string, { sha: string; ink: boolean }>();
  for (const file of await all<Stored>("SELECT f.id,f.content_key FROM files f JOIN pages p ON p.id=f.page_id WHERE p.workspace_id=? AND f.deleted_at IS NULL", wid))
    expected.set(file.id, { sha: sha(readFileSync(join(uploads, file.content_key ?? file.id))), ink: !!(await one("SELECT 1 FROM file_ink WHERE file_id=?", file.id)) });
  done.push("|");
  const often = random(3) * 2;
  const trace = () => `seed ${seed}: ${done.join(" ")}`;
  try {
    await act(often);
    read.act = async () => {
      if (!random(4)) await act(Math.min(1, often));
    };
    const entries = await archiveEntries(snapshot).finally(() => (read.act = null));
    done.push("|");
    const sent = new Map<string, ZipEntry>();
    for (const [name, entry] of entries)
      sent.set(name, "open" in entry ? { ...entry, open: async () => {
        if (often && !random(4)) await act(1);
        return await entry.open();
      } } : entry);
    const zip = await readExportZip(await writeZip(sent));
    const manifest: { files: { id: string; sha256: string; size: number; ink?: { data: string } }[] } = JSON.parse(zip.get("flowplan.json")!.toString("utf8"));
    assert.deepEqual(manifest.files.map((file) => file.id).sort(), [...expected.keys()].sort(), trace());
    for (const file of manifest.files) {
      const bytes = zip.get(`files/${file.id}`)!;
      assert.deepEqual({ sha: sha(bytes), ink: !!file.ink }, expected.get(file.id), trace());
      assert.deepEqual({ sha: file.sha256, size: file.size }, { sha: sha(bytes), size: bytes.length }, trace());
    }
    return "complete";
  } catch (cause) {
    if (cause instanceof assert.AssertionError) throw cause;
    assert.ok(rejectionStatus(cause) === 409 && /während der Sicherung geändert oder gelöscht/.test(rejectionMessage(cause)), `${trace()}\n${rejectionMessage(cause)}`);
    return "refused";
  }
}

test("whatever happens to files between reading and sending, a finished ZIP has the contents from the reading", async (t) => {
  const read = new Interruption();
  const original: (...args: [Buffer, number, number, null]) => ReturnType<FileHandle["read"]> = fileHandle.read;
  t.mock.method(fileHandle, "read", async function (this: FileHandle, chunk: Buffer, offset: number, length: number, position: null) {
    const { act } = read;
    if (act) {
      read.act = null;
      await act();
      read.act = act;
    }
    return await original.call(this, chunk, offset, length, position);
  });
  const first = Number(process.env.ARCHIVE_SEED ?? 1);
  const rounds = Number(process.env.ARCHIVE_ROUNDS ?? 60);
  const outcomes = { complete: 0, refused: 0 };
  for (let seed = first; seed < first + rounds; seed++) outcomes[await round(seed, read)]++;
  t.diagnostic(JSON.stringify(outcomes));
  if (rounds >= 60) assert.ok(outcomes.complete >= 10 && outcomes.refused >= 10, JSON.stringify(outcomes));
});
