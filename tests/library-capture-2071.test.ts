import { z } from "zod";
import { createdResult } from "./helpers/created-result";
// Quick capture into a library (#2071): a book or chapter shows its own text
// only as its description, so a capture there becomes a page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../modules/shared/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-library-capture-"));
process.env.FLOWPLAN_OCR = "0";
delete process.env.WHISPER_URL;
const { id, one, all, run } = await import("../modules/platform/db");
const { command, bootstrap } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { withContentLocale } = await import("../modules/platform/content-locale");
const D = await import("../modules/capture/desktop-capture");
const M = await import("../modules/mobile/mobile-capture");
const { widgetAction } = await import("../modules/mobile/mobile-widget-actions");

const en = <T>(fn: () => T) => withContentLocale("en", fn);
const TODAY = new Date().toISOString().slice(0, 10);
async function account(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email,email_verified) VALUES(?,?,?,?,1)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" } satisfies Identity;
}
const O = await account("owner"),
  shared = await account("shared"),
  guest = await account("guest");
const wid = await createWorkspace(O.id, "Books");
const plainSpace = (await bootstrap(O, wid)).spaces[0].id;
await run("INSERT INTO members VALUES(?,?,?)", wid, shared.id, "editor");
const shelf = (createdResult(await command(O, { action: "space.create", workspaceId: wid, name: "Shelf", private: true }))).id;
await run("UPDATE spaces SET library=1 WHERE id=?", shelf);
const make = async (title: string, parentId?: string, spaceId = shelf) =>
  (createdResult(await command(O, { action: "page.create", workspaceId: wid, spaceId, title, kind: "document", ...(!!(parentId) && { parentId }) }))).id;
const html = async (pageId: string) => (await one<{ html: string }>("SELECT html FROM documents WHERE page_id=?", pageId))!.html;
const page = async (pageId: string) => (await one<{ title: string; parent_id: string | null; deleted_at: string | null }>("SELECT title,parent_id,deleted_at FROM pages WHERE id=?", pageId))!;
const below = async (pageId: string) => await all<{ id: string; title: string }>("SELECT id,title FROM pages WHERE parent_id=? AND deleted_at IS NULL ORDER BY position", pageId);
const save = async (user: Identity, targetId: string, text: string, more = {}) =>
  z.looseObject({ pageId: z.string(), url: z.string(), target: z.string(), undo: z.record(z.string(), z.json()).optional() }).parse(await en(() => D.desktopCaptureSave(user, { targetId, text, today: TODAY, parse: true, ...more })));

test("into a book: a page in its chapter Inbox, made once", async () => {
  const book = await make("Cooking");
  const before = await html(book);
  const first = await save(O, book, "Bread\nFlour and water");
  const [chapter, ...others] = await below(book);
  assert.equal(chapter.title, "Inbox");
  assert.equal(others.length, 0);
  assert.equal((await page(first.pageId)).parent_id, chapter.id);
  assert.equal((await page(first.pageId)).title, "Bread");
  assert.match(await html(first.pageId), /Flour and water/);
  assert.doesNotMatch(await html(first.pageId), /Bread/);
  assert.match(first.url, new RegExp(first.pageId));
  assert.equal(first.target, "Cooking");
  assert.equal(await html(book), before);
  await save(O, book, "Soup");
  // A chapter of another language is the same one.
  await withContentLocale("de", () => D.desktopCaptureSave(O, { targetId: book, text: "Kuchen", today: TODAY, parse: true }));
  assert.equal((await below(book)).length, 1);
  assert.deepEqual((await below(chapter.id)).map((p) => p.title), ["Bread", "Soup", "Kuchen"]);
});

test("into a chapter: a page in it; into a page further down: at its end", async () => {
  const book = await make("Travel"),
    chapter = await make("Norway", book),
    leaf = await make("Packing", chapter);
  const made = await save(O, chapter, "Ferry");
  assert.equal((await page(made.pageId)).parent_id, chapter);
  assert.equal((await below(book)).length, 1);
  const added = await save(O, leaf, "Tent");
  assert.equal(added.pageId, leaf);
  assert.match(await html(leaf), /Tent/);
  // A space that is no library: as before.
  const note = await make("Note", undefined, plainSpace);
  assert.equal((await save(O, note, "Line")).pageId, note);
});

test("a task into a book is a task on its page", async () => {
  const book = await make("House");
  const made = await save(O, book, "Paint the door", { task: true });
  assert.match(await html(made.pageId), /data-type="taskItem"/);
  const widget = z.looseObject({ pageId: z.string() }).parse(await en(() => widgetAction(O, { action: "capture.task", targetId: book, title: "Fix the lamp" })));
  assert.equal((await page(widget.pageId)).title, "Fix the lamp");
  assert.match(await html(widget.pageId), /Fix the lamp/);
  const parsed = z.looseObject({ pageId: z.string(), url: z.string() }).parse(await en(() => widgetAction(O, { action: "capture.task", targetId: book, title: "Call Eva tomorrow", parse: true, today: TODAY, locale: "en" })));
  assert.equal((await page(parsed.pageId)).title, "Call Eva");
  assert.match(parsed.url, new RegExp(parsed.pageId));
  assert.equal((await below(book)).length, 1);
});

test("shares of the phone go into the chapter as well", async () => {
  const book = await make("Garden");
  const saved = z.looseObject({ pageId: z.string() }).parse(await en(() => M.saveCapture(O, { targetId: book, text: "Roses\n\nCut in March" })));
  const [chapter] = await below(book);
  assert.equal((await page(saved.pageId)).parent_id, chapter.id);
});

test("undo puts the page into the trash, unless it was written on", async () => {
  const book = await make("Undo");
  for (const text of ["Only a title", "With text\nBody", "A task"]) {
    const made = await save(O, book, text, { task: text === "A task" });
    assert.deepEqual(await en(() => D.captureUndo(O, { kind: "append", pageId: made.pageId, ...made.undo })), { undone: true });
    assert.ok((await page(made.pageId)).deleted_at);
  }
  const kept = await save(O, book, "Kept\nBody");
  await save(O, kept.pageId, "More");
  assert.deepEqual(await en(() => D.captureUndo(O, { kind: "append", pageId: kept.pageId, ...kept.undo })), { undone: false, reason: "changed" });
  assert.equal((await page(kept.pageId)).deleted_at, null);
  // Never a page that somebody made themselves.
  const foreign = await make("Foreign", kept.pageId);
  await run("UPDATE pages SET created_by=? WHERE id=?", shared.id, foreign);
  await assert.rejects(en(() => D.captureUndo(O, { kind: "append", pageId: foreign, blocks: 0, digest: "0".repeat(32), page: true })), /No permission/);
});

test("somebody who may write the book but make no page in the shelf adds to its text", async () => {
  const book = await make("Shared book");
  await command(O, { action: "page.share", pageId: book, email: guest.email, role: "editor" });
  const made = await save(guest, book, "A remark");
  assert.equal(made.pageId, book);
  assert.match(await html(book), /A remark/);
  assert.equal((await below(book)).length, 0);
});

test("the list of targets names a chapter's book", async () => {
  const book = await make("Physics"),
    chapter = await make("Basics", book);
  const { targets } = await en(() => D.desktopCaptureTargets(O));
  assert.equal(targets.find((t) => t.id === chapter)?.space, "Physics · Shelf");
  assert.equal(targets.find((t) => t.id === book)?.space, "Shelf");
});
