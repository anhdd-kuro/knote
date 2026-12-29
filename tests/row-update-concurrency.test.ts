import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createdResult } from "./helpers/created-result";
import type { Identity } from "../modules/shared/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-row-update-"));
const { id, one, run, transaction } = await import("../modules/platform/db");
const { bootstrap, command, database } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { enterContentLocale } = await import("../modules/platform/content-locale");
const postgres = !!process.env.DATABASE_URL;
enterContentLocale("de");

async function person(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@test.invalid`);
  return { id: uid, name, email: `${name.toLowerCase()}@test.invalid`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
async function tasks(owner: Identity, titles: string[]) {
  const wid = await createWorkspace(owner.id, "Edits");
  const boot = await bootstrap(owner, wid);
  const pageId = createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: boot.spaces[0].id, title: "Tasks", kind: "database" })).id;
  const rows: string[] = [];
  for (const title of titles) rows.push(createdResult(await command(owner, { action: "row.create", pageId, cells: { title } })).id);
  return { wid, pageId, rows };
}
async function stored(rowId: string) {
  const row = await one<{ cells: string; version: number }>("SELECT cells,version FROM rows WHERE id=?", rowId);
  assert.ok(row);
  return { cells: JSON.parse(row.cells), version: row.version };
}
const editor = async (wid: string, name: string) => {
  const who = await person(name);
  await run("INSERT INTO members VALUES(?,?,?)", wid, who.id, "editor");
  return who;
};
const backendPid = async () => (postgres ? (await one<{ pid: number }>("SELECT pg_backend_pid() AS pid"))!.pid : 0);
async function untilBlockedBy(pid: number) {
  const giveUp = Date.now() + 20_000;
  while (!(await one("SELECT 1 AS waits FROM pg_stat_activity WHERE ?=ANY(pg_blocking_pids(pid)) LIMIT 1", pid)))
    if (Date.now() > giveUp) throw new Error("the second edit never waited for the first");
}
type Step = () => ReturnType<typeof command>;

async function whileHeld(owner: Identity, before: Step, other: Step, after?: Step) {
  const written = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  const first = transaction(async () => {
    await before();
    written.resolve(await backendPid());
    await release.promise;
    await after?.();
  }, owner);
  const holder = await Promise.race([written.promise, first.then(() => 0)]);
  const second = other();
  const both = Promise.allSettled([first, second]);
  try {
    if (postgres) await untilBlockedBy(holder);
  } finally {
    release.resolve();
  }
  return (await both).map((r) => (r.status === "rejected" ? String(r.reason) : "saved"));
}

test("two edits of different properties of one record at the same moment both stay", async () => {
  const owner = await person("Owner");
  const { wid, pageId, rows } = await tasks(owner, ["Alpha"]);
  const colleague = await editor(wid, "Editor");
  const rowId = rows[0];
  const outcome = await whileHeld(
    owner,
    () => command(owner, { action: "row.update", pageId, rowId, version: 1, base: { title: "Alpha" }, cells: { title: "Beta" } }, true),
    () => command(colleague, { action: "row.update", pageId, rowId, version: 1, base: { priority: null }, cells: { priority: "Hoch" } }),
  );
  assert.deepEqual(outcome, ["saved", "saved"]);
  const { cells, version } = await stored(rowId);
  assert.equal(cells.title, "Beta");
  assert.equal(cells.priority, "Hoch");
  assert.equal(version, 3);
});

test("two edits of the same property at the same moment: the second is refused", async () => {
  const owner = await person("Owner2");
  const { wid, pageId, rows } = await tasks(owner, ["Alpha"]);
  const colleague = await editor(wid, "Editor2");
  const rowId = rows[0];
  const edit = (title: string) => ({ action: "row.update", pageId, rowId, version: 1, base: { title: "Alpha" }, cells: { title } });
  const outcome = await whileHeld(
    owner,
    () => command(owner, edit("Beta"), true),
    () => command(colleague, edit("Gamma")),
  );
  assert.equal(outcome[0], "saved");
  assert.match(outcome[1], /Datensatz wurde geändert/);
  assert.equal((await stored(rowId)).cells.title, "Beta");
});

test("an edit that creates a tag does not block a transaction that holds the database and then edits the record", async () => {
  const owner = await person("Owner3");
  const { wid, pageId, rows } = await tasks(owner, ["Alpha", "Beta"]);
  const colleague = await editor(wid, "Editor3");
  const { fields, views, version } = await database(pageId);
  await command(owner, { action: "database.update", pageId, version, views, fields: [...fields, { id: "topics", name: "Topics", type: "multiselect", options: [], tagOptions: true }] });
  const databaseVersion = (await database(pageId)).version;
  const outcome = await whileHeld(
    owner,
    () => command(owner, { action: "row.update", pageId, databaseVersion, rowId: rows[0], version: 1, cells: { title: "Alpha 2" } }, true),
    () => command(colleague, { action: "row.update", pageId, rowId: rows[1], version: 1, base: { topics: null }, cells: { topics: ["Neu"] } }),
    () => command(owner, { action: "row.update", pageId, rowId: rows[1], version: 1, base: { title: "Beta" }, cells: { title: "Beta 2" } }, true),
  );
  assert.deepEqual(outcome, ["saved", "saved"]);
  const { cells } = await stored(rows[1]);
  assert.equal(cells.title, "Beta 2");
  assert.deepEqual(cells.topics, ["Neu"]);
});

test("two devices that send edits of the same records in opposite order keep every edit", async () => {
  const owner = await person("Owner4");
  const titles = Array.from({ length: 12 }, (_, i) => `Record ${i}`);
  const { wid, pageId, rows } = await tasks(owner, titles);
  const colleague = await editor(wid, "Editor4");
  const send = async (who: Identity, order: number[], base: (i: number) => object, cells: (i: number) => object) => {
    for (const i of order) await command(who, { action: "row.update", pageId, rowId: rows[i], version: 1, base: base(i), cells: cells(i) });
  };
  const order = titles.map((_, i) => i);
  await Promise.all([
    send(owner, order, (i) => ({ title: titles[i] }), (i) => ({ title: `${titles[i]} new` })),
    send(colleague, order.toReversed(), () => ({ priority: null }), () => ({ priority: "Hoch" })),
  ]);
  for (const i of order) {
    const { cells, version } = await stored(rows[i]);
    assert.equal(cells.title, `${titles[i]} new`);
    assert.equal(cells.priority, "Hoch");
    assert.equal(version, 3);
  }
});

test("the automatic version of a quiet database is made before the record is locked", { skip: !postgres }, async () => {
  const owner = await person("Owner5");
  const { pageId, rows } = await tasks(owner, ["Alpha"]);
  const quiet = "2020-01-01 00:00:00";
  await run("UPDATE rows SET updated_at=? WHERE page_id=?", quiet, pageId);
  await run("UPDATE pages SET updated_at=? WHERE id=?", quiet, pageId);
  await run("DELETE FROM snapshots WHERE page_id=?", pageId);
  let free = "";
  const outcome = await whileHeld(
    owner,
    async () => {
      await run("LOCK TABLE snapshots IN SHARE ROW EXCLUSIVE MODE");
    },
    () => command(owner, { action: "row.update", pageId, rowId: rows[0], version: 1, cells: { title: "Beta" } }),
    async () => {
      free = await transaction(async () => await one("SELECT id FROM rows WHERE id=? FOR UPDATE NOWAIT", rows[0])).then(() => "free", String);
    },
  );
  assert.deepEqual(outcome, ["saved", "saved"]);
  assert.equal(free, "free");
  assert.equal((await stored(rows[0])).cells.title, "Beta");
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM snapshots WHERE page_id=?", pageId))!.n), 1);
});

test("what readers store for a record does not wait for an open edit of that record", { skip: !postgres }, async () => {
  const owner = await person("Owner6");
  const { pageId, rows } = await tasks(owner, ["Alpha"]);
  await run("DELETE FROM row_previews WHERE row_id=?", rows[0]);
  const written = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const edit = transaction(async () => {
    await command(owner, { action: "row.update", pageId, rowId: rows[0], version: 1, cells: { title: "Beta" } }, true);
    written.resolve();
    await release.promise;
  }, owner);
  try {
    await Promise.race([written.promise, edit]);
    await transaction(async () => {
      await run("SET LOCAL lock_timeout='2s'");
      await run("INSERT INTO row_previews(row_id,preview,format) VALUES(?,?,?)", rows[0], "Alpha", 1);
    });
  } finally {
    release.resolve();
  }
  await edit;
  assert.equal((await stored(rows[0])).cells.title, "Beta");
});

test("an edit without old values keeps what somebody else changed while it waited", { skip: !postgres }, async () => {
  const owner = await person("Owner7");
  const { wid, pageId, rows } = await tasks(owner, ["Alpha", "Beta"]);
  const colleague = await editor(wid, "Editor7");
  const edit = (rowId: string, cells: Record<string, string>) => ({ action: "row.update", pageId, rowId, version: 1, cells });
  const other = await whileHeld(
    owner,
    () => command(owner, edit(rows[0], { title: "Alpha 2" }), true),
    () => command(colleague, edit(rows[0], { priority: "Hoch" })),
  );
  assert.deepEqual(other, ["saved", "saved"]);
  const { cells } = await stored(rows[0]);
  assert.equal(cells.title, "Alpha 2");
  assert.equal(cells.priority, "Hoch");
  const same = await whileHeld(
    owner,
    () => command(owner, edit(rows[1], { title: "Beta 2" }), true),
    () => command(colleague, edit(rows[1], { title: "Beta 3" })),
  );
  assert.equal(same[0], "saved");
  assert.match(same[1], /Datensatz wurde geändert/);
  assert.equal((await stored(rows[1])).cells.title, "Beta 2");
});

test("a record made private while an edit waited for it refuses the edit", { skip: !postgres }, async () => {
  const owner = await person("Owner8");
  const { wid, pageId, rows } = await tasks(owner, ["Alpha"]);
  const colleague = await editor(wid, "Editor8");
  const outcome = await whileHeld(
    owner,
    () => command(owner, { action: "row.access", pageId, rowId: rows[0], access: "private", grants: [] }, true),
    () => command(colleague, { action: "row.update", pageId, rowId: rows[0], version: 1, cells: { title: "Beta" } }),
  );
  assert.equal(outcome[0], "saved");
  assert.notEqual(outcome[1], "saved");
  assert.equal((await stored(rows[0])).cells.title, "Alpha");
});

test("a refused edit inside another change leaves no version of the database behind", async () => {
  const owner = await person("Owner9");
  const { wid, pageId, rows } = await tasks(owner, ["Alpha"]);
  const colleague = await editor(wid, "Editor9");
  await command(owner, { action: "row.access", pageId, rowId: rows[0], access: "private", grants: [] });
  const quiet = "2020-01-01 00:00:00";
  await run("UPDATE rows SET updated_at=? WHERE page_id=?", quiet, pageId);
  await run("UPDATE pages SET updated_at=? WHERE id=?", quiet, pageId);
  await run("DELETE FROM snapshots WHERE page_id=?", pageId);
  await transaction(async () => {
    await assert.rejects(command(colleague, { action: "row.update", pageId, rowId: rows[0], version: 1, cells: { title: "Beta" } }, true));
  }, colleague);
  assert.equal(await one("SELECT 1 FROM snapshots WHERE page_id=?", pageId), undefined);
});

test("a meeting moved while somebody edits its calendar record moves the record as well", async () => {
  const owner = await person("Owner10");
  const { wid, pageId } = await tasks(owner, []);
  await command(owner, { action: "workspace.modules", workspaceId: wid, turnOn: ["scheduling"] });
  const { fields, views, version } = await database(pageId);
  const calendar = { id: "plan", name: "Plan", type: "calendar", filters: [], sorts: [] };
  await command(owner, { action: "database.update", pageId, version, fields, views: [...views, calendar] });
  const day = (days: number) => `${new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)}T10:00`;
  await command(owner, { action: "scheduling.create", workspaceId: wid, title: "Review", start: day(3), timeZone: "UTC", duration: 30, calendar: { pageId, viewId: "plan" } });
  const meeting = await one<{ id: string; row_id: string }>("SELECT id,row_id FROM sched_meetings WHERE db_page_id=?", pageId);
  assert.ok(meeting);
  const made = await stored(meeting.row_id);
  const [dateField] = Object.entries(made.cells).find(([, value]) => String(value).startsWith(day(3)))!;
  const outcome = await whileHeld(
    owner,
    () => command(owner, { action: "row.update", pageId, rowId: meeting.row_id, version: made.version, cells: { title: "Review 2", priority: "Hoch" } }, true),
    () => command(owner, { action: "scheduling.update", meetingId: meeting.id, start: day(5) }),
  );
  assert.deepEqual(outcome, ["saved", "saved"]);
  const { cells } = await stored(meeting.row_id);
  assert.ok(String(cells[dateField]).startsWith(day(5)), String(cells[dateField]));
  assert.equal(cells.title, "Review");
  assert.equal(cells.priority, "Hoch");
});

test("a meeting whose calendar record is refused for another reason is not written twice", async () => {
  const owner = await person("Owner11");
  const { wid, pageId } = await tasks(owner, ["Full"]);
  await command(owner, { action: "workspace.modules", workspaceId: wid, turnOn: ["scheduling"] });
  const { fields, views, version } = await database(pageId);
  const calendar = { id: "plan", name: "Plan", type: "calendar", filters: [], sorts: [] };
  const board = { id: "limits", name: "Limits", type: "board", filters: [], sorts: [], groupBy: "title", wip: { [JSON.stringify("Full")]: { max: 1, lock: true } } };
  await command(owner, { action: "database.update", pageId, version, fields, views: [...views, calendar, board] });
  const start = `${new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)}T10:00`;
  await command(owner, { action: "scheduling.create", workspaceId: wid, title: "Review", start, timeZone: "UTC", duration: 30, calendar: { pageId, viewId: "plan" } });
  const meeting = await one<{ id: string; row_id: string }>("SELECT id,row_id FROM sched_meetings WHERE db_page_id=?", pageId);
  assert.ok(meeting);
  const made = await stored(meeting.row_id);
  await command(owner, { action: "scheduling.update", meetingId: meeting.id, title: "Full" });
  assert.equal((await stored(meeting.row_id)).version, made.version + 1);
});

test("a meeting moved while somebody takes the time off its calendar record still moves the day", { skip: !postgres }, async () => {
  const owner = await person("Owner12");
  const { wid, pageId } = await tasks(owner, []);
  await command(owner, { action: "workspace.modules", workspaceId: wid, turnOn: ["scheduling"] });
  const { fields, views, version } = await database(pageId);
  const calendar = { id: "plan", name: "Plan", type: "calendar", filters: [], sorts: [] };
  await command(owner, { action: "database.update", pageId, version, fields, views: [...views, calendar] });
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  await command(owner, { action: "scheduling.create", workspaceId: wid, title: "Review", start: `${day(3)}T10:00`, timeZone: "UTC", duration: 30, calendar: { pageId, viewId: "plan" } });
  const meeting = await one<{ id: string; row_id: string }>("SELECT id,row_id FROM sched_meetings WHERE db_page_id=?", pageId);
  assert.ok(meeting);
  const made = await stored(meeting.row_id);
  const [dateField] = Object.entries(made.cells).find(([, value]) => String(value).startsWith(day(3)))!;
  const now = await database(pageId);
  await command(owner, { action: "database.update", pageId, version: now.version, views: now.views, fields: now.fields.map((f) => (f.id === dateField ? { ...f, noTime: true } : f)) });
  const { version: rowVersion } = await stored(meeting.row_id);
  const outcome = await whileHeld(
    owner,
    () => command(owner, { action: "row.update", pageId, rowId: meeting.row_id, version: rowVersion, cells: { [dateField]: day(4) } }, true),
    () => command(owner, { action: "scheduling.update", meetingId: meeting.id, start: `${day(5)}T10:00` }),
  );
  assert.deepEqual(outcome, ["saved", "saved"]);
  assert.ok(String((await stored(meeting.row_id)).cells[dateField]).startsWith(day(5)));
});

test("a meeting whose calendar record never took its time leaves somebody's edit of that record alone", async () => {
  const owner = await person("Owner13");
  const { wid, pageId } = await tasks(owner, []);
  await command(owner, { action: "workspace.modules", workspaceId: wid, turnOn: ["scheduling"] });
  const { fields, views, version } = await database(pageId);
  const calendar = { id: "plan", name: "Plan", type: "calendar", filters: [], sorts: [] };
  await command(owner, { action: "database.update", pageId, version, fields, views: [...views, calendar] });
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  await command(owner, { action: "scheduling.create", workspaceId: wid, title: "Review", start: `${day(3)}T10:00`, timeZone: "UTC", duration: 30, calendar: { pageId, viewId: "plan" } });
  const meeting = await one<{ id: string; row_id: string }>("SELECT id,row_id FROM sched_meetings WHERE db_page_id=?", pageId);
  assert.ok(meeting);
  const made = await stored(meeting.row_id);
  const [dateField] = Object.entries(made.cells).find(([, value]) => String(value).startsWith(day(3)))!;
  const now = await database(pageId);
  await command(owner, { action: "database.update", pageId, version: now.version, views: now.views, fields: now.fields.map((f) => (f.id === dateField ? { ...f, noTime: true } : f)) });
  await command(owner, { action: "row.update", pageId, rowId: meeting.row_id, version: made.version, cells: { [dateField]: day(3) } });
  const { version: rowVersion } = await stored(meeting.row_id);
  const outcome = await whileHeld(
    owner,
    () => command(owner, { action: "row.update", pageId, rowId: meeting.row_id, version: rowVersion, cells: { title: "Review 2" } }, true),
    () => command(owner, { action: "scheduling.update", meetingId: meeting.id, start: `${day(5)}T10:00` }),
  );
  assert.deepEqual(outcome, ["saved", "saved"]);
  const { cells } = await stored(meeting.row_id);
  assert.equal(cells.title, "Review 2");
  assert.equal(cells[dateField], day(3));
});

for (const [had, name] of [[true, "allowed"], [false, "forbidden"]] as const)
  test(`a meeting moved while somebody renames its calendar record and has times ${name}`, { skip: !postgres }, async () => {
    const owner = await person(`Owner14${name}`);
    const { wid, pageId } = await tasks(owner, []);
    await command(owner, { action: "workspace.modules", workspaceId: wid, turnOn: ["scheduling"] });
    const { fields, views, version } = await database(pageId);
    const calendar = { id: "plan", name: "Plan", type: "calendar", filters: [], sorts: [] };
    await command(owner, { action: "database.update", pageId, version, fields, views: [...views, calendar] });
    const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    await command(owner, { action: "scheduling.create", workspaceId: wid, title: "Review", start: `${day(3)}T10:00`, timeZone: "UTC", duration: 30, calendar: { pageId, viewId: "plan" } });
    const meeting = await one<{ id: string; row_id: string }>("SELECT id,row_id FROM sched_meetings WHERE db_page_id=?", pageId);
    assert.ok(meeting);
    const [dateField] = Object.entries((await stored(meeting.row_id)).cells).find(([, value]) => String(value).startsWith(day(3)))!;
    const times = async (noTime: boolean) => {
      const now = await database(pageId);
      await command(owner, { action: "database.update", pageId, version: now.version, views: now.views, fields: now.fields.map((f) => (f.id === dateField ? { ...f, noTime } : f)) }, true);
    };
    await transaction(async () => {
      await times(had);
      await command(owner, { action: "row.update", pageId, rowId: meeting.row_id, version: (await stored(meeting.row_id)).version, cells: { [dateField]: day(3) } }, true);
    }, owner);
    const { version: rowVersion } = await stored(meeting.row_id);
    const outcome = await whileHeld(
      owner,
      async () => {
        await command(owner, { action: "row.update", pageId, rowId: meeting.row_id, version: rowVersion, cells: { title: "Review 2" } }, true);
        await times(!had);
      },
      () => command(owner, { action: "scheduling.update", meetingId: meeting.id, start: `${day(5)}T10:00` }),
    );
    assert.deepEqual(outcome, ["saved", "saved"]);
    const { cells } = await stored(meeting.row_id);
    assert.equal(cells.title, had ? "Review 2" : "Review");
    assert.equal(String(cells[dateField]).slice(0, 10), day(had ? 3 : 5));
  });
