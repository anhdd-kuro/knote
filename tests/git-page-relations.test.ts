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
