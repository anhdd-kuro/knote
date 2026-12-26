import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { onBus } from "../modules/platform/cluster/bus";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
import { onPostgres, sqliteOnly } from "./helpers/backend";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-tree-signal-"));
const { id, run, one, all, db, migrateFile, transaction } = await import("../modules/platform/db");
const { database } = await import("../modules/platform/db-driver");
const { bootstrap, command } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { tick, state } = await import("../modules/workspaces/workspace-live");
const { watchWorkspace } = await import("../modules/app-shell/watch-workspace");
const { addPageTags } = await import("../modules/documents/page-properties-server");
const { htmlState } = await import("../modules/document-model/document-server");
const { wantedFor } = await import("../modules/ui/ui/use-workspace-signals");

async function user(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.com`);
  return { id: uid, name, email: `${name}@example.com`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await user("owner"),
  member = await user("member"),
  wid = await createWorkspace(owner.id, "Tree"),
  other = await createWorkspace(owner.id, "Other"),
  team = (await bootstrap(owner, wid)).spaces[0].id;
await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, member.id, "editor");
const privateSpace = id();
await run("INSERT INTO spaces(id,workspace_id,name,visibility,owner_id) VALUES(?,?,?,?,?)", privateSpace, wid, "Privat", "private", owner.id);
const create = async (extra: { title: string; kind?: "database"; spaceId?: string }) =>
  createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: team, ...extra })).id;
const doc = await create({ title: "Doc" });
const secret = await create({ title: "Geheim", spaceId: privateSpace });
const tasks = await create({ title: "Tasks", kind: "database" });
const write = async (pageId: string, text: string) => {
  const { generation } = (await one<{ generation: string }>("SELECT generation FROM documents WHERE page_id=?", pageId))!;
  await command(owner, { action: "document.sync", pageId, generation, update: Buffer.from(htmlState(`<p>${text}</p>`)).toString("base64") });
};

const version = async (name: string) => (await one<{ version: number }>("SELECT version FROM cache_versions WHERE name=?", name))?.version ?? 0;
async function moves<T>(work: () => Promise<T>, expected: { pages: boolean; tree: boolean }, label: string, workspaceId = wid) {
  const now = async () => ({ pages: await version(`pages:${workspaceId}`), tree: await version(`tree:${workspaceId}`) });
  const before = await now();
  await work();
  const after = await now();
  assert.deepEqual({ pages: before.pages !== after.pages, tree: before.tree !== after.tree }, expected, label);
}
const both = { pages: true, tree: true },
  content = { pages: true, tree: false };

test("the tree's version moves with everything about a page but its edited time", async () => {
  const page = id();
  await moves(() => run("INSERT INTO pages(id,workspace_id,space_id,title) VALUES(?,?,?,?)", page, wid, team, "x"), both, "insert");
  await moves(() => run("UPDATE pages SET updated_at='2030-01-01 00:00:00' WHERE id=?", page), content, "only the edited time");
  await moves(() => run("UPDATE pages SET title=title,updated_at='2030-01-02 00:00:00' WHERE id=?", page), content, "the same title written again");
  await moves(() => run("UPDATE pages SET title='y',updated_at='2030-01-03 00:00:00' WHERE id=?", page), both, "title");
  await moves(() => run("UPDATE pages SET review_at='2030-01-01' WHERE id=?", page), both, "a review date");
  await moves(() => run("UPDATE pages SET review_at=NULL WHERE id=?", page), both, "no review date");
  await moves(() => run("UPDATE pages SET deleted_at='2030-01-01 00:00:00' WHERE id=?", page), both, "trash");
  const target = await version(`tree:${other}`);
  await moves(() => run("UPDATE pages SET workspace_id=?,space_id=NULL WHERE id=?", other, page), both, "to another workspace");
  assert.notEqual(await version(`tree:${other}`), target, "the other workspace's tree");
  await moves(() => run("UPDATE pages SET workspace_id=?,space_id=? WHERE id=?", wid, team, page), both, "back");
  await moves(() => run("DELETE FROM pages WHERE id=?", page), both, "delete");
});

test("the tree's version moves with the spaces (schema 118)", async () => {
  const space = id();
  await moves(() => run("INSERT INTO spaces(id,workspace_id,name) VALUES(?,?,?)", space, wid, "S"), both, "new");
  await moves(() => run("UPDATE spaces SET name='T' WHERE id=?", space), both, "renamed");
  await moves(() => run("UPDATE spaces SET position=9 WHERE id=?", space), both, "moved");
  await moves(() => run("UPDATE spaces SET icon='star' WHERE id=?", space), both, "icon");
  await moves(() => run("DELETE FROM spaces WHERE id=?", space), both, "deleted");
});

test("every column of a page but updated_at is compared, one added later too", { skip: sqliteOnly }, () => {
  const trigger = (d: DatabaseSync) => String(d.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='cache_tree_pages_update'").get()?.sql ?? "");
  const compared = (d: DatabaseSync) => [...trigger(d).matchAll(/NEW\.(\w+) IS NOT OLD\.\1/g)].map((m) => m[1]).sort();
  const columns = (d: DatabaseSync) => d.prepare("PRAGMA table_info(pages)").all().map((c) => String(c.name)).filter((c) => c !== "updated_at").sort(); // sqlite-only
  assert.ok(columns(db()).length > 30);
  assert.deepEqual(compared(db()), columns(db()));
  const file = join(mkdtempSync(join(tmpdir(), "flowplan-tree-old-")), "old.sqlite");
  db().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); // sqlite-only
  const old = new DatabaseSync(file);
  const names = () => old.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'cache_tree_%' ORDER BY name").all().map((r) => String(r.name));
  const expected = names();
  assert.equal(expected.length, 7);
  for (const name of expected) old.exec(`DROP TRIGGER ${name}`);
  migrateFile(old);
  assert.deepEqual(names(), expected);
  old.exec("ALTER TABLE pages ADD COLUMN later_added TEXT");
  migrateFile(old);
  assert.ok(compared(old).includes("later_added"));
  assert.deepEqual(compared(old), columns(old));
  old.close();
});

type BusHandler = Parameters<typeof onBus>[1];
type Signal = { type: string; parts?: string[]; pages?: string[] };
function tab(person: Identity, workspaceId = wid) {
  const got: Signal[] = [];
  const stop = watchWorkspace(person, workspaceId, (event) => got.push(JSON.parse(event.replace(/^data: /, "").trim())));
  return { stop, take: () => got.splice(0).filter((s) => s.type === "changed"), got };
}
async function settled(...tabs: ReturnType<typeof tab>[]) {
  for (let quiet = 0, before = -1, i = 0; quiet < 3 && i < 200; i++) {
    while (!(await tick())) await setImmediate();
    const count = tabs.reduce((n, t) => n + t.got.length, 0);
    quiet = count === before ? quiet + 1 : 0;
    before = count;
  }
}
const partsOf = (signals: Signal[]) => [...new Set(signals.flatMap((s) => s.parts ?? []))].sort();
const idsOf = (signals: Signal[]) => [...new Set(signals.flatMap((s) => s.pages ?? []))].sort();
async function heard<Result>(work: () => Promise<Result>, tabs: ReturnType<typeof tab>[]) {
  await settled(...tabs);
  for (const t of tabs) t.take();
  await work();
  await settled(...tabs);
  return tabs.map((t) => t.take());
}

test("typing and record edits say that pages changed, not the tree", async () => {
  const mine = tab(member),
    elsewhere = tab(owner, other);
  let [got, far] = await heard(() => write(doc, "Hallo"), [mine, elsewhere]);
  assert.deepEqual([partsOf(got), idsOf(got)], [["pages"], []], "typing: something changed, no id");
  assert.deepEqual(far, [], "not another workspace");
  [got] = await heard(() => write(secret, "Nichts für alle"), [mine]);
  assert.deepEqual([partsOf(got), idsOf(got)], [["pages"], []]);
  const row = createdResult(await command(owner, { action: "row.create", pageId: tasks, cells: { title: "A" } })).id;
  [got] = await heard(() => command(owner, { action: "row.update", pageId: tasks, rowId: row, version: 1, cells: { title: "B" } }), [mine]);
  assert.deepEqual([partsOf(got), idsOf(got)], [["pages"], [tasks]]);
  [got, far] = await heard(() => command(owner, { action: "page.update", pageId: doc, patch: { title: "Neu" } }), [mine, elsewhere]);
  assert.ok(partsOf(got).includes("tree"), "rename");
  assert.deepEqual(far, []);
  [got] = await heard(() => run("UPDATE spaces SET name='Team 2' WHERE id=?", team), [mine]);
  assert.deepEqual(partsOf(got), ["tree"], "a space renamed");
  mine.stop();
  elsewhere.stop();
});

test("tags are in the bootstrap: tagging asks for it, also in bulk, from outside and for a new tag of a record", async () => {
  const mine = tab(member);
  const tree = async <Result>(label: string, work: () => Promise<Result>) => {
    const [got] = await heard(work, [mine]);
    assert.ok(partsOf(got).includes("tree"), label);
  };
  await tree("one page", () => command(owner, { action: "page.properties", pageId: doc, tags: ["Eins"] }));
  await tree("several pages", () => command(owner, { action: "pages.tag", workspaceId: wid, pageIds: [doc, secret], addTags: ["Zwei"] }));
  await tree("tags taken off", () => command(owner, { action: "pages.tag", workspaceId: wid, pageIds: [doc], removeTags: ["Zwei"] }));
  await tree("outside a command", () => addPageTags(owner, { id: doc, workspace_id: wid, space_id: team }, ["Drei"]));
  const { fields, views, version: v } = (await one<{ fields: string; views: string; version: number }>("SELECT fields,views,version FROM databases WHERE page_id=?", tasks))!;
  await command(owner, { action: "database.update", pageId: tasks, version: v, fields: [...JSON.parse(fields), { id: "topics", name: "Themen", type: "multiselect", tagOptions: true }], views: JSON.parse(views) });
  await tree("a new tag typed in a record", () => command(owner, { action: "row.create", pageId: tasks, cells: { title: "T", topics: ["Vier"] } }));
  const [got] = await heard(() => command(owner, { action: "row.create", pageId: tasks, cells: { title: "U", topics: ["Vier"] } }), [mine]);
  assert.ok(!partsOf(got).includes("tree"), "a known one");
  mine.stop();
});

test("a tag change that is rolled back is not signalled before the end of its transaction", async () => {
  const mine = tab(member);
  let inside = false;
  await heard(async () => {
    await transaction(async () => {
      await addPageTags(owner, { id: doc, workspace_id: wid, space_id: team }, ["Fünf"]);
      inside = state.local.trees.has(wid);
    });
  }, [mine]);
  assert.equal(inside, false);
  mine.stop();
});

test("the bus: content is carried on its own, and an older instance understands both ways", async () => {
  const mine = tab(member);
  const hub: typeof globalThis & { flowplanBus?: { handlers: Map<string, Set<BusHandler>> } } = globalThis;
  const say = (message: Parameters<BusHandler>[0]) => {
    for (const handler of hub.flowplanBus?.handlers.get("workspace") ?? []) handler(message, "other-instance");
  };
  let [got] = await heard(async () => say({ trees: [wid], contents: [wid], people: [], pages: [] }), [mine]);
  assert.deepEqual(got, [{ type: "changed", parts: ["pages"] }]);
  [got] = await heard(async () => say({ trees: [wid], contents: [], people: [], pages: [] }), [mine]);
  assert.deepEqual(got, [{ type: "changed", parts: ["tree"] }]);
  [got] = await heard(async () => say({ trees: [wid], people: [], pages: [] }), [mine]);
  assert.deepEqual(got, [{ type: "changed", parts: ["tree"] }]);
  [got] = await heard(async () => {
    say({ trees: [wid], contents: [wid], people: [], pages: [] });
    say({ trees: [wid], people: [], pages: [] });
  }, [mine]);
  assert.deepEqual(partsOf(got).filter((p) => p !== "pages"), ["tree"]);
  mine.stop();
});

test("a tab fetches nothing for changed pages without ids", () => {
  assert.equal(wantedFor({ type: "changed", parts: ["pages"] }, doc), null);
  assert.deepEqual(wantedFor({ type: "changed", parts: ["pages"], pages: [doc] }, doc), { boot: false, page: true });
  assert.deepEqual(wantedFor({ type: "changed", parts: ["tree"] }, doc), { boot: true, page: false });
});

test("renames, edits and new pages at the same time do not deadlock", { skip: !onPostgres && "PostgreSQL only: SQLite has one writer" }, async () => {
  assert.equal(database().backend, "postgres");
  const order = (await all<{ tgname: string; tbl: string }>(
    "SELECT tgname,tgrelid::regclass::text tbl FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'cache_%' AND tgrelid IN ('pages'::regclass,'spaces'::regclass) ORDER BY tgname COLLATE \"C\"",
  ));
  for (const table of ["pages", "spaces"]) {
    const names = order.filter((t) => t.tbl.endsWith(table)).map((t) => t.tgname);
    const first = names.findIndex((n) => n.startsWith("cache_tree_"));
    assert.ok(first > 0 && names.slice(first).every((n) => n.startsWith("cache_tree_")), `${table}: ${names.join(", ")}`);
  }
  await Promise.all(
    Array.from({ length: 40 }, async (_, i) => {
      for (let n = 0; n < 10; n++)
        if (i % 4 === 0) await run("INSERT INTO pages(id,workspace_id,space_id,title) VALUES(?,?,?,?)", id(), wid, team, `p${i}-${n}`);
        else if (i % 4 === 1) await run("UPDATE pages SET title=? WHERE id=?", `t${i}-${n}`, doc);
        else if (i % 4 === 2) await run("UPDATE pages SET updated_at=? WHERE id=?", `2031-01-01 00:00:${String(n).padStart(2, "0")}`, tasks);
        else await run("UPDATE spaces SET position=? WHERE id=?", i * 10 + n, team);
    }),
  );
});
