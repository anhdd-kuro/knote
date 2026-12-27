// Several tasks at once in My tasks (#971, modules/api/my-tasks-batch.ts): due date,
// done, delete and move for a selection of tasks and records in one
// command; read-only items are skipped and counted; one undo puts the whole
// batch back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-tasks-batch-"));
const { run, id, one, all } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command, bootstrap } = await import("../modules/api/api");
const { htmlState } = await import("../modules/document-model/document-server");
const { myTasks } = await import("../modules/tasks/doc-tasks");
const { commandActionNames } = await import("../modules/api/openapi");

const person = async (name: string) => {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" } satisfies Identity;
};
const anna = await person("Anna");
const ben = await person("Ben");
const wid = await createWorkspace(anna.id, "Team");
await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, ben.id, "editor");
const space = (await bootstrap(anna, wid)).spaces[0].id;
const page = async (user: Identity, title: string, kind = "document") =>
  createdResult(await command(user, { action: "page.create", workspaceId: wid, spaceId: space, title, kind })).id;
const doc = await page(anna, "Liste");
const target = await page(anna, "Ziel");
const sync = async (pageId: string, html: string) => {
  const generation = String((await one<{ generation: string }>("SELECT generation FROM documents WHERE page_id=?", pageId))!.generation);
  await run("UPDATE documents SET state=NULL,html='' WHERE page_id=?", pageId);
  await command(anna, { action: "document.sync", workspaceId: wid, pageId, generation, update: Buffer.from(htmlState(html)).toString("base64") });
};
const html = async (pageId: string) => String((await one<{ html: string }>("SELECT html FROM documents WHERE page_id=?", pageId))!.html);
const mention = (u: Identity) => `<span data-mention="${u.id}" class="mention">@${u.name}</span>`;
const item = (text: string, attrs = "") => `<li data-type="taskItem" data-checked="false"${attrs}><p>${text} ${mention(ben)}</p></li>`;
const LIST = `<ul data-type="taskList">${item("Eins", ' data-due="2027-01-01"')}${item("Zwei", ' data-due="2027-01-02" data-repeat="weekly/1"')}${item("Drei")}</ul><p>Ende</p>`;
const db = await page(anna, "Backlog", "database");
{
  const version = Number((await one<{ version: number }>("SELECT version FROM databases WHERE page_id=?", db))!.version);
  const views = JSON.parse(String((await one<{ views: string }>("SELECT views FROM databases WHERE page_id=?", db))!.views));
  await command(anna, {
    action: "database.update",
    pageId: db,
    version,
    fields: [
      { id: "title", name: "Aufgabe", type: "text" },
      { id: "status", name: "Status", type: "select", options: ["Offen", "Erledigt"] },
      { id: "who", name: "Person", type: "person" },
      { id: "due", name: "Fällig", type: "date" },
    ],
    views,
  });
}
const items = async () =>
  (await myTasks(ben, wid, true)).filter((t) => t.pageId === doc).map((t) => ({ kind: "task" as const, pageId: t.pageId, rowId: t.rowId, index: t.index, text: t.text }));
const batchResult = z.looseObject({ done: z.number(), skipped: z.number(), undo: z.array(z.unknown()) });

test("the commands are documented", () => {
  for (const action of ["tasks.batch", "tasks.batch.undo"] as const) assert.ok(commandActionNames.includes(action), action);
});

test("due date for tasks and a record at once; one undo puts every date back", async () => {
  await sync(doc, LIST);
  const before = await html(doc);
  const record = createdResult(await command(anna, { action: "row.create", pageId: db, cells: { title: "Rechnung", status: "Offen", who: [ben.id], due: "2027-02-01" } }));
  const r = batchResult.parse(await command(ben, { action: "tasks.batch", items: [...(await items()), { kind: "record", pageId: db, rowId: record.id }], op: { kind: "due", due: "2027-05-05" } }));
  assert.deepEqual([r.done, r.skipped], [4, 0]);
  assert.equal((await html(doc)).match(/data-due="2027-05-05"/g)?.length, 3);
  assert.equal(JSON.parse((await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", record.id))!.cells).due.slice(0, 10), "2027-05-05");
  await command(ben, { action: "tasks.batch.undo", undo: r.undo });
  assert.equal(await html(doc), before);
  assert.equal(String(JSON.parse((await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", record.id))!.cells).due).slice(0, 10), "2027-02-01");
  await command(anna, { action: "row.delete", pageId: db, rowId: record.id });
});

test("done ticks them off (a recurring task adds its next one); undo takes that back too", async () => {
  await sync(doc, LIST);
  const before = await html(doc);
  const r = batchResult.parse(await command(ben, { action: "tasks.batch", items: await items(), op: { kind: "done", today: "2027-01-01" } }));
  assert.equal(r.done, 3);
  assert.equal((await myTasks(ben, wid)).filter((t) => t.pageId === doc).length, 1, "only the next occurrence is open");
  await command(ben, { action: "tasks.batch.undo", undo: r.undo });
  assert.equal(await html(doc), before);
});

test("delete and move: gone at once, back with one undo", async () => {
  await sync(doc, LIST);
  await sync(target, "<p>Ziel</p>");
  const before = await html(doc);
  const deleted = batchResult.parse(await command(ben, { action: "tasks.batch", items: await items(), op: { kind: "delete" } }));
  assert.equal(deleted.done, 3);
  assert.ok(!(await html(doc)).includes("Zwei"));
  await command(ben, { action: "tasks.batch.undo", undo: deleted.undo });
  assert.equal(await html(doc), before);
  const moved = batchResult.parse(await command(ben, { action: "tasks.batch", items: await items(), op: { kind: "move", targetId: target } }));
  assert.equal(moved.done, 3);
  const there = await html(target);
  assert.ok(there.indexOf("Eins") < there.indexOf("Zwei") && there.indexOf("Zwei") < there.indexOf("Drei"), "in their order");
  await command(ben, { action: "tasks.batch.undo", undo: moved.undo });
  assert.equal(await html(doc), before);
  assert.ok(!(await html(target)).includes("Eins"));
});

test("read-only items are skipped and counted, the rest is done", async () => {
  await sync(doc, LIST);
  const locked = await page(anna, "Gesperrt");
  await sync(locked, `<ul data-type="taskList">${item("Fest")}</ul>`);
  await run("UPDATE pages SET locked=1 WHERE id=?", locked);
  const fixed = (await myTasks(ben, wid)).find((t) => t.pageId === locked)!;
  const r = batchResult.parse(await command(ben, {
    action: "tasks.batch",
    items: [...(await items()), { kind: "task", pageId: fixed.pageId, rowId: null, index: fixed.index, text: fixed.text }, { kind: "task", pageId: doc, index: 0, text: "Veraltet" }],
    op: { kind: "due", due: "2027-06-06" },
  }));
  assert.deepEqual([r.done, r.skipped], [3, 2]);
  assert.ok(!(await html(locked)).includes("2027-06-06"));
  await assert.rejects(command(ben, { action: "tasks.batch", items: [], op: { kind: "delete" } }));
});

test("#1776: a record with a range keeps its length, for one and for several; undo puts both dates back", async () => {
  const plan = await page(anna, "Plan", "database");
  const stored = (await one<{ version: number; views: string }>("SELECT version,views FROM databases WHERE page_id=?", plan))!;
  const range = {
    fields: [
      { id: "title", name: "Aufgabe", type: "text" },
      { id: "status", name: "Status", type: "select", options: ["Offen", "Erledigt"] },
      { id: "who", name: "Person", type: "person" },
      { id: "from", name: "Start", type: "date" },
      { id: "to", name: "Ende", type: "date" },
    ],
    views: [...JSON.parse(stored.views), { id: "cal", name: "Kalender", type: "calendar", filters: [], sorts: [], dateField: "from", endDateField: "to" }],
  };
  await command(anna, { action: "database.update", pageId: plan, version: Number(stored.version), ...range });
  const row = createdResult(await command(anna, { action: "row.create", pageId: plan, cells: { title: "Umzug", status: "Offen", who: [ben.id], from: "2027-02-01", to: "2027-02-03" } }));
  const dates = async () => {
    const cells = JSON.parse((await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", row.id))!.cells);
    return [cells.from, cells.to];
  };
  const { crossRecords } = await import("../modules/tasks/cross-records");
  const listed = async () => (await crossRecords(ben, wid, { tasks: true })).records.find((r) => r.rowId === row.id)!;
  // Due on its last day; the first one comes along.
  assert.deepEqual([(await listed()).dueField, (await listed()).dueRange], ["to", { field: "from", value: "2027-02-01" }]);
  const move = async (due: string | null) => batchResult.parse(await command(ben, { action: "tasks.batch", items: [{ kind: "record", pageId: plan, rowId: row.id }], op: { kind: "due", due } }));
  const later = await move("2027-02-10");
  assert.deepEqual(await dates(), ["2027-02-08", "2027-02-10"]);
  await command(ben, { action: "tasks.batch.undo", undo: later.undo });
  assert.deepEqual(await dates(), ["2027-02-01", "2027-02-03"]);
  const none = await move(null);
  assert.deepEqual((await dates()).map((d) => d || ""), ["", ""]);
  await command(ben, { action: "tasks.batch.undo", undo: none.undo });
  // The start chosen as the due date (as reported): the end comes along.
  await run("UPDATE databases SET settings=? WHERE page_id=?", JSON.stringify({ due: { field: "from" } }), plan);
  assert.deepEqual([(await listed()).dueField, (await listed()).dueRange], ["from", { field: "to", value: "2027-02-03" }]);
  await move("2027-02-05");
  assert.deepEqual(await dates(), ["2027-02-05", "2027-02-07"]);
});

test("undoing a completed parent restores the previous states of its children and removes the next occurrence", async () => {
  const pageId = await page(anna, "Packing");
  const children = `<ul data-type="taskList">${item("Shoes")}${item("Socks").replace('data-checked="false"', 'data-checked="true"')}</ul>`;
  const parent = item("Pack", ' data-due="2031-01-05" data-repeat="daily/1"').replace("</li>", children + "</li>");
  await sync(pageId, `<ul data-type="taskList">${parent}</ul>`);
  const before = await html(pageId);
  const task = (await myTasks(ben, wid)).find((t) => t.pageId === pageId && t.index === 0)!;
  const at = "2031-01-05T09:00:00.000Z";
  await command(ben, { action: "pageReminder.set", pageId, note: task.text, at, timeZone: "UTC" });
  const reminder = async () => (await one<{ at: number }>("SELECT at FROM page_reminders WHERE page_id=? AND user_id=?", pageId, ben.id))!.at;
  const { undo } = batchResult.parse(await command(ben, { action: "tasks.batch", items: [{ kind: "task", pageId, index: 0, text: task.text }], op: { kind: "done", today: "2031-01-05" } }));
  assert.equal((await html(pageId)).match(/Pack/g)?.length, 2);
  assert.equal(await reminder(), Date.parse(at) + 86400000);
  await command(ben, { action: "tasks.batch.undo", undo });
  assert.equal(await html(pageId), before);
  assert.equal(await reminder(), Date.parse(at));
});

test("undoing a monthly record restores its rule and leaves no second open record", async () => {
  const pageId = await page(anna, "Payments", "database");
  const rowId = createdResult(await command(anna, { action: "row.create", pageId, cells: { title: "Rent", date: "2031-01-05" } })).id;
  const read = () => one<{ version: number; repeat: string; cells: string }>("SELECT version,repeat,cells FROM rows WHERE id=?", rowId);
  await command(anna, { action: "row.repeat", pageId, rowId, version: (await read())!.version, repeat: { field: "date", freq: "monthly", interval: 1, timeZone: "UTC" } });
  await command(anna, { action: "database.settings", pageId, settings: { automations: [
    { id: "assign", name: "Assign new", trigger: { type: "created" }, actions: [{ type: "set", field: "assignee", value: "@actor" }] },
  ] } });
  const before = (await read())!;
  const finish = async () => batchResult.parse(await command(anna, { action: "tasks.batch", items: [{ kind: "record", pageId, rowId }], op: { kind: "done" } }));
  const next = () => one<{ id: string; version: number }>("SELECT id,version FROM rows WHERE page_id=? AND id<>?", pageId, rowId);
  const result = await finish();
  assert.ok((await next())!.version > 1);
  await command(anna, { action: "tasks.batch.undo", undo: result.undo });
  assert.ok(!(await next()));
  assert.deepEqual(JSON.parse((await read())!.repeat), JSON.parse(before.repeat));
  const again = await finish();
  const successor = (await next())!;
  await command(anna, { action: "row.update", pageId, rowId: successor.id, version: successor.version, cells: { title: "Rent revised" } });
  await assert.rejects(command(anna, { action: "tasks.batch.undo", undo: again.undo }), (e: { status?: number }) => e.status === 409);
  assert.equal((await next())!.id, successor.id);
  assert.equal((await read())!.repeat, "");
});

const step = (action: Record<string, unknown>) => command(ben, { action: "tasks.batch", ...action }).then((r) => batchResult.parse(r));

test("undoing today's occurrence takes it out of the journal although yesterday's stays done", async () => {
  const { completedOn } = await import("../modules/ai/journal-completed-list");
  const pageId = await page(anna, "Habits");
  const child = `<ul data-type="taskList">${item("Stretch")}</ul>`;
  await sync(pageId, `<ul data-type="taskList">${item("Run", ' data-due="2031-01-05" data-repeat="daily/1"').replace("</li>", child + "</li>")}</ul>`);
  const finish = async (index: number, today: string) => {
    const text = (await myTasks(ben, wid, true)).find((t) => t.pageId === pageId && t.index === index)!.text;
    return step({ items: [{ kind: "task", pageId, index, text }], op: { kind: "done", today } });
  };
  const listed = async () => (await completedOn(ben, wid, new Date().toISOString().slice(0, 10), "UTC")).items.filter((x) => x.pageId === pageId).map((x) => x.title).sort();
  await finish(0, "2031-01-05");
  await run("UPDATE task_done_log SET at=at-86400000*2 WHERE page_id=?", pageId);
  assert.deepEqual(await listed(), []);
  const { undo } = await finish(2, "2031-01-06");
  assert.deepEqual(await listed(), ["Run @Ben"]);
  const foreign = id();
  await run("INSERT INTO task_done_log(id,page_id,row_id,text,user_id,workspace_id,at) VALUES(?,?,?,?,?,?,?)", foreign, pageId, "", "Run @Ben", anna.id, wid, 1);
  await command(ben, { action: "tasks.batch.undo", undo: undo.map((s) => { const x = z.looseObject({ logged: z.array(z.string()).optional() }).parse(s); return x.logged ? { ...x, logged: [...x.logged, foreign] } : x; }) });
  assert.deepEqual(await listed(), []);
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM task_done_log WHERE page_id=?", pageId))!.n), 3);
});

test("undoing one completion keeps the journal entry of another made in the same millisecond", async (t) => {
  const pageId = await page(anna, "Same moment");
  await sync(pageId, `<ul data-type="taskList">${item("First")}${item("Second")}</ul>`);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const finish = (index: number, text: string) => step({ items: [{ kind: "task", pageId, index, text }], op: { kind: "done" } });
  await finish(0, "First @Ben");
  const { undo } = await finish(1, "Second @Ben");
  await command(ben, { action: "tasks.batch.undo", undo });
  assert.deepEqual(await all("SELECT text FROM task_done_log WHERE page_id=?", pageId), [{ text: "First @Ben" }]);
});

test("undoing a repeating record keeps text written in it since", async () => {
  const pageId = await page(anna, "Rent notes", "database");
  const rowId = createdResult(await command(anna, { action: "row.create", pageId, cells: { title: "Rent", date: "2031-01-05" } })).id;
  const version = Number((await one<{ version: number }>("SELECT version FROM rows WHERE id=?", rowId))!.version);
  await command(anna, { action: "row.repeat", pageId, rowId, version, repeat: { field: "date", freq: "monthly", interval: 1, timeZone: "UTC" } });
  const { replaceRowDocument } = await import("../modules/document-model/row-document");
  await replaceRowDocument(rowId, "<p>Before</p>", anna.id);
  const { undo } = batchResult.parse(await command(anna, { action: "tasks.batch", items: [{ kind: "record", pageId, rowId }], op: { kind: "done" } }));
  await replaceRowDocument(rowId, "<p>Written since</p>", anna.id);
  await command(anna, { action: "tasks.batch.undo", undo });
  assert.deepEqual(await all("SELECT id FROM rows WHERE page_id=?", pageId), [{ id: rowId }]);
  assert.match(String((await one<{ html: string }>("SELECT html FROM row_documents WHERE row_id=?", rowId))!.html), /Written since/);
});

test("ticking a task whose place another, done task took is reported, not passed over", async () => {
  const pageId = await page(anna, "Shifted");
  await sync(pageId, `<ul data-type="taskList">${item("Mine")}</ul>`);
  const { index, text } = (await myTasks(ben, wid)).find((t) => t.pageId === pageId)!;
  const mine = { kind: "task", pageId, index, text };
  await sync(pageId, `<ul data-type="taskList">${item("Other").replace('data-checked="false"', 'data-checked="true"')}${item("Mine")}</ul>`);
  const r = await step({ items: [mine], op: { kind: "done" } });
  assert.deepEqual([r.done, r.skipped], [0, 1]);
  assert.match(String(r.reason), /inzwischen geändert/);
  assert.deepEqual((({ done, skipped }) => [done, skipped])(await step({ items: [{ ...mine, text: text.replace("Mine", "Other") }], op: { kind: "done" } })), [0, 0]);
});

test("cancelling a parent and undoing it brings its children back, without a next occurrence", async () => {
  const pageId = await page(anna, "Trip");
  const child = `<ul data-type="taskList">${item("Book")}${item("Pay").replace('data-checked="false"', 'data-checked="true"')}</ul>`;
  await sync(pageId, `<ul data-type="taskList">${item("Travel", ' data-due="2031-01-05" data-repeat="daily/1"').replace("</li>", child + "</li>")}</ul>`);
  const before = await html(pageId);
  const { text } = (await myTasks(ben, wid)).find((t) => t.pageId === pageId && t.index === 0)!;
  const { undo } = await step({ items: [{ kind: "task", pageId, index: 0, text }], op: { kind: "done", status: "cancelled" } });
  assert.equal((await html(pageId)).match(/data-status="cancelled"/g)?.length, 2);
  assert.equal((await html(pageId)).match(/Travel/g)?.length, 1);
  await command(ben, { action: "tasks.batch.undo", undo });
  assert.equal(await html(pageId), before);
  await command(anna, { action: "task.update", pageId, index: 0, text, checked: true, today: "2031-01-05" });
  const late = await step({ items: [{ kind: "task", pageId, index: 0, text }], op: { kind: "done", status: "cancelled" } });
  assert.equal((await myTasks(ben, wid, true)).find((t) => t.pageId === pageId && t.index === 0)!.status, "cancelled");
  assert.deepEqual([late.done, late.undo], [1, []], "going back to done would count as a second completion");
});

test("undoing a completed parent keeps the state somebody else gave a subtask meanwhile", async () => {
  const pageId = await page(anna, "Shared list");
  const child = `<ul data-type="taskList">${item("Book")}${item("Pay")}</ul>`;
  await sync(pageId, `<ul data-type="taskList">${item("Travel").replace("</li>", child + "</li>")}</ul>`);
  const listed = async () => (await myTasks(ben, wid, true)).filter((t) => t.pageId === pageId).sort((a, b) => a.index - b.index);
  const [parent, book] = await listed();
  const finish = () => step({ items: [{ kind: "task", pageId, index: 0, text: parent.text }], op: { kind: "done" } });
  const { undo } = await finish();
  await command(anna, { action: "task.update", pageId, index: 1, text: book.text, status: "cancelled" });
  await command(ben, { action: "tasks.batch.undo", undo });
  assert.deepEqual((await listed()).map((t) => t.status ?? "open"), ["open", "cancelled", "open"]);
  const again = await finish();
  await command(anna, { action: "task.update", pageId, index: 2, text: parent.text.replace("Travel", "Pay"), newText: "Paid by Anna" });
  const before = await html(pageId);
  await assert.rejects(command(ben, { action: "tasks.batch.undo", undo: again.undo }), (e: { status?: number }) => e.status === 409);
  assert.equal(await html(pageId), before);
});

test("undo moves a recurring task's reminder back only as far as completing it moved it", async () => {
  for (const [title, due, completions] of [
    ["Early", "2031-01-10", ["2031-01-01"]],
    ["Late", "2031-01-10", ["2031-01-01", "2031-01-10"]],
  ] as const) {
    const pageId = await page(anna, title);
    await sync(pageId, `<ul data-type="taskList">${item(title, ` data-due="${due}" data-repeat="daily/1/done"`)}</ul>`);
    const { text } = (await myTasks(ben, wid)).find((t) => t.pageId === pageId)!;
    await command(ben, { action: "pageReminder.set", pageId, note: text, at: `${due}T09:00:00.000Z`, timeZone: "UTC" });
    const reminder = async () => (await one<{ at: number }>("SELECT at FROM page_reminders WHERE page_id=? AND user_id=?", pageId, ben.id))!.at;
    for (const [index, today] of completions.entries()) {
      const before = await reminder();
      const { done, undo } = await step({ items: [{ kind: "task", pageId, index, text }], op: { kind: "done", today } });
      assert.equal(done, 1);
      if (index < completions.length - 1) continue;
      await command(ben, { action: "tasks.batch.undo", undo });
      assert.equal(await reminder(), before, title);
    }
  }
});

const zone = "America/New_York";
const at = "2027-03-13T07:30:00.000Z", later = "2027-03-21T14:00:00.000Z";
const times = async (pageId: string) => (await all<{ user_id: string; row_id: string | null; at: number }>("SELECT user_id,row_id,at FROM page_reminders WHERE page_id=?", pageId))
  .map((r) => [r.user_id, r.row_id, new Date(Number(r.at)).toISOString()]).sort();
const remind = (user: typeof ben, pageId: string, rowId: string | null, note: string, when: string) =>
  command(user, { action: "pageReminder.set", pageId, ...(rowId && { rowId }), note, at: when, timeZone: zone });

test("undo gives a recurring task's reminder its exact time back and leaves one added since alone", async () => {
  const doc = await page(anna, "Clock change");
  await sync(doc, `<ul data-type="taskList">${item("Water", ' data-due="2027-03-13" data-repeat="daily/1"')}</ul>`);
  const { text } = (await myTasks(ben, wid)).find((t) => t.pageId === doc)!;
  await remind(ben, doc, null, text, at);
  const task = await step({ items: [{ kind: "task", pageId: doc, index: 0, text }], op: { kind: "done", today: "2027-03-13" } });
  assert.deepEqual(await times(doc), [[ben.id, null, "2027-03-14T07:30:00.000Z"]]);
  await remind(anna, doc, null, text, later);
  await command(ben, { action: "tasks.batch.undo", undo: task.undo });
  assert.deepEqual(await times(doc), [[ben.id, null, at], [anna.id, null, later]].sort());
});

test("undo of a recurring record gives its reminder the exact time back and keeps the time of one added since", async () => {
  const base = await page(anna, "Clock change records", "database");
  const rowId = createdResult(await command(anna, { action: "row.create", pageId: base, cells: { title: "Water", date: "2027-03-13" } })).id;
  const { version } = (await one<{ version: number }>("SELECT version FROM rows WHERE id=?", rowId))!;
  await command(anna, { action: "row.repeat", pageId: base, rowId, version, repeat: { field: "date", freq: "daily", interval: 1, timeZone: zone } });
  await remind(ben, base, rowId, "Water", at);
  const { undo } = batchResult.parse(await command(anna, { action: "tasks.batch", items: [{ kind: "record", pageId: base, rowId }], op: { kind: "done", today: "2027-03-13" } }));
  const next = (await one<{ id: string }>("SELECT id FROM rows WHERE page_id=? AND id<>?", base, rowId))!.id;
  assert.deepEqual(await times(base), [[ben.id, next, "2027-03-14T07:30:00.000Z"]]);
  await remind(anna, base, next, "Water", later);
  await command(anna, { action: "tasks.batch.undo", undo });
  assert.deepEqual(await times(base), [[ben.id, rowId, at], [anna.id, rowId, later]].sort());
});

test("undo keeps a reminder somebody else changed while the task or record was being completed", async () => {
  const { runTasksBatch } = await import("../modules/api/my-tasks-batch");
  const moveTo = (pageId: string, user: typeof ben, note: string, when: string) =>
    run("UPDATE page_reminders SET at=? WHERE page_id=? AND user_id=? AND note=?", Date.parse(when), pageId, user.id, note);
  const between = (pageId: string, note: string) => async (...[user, input, nested]: Parameters<typeof command>) => {
    await moveTo(pageId, anna, note, "2027-05-01T12:00:00Z");
    const result = await command(user, input, nested);
    await moveTo(pageId, anna, "Other", "2027-06-01T12:00:00Z");
    return result;
  };
  const kept = (rowId: string | null) => [[ben.id, rowId, at], [anna.id, rowId, "2027-05-01T12:00:00.000Z"], [anna.id, rowId, "2027-06-01T12:00:00.000Z"]].sort();

  const list = await page(anna, "Busy list");
  await sync(list, `<ul data-type="taskList">${item("Water", ' data-due="2027-03-13" data-repeat="daily/1"')}</ul>`);
  const { text } = (await myTasks(ben, wid)).find((t) => t.pageId === list)!;
  for (const [user, note, when] of [[ben, text, at], [anna, text, later], [anna, "Other", later]] as const) await remind(user, list, null, note, when);
  const task = await runTasksBatch(ben, { action: "tasks.batch", items: [{ kind: "task", pageId: list, index: 0, text }], op: { kind: "done", today: "2027-03-13" } }, between(list, text));
  await command(ben, { action: "tasks.batch.undo", undo: task.undo });
  assert.deepEqual(await times(list), kept(null));

  const base = await page(anna, "Busy records", "database");
  const rowId = createdResult(await command(anna, { action: "row.create", pageId: base, cells: { title: "Water", date: "2027-03-13" } })).id;
  const { version } = (await one<{ version: number }>("SELECT version FROM rows WHERE id=?", rowId))!;
  await command(anna, { action: "row.repeat", pageId: base, rowId, version, repeat: { field: "date", freq: "daily", interval: 1, timeZone: zone } });
  for (const [user, note, when] of [[ben, "Water", at], [anna, "Water", later], [anna, "Other", later]] as const) await remind(user, base, rowId, note, when);
  const record = await runTasksBatch(anna, { action: "tasks.batch", items: [{ kind: "record", pageId: base, rowId }], op: { kind: "done", today: "2027-03-13" } }, between(base, "Water"));
  await command(anna, { action: "tasks.batch.undo", undo: record.undo });
  assert.deepEqual(await times(base), kept(rowId));
});

test("a record cannot be cancelled and is not marked done instead", async () => {
  const rowId = createdResult(await command(anna, { action: "row.create", pageId: db, cells: { title: "Vertrag", status: "Offen", who: [ben.id] } })).id;
  const r = await step({ items: [{ kind: "record", pageId: db, rowId }], op: { kind: "done", status: "cancelled" } });
  assert.deepEqual([r.done, r.skipped], [0, 1]);
  assert.equal(JSON.parse((await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", rowId))!.cells).status, "Offen");
});

test("a day chosen for a selection keeps a record's time of day; its own value is taken as given", async () => {
  const rowId = createdResult(await command(anna, { action: "row.create", pageId: db, cells: { title: "Anruf", status: "Offen", who: [ben.id], due: "2031-01-04T23:30Z" } })).id;
  const due = async () => JSON.parse((await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", rowId))!.cells).due;
  const record = { kind: "record", pageId: db, rowId };
  await step({ items: [record], op: { kind: "due", due: "2031-01-08", zone: "Asia/Tokyo" } });
  assert.equal(Date.parse(await due()), Date.parse("2031-01-07T23:30:00Z"));
  await step({ items: [{ ...record, due: "2031-01-09" }], op: { kind: "due", zone: "Asia/Tokyo" } });
  assert.equal(await due(), "2031-01-09");
});
