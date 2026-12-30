import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { onBus } from "../modules/platform/cluster/bus";
import * as Y from "yjs";
import type { Field, Identity, Page, View } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
import { onPostgres, sqliteOnly } from "./helpers/backend";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-tree-signal-"));
const { id, run, one, all, db, migrateFile, transaction } = await import("../modules/platform/db");
const { database } = await import("../modules/platform/db-driver");
const { bootstrap, command, database: databaseOf } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { tick, state } = await import("../modules/workspaces/workspace-live");
const { watchWorkspace } = await import("../modules/app-shell/watch-workspace");
const { addPageTags } = await import("../modules/documents/page-properties-server");
const { htmlState } = await import("../modules/document-model/document-server");
const { syncDocTasks } = await import("../modules/tasks/doc-tasks");
const { wantedFor } = await import("../modules/ui/ui/use-workspace-signals");
const { setWorkspaceModules } = await import("../modules/feature-modules/workspace-modules");
const calls = await import("../modules/calls/store");
const { startPageShare, stopPageShare } = await import("../modules/calls/page-share");
const { removeParticipant } = await import("../modules/calls/media");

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
  assert.deepEqual([partsOf(got), idsOf(got)], [["contents", "pages"], []], "typing: something changed, no id");
  assert.deepEqual(far, [], "not another workspace");
  [got] = await heard(() => write(secret, "Nichts für alle"), [mine]);
  assert.deepEqual([partsOf(got), idsOf(got)], [["contents", "pages"], []]);
  const row = createdResult(await command(owner, { action: "row.create", pageId: tasks, cells: { title: "A" } })).id;
  [got] = await heard(() => command(owner, { action: "row.update", pageId: tasks, rowId: row, version: 1, cells: { title: "B" } }), [mine]);
  assert.deepEqual([partsOf(got), idsOf(got)], [["contents", "pages"], [tasks]]);
  [got] = await heard(() => command(owner, { action: "favorite", pageId: doc }), [mine]);
  assert.deepEqual([partsOf(got), idsOf(got)], [["pages"], [doc]], "a favourite of somebody else changes no content");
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
  assert.ok(!partsOf(got).includes("tree"), "a known one, in a workspace without guests");
  mine.stop();
});

test("a tag change is signalled after its commit, and not at all when it is rolled back", async () => {
  const mine = tab(member);
  const page = { id: doc, workspace_id: wid, space_id: team };
  let inside = true;
  let [got] = await heard(() => transaction(async () => {
    await addPageTags(owner, page, ["Fünf"]);
    inside = state.local.trees.has(wid);
  }), [mine]);
  assert.equal(inside, false);
  assert.ok(partsOf(got).includes("tree"));
  [got] = await heard(() => assert.rejects(transaction(async () => {
    await addPageTags(owner, page, ["Sechs"]);
    throw new Error("undone");
  }), /undone/), [mine]);
  assert.ok(!partsOf(got).includes("tree"));
  assert.equal(await one("SELECT 1 FROM page_tags WHERE name='Sechs'"), undefined);
  mine.stop();
});

test("a guest's tags and properties: the first and the last use on a page and in a record ask for the bootstrap", async () => {
  const guest = await user("guest");
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, guest.id, "viewer");
  await command(owner, { action: "member.guest", workspaceId: wid, userId: guest.id, guest: true });
  for (const resourceId of [doc, tasks]) await command(owner, { action: "grant.set", resourceId, userId: guest.id, role: "viewer" });
  const property = createdResult(await command(owner, { action: "property.save", workspaceId: wid, name: "Stand", type: "text" })).id;
  await command(owner, { action: "tag.save", workspaceId: wid, name: "Gast" });
  const mine = tab(guest);
  const known = async () => {
    const { taxonomy } = await bootstrap(guest, wid);
    return { tag: taxonomy.tags.some((t) => t.name === "Gast"), property: taxonomy.properties.some((p) => p.id === property) };
  };
  const step = async <Result>(label: string, tree: boolean, expected: Awaited<ReturnType<typeof known>>, work: () => Promise<Result>) => {
    const [got] = await heard(work, [mine]);
    assert.deepEqual({ tree: partsOf(got).includes("tree"), ...(await known()) }, { tree, ...expected }, label);
  };
  const value = (text: string | null) => () => command(owner, { action: "page.properties", pageId: doc, values: { [property]: text } });
  await step("the first value on the page", true, { tag: false, property: true }, value("offen"));
  await step("another value", false, { tag: false, property: true }, value("fertig"));
  await step("the last value taken away", true, { tag: false, property: false }, value(null));
  let row = "";
  const edit = (cells: Record<string, string | string[]>) => async () => {
    const { version: v } = (await one<{ version: number }>("SELECT version FROM rows WHERE id=?", row))!;
    await command(owner, { action: "row.update", pageId: tasks, rowId: row, version: v, cells });
  };
  await step("a new record with the tag", true, { tag: true, property: false }, async () => {
    row = createdResult(await command(owner, { action: "row.create", pageId: tasks, cells: { title: "V", topics: ["Gast"] } })).id;
  });
  await step("its title", false, { tag: true, property: false }, edit({ title: "W" }));
  await step("a record without tags", false, { tag: true, property: false }, () => command(owner, { action: "row.create", pageId: tasks, cells: { title: "X" } }));
  await step("the tag taken off", true, { tag: false, property: false }, edit({ topics: [] }));
  await step("the tag put on", true, { tag: true, property: false }, edit({ topics: ["Gast"] }));
  await step("the record deleted", true, { tag: false, property: false }, () => command(owner, { action: "row.delete", pageId: tasks, rowId: row }));
  await step("another record with the tag", true, { tag: true, property: false }, async () => {
    row = createdResult(await command(owner, { action: "row.create", pageId: tasks, cells: { title: "Y", topics: ["Gast"] } })).id;
  });
  const hiddenField = { id: "inner", name: "Intern", type: "multiselect", tagOptions: true, access: { read: "editors" } };
  const update = (change: (fields: { id: string }[]) => object[]) => async () => {
    const { fields, views, version: v } = (await one<{ fields: string; views: string; version: number }>("SELECT fields,views,version FROM databases WHERE page_id=?", tasks))!;
    await command(owner, { action: "database.update", pageId: tasks, version: v, fields: change(JSON.parse(fields)), views: JSON.parse(views) });
  };
  const access = (read: "all" | "editors") => update((fields) => fields.map((f) => (f.id === "topics" ? { ...f, access: { read } } : f)));
  await step("the property hidden from the guest", true, { tag: false, property: false }, access("editors"));
  await step("the property shown again", true, { tag: true, property: false }, access("all"));
  await update((fields) => [...fields, hiddenField])();
  await step("the tag moved to a property hidden from the guest", true, { tag: false, property: false }, edit({ topics: [], inner: ["Gast"] }));
  await step("the tag moved back", true, { tag: true, property: false }, edit({ topics: ["Gast"], inner: [] }));
  const templateId = createdResult(await command(owner, { action: "template.save", pageId: await create({ title: "Leer", kind: "database" }), name: "Leer" })).id;
  await step("a template without records put over the database", true, { tag: false, property: false }, async () => {
    const { version: v } = (await one<{ version: number }>("SELECT version FROM databases WHERE page_id=?", tasks))!;
    await command(owner, { action: "template.apply", pageId: tasks, templateId, version: v });
  });
  mine.stop();
});

const asked = (signals: Signal[]) => partsOf(signals).filter((part) => !["pages", "contents", "notifications"].includes(part));

test("the My tasks badge: a changed task in a document asks only the people it is listed for", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const mine = tab(member),
    creators = tab(owner);
  const pageId = await create({ title: "Aufgaben im Text" });
  const page = (await one<Page>("SELECT * FROM pages WHERE id=?", pageId))!;
  const line = (who: Identity | null, options: { due?: string; checked?: boolean } = {}) =>
    `<ul data-type="taskList"><li data-type="taskItem" data-checked="${!!options.checked}"${options.due ? ` data-due="${options.due}"` : ""}><p>Rechnung ${who ? `<span data-mention="${who.id}" class="mention">@${who.name}</span>` : ""}</p></li></ul>`;
  const badge = async (person: Identity) => (await bootstrap(person, wid)).dueTasks;
  const start = { member: await badge(member), owner: await badge(owner) };
  const step = async (label: string, html: string, expected: { member: string[]; owner: string[] }, due: { member: number; owner: number }) => {
    const [got, far] = await heard(() => transaction(async () => {
      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, htmlState(html));
      await syncDocTasks(owner, page, null, ydoc);
      ydoc.destroy();
    }), [mine, creators]);
    assert.deepEqual({ member: asked(got), owner: asked(far) }, expected, label);
    assert.deepEqual({ member: (await badge(member)) - start.member, owner: (await badge(owner)) - start.owner }, due, label);
  };
  const loads = ["profile"];
  await step("given", line(member, { due: today }), { member: loads, owner: [] }, { member: 1, owner: 0 });
  await step("text around it", `<p>Text</p>${line(member, { due: today })}`, { member: [], owner: [] }, { member: 1, owner: 0 });
  await step("ticked", line(member, { due: today, checked: true }), { member: loads, owner: [] }, { member: 0, owner: 0 });
  await step("open again, without a date", line(member), { member: loads, owner: [] }, { member: 0, owner: 0 });
  await step("nobody's, on the creator's page", line(null, { due: today }), { member: loads, owner: loads }, { member: 0, owner: 1 });
  await step("nobody's, without a date", line(null), { member: [], owner: loads }, { member: 0, owner: 0 });
  mine.stop();
  creators.stop();
});

test("the My tasks badge, the inbox count and the titles of records ask for the bootstrap where they are shown", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const base = await create({ title: "Aufträge", kind: "database" });
  const { views, version: v } = (await one<{ views: string; version: number }>("SELECT views,version FROM databases WHERE page_id=?", base))!;
  const fields = [
    { id: "title", name: "Titel", type: "text" },
    { id: "status", name: "Status", type: "select", options: ["Offen", "Erledigt"] },
    { id: "who", name: "Person", type: "person" },
    { id: "due", name: "Fällig", type: "date" },
    { id: "note", name: "Notiz", type: "text" },
  ];
  await command(owner, { action: "database.update", pageId: base, version: v, fields, views: JSON.parse(views) });
  const mine = tab(member),
    others = tab(owner);
  let row = "";
  const edit = (cells: Record<string, string | null>) => async () => {
    const { version: now } = (await one<{ version: number }>("SELECT version FROM rows WHERE id=?", row))!;
    await command(owner, { action: "row.update", pageId: base, rowId: row, version: now, cells });
  };
  const step = async <Result>(label: string, expected: { member: string[]; owner: string[] }, work: () => Promise<Result>) => {
    const [got, far] = await heard(work, [mine, others]);
    assert.deepEqual({ member: asked(got), owner: asked(far) }, expected, label);
  };
  const badge = async () => (await bootstrap(member, wid)).dueTasks;
  const start = await badge();
  const nobody = { member: [], owner: [] },
    given = { member: ["profile"], owner: [] };
  await step("a record of nobody", nobody, async () => {
    row = createdResult(await command(owner, { action: "row.create", pageId: base, cells: { title: "A", status: "Offen", due: today } })).id;
  });
  await step("given", given, edit({ who: member.id }));
  assert.equal(await badge(), start + 1);
  await step("a note in it", nobody, edit({ note: "x" }));
  await step("another day", given, edit({ due: "2099-01-01" }));
  await step("done", given, edit({ status: "Erledigt" }));
  await step("taken away", given, edit({ who: "" }));
  await step("a new record of the member", given, () => command(owner, { action: "row.create", pageId: base, cells: { title: "B", status: "Offen", who: member.id, due: today } }));
  assert.equal(await badge(), start + 1);

  await step("the title of a record nobody keeps", nobody, edit({ title: "A2" }));
  await command(member, { action: "favorite.row", pageId: base, rowId: row, value: true });
  await step("the title of a favourite", given, edit({ title: "A3" }));
  assert.equal((await bootstrap(member, wid)).favoriteRows.find((r) => r.rowId === row)?.title, "A3");
  await step("its note", nobody, edit({ note: "y" }));
  const appearance = (patch: { icon?: string; cover?: string }) => async () => {
    const { version: now } = (await one<{ version: number }>("SELECT version FROM rows WHERE id=?", row))!;
    await command(owner, { action: "row.appearance", pageId: base, rowId: row, version: now, ...patch });
  };
  await step("its icon", given, appearance({ icon: "star" }));
  await step("its cover", nobody, appearance({ cover: "" }));
  await command(member, { action: "favorite.row", pageId: base, rowId: row, value: false });
  await command(owner, { action: "page.create", workspaceId: wid, spaceId: team, title: "Unterseite", parentId: base, parentRowId: row });
  await step("the title of a record with a page below it", { member: ["tree"], owner: ["tree"] }, edit({ title: "A4" }));
  assert.equal((await bootstrap(member, wid)).recordParents.find((r) => r.rowId === row)?.title, "A4");

  const inbox = await create({ title: "Eingang", kind: "database" });
  await run("INSERT INTO capture_targets(user_id,workspace_id,page_id) VALUES(?,?,?)", member.id, wid, inbox);
  await step("something in the member's inbox", given, () => command(owner, { action: "row.create", pageId: inbox, cells: { title: "Neu" } }));
  assert.equal((await bootstrap(member, wid)).captureInbox?.unsorted, 1);

  const schema = (change: (list: typeof fields) => object[]) => async () => {
    const d = (await one<{ fields: string; views: string; version: number }>("SELECT fields,views,version FROM databases WHERE page_id=?", base))!;
    await command(owner, { action: "database.update", pageId: base, version: d.version, fields: change(JSON.parse(d.fields)), views: JSON.parse(d.views) });
  };
  const everybody = { member: ["tree"], owner: ["tree"] };
  await step("only the views saved again", nobody, schema((list) => list));
  await step("another property first: another title", everybody, schema((list) => [list[4], ...list.slice(0, 4)]));
  await step("the setting of what counts as done", everybody, () => command(owner, { action: "database.settings", pageId: base, settings: { done: { field: "status", values: ["Offen"] } } }));
  mine.stop();
  others.stop();
});

test("many records at once ask every tab for the bootstrap once, a few only the people they concern", async () => {
  const page = await create({ title: "Import", kind: "database" });
  await tick();
  const mine = tab(owner);
  const add = (count: number) => () =>
    command(owner, { action: "rows.import", pageId: page, rows: Array.from({ length: count }, (_, i) => ({ title: `R${i}` })) });
  const asksEverybody = async <Result>(label: string, expected: boolean, work: () => Promise<Result>) => {
    const [got] = await heard(work, [mine]);
    assert.equal(partsOf(got).includes("tree"), expected, label);
  };
  await asksEverybody("3 records", false, add(3));
  await asksEverybody("100 records", false, add(100));
  await asksEverybody("101 records", true, add(101));
  await asksEverybody("100 records and 100 more in the next commit", false, async () => {
    await add(100)();
    await add(100)();
  });
  await asksEverybody("550 records: 500 and 50 in one commit", true, add(550));
  mine.stop();
});

test("a version put back and a template put over a database ask every tab for the bootstrap, without guests too", async () => {
  const workspaceId = await createWorkspace(owner.id, "Ohne Gäste");
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", workspaceId, member.id, "editor");
  const spaceId = (await bootstrap(owner, workspaceId)).spaces[0].id;
  const base = createdResult(await command(owner, { action: "page.create", workspaceId, spaceId, title: "Aufträge", kind: "database" })).id;
  const stored = async () => (await one<{ fields: string; views: string; version: number }>("SELECT fields,views,version FROM databases WHERE page_id=?", base))!;
  const first = await stored();
  const fields = [
    { id: "title", name: "Titel", type: "text" },
    { id: "status", name: "Status", type: "select", options: ["Offen", "Erledigt"] },
    { id: "who", name: "Person", type: "person" },
    { id: "due", name: "Fällig", type: "date" },
  ];
  await command(owner, { action: "database.update", pageId: base, version: first.version, fields, views: JSON.parse(first.views) });
  for (const { id: rowId } of await all<{ id: string }>("SELECT id FROM rows WHERE page_id=?", base)) await command(owner, { action: "row.delete", pageId: base, rowId });
  const snapshotId = createdResult(await command(owner, { action: "page.snapshot", pageId: base })).id;
  const templateId = createdResult(await command(owner, { action: "template.save", pageId: base, name: "Leer" })).id;
  await run("INSERT INTO capture_targets(user_id,workspace_id,page_id) VALUES(?,?,?)", member.id, workspaceId, base);
  const shown = async () => {
    const boot = await bootstrap(member, workspaceId);
    return { tasks: boot.dueTasks, favourites: boot.favoriteRows.length, unsorted: boot.captureInbox?.unsorted ?? 0 };
  };
  const mine = tab(member, workspaceId);
  const goesWith = async <Result>(label: string, work: () => Promise<Result>) => {
    const today = new Date().toISOString().slice(0, 10);
    const rowId = createdResult(await command(owner, { action: "row.create", pageId: base, cells: { title: "A", status: "Offen", who: member.id, due: today } })).id;
    await command(member, { action: "favorite.row", pageId: base, rowId, value: true });
    assert.deepEqual(await shown(), { tasks: 1, favourites: 1, unsorted: 1 }, `before ${label}`);
    const [got] = await heard(work, [mine]);
    assert.deepEqual({ asked: partsOf(got).includes("tree"), ...(await shown()) }, { asked: true, tasks: 0, favourites: 0, unsorted: 0 }, label);
  };
  await goesWith("the version", () => command(owner, { action: "snapshot.restore", pageId: base, snapshotId }));
  await goesWith("the template", async () => command(owner, { action: "template.apply", pageId: base, templateId, version: (await stored()).version }));
  mine.stop();
});

test("who keeps a record or captures into a page is found by index, however many favourites there are", { skip: sqliteOnly }, () => {
  const plan = (sql: string) => db().prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join("\n");
  const ids = "(SELECT value FROM json_each('[\"a\"]'))";
  assert.match(plan(`SELECT DISTINCT user_id FROM row_favorites WHERE row_id IN ${ids}`), /SEARCH row_favorites USING (COVERING )?INDEX row_favorites_row/);
  assert.match(plan(`SELECT DISTINCT user_id FROM capture_targets WHERE page_id IN ${ids}`), /SEARCH capture_targets USING (COVERING )?INDEX capture_targets_page/);
  assert.match(plan(`SELECT DISTINCT workspace_id FROM pages WHERE parent_row_id IN ${ids}`), /SEARCH pages USING (COVERING )?INDEX pages_parent_row/);
});

test("a page shared in a call: the start and every end of the share ask for the bootstrap", async () => {
  await setWorkspaceModules(owner, { workspaceId: wid, turnOn: ["calls"] });
  const room = await create({ title: "Besprechung" });
  const mine = tab(member);
  const seen = async () => (await bootstrap(member, wid)).pages.some((p) => p.id === secret);
  const ownerDevice = id(), memberDevice = id();
  const { call } = await calls.joinCall(owner, { kind: "page", id: room }, ownerDevice);
  await calls.joinCall(member, { kind: "page", id: room }, memberDevice);
  const step = async <Result>(label: string, shown: boolean, work: () => Promise<Result>, part = "tree") => {
    const [got] = await heard(work, [mine]);
    assert.deepEqual({ signalled: partsOf(got).includes(part), shown: await seen() }, { signalled: true, shown }, label);
  };
  const join = () => calls.joinCall(member, { kind: "page", id: room }, memberDevice);
  const start = () => startPageShare(owner, call.id, ownerDevice, { page: secret, role: "viewer" });
  await step("start", true, start);
  await step("stop", false, () => stopPageShare(owner, call.id, ownerDevice));
  await step("start again", true, start);
  await step("another page instead", false, () => startPageShare(owner, call.id, ownerDevice, { page: doc, role: "viewer" }));
  await step("the first page again", true, start);
  await step("the participant leaves", false, () => calls.leaveCall(member, call.id, memberDevice), "profile");
  await step("the participant is back", true, join, "profile");
  await step("the participant's tab went quiet", false, () => calls.keepalive(owner, call.id, ownerDevice, Date.now() + 80_000), "profile");
  await step("back once more", true, join, "profile");
  const [media] = await heard(() => calls.raiseHand(member, call.id, memberDevice, true), [mine]);
  assert.ok(!partsOf(media).some((part) => part === "tree" || part === "profile"), "a raised hand");
  await step("the participant is removed", false, () => removeParticipant(owner, call.id, ownerDevice, member.id), "profile");
  await step("the call ends", false, () => calls.leaveCall(owner, call.id, ownerDevice));
  mine.stop();
});

test("the bus: content is carried on its own, and an older instance understands both ways", async () => {
  const mine = tab(member);
  const hub: typeof globalThis & { flowplanBus?: { handlers: Map<string, Set<BusHandler>> } } = globalThis;
  const say = (message: Parameters<BusHandler>[0]) => {
    for (const handler of hub.flowplanBus?.handlers.get("workspace") ?? []) handler(message, "other-instance");
  };
  let [got] = await heard(async () => say({ trees: [wid], contents: [wid], people: [], pages: [] }), [mine]);
  assert.deepEqual(got, [{ type: "changed", parts: ["pages", "contents"] }]);
  [got] = await heard(async () => say({ trees: [wid], contents: [], people: [], pages: [] }), [mine]);
  assert.deepEqual(got, [{ type: "changed", parts: ["tree"] }]);
  [got] = await heard(async () => say({ trees: [wid], people: [], pages: [] }), [mine]);
  assert.deepEqual(got, [{ type: "changed", parts: ["tree"] }]);
  [got] = await heard(async () => {
    say({ trees: [wid], contents: [wid], people: [], pages: [] });
    say({ trees: [wid], people: [], pages: [] });
  }, [mine]);
  assert.deepEqual(partsOf(got).filter((p) => p !== "contents" && p !== "pages"), ["tree"]);
  mine.stop();
});

test("the bus: an edit names its workspace under trees and contents, a rename only under trees", async () => {
  const mine = tab(member);
  const sent: { trees: string[]; contents?: string[] }[] = [];
  const mocked = { send: process.send, connected: process.connected, index: process.env.FLOWPLAN_PROCESS_INDEX, total: process.env.FLOWPLAN_PROCESSES_TOTAL };
  const says = async <Result>(work: () => Promise<Result>) => {
    await settled(mine);
    sent.length = 0;
    await work();
    await settled(mine);
    return { trees: [...new Set(sent.flatMap((m) => m.trees))], contents: [...new Set(sent.flatMap((m) => m.contents ?? []))] };
  };
  process.env.FLOWPLAN_PROCESS_INDEX = "1";
  process.env.FLOWPLAN_PROCESSES_TOTAL = "2";
  Object.assign(process, {
    connected: true,
    send: (message: { fp: string; t?: string; p: (typeof sent)[number] }) => {
      if (message.fp === "bus" && message.t === "workspace") sent.push(message.p);
      return true;
    },
  });
  try {
    assert.deepEqual(await says(() => write(doc, "Für die anderen")), { trees: [wid], contents: [wid] });
    assert.deepEqual(await says(() => command(owner, { action: "page.update", pageId: doc, patch: { title: "Für alle" } })), { trees: [wid], contents: [] });
  } finally {
    Object.assign(process, { send: mocked.send, connected: mocked.connected });
    for (const [name, value] of [["FLOWPLAN_PROCESS_INDEX", mocked.index], ["FLOWPLAN_PROCESSES_TOTAL", mocked.total]] as const)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
  mine.stop();
});

test("a tab fetches nothing for changed pages without ids", () => {
  assert.equal(wantedFor({ type: "changed", parts: ["pages"] }, doc), null);
  assert.deepEqual(wantedFor({ type: "changed", parts: ["pages"], pages: [doc] }, doc), { boot: false, page: true });
  assert.deepEqual(wantedFor({ type: "changed", parts: ["tree"] }, doc), { boot: true, page: false });
  assert.deepEqual(wantedFor({ type: "changed", parts: ["contents"] }, doc, [], true), { boot: true, page: false }, "a list of edited times is shown");
  assert.deepEqual(wantedFor({ type: "changed", parts: ["pages", "contents"], pages: [doc] }, doc, [], true), { boot: true, page: true });
  assert.equal(wantedFor({ type: "changed", parts: ["pages"], pages: [doc] }, null, [], true), null, "a favourite, a folded property");
  assert.equal(wantedFor({ type: "changed", parts: ["contents"] }, doc), null);
  assert.equal(wantedFor({ type: "changed", parts: ["calls"] }, doc, [], true), null);
});

test("renames, edits and new pages at the same time do not deadlock, each moves its versions, and signals go out", { skip: !onPostgres && "PostgreSQL only: SQLite has one writer" }, async () => {
  assert.equal(database().backend, "postgres");
  const order = (await all<{ tgname: string; tbl: string }>(
    "SELECT tgname,tgrelid::regclass::text tbl FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'cache_%' AND tgrelid IN ('pages'::regclass,'spaces'::regclass) ORDER BY tgname COLLATE \"C\"",
  ));
  for (const table of ["pages", "spaces"]) {
    const names = order.filter((t) => t.tbl.endsWith(table)).map((t) => t.tgname);
    const first = names.findIndex((n) => n.startsWith("cache_tree_"));
    assert.ok(first > 0 && names.slice(first).every((n) => n.startsWith("cache_tree_")), `${table}: ${names.join(", ")}`);
  }
  const mine = tab(member);
  await settled(mine);
  mine.take();
  const told = async (names: string[], sql: string, ...params: (string | number)[]) => {
    const heardBefore = mine.got.length;
    await transaction(async () => {
      await run(sql, ...params);
      for (const name of names)
        assert.equal((await one<{ own: number }>("SELECT (xmin::text=pg_current_xact_id()::xid::text)::int own FROM cache_versions WHERE name=?", name))?.own, 1, name);
    });
    while (!(await tick())) await setImmediate();
    const parts = partsOf(mine.got.slice(heardBefore));
    assert.ok(parts.includes("tree") || (!names.includes(tree) && parts.includes("contents")), `${sql}: ${parts.join(", ")}`);
  };
  const pages = `pages:${wid}`, tree = `tree:${wid}`;
  await Promise.all(
    Array.from({ length: 40 }, async (_, i) => {
      for (let n = 0; n < 10; n++)
        if (i % 4 === 0) await told([pages, tree], "INSERT INTO pages(id,workspace_id,space_id,title) VALUES(?,?,?,?)", id(), wid, team, `p${i}-${n}`);
        else if (i % 4 === 1) await told([pages, tree], "UPDATE pages SET title=? WHERE id=?", `t${i}-${n}`, doc);
        else if (i % 4 === 2) await told([pages], "UPDATE pages SET updated_at=? WHERE id=?", `2031-01-01 00:${i}:${String(n).padStart(2, "0")}`, tasks);
        else await told([pages, tree], "UPDATE spaces SET position=? WHERE id=?", i * 10 + n, team);
    }),
  );
  await settled(mine);
  assert.ok(partsOf(mine.take()).includes("tree"));
  mine.stop();
});

test("a property change that alters what counts as a task asks the tabs of the workspace", async () => {
  const base = await create({ title: "Regeln", kind: "database" });
  const read = () => databaseOf(base);
  const change = async (patch: (d: Awaited<ReturnType<typeof read>>) => { fields?: Field[]; views?: View[] }) => {
    const d = await read();
    await command(owner, { action: "database.update", pageId: base, version: d.version, fields: d.fields, views: d.views, ...patch(structuredClone(d)) });
  };
  const status = "stand";
  await change(({ fields }) => ({
    fields: [
      fields[0],
      { id: status, name: "Status", type: "select", options: ["Offen"] },
      { id: "wer", name: "Wer", type: "person" },
      { id: "termin", name: "Fällig", type: "date" },
      { id: "ende", name: "Ende", type: "date" },
      { id: "text", name: "Text", type: "text" },
    ],
    views: [{ id: "kal", name: "Kalender", type: "calendar", filters: [], sorts: [], dateField: "termin" }],
  }));
  await command(owner, { action: "row.create", pageId: base, cells: { title: "A", [status]: "Offen", wer: member.id, termin: "2020-01-01" } });
  const mine = tab(member);
  const asks = async <Result>(label: string, expected: boolean, work: () => Promise<Result>) => {
    const [got] = await heard(work, [mine]);
    assert.equal(partsOf(got).includes("tree"), expected, label);
  };
  const badge = async () => (await bootstrap(member, wid)).dueTasks;
  const none = await badge();
  await asks("an option that is no done word", false, () => change(({ fields }) => ({ fields: fields.map((f) => (f.id === status ? { ...f, options: ["Offen", "Geplant"] } : f)) })));
  await asks("an import without a new option", false, () => command(owner, { action: "rows.import", pageId: base, rows: [{ title: "B", [status]: "Offen" }] }));
  await asks("an import that brings the done option", true, () => command(owner, { action: "rows.import", pageId: base, rows: [{ title: "C", [status]: "Erledigt" }] }));
  assert.equal(await badge(), none + 1);
  await asks("the done option goes", true, () => change(({ fields }) => ({ fields: fields.map((f) => (f.id === status ? { ...f, options: ["Offen"] } : f)) })));
  await asks("the end date of the calendar", true, () => change(({ views }) => ({ views: views.map((v) => ({ ...v, endDateField: "ende" })) })));
  await asks("the name of a view", false, () => change(({ views }) => ({ views: views.map((v) => ({ ...v, name: "Plan" })) })));

  const other = await create({ title: "Quelle", kind: "database" });
  const source = await databaseOf(other);
  await command(owner, { action: "database.update", pageId: other, version: source.version, views: source.views, fields: [source.fields[0], { id: "zustand", name: "Status", type: "select", options: ["Erledigt"] }] });
  const row = createdResult(await command(owner, { action: "row.create", pageId: other, cells: { title: "D", zustand: "Erledigt" } })).id;
  await asks("a moved record that brings the done option", true, () => command(owner, { action: "rows.transfer", pageId: other, targetPageId: base, rowIds: [row], mode: "copy" }));
  const links = await databaseOf(other);
  const fields: Field[] = [...links.fields, { id: "adresse", name: "Adresse", type: "url" }];
  await command(owner, { action: "database.update", pageId: other, version: links.version, views: links.views, fields });
  await command(owner, { action: "row.update", pageId: other, rowId: row, version: 1, cells: { adresse: "https://example.com/" } });
  await asks("a link check that adds its status property", true, () =>
    command(owner, { action: "rows.linkCheck", pageId: other, fieldId: "adresse", rows: [{ id: row, value: "https://example.com/", state: "ok" }], stateField: true }),
  );
  mine.stop();
});
