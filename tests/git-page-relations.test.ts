import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Identity, Page } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-git-relations-"));
const { one, run, id } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command, bootstrap } = await import("../modules/api/api");
const { metaFrontmatter, pageValue, syncMetaFromFrontmatter } = await import("../modules/documents/page-properties-server");

async function account(name: string): Promise<Identity> {
  const uid = id();
  const email = `${name}@example.test`;
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, email);
  return { id: uid, name, email, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await account("Olga");
const editor = await account("Emil");
const workspaceId = await createWorkspace(owner.id, "Agency");
await run("INSERT INTO members VALUES(?,?,?)", workspaceId, editor.id, "editor");
const spaceId = (await bootstrap(owner, workspaceId)).spaces[0].id;
const act = async <Input extends { action: string }>(input: Input) => command(owner, { workspaceId, ...input });
const create = async <Input extends { action: string }>(input: Input) => createdResult(await act(input)).id;
const customers = await create({ action: "page.create", spaceId, title: "Customers", kind: "database" });
const customer = await create({ action: "property.save", name: "Customer", type: "relation", relationPage: customers });
const record = async (title: string) => create({ action: "row.create", pageId: customers, cells: { title } });
const visible = await record("Visible");
const secret = await record("Private");
await run("UPDATE rows SET access='private',created_by=? WHERE id=?", owner.id, secret);

async function linkedPage(ids: string[]) {
  const pageId = await create({ action: "page.create", spaceId, title: "Quote", kind: "document" });
  await act({ action: "page.properties", pageId, values: { [customer]: ids } });
  return (await one<Page>("SELECT * FROM pages WHERE id=?", pageId))!;
}
const exported = async (page: Page) => metaFrontmatter(page.id, () => undefined, editor);

test("Git keeps a private relation that the editor's export omitted", async () => {
  const page = await linkedPage([secret]);
  const data = await exported(page);
  assert.deepEqual(data, {});
  assert.equal(await syncMetaFromFrontmatter(editor, page, data), false);
  assert.deepEqual(await pageValue(page.id, customer), [secret]);
});

test("a trashed record reappears on the linked page after Git sync and restore", async () => {
  const rowId = await record("Restored");
  const page = await linkedPage([rowId]);
  await act({ action: "row.delete", pageId: customers, rowId });
  const data = await exported(page);
  assert.deepEqual(data, {});
  assert.equal(await syncMetaFromFrontmatter(editor, page, data), false);
  await act({ action: "row.trash.restore", trashId: rowId });
  assert.deepEqual(await exported(page), { Customer: ["Restored"] });
});

test("removing a relation key in Git drops only the records the editor saw", async () => {
  const rowId = await record("Trashed");
  const page = await linkedPage([visible, secret, rowId]);
  await act({ action: "row.delete", pageId: customers, rowId });
  const data = await exported(page);
  assert.deepEqual(data, { Customer: ["Visible"] });
  assert.equal(await syncMetaFromFrontmatter(editor, page, data), false);
  const replacement = await record("Replacement");
  assert.equal(await syncMetaFromFrontmatter(editor, page, { Customer: ["Replacement"] }), true);
  assert.deepEqual(await pageValue(page.id, customer), [replacement, secret, rowId]);
  assert.equal(await syncMetaFromFrontmatter(editor, page, {}), true);
  assert.deepEqual(await pageValue(page.id, customer), [secret, rowId]);
  assert.deepEqual(await exported(page), {});
});

test("removing a fully visible relation key in Git clears its value", async () => {
  const page = await linkedPage([visible]);
  assert.deepEqual(await exported(page), { Customer: ["Visible"] });
  assert.equal(await syncMetaFromFrontmatter(editor, page, {}), true);
  assert.equal(await pageValue(page.id, customer), null);
});

test("a Git body edit preserves a renamed relation even if another record took its old name", async () => {
  const rowId = await record("Old name");
  const page = await linkedPage([rowId]);
  const base = await exported(page);
  await act({ action: "row.update", pageId: customers, rowId, version: 1, cells: { title: "New name" } });
  await record("Old name");
  assert.equal(await syncMetaFromFrontmatter(editor, page, { ...base }, base), false);
  assert.deepEqual(await pageValue(page.id, customer), [rowId]);
  assert.equal(await syncMetaFromFrontmatter(editor, page, {}, base), true);
  assert.equal(await pageValue(page.id, customer), null);
});

test("a link omitted in both Git revisions survives a restore before import", async () => {
  const rowId = await record("Restored before sync");
  const page = await linkedPage([rowId]);
  await act({ action: "row.delete", pageId: customers, rowId });
  const base = await exported(page);
  assert.deepEqual(base, {});
  await act({ action: "row.trash.restore", trashId: rowId });
  assert.equal(await syncMetaFromFrontmatter(editor, page, {}, base), false);
  assert.deepEqual(await pageValue(page.id, customer), [rowId]);
});

test("Git can add a customer after a linked record is renamed, even if its title is reused", async () => {
  const original = await record("Original");
  const page = await linkedPage([original, secret]);
  const base = await exported(page);
  await act({ action: "row.update", pageId: customers, rowId: original, version: 1, cells: { title: "Renamed" } });
  const added = await record("Added");
  const data = { Customer: ["Original", "Added"] };
  assert.equal(await syncMetaFromFrontmatter(editor, page, data, base), true);
  assert.deepEqual(await pageValue(page.id, customer), [original, added, secret]);
  await record("Original");
  assert.equal(await syncMetaFromFrontmatter(editor, page, data, base), false);
  assert.deepEqual(await pageValue(page.id, customer), [original, added, secret]);
  assert.deepEqual(await exported(page), { Customer: ["Renamed", "Added"] });
});

test("a retained title reused by another linked record keeps both ambiguous links", async () => {
  const first = await record("Alpha");
  const second = await record("Beta");
  const page = await linkedPage([first, second]);
  const base = await exported(page);
  await act({ action: "row.update", pageId: customers, rowId: first, version: 1, cells: { title: "Beta" } });
  await act({ action: "row.update", pageId: customers, rowId: second, version: 1, cells: { title: "Gamma" } });
  await record("Alpha");
  const added = await record("Delta");
  assert.equal(await syncMetaFromFrontmatter(editor, page, { Customer: ["Delta", "Beta"] }, base), true);
  assert.deepEqual(await pageValue(page.id, customer), [added, first, second]);
});

test("Git keeps both previous links when the retained title cannot distinguish two renamed records", async () => {
  const first = await record("Twin");
  const second = await record("Twin");
  const page = await linkedPage([first, second]);
  const base = await exported(page);
  assert.deepEqual(base, { Customer: ["Twin", "Twin"] });
  await act({ action: "row.update", pageId: customers, rowId: first, version: 1, cells: { title: "Twin A" } });
  await act({ action: "row.update", pageId: customers, rowId: second, version: 1, cells: { title: "Twin B" } });
  const added = await record("Pair");
  assert.equal(await syncMetaFromFrontmatter(editor, page, { Customer: ["Twin", "Pair"] }, base), true);
  assert.deepEqual(await pageValue(page.id, customer), [first, second, added]);
});

test("editing Git relations preserves a record omitted on export and restored before import", async () => {
  const restored = await record("Hidden on export");
  const page = await linkedPage([visible, restored]);
  await act({ action: "row.delete", pageId: customers, rowId: restored });
  const base = await exported(page);
  assert.deepEqual(base, { Customer: ["Visible"] });
  await act({ action: "row.trash.restore", trashId: restored });
  const added = await record("Other");
  assert.equal(await syncMetaFromFrontmatter(editor, page, { Customer: ["Other"] }, base), true);
  assert.deepEqual(await pageValue(page.id, customer), [added, restored]);
});

test("reordering the stored ids before Git import does not swap the retained customer", async () => {
  const first = await record("North");
  const second = await record("South");
  const page = await linkedPage([first, second]);
  const base = await exported(page);
  await act({ action: "page.properties", pageId: page.id, values: { [customer]: [second, first] } });
  await syncMetaFromFrontmatter(editor, page, { Customer: ["South"] }, base);
  assert.deepEqual(await pageValue(page.id, customer), [second]);
});

test("restoring one record while trashing another cannot reassign the exported title by position", async () => {
  const gone = await record("Removed after export");
  const restored = await record("Returned after export");
  const page = await linkedPage([gone, restored]);
  await act({ action: "row.delete", pageId: customers, rowId: restored });
  const base = await exported(page);
  await act({ action: "row.delete", pageId: customers, rowId: gone });
  await act({ action: "row.trash.restore", trashId: restored });
  const added = await record("New link");
  await syncMetaFromFrontmatter(editor, page, { Customer: ["New link"] }, base);
  assert.deepEqual(await pageValue(page.id, customer), [added, restored, gone]);
});

test("reimporting the same Git change after a rename and removal does not drop the retained record", async () => {
  const original = await record("Will rename");
  const removed = await record("To remove");
  const page = await linkedPage([removed, original]);
  const base = await exported(page);
  await act({ action: "row.update", pageId: customers, rowId: original, version: 1, cells: { title: "After rename" } });
  await record("Will rename");
  const added = await record("Retry");
  const data = { Customer: ["Will rename", "Retry"] };
  await syncMetaFromFrontmatter(editor, page, data, base);
  assert.deepEqual(await pageValue(page.id, customer), [original, added]);
  assert.equal(await syncMetaFromFrontmatter(editor, page, data, base), false);
  assert.deepEqual(await pageValue(page.id, customer), [original, added]);
});

test("retaining a customer renamed to another linked customer's title keeps both candidates", async () => {
  const original = await record("Before collision");
  const other = await record("Shared title");
  const page = await linkedPage([original, other]);
  const base = await exported(page);
  await act({ action: "row.update", pageId: customers, rowId: original, version: 1, cells: { title: "Shared title" } });
  await record("Before collision");
  await syncMetaFromFrontmatter(editor, page, { Customer: ["Before collision"] }, base);
  assert.deepEqual(await pageValue(page.id, customer), [original, other]);
});

for (const remove of ["trash", "unlink"]) {
  test(`Git retains a record renamed to the title of a removed link after ${remove}`, async () => {
    const kept = await record("Original company");
    const old = await record("Merged company");
    const page = await linkedPage([kept, old]);
    const base = await exported(page);
    if (remove === "trash") await act({ action: "row.delete", pageId: customers, rowId: old });
    else await act({ action: "page.properties", pageId: page.id, values: { [customer]: [kept] } });
    await act({ action: "row.update", pageId: customers, rowId: kept, version: 1, cells: { title: "Merged company" } });
    await syncMetaFromFrontmatter(editor, page, { Customer: ["Original company"] }, base);
    assert.deepEqual(await pageValue(page.id, customer), remove === "trash" ? [kept, old] : [kept]);
  });
}

test("Git preserves candidates that exchanged titles since export but removes an unchanged link", async () => {
  const first = await record("First company");
  const second = await record("Second company");
  const old = await record("Unchanged company");
  const page = await linkedPage([first, second, old]);
  const base = await exported(page);
  await run("UPDATE rows SET updated_at=? WHERE id=?", "2000-01-01 00:00:00", old);
  const at = Date.now();
  await act({ action: "row.update", pageId: customers, rowId: first, version: 1, cells: { title: "Second company" } });
  await act({ action: "row.update", pageId: customers, rowId: second, version: 1, cells: { title: "First company" } });
  await syncMetaFromFrontmatter(editor, page, { Customer: ["First company"] }, base, at);
  const links = await pageValue(page.id, customer);
  assert.ok(Array.isArray(links));
  assert.deepEqual(new Set(links), new Set([first, second]));
});

test("a replacement link does not absorb a retained record renamed to a former title", async () => {
  const first = await record("Retained");
  const second = await record("Former");
  const replacement = await record("Replacement");
  const page = await linkedPage([first, second]);
  const base = await exported(page);
  await run("UPDATE rows SET updated_at=? WHERE id=?", "2000-01-01 00:00:00", replacement);
  const at = Date.now();
  await act({ action: "page.properties", pageId: page.id, values: { [customer]: [first, replacement] } });
  await act({ action: "row.update", pageId: customers, rowId: first, version: 1, cells: { title: "Former" } });
  await syncMetaFromFrontmatter(editor, page, { Customer: ["Retained"] }, base, at);
  const links = await pageValue(page.id, customer);
  assert.ok(Array.isArray(links));
  assert.deepEqual(new Set(links), new Set([first, replacement]));
});
