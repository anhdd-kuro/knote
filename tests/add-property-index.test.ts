import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Param } from "../modules/platform/db-driver/types";
import type { Field, Identity, Page, Row, View } from "../modules/shared/types";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-add-property-"));
const { id, run, one, all, database: connection } = await import("../modules/platform/db");
const { bootstrap, command, database, rows } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { queryRows } = await import("../modules/database-model/database");
const { queryDatabaseRows } = await import("../modules/databases/database-query");
const { syncCellSearch } = await import("../modules/databases/cell-search");
const { searchWorkspace, drainSearchIndex, processSearchIndex } = await import("../modules/search/search-index");
const { removeCellSearch } = await import("../modules/platform/search-store");
const { createdResult } = await import("./helpers/created-result");
const { HttpError } = await import("../modules/platform/http-error");
const { PROTECTED_LOCKED } = await import("../modules/workspaces/page-lock-check");
const { onPostgres } = await import("./helpers/backend");

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Ana", "ana@example.test");
const ana = { id: uid, name: "Ana", email: "ana@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" } satisfies Identity;
const wid = await createWorkspace(ana.id, "Werkstatt");
const space = (await bootstrap(ana, wid)).spaces[0].id;
const member = async (role: "editor" | "viewer") => {
  const reader = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", reader, reader, role, `${role}@example.test`);
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, reader, role);
  return { ...ana, id: reader, name: role, email: `${role}@example.test` } satisfies Identity;
};
const readers = { owner: ana, editor: await member("editor"), viewer: await member("viewer") };

const TITLE: Field = { id: "title", name: "Name", type: "text" };
const CODE: Field = { id: "code", name: "Code", type: "text" };
const AMOUNT: Field = { id: "amount", name: "Betrag", type: "number" };
const ALL: View = { id: "all", name: "Alle", type: "table", filters: [], sorts: [] };

async function newDatabase(fields: Field[], records: Row["cells"][]) {
  const pid = createdResult(await command(ana, { action: "page.create", workspaceId: wid, spaceId: space, title: "Lager", kind: "database" })).id;
  await run("UPDATE databases SET fields=?,views=? WHERE page_id=?", JSON.stringify(fields), JSON.stringify([ALL]), pid);
  const ids: string[] = [];
  for (const [i, cells] of records.entries()) {
    ids.push(id());
    await run("INSERT INTO rows(id,page_id,cells,position,created_by,number) VALUES(?,?,?,?,?,?)", ids[i], pid, JSON.stringify(cells), i, ana.id, i + 1);
  }
  await syncCellSearch(pid);
  await settle();
  return { pid, ids };
}
async function settle() {
  await drainSearchIndex();
  await run("DELETE FROM ai_embed_dirty");
}
async function setFields(pid: string, fields: Field[], extra: { restoreValues?: boolean; views?: View[] } = {}) {
  const d = await database(pid);
  await command(ana, { action: "database.update", pageId: pid, version: d.version, views: d.views, fields, ...extra });
}
const fill = async (rowId: string, cells: Row["cells"]) => {
  const row = (await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", rowId))!;
  await run("UPDATE rows SET cells=? WHERE id=?", JSON.stringify({ ...JSON.parse(row.cells), ...cells }), rowId);
};
async function find(pid: string, query: string) {
  const { fields } = await database(pid);
  const page = (await one<Page>("SELECT * FROM pages WHERE id=?", pid))!;
  const got = (await queryDatabaseRows(ana, page, fields, ALL, { query })).rows.map((r) => r.id);
  assert.deepEqual(got, queryRows(await rows(pid), fields, ALL, query).map((r) => r.id), `"${query}" finds what queryRows() finds`);
  return got;
}
const forget = async (pid: string, rowId: string) => {
  await run("DELETE FROM cell_search WHERE page_id=? AND row_id=?", pid, rowId);
};
const hasEntry = async (pid: string, rowId: string) => !!(await one("SELECT 1 AS x FROM cell_search WHERE page_id=? AND row_id=?", pid, rowId));
const marked = async (table: "search_dirty" | "ai_embed_dirty", pid: string) =>
  (await all<{ row_id: string }>(`SELECT row_id FROM ${table} WHERE page_id=?`, pid)).map((r) => r.row_id).sort();
const everywhere = async (query: string) => (await searchWorkspace(ana, wid, query)).map((h) => h.rowId);

test("a new property without values: no record is written anew, and what is filled in later is found", async () => {
  const { pid, ids } = await newDatabase([TITLE, CODE], [{ title: "Amsel", code: "QX-1" }, { title: "Drossel", code: "QX-2" }, { title: "Fink", code: "QX-3" }]);
  await forget(pid, ids[2]);
  await setFields(pid, [TITLE, CODE, { id: "place", name: "Ort", type: "text" }]);
  assert.ok(await syncCellSearch(pid));
  assert.equal(await hasEntry(pid, ids[2]), false, "the entries stay as they are");
  await fill(ids[0], { place: "Zebrafink" });
  assert.deepEqual(await find(pid, "zebrafink"), [ids[0]]);
  assert.equal(await hasEntry(pid, ids[2]), false);
  assert.deepEqual(await everywhere("Zebrafink"), [ids[0]]);
});

test("filled in before the first search after it: the change is applied, the rest stays", async () => {
  const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }, { title: "Drossel" }]);
  await forget(pid, ids[1]);
  await setFields(pid, [TITLE, CODE]);
  await fill(ids[0], { code: "Mauersegler" });
  assert.deepEqual(await find(pid, "mauersegler"), [ids[0]]);
  assert.equal(await hasEntry(pid, ids[1]), false);
});

test("a record already holds a value under the new property's id: every record anew", async () => {
  const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel", left: "Altwert" }, { title: "Drossel" }]);
  assert.deepEqual(await find(pid, "altwert"), []);
  await setFields(pid, [TITLE, { id: "left", name: "Rest", type: "text" }]);
  assert.deepEqual(await marked("search_dirty", pid), [...ids].sort());
  assert.deepEqual(await marked("ai_embed_dirty", pid), ["", ...ids].sort());
  assert.deepEqual(await find(pid, "altwert"), [ids[0]]);
  assert.deepEqual(await everywhere("Altwert"), [ids[0]]);
});

for (const [notation, stored] of [
  ["a space after the key", '{"title":"Amsel","left" : "Altwert"}'],
  ["an escape in the key", String.raw`{"title":"Amsel","le\u0066t":"Altwert"}`],
])
  test(`a record already holds a value, stored with ${notation}: every record anew`, async () => {
    const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }, { title: "Drossel" }]);
    await run("UPDATE rows SET cells=? WHERE id=?", stored, ids[0]);
    assert.deepEqual(await find(pid, "altwert"), []);
    await setFields(pid, [TITLE, { id: "left", name: "Rest", type: "text" }]);
    assert.deepEqual(await find(pid, "altwert"), [ids[0]]);
  });

test("so many new properties, or such an id, that the records cannot be narrowed down: every record anew", async () => {
  const many = Array.from({ length: 51 }, (_, i): Field => ({ id: `n${i}`, name: `Neu ${i}`, type: "text" }));
  for (const added of [many, [{ id: "straße", name: "Straße", type: "text" } satisfies Field]]) {
    const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }, { title: "Drossel" }]);
    await forget(pid, ids[1]);
    await setFields(pid, [TITLE, ...added]);
    assert.deepEqual(await find(pid, "drossel"), [ids[1]]);
    assert.equal(await hasEntry(pid, ids[1]), true);
  }
});

test("a formula that reads the new property by its name: every record anew", async () => {
  const label: Field = { id: "label", name: "Etikett", type: "formula", formula: 'Name + "-" + Regal' };
  const { pid, ids } = await newDatabase([TITLE, label], [{ title: "Amsel" }, { title: "Drossel" }]);
  await find(pid, "amsel");
  await forget(pid, ids[1]);
  await setFields(pid, [TITLE, label, { id: "shelf", name: "Regal", type: "text" }]);
  await find(pid, "amsel-");
  assert.equal(await hasEntry(pid, ids[1]), true);
  await fill(ids[0], { shelf: "Nord" });
  assert.deepEqual(await find(pid, "amsel-nord"), [ids[0]]);
});

test("properties that have a text without being filled in, and removed or changed ones: every record anew", async () => {
  const { pid, ids } = await newDatabase([TITLE, CODE, AMOUNT], [{ title: "Amsel", code: "QX-1", amount: 7 }, { title: "Drossel", code: "QX-2" }]);
  const steps: [string, Field[], string, string[]][] = [
    ["formula", [TITLE, CODE, AMOUNT, { id: "f", name: "Formel", type: "formula", formula: "Betrag * 1000" }], "7000", [ids[0]]],
    ["formula changed", [TITLE, CODE, AMOUNT, { id: "f", name: "Formel", type: "formula", formula: "Betrag * 3000" }], "21000", [ids[0]]],
    ["ticket number", [TITLE, CODE, AMOUNT, { id: "nr", name: "Nr", type: "id", prefix: "KD" }], "kd-2", [ids[1]]],
    ["ticket prefix", [TITLE, CODE, AMOUNT, { id: "nr", name: "Nr", type: "id", prefix: "XY" }], "xy-2", [ids[1]]],
    ["removed", [TITLE, AMOUNT], "qx-1", []],
  ];
  for (const [what, fields, query, expected] of steps) {
    await forget(pid, ids[1]);
    await setFields(pid, fields);
    assert.deepEqual(await find(pid, query), expected, what);
    assert.equal(await hasEntry(pid, ids[1]), true, what);
  }
});

test("a new restricted property hides what is derived from it from the search over everything", async () => {
  const summary: Field = { id: "summary", name: "Zusammenfassung", type: "text", ai: { prompt: "Fasse {Gehalt} zusammen" } };
  const { pid, ids } = await newDatabase([TITLE, summary], [{ title: "Amsel", summary: "Spitzenverdienst" }]);
  assert.deepEqual(await everywhere("Spitzenverdienst"), ids);
  await setFields(pid, [TITLE, summary, { id: "salary", name: "Gehalt", type: "number", access: { read: "owners" } }]);
  assert.deepEqual(await marked("search_dirty", pid), ids);
  assert.deepEqual(await marked("ai_embed_dirty", pid), ["", ...ids]);
  assert.deepEqual(await everywhere("Spitzenverdienst"), []);
});

test("an AI property comes to depend on a restricted one, then an empty property is added: what each reader finds", async () => {
  const salary: Field = { id: "salary", name: "Gehalt", type: "number" };
  const restricted: Field = { ...salary, access: { read: "owners" } };
  const summary: Field = { id: "summary", name: "Zusammenfassung", type: "text", ai: { prompt: "Fasse {Gehalt} zusammen" } };
  const other: Field = { ...summary, ai: { prompt: "Fasse {Name} zusammen" } };
  const cases: { before: Field[]; after: Field[]; everywhereBetween: boolean }[] = [
    { before: [TITLE, restricted, other], after: [TITLE, restricted, summary], everywhereBetween: true },
    { before: [TITLE, salary, summary], after: [TITLE, restricted, summary], everywhereBetween: false },
  ];
  for (const { before, after, everywhereBetween } of cases) {
    const { pid, ids } = await newDatabase(before, [{ title: "Amsel", salary: 7, summary: "Jahresgehalt" }, { title: "Drossel" }]);
    const page = (await one<Page>("SELECT * FROM pages WHERE id=?", pid))!;
    const found = async () => {
      const { fields } = await database(pid);
      const out: Record<string, [string[], (string | undefined)[]]> = {};
      for (const [role, reader] of Object.entries(readers))
        out[role] = [
          (await queryDatabaseRows(reader, page, fields, ALL, { query: "jahresgehalt" })).rows.map((r) => r.id),
          (await searchWorkspace(reader, wid, "Jahresgehalt")).filter((h) => h.id === pid).map((h) => h.rowId),
        ];
      return out;
    };
    const hit = [ids[0]];
    assert.deepEqual(await found(), { owner: [hit, hit], editor: [hit, hit], viewer: [hit, hit] });
    await setFields(pid, after);
    const between = everywhereBetween ? hit : [];
    assert.deepEqual(await found(), { owner: [hit, between], editor: [[], between], viewer: [[], between] });
    await setFields(pid, [...after, CODE]);
    assert.deepEqual(await found(), { owner: [hit, []], editor: [[], []], viewer: [[], []] });
  }
});

test("after a property is added, both searches hold what they hold when built from nothing", async () => {
  const label: Field = { id: "label", name: "Etikett", type: "formula", formula: 'Name + "-" + Code' };
  const ticket: Field = { id: "nr", name: "Nr", type: "id", prefix: "BAU" };
  const secret: Field = { id: "secret", name: "Geheim", type: "text", access: { read: "owners" } };
  const base = [TITLE, CODE, AMOUNT, label, ticket, secret];
  const cells = [{ title: "Amsel", code: "**QX** 1", amount: 7.5, secret: "Tresor" }, { title: "Drossel Ünal", code: "" }, { title: "Fink", left: "Altwert" }, {}];
  const added: Field[] = [
    ...(["text", "number", "date", "checkbox", "url", "email", "phone", "checklist", "person", "files", "created_at", "aliases"] as const).map((type): Field => ({ id: "new", name: "Neu", type })),
    { id: "new", name: "Neu", type: "select", options: ["a"] },
    { id: "new", name: "Neu", type: "multiselect", options: ["a"] },
    { id: "new", name: "Neu", type: "text", access: { read: "owners" } },
    { id: "new", name: "Neu", type: "text", searchable: false },
    { id: "new", name: "Neu", type: "formula", formula: 'Code + "/" + Name' },
    { id: "left", name: "Rest", type: "text" },
  ];
  for (const field of added)
    for (const place of [1, base.length]) {
      const { pid, ids } = await newDatabase(base, cells);
      await setFields(pid, base.toSpliced(place, 0, field));
      await fill(ids[1], { code: "Nachtrag" });
      const held = async () => {
        await syncCellSearch(pid);
        await drainSearchIndex();
        return [
          await entriesOf(pid),
          JSON.parse((await stateOf(pid))!),
          await all("SELECT row_id,title,body FROM search_index WHERE page_id=? AND row_id<>'' ORDER BY row_id", pid),
        ];
      };
      const now = await held();
      await run("DELETE FROM cell_search WHERE page_id=?", pid);
      await run("DELETE FROM search_index WHERE page_id=?", pid);
      await run("INSERT INTO search_dirty(page_id,row_id) SELECT page_id,id FROM rows WHERE page_id=? ON CONFLICT DO NOTHING", pid);
      const fresh = await held();
      assert.deepEqual(now, fresh, JSON.stringify({ field, place }));
      assert.equal((fresh[0] as []).length, cells.length);
      assert.ok((fresh[2] as []).length >= 3);
    }
});

const listed = (fields: Field[]) => JSON.stringify(fields.map((f) => [f.id, f.access?.read ?? null, f.searchable ?? true]));
const entriesOf = async (pid: string) =>
  (await all<{ row_id: string; fields: string; text: string }>("SELECT row_id,fields,text FROM cell_search WHERE page_id=? AND row_id<>'' ORDER BY row_id", pid)).map((e) => {
    const texts = e.text.split("\u0001");
    return [e.row_id, Object.fromEntries((JSON.parse(e.fields) as string[]).map((field, i) => [field, texts[i]]))];
  });
const aliases = (fields: Field[]) => fields.find((f) => f.type === "aliases")?.id;

test("random changes queue the records by the same rule as before, and the database's search finds what queryRows() finds", async () => {
  let seed = 35;
  let next = 0;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = <T>(list: readonly T[]) => list[random(list.length)];
  const types = ["text", "number", "date", "select", "multiselect", "checkbox", "url", "email", "phone", "checklist", "person", "files", "formula", "id", "created_at", "updated_by", "aliases", "time"] as const;
  const settingsOf = (type: Field["type"]): Partial<Field> => ({
    type,
    formula: type === "formula" ? pick(["Name", `Name + "-" + Feld${next + random(3)}`, "1 + 1"]) : undefined,
    prefix: type === "id" ? `K${next++}` : undefined,
    options: type === "select" || type === "multiselect" ? ["a", "b"] : undefined,
    ai: type === "text" && !random(3) ? { prompt: `Fasse {Feld${random(20)}} zusammen` } : undefined,
  });
  const change = (fields: Field[]): Field[] => {
    const at = random(fields.length);
    const place = random(3) ? fields.length : random(fields.length + 1);
    const alter = (changed: Partial<Field>) => fields.map((f, i) => (i === at && f.id !== "title" ? { ...f, ...changed } : f));
    const kind = random(12);
    if (kind < 5) {
      const name = next++;
      const added: Field = { id: random(6) ? `f${name}` : pick(["left1", "left2"]), name: `Feld${name}`, type: "text", ...settingsOf(pick(types)), ...(!random(5) && { access: { read: "owners" } }) };
      return fields.toSpliced(place, 0, added);
    }
    if (kind === 5) return fields.filter((f, i) => i !== at || f.id === "title");
    if (kind === 6) return fields.toSpliced(at, 1).toSpliced(place, 0, fields[at]);
    if (kind === 7) return alter(settingsOf(pick(types)));
    if (kind === 8) return alter({ name: `Feld${next++}` });
    if (kind === 9) return alter({ access: random(2) ? { read: "owners" } : undefined });
    if (kind === 10) return alter({ searchable: random(2) ? false : undefined });
    return fields;
  };
  const seen = { queued: 0, none: 0, kept: 0, refused: 0 };
  const changes = onPostgres ? 200 : 600;
  let made = { pid: "", ids: [""] };
  for (let i = 0; i < changes; i++) {
    if (i % 25 === 0) made = await newDatabase([TITLE, CODE, AMOUNT], [{ title: "Amsel" }, { title: "Drossel", code: "QX", amount: 7, left1: "Rest", left2: "3" }, { title: "Fink" }]);
    const { pid, ids } = made;
    const before = (await database(pid)).fields;
    if (!random(3)) await fill(ids[2], { [pick(before).id]: `Wort${random(5)}` });
    await run("DELETE FROM search_dirty");
    await run("DELETE FROM ai_embed_dirty");
    await run("INSERT INTO cell_search(page_id,row_id,fields,text) VALUES(?,?,?,?)", pid, "witness", "[]", "");
    try {
      await setFields(pid, random(4) ? change(before) : change(change(before)));
    } catch (error) {
      assert.equal((error as { status?: number }).status, 400, String(error));
      seen.refused++;
    }
    const after = (await database(pid)).fields;
    const about = JSON.stringify({ i, before, after });
    const list = listed(before) !== listed(after);
    const [search, ai] = [await marked("search_dirty", pid), await marked("ai_embed_dirty", pid)];
    assert.equal(search.includes(ids[0]), list || aliases(before) !== aliases(after), about);
    assert.deepEqual([ai.includes(ids[0]), ai.includes("")], [list, list], about);
    seen[list ? "queued" : "none"]++;
    for (const query of ["amsel", `wort${random(5)}`, pick(["qx", "rest", "7", "2"])]) await find(pid, query);
    if (list && (await hasEntry(pid, "witness"))) seen.kept++;
    await forget(pid, "witness");
    const entries = await entriesOf(pid);
    await run("DELETE FROM cell_search WHERE page_id=?", pid);
    await syncCellSearch(pid);
    assert.deepEqual(entries, await entriesOf(pid), about);
  }
  assert.ok(seen.queued > changes / 3 && seen.none > changes / 10 && seen.kept > changes / 10 && seen.refused < changes / 5, JSON.stringify(seen));
});

const needsPostgres = { skip: !onPostgres && "SQLite has one writer at a time" };
async function bothSucceed<A, B>(first: () => Promise<A>, pauseAfter: (sql: string, params: Param[]) => boolean, second: () => Promise<B>, secondEnds = "fulfilled") {
  let begin = () => {};
  const other = new Promise<void>((done) => (begin = done)).then(second);
  const db = connection();
  const original = db.run;
  let [paused, waited] = [false, false];
  db.run = async function (sql: string, ...params: Param[]) {
    const result = await original(sql, ...params);
    if (!paused && pauseAfter(sql, params)) {
      paused = true;
      begin();
      for (const end = Date.now() + 5000; !waited && Date.now() < end; )
        waited = !!(await one("SELECT 1 AS x FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))"));
    }
    return result;
  };
  try {
    const results = await Promise.allSettled([first().finally(() => begin()), other]);
    assert.deepEqual(results.map((r) => (r.status === "rejected" ? (r.reason instanceof HttpError ? `${r.reason.status} ${r.reason.message}` : String(r.reason)) : r.status)), ["fulfilled", secondEnds]);
  } finally {
    db.run = original;
  }
  assert.ok(waited, "the second one waited for the first");
}

test("a cell is edited while a property leaves the search and every record is queued: no deadlock", needsPostgres, async () => {
  const { pid, ids } = await newDatabase([TITLE, CODE], [{ title: "Amsel", code: "Wiedehopf" }, { title: "Drossel" }]);
  const row = (await rows(pid)).find((r) => r.id === ids[1])!;
  await bothSucceed(
    () => setFields(pid, [TITLE, { ...CODE, searchable: false }]),
    (sql) => sql.includes("SELECT page_id,id FROM rows"),
    () => command(ana, { action: "row.update", pageId: pid, rowId: row.id, version: row.version, cells: { title: "Singdrossel" } }),
  );
  assert.deepEqual(await everywhere("Wiedehopf"), []);
  assert.deepEqual(await everywhere("Singdrossel"), [ids[1]]);
});

test("a property is added while a page above the database is protected: no deadlock, and it is refused", needsPostgres, async () => {
  const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }]);
  const parent = createdResult(await command(ana, { action: "page.create", workspaceId: wid, spaceId: space, title: "Oben", kind: "document" })).id;
  await run("UPDATE pages SET parent_id=? WHERE id=?", parent, pid);
  await run("INSERT INTO space_protection(space_id,hash,set_by,set_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING", space, "x", ana.id, 0);
  await settle();
  const d = await database(pid);
  await bothSucceed(
    () => command(ana, { action: "protection.page", pageId: parent, protected: true }),
    (sql) => sql.includes("INSERT INTO search_dirty SELECT page_id,id FROM rows"),
    () => setFields(pid, [...d.fields, CODE]),
    // Protected while it waited: the right is asked for again, nothing is saved.
    `423 ${PROTECTED_LOCKED}`,
  );
  assert.deepEqual(await database(pid), d);
  // The protection's own entry; the refused save queues no record.
  assert.deepEqual(await marked("ai_embed_dirty", pid), [""]);
  assert.deepEqual(await everywhere("Amsel").then((found) => found.filter((row) => row === ids[0])), []);
});

test("a property is added while the search worker takes a record and a file of the database: no deadlock", needsPostgres, async () => {
  const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }]);
  for (const key of [ids[0], "f:zz"]) await run("INSERT INTO search_dirty(page_id,row_id) VALUES(?,?)", pid, key);
  await bothSucceed(
    () => processSearchIndex(),
    (sql, params) => sql.includes("DELETE FROM search_index") && params.includes("f:zz"),
    () => setFields(pid, [TITLE, CODE]),
  );
  assert.deepEqual(await marked("search_dirty", pid), ids);
  assert.deepEqual(await marked("ai_embed_dirty", pid), ["", ...ids]);
});

test("a removed property that comes back with its values is found again", async () => {
  const { pid, ids } = await newDatabase([TITLE, CODE], [{ title: "Amsel", code: "Wendehals" }, { title: "Drossel" }]);
  await setFields(pid, [TITLE]);
  assert.deepEqual(await find(pid, "wendehals"), []);
  assert.deepEqual(await everywhere("Wendehals"), []);
  await setFields(pid, [TITLE, CODE], { restoreValues: true });
  assert.deepEqual(await marked("search_dirty", pid), [...ids].sort());
  assert.deepEqual(await find(pid, "wendehals"), [ids[0]]);
  assert.deepEqual(await everywhere("Wendehals"), [ids[0]]);
});

test("a default value of the new property goes into new records only, and is found there", async () => {
  const { pid } = await newDatabase([TITLE], [{ title: "Amsel" }]);
  await setFields(pid, [TITLE, { id: "state", name: "Zustand", type: "select", options: ["Nestling"], defaultValue: { kind: "value", value: "Nestling" } }]);
  assert.deepEqual(await find(pid, "nestling"), []);
  const added = createdResult(await command(ana, { action: "row.create", pageId: pid, cells: { title: "Drossel" } })).id;
  assert.deepEqual(await find(pid, "nestling"), [added]);
});

async function afterStateRead(other: () => Promise<void>, act: () => Promise<void>) {
  const db = connection();
  const original = db.one;
  let ran = false;
  db.one = async function <T>(sql: string, ...params: Param[]) {
    const row = await original<T>(sql, ...params);
    if (!ran && /FROM cell_search/.test(sql) && /AS text|SELECT text/.test(sql)) {
      ran = true;
      await other();
    }
    return row;
  };
  try {
    await act();
  } finally {
    db.one = original;
  }
  assert.ok(ran, "the other process had its turn");
}
const stateOf = async (pid: string) => (await one<{ text: string }>("SELECT text FROM cell_search WHERE page_id=? AND row_id=''", pid))?.text;

test("a record with a leftover value is edited while the entries are checked: its value is found", async () => {
  const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel", left: "Altwert" }, { title: "Drossel" }]);
  await setFields(pid, [TITLE, { id: "left", name: "Rest", type: "text" }]);
  await afterStateRead(() => fill(ids[0], { title: "Amselhahn" }), async () => {
    assert.deepEqual(await find(pid, "altwert"), [ids[0]]);
  });
  assert.deepEqual(await find(pid, "amselhahn"), [ids[0]]);
});

test("another process starts to write the entries anew: nothing is published over it", async () => {
  for (const added of [[CODE], []]) {
    const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }, { title: "Drossel" }]);
    if (added.length) await setFields(pid, [TITLE, ...added]);
    await fill(ids[0], { title: "Amselhahn" });
    await afterStateRead(
      async () => {
        await run("DELETE FROM cell_search WHERE page_id=?", pid);
      },
      async () => {
        assert.deepEqual(await find(pid, "drossel"), [ids[1]]);
      },
    );
    assert.deepEqual(await find(pid, "amselhahn"), [ids[0]]);
  }
});

test("another process was faster with the same change: its entries stay, no second rebuild", async () => {
  const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }, { title: "Drossel" }]);
  const before = (await stateOf(pid))!;
  await setFields(pid, [TITLE, CODE]);
  await syncCellSearch(pid);
  const after = (await stateOf(pid))!;
  assert.notEqual(after, before);
  const store = (text: string) => run("UPDATE cell_search SET text=? WHERE page_id=? AND row_id=''", text, pid);
  await store(before);
  await forget(pid, ids[1]);
  await afterStateRead(async () => {
    await store(after);
  }, async () => {
    await syncCellSearch(pid);
  });
  assert.equal(await hasEntry(pid, ids[1]), false);
  assert.equal(await stateOf(pid), after);
});

test("all entries are removed while single records are written: no deadlock, nothing stays", needsPostgres, async () => {
  for (const isNew of [false, true]) {
    const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }, { title: "Drossel" }]);
    if (isNew) await run("INSERT INTO rows(id,page_id,cells,position,created_by,number) VALUES(?,?,?,?,?,?)", id(), pid, JSON.stringify({ title: "Fink" }), 2, ana.id, 3);
    else await fill(ids[0], { title: "Amselhahn" });
    await bothSucceed(() => syncCellSearch(pid), (sql) => sql.startsWith("UPDATE cell_search"), () => removeCellSearch([pid]));
    assert.deepEqual(await all("SELECT row_id FROM cell_search WHERE page_id=?", pid), []);
    assert.deepEqual(await find(pid, isNew ? "fink" : "amselhahn"), isNew ? [(await rows(pid))[2].id] : [ids[0]]);
  }
});
