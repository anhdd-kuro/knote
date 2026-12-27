import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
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
const { searchWorkspace, drainSearchIndex } = await import("../modules/search/search-index");
const { publicHiddenFieldIds } = await import("../modules/shared/field-visibility");
const { removeCellSearch } = await import("../modules/platform/search-store");
const { createdResult } = await import("./helpers/created-result");
const { onPostgres } = await import("./helpers/backend");

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Ana", "ana@example.test");
const ana = { id: uid, name: "Ana", email: "ana@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" } satisfies Identity;
const wid = await createWorkspace(ana.id, "Werkstatt");
const space = (await bootstrap(ana, wid)).spaces[0].id;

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
  assert.deepEqual(await marked("search_dirty", pid), []);
  assert.deepEqual(await marked("ai_embed_dirty", pid), [""]);
  assert.ok(await syncCellSearch(pid));
  assert.equal(await hasEntry(pid, ids[2]), false, "the entries stay as they are");
  await fill(ids[0], { place: "Zebrafink" });
  assert.deepEqual(await find(pid, "zebrafink"), [ids[0]]);
  assert.equal(await hasEntry(pid, ids[2]), false);
  assert.deepEqual(await marked("search_dirty", pid), [ids[0]]);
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

test("a new property that takes the title's place, or is the first one everybody can read: every record anew", async () => {
  const salary: Field = { id: "salary", name: "Gehalt", type: "number", access: { read: "owners" } };
  const reads = (field: Field): Field => ({ ...field, ai: { prompt: "Fasse {Gehalt} zusammen" } });
  const added: Field = { id: "new", name: "Neu", type: "text" };
  const steps: [Field[], Field[]][] = [
    [[TITLE, CODE], [added, TITLE, CODE]],
    [[TITLE, salary], [reads(added), TITLE, salary]],
    [[reads(TITLE), salary, CODE], [reads(TITLE), salary, added, CODE]],
  ];
  for (const [before, after] of steps) {
    const { pid, ids } = await newDatabase(before, [{ title: "Amsel", code: "QX-1" }]);
    await setFields(pid, after);
    assert.deepEqual(await marked("search_dirty", pid), ids, JSON.stringify(after));
    assert.deepEqual(await marked("ai_embed_dirty", pid), ["", ...ids], JSON.stringify(after));
  }
});

test("a save that changes only a view queues nothing for either search", async () => {
  const { pid } = await newDatabase([TITLE, CODE], [{ title: "Amsel", code: "QX-1" }]);
  await setFields(pid, [TITLE, CODE], { views: [{ ...ALL, name: "Neue Ansicht", sorts: [{ field: "code", direction: "asc" }] }] });
  assert.deepEqual(await marked("search_dirty", pid), []);
  assert.deepEqual(await marked("ai_embed_dirty", pid), []);
});

test("a new type, name or ticket prefix alone queues no record, together with a new property every record", async () => {
  const [due, done, tags, ticket]: Field[] = [
    { id: "due", name: "Datum", type: "date" },
    { id: "due", name: "Datum", type: "checkbox" },
    { id: "tags", name: "Marken", type: "multiselect", options: ["a"] },
    { id: "nr", name: "Nr", type: "id", prefix: "AMT" },
  ];
  const added: Field = { id: "new", name: "Neu", type: "text" };
  const steps: [Field, Field][] = [[due, done], [CODE, { ...CODE, name: "Instrument" }], [tags, { ...tags, type: "text" }], [ticket, { ...ticket, prefix: "BUERO" }]];
  for (const [before, after] of steps) {
    const { pid, ids } = await newDatabase([TITLE, before], [{ title: "Amsel" }, { title: "Drossel" }]);
    await setFields(pid, [TITLE, after]);
    assert.deepEqual([await marked("search_dirty", pid), await marked("ai_embed_dirty", pid)], [[], []], after.name);
    await setFields(pid, [TITLE, before]);
    await settle();
    await setFields(pid, [TITLE, after, added]);
    assert.deepEqual(await marked("search_dirty", pid), [...ids].sort(), after.name);
    assert.deepEqual(await marked("ai_embed_dirty", pid), ["", ...ids].sort(), after.name);
  }
});

const listed = (fields: Field[]) => JSON.stringify(fields.map((f) => [f.id, f.access?.read ?? null, f.searchable ?? true]));
const aliases = (fields: Field[]) => fields.find((f) => f.type === "aliases")?.id;
const queuedBefore = (before: Field[], after: Field[]) => {
  const list = listed(before) !== listed(after);
  return { search: list || aliases(before) !== aliases(after), ai: list };
};

test("random changes queue the records as before, except for new properties that people fill in", async () => {
  let seed = 35;
  let next = 0;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = <T>(list: readonly T[]) => list[random(list.length)];
  const filledIn = ["text", "number", "date", "select", "multiselect", "checkbox", "url", "email", "phone", "checklist", "person", "files"] as const;
  const computed = ["formula", "id", "created_at", "updated_by", "aliases", "time"] as const;
  const settingsOf = (type: Field["type"]): Partial<Field> => ({
    type,
    formula: type === "formula" ? pick(["Name", "Name + Feld3", "1 + 1"]) : undefined,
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
      const added: Field = { id: random(6) ? `f${name}` : pick(["left1", "left2"]), name: `Feld${name}`, type: "text", ...settingsOf(random(4) ? pick(filledIn) : pick(computed)), ...(!random(5) && { access: { read: "owners" } }) };
      return fields.toSpliced(place, 0, added);
    }
    if (kind === 5) return fields.filter((f, i) => i !== at || f.id === "title");
    if (kind === 6) return fields.toSpliced(at, 1).toSpliced(place, 0, fields[at]);
    if (kind === 7) return alter(settingsOf(pick([...filledIn, ...computed])));
    if (kind === 8) return alter({ name: `Feld${next++}` });
    if (kind === 9) return alter({ access: random(2) ? { read: "owners" } : undefined });
    if (kind === 10) return alter({ searchable: random(2) ? false : undefined });
    return fields;
  };
  const seen = { all: 0, none: 0, added: 0, refused: 0 };
  const changes = onPostgres ? 600 : 3000;
  let made = await newDatabase([TITLE, CODE, AMOUNT], [{ title: "Amsel" }, { title: "Drossel", code: "QX", amount: 7, left1: "Rest", left2: "3" }]);
  for (let i = 0; i < changes; i++) {
    if (i % 25 === 0) made = await newDatabase([TITLE, CODE, AMOUNT], [{ title: "Amsel" }, { title: "Drossel", code: "QX", amount: 7, left1: "Rest", left2: "3" }]);
    const { pid, ids } = made;
    await run("DELETE FROM search_dirty");
    await run("DELETE FROM ai_embed_dirty");
    const before = (await database(pid)).fields;
    const holds = JSON.parse((await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", ids[1]))!.cells);
    let wanted = change(before);
    if (!random(4)) wanted = change(wanted);
    try {
      await setFields(pid, wanted);
    } catch (error) {
      assert.equal((error as { status?: number }).status, 400, String(error));
      seen.refused++;
      continue;
    }
    const after = (await database(pid)).fields;
    const old = new Set(before.map((f) => f.id));
    const added = after.filter((f) => !old.has(f.id));
    const readable = (fields: Field[]) => {
      const hidden = publicHiddenFieldIds(fields);
      return fields.map((f) => f.id).filter((id) => !hidden.has(id));
    };
    const main = queuedBefore(before, after);
    const onlyAdded =
      main.ai &&
      added.every((f) => filledIn.some((type) => type === f.type) && !(f.id in holds)) &&
      isDeepStrictEqual(after.filter((f) => old.has(f.id)), before) &&
      isDeepStrictEqual(readable(after).filter((id) => old.has(id)), readable(before)) &&
      after[0].id === before[0].id &&
      readable(after)[0] === readable(before)[0];
    const about = JSON.stringify({ i, before, after });
    assert.equal((await marked("search_dirty", pid)).includes(ids[0]), main.search && !onlyAdded, about);
    const ai = await marked("ai_embed_dirty", pid);
    assert.equal(ai.includes(ids[0]), main.ai && !onlyAdded, about);
    assert.equal(ai.includes(""), main.ai, about);
    seen[onlyAdded ? "added" : main.search ? "all" : "none"]++;
  }
  assert.ok(seen.all > changes / 6 && seen.none > changes / 10 && seen.added > changes / 10 && seen.refused < changes / 5, JSON.stringify(seen));
});

test("a cell is edited while a property leaves the search and every record is queued: no deadlock", { skip: !onPostgres && "SQLite has one writer at a time" }, async () => {
  const { pid, ids } = await newDatabase([TITLE, CODE], [{ title: "Amsel", code: "Wiedehopf" }, { title: "Drossel" }]);
  const row = (await rows(pid)).find((r) => r.id === ids[1])!;
  let begin = () => {};
  const edited = new Promise<void>((done) => (begin = done)).then(() =>
    command(ana, { action: "row.update", pageId: pid, rowId: row.id, version: row.version, cells: { title: "Singdrossel" } }),
  );
  const db = connection();
  const original = db.run;
  let waited = false;
  db.run = async function (sql: string, ...params: Param[]) {
    const result = await original(sql, ...params);
    if (!waited && sql.includes("SELECT page_id,id FROM rows")) {
      begin();
      for (const end = Date.now() + 5000; !waited && Date.now() < end; )
        waited = !!(await one("SELECT 1 AS x FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))"));
    }
    return result;
  };
  try {
    const results = await Promise.allSettled([setFields(pid, [TITLE, { ...CODE, searchable: false }]), edited]);
    assert.deepEqual(results.map((r) => (r.status === "rejected" ? String(r.reason) : r.status)), ["fulfilled", "fulfilled"]);
  } finally {
    db.run = original;
  }
  assert.ok(waited, "the edit waited for the save");
  assert.deepEqual(await everywhere("Wiedehopf"), []);
  assert.deepEqual(await everywhere("Singdrossel"), [ids[1]]);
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
  assert.deepEqual(await marked("search_dirty", pid), []);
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

test("all entries are removed while single records are written: no deadlock, nothing stays", { skip: !onPostgres && "SQLite has one writer at a time" }, async () => {
  for (const isNew of [false, true]) {
    const { pid, ids } = await newDatabase([TITLE], [{ title: "Amsel" }, { title: "Drossel" }]);
    if (isNew) await run("INSERT INTO rows(id,page_id,cells,position,created_by,number) VALUES(?,?,?,?,?,?)", id(), pid, JSON.stringify({ title: "Fink" }), 2, ana.id, 3);
    else await fill(ids[0], { title: "Amselhahn" });
    let begin = () => {};
    const removed = new Promise<void>((done) => (begin = done)).then(() => removeCellSearch([pid]));
    const db = connection();
    const original = db.run;
    let waited = false;
    db.run = async function (sql: string, ...params: Param[]) {
      const result = await original(sql, ...params);
      if (!waited && sql.startsWith("UPDATE cell_search")) {
        begin();
        for (const end = Date.now() + 5000; !waited && Date.now() < end; )
          waited = !!(await one("SELECT 1 AS x FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))"));
      }
      return result;
    };
    try {
      const results = await Promise.allSettled([syncCellSearch(pid), removed]);
      assert.deepEqual(results.map((r) => (r.status === "rejected" ? String(r.reason) : r.status)), ["fulfilled", "fulfilled"]);
    } finally {
      db.run = original;
    }
    assert.ok(waited, "the removal waited for the writer");
    assert.deepEqual(await all("SELECT row_id FROM cell_search WHERE page_id=?", pid), []);
    assert.deepEqual(await find(pid, isNew ? "fink" : "amselhahn"), isNew ? [(await rows(pid))[2].id] : [ids[0]]);
  }
});
