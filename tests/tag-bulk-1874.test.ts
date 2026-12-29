// Several tags at once (#1874): how much tags are used (what "unused" may
// say), merging, deleting and rescoping many, with the rights and results
// of the commands for one, and the MCP tools list_tags and manage_tags.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
import { mcpClient, mcpJson, type McpArguments } from "./helpers/mcp-response";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-tag-bulk-"));
const { all, one, run, id, transaction } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command, bootstrap, database } = await import("../modules/api/api");
const { handleMcpMessage } = await import("../modules/mcp/mcp");
const { defaultQueryConfig, serializeQueryConfig } = await import("../modules/document-model/query-block");

async function person(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const identity: Identity = { id: uid, name, email: `${name.toLowerCase()}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
  return identity;
}
const olga = await person("Olga"),
  mia = await person("Mia"),
  emil = await person("Emil");
const act = async <Input extends { action: string }>(input: Input, as = olga) => await command(as, input);
const made = async <Input extends { action: string }>(input: Input, as = olga) => createdResult(await act(input, as)).id;
// Loose: what else an answer says is looked at as well.
const usageAnswer = z.object({ tags: z.array(z.looseObject({ id: z.string(), name: z.string(), pages: z.number(), records: z.number(), elsewhere: z.number(), below: z.number(), unused: z.boolean() })) });
const bulkAnswer = z.object({ changed: z.number(), results: z.array(z.object({ result: z.string(), name: z.string().optional(), records: z.number().optional(), error: z.string().optional() })) });
const many = async <Input extends { action: string }>(input: Input, as = olga) => bulkAnswer.parse(await act(input, as));
const topicsIn = (cells: string) => z.object({ topics: z.array(z.string()) }).parse(JSON.parse(cells)).topics;
// A workspace of its own per test, so counts are exact.
async function world() {
  const wid = await createWorkspace(olga.id, "Agency");
  for (const u of [mia, emil]) await run("INSERT INTO members VALUES(?,?,?)", wid, u.id, "editor");
  const team = (await bootstrap(olga, wid)).spaces[0].id;
  const own = await made({ action: "space.create", workspaceId: wid, name: "Sales" }, mia);
  const tag = async (name: string, spaceId: string | null = null, as = olga) => await made({ action: "tag.save", workspaceId: wid, name, spaceId }, as);
  const page = async (title: string, tags: string[] = [], spaceId = team, kind = "document") => {
    const pid = await made({ action: "page.create", workspaceId: wid, spaceId, title, kind });
    if (tags.length) await act({ action: "page.properties", pageId: pid, tags });
    return pid;
  };
  const table = async (spaceId = team) => {
    const db = await page("Projects", [], spaceId, "database");
    const { version, fields, views } = await database(db);
    await act({ action: "database.update", pageId: db, version, views, fields: [...fields, { id: "topics", name: "Topics", type: "multiselect", options: [], tagOptions: true }] });
    return db;
  };
  const record = async (db: string, topics: string[]) => await made({ action: "row.create", pageId: db, cells: { topics } });
  const topics = async (row: string) => topicsIn((await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", row))!.cells);
  const names = async () => (await all<{ name: string }>("SELECT name FROM page_tags WHERE workspace_id=? ORDER BY name", wid)).map((t) => t.name);
  const usage = async (as = olga) => Object.fromEntries(usageAnswer.parse(await act({ action: "tag.usage", workspaceId: wid }, as)).tags.map((t) => [t.name, t]));
  const carried = async (pid: string) => (await all<{ name: string }>("SELECT t.name FROM page_tag_links l JOIN page_tags t ON t.id=l.tag_id WHERE l.page_id=? ORDER BY t.name", pid)).map((t) => t.name);
  return { wid, team, own, tag, page, table, record, topics, names, usage, carried };
}

test("unused is only what nothing names: pages, records, texts, filters, searches, workflows, templates", async () => {
  const w = await world();
  const ids: Record<string, string> = {};
  for (const name of ["Free", "Trashed", "Record", "Private", "Chip", "Query", "Task", "Sub", "Search", "Filter", "Personal", "Template", "Flow", "Rule", "Row template", "Up/Down", "Lone/Leaf"]) ids[name] = await w.tag(name);
  const gone = await w.page("Gone", [ids.Trashed]);
  await act({ action: "page.delete", pageId: gone });
  const secret = await made({ action: "space.create", workspaceId: w.wid, name: "Secret", private: true }, emil);
  const hidden = await made({ action: "page.create", workspaceId: w.wid, spaceId: secret, title: "Diary", kind: "document" }, emil);
  await act({ action: "page.properties", pageId: hidden, tags: [ids.Private] }, emil);
  await w.page("Child", [ids["Up/Down"]]);
  const db = await w.table();
  await w.record(db, ["Record"]);
  const { version, fields, views } = await database(db);
  await act({ action: "database.update", pageId: db, version, fields, views: [{ ...views[0], filters: [{ field: "topics", op: "any_of", value: "", values: ["Filter"] }] }] });
  await run("INSERT INTO view_personal_filters(user_id,page_id,view_id,filter_group,updated_at) VALUES(?,?,?,?,?)", emil.id, db, views[0].id, JSON.stringify({ kind: "group", join: "and", rules: [{ field: "topics", op: "any_of", value: "", values: ["Personal"] }] }), Date.now());
  await run("INSERT INTO row_templates(id,page_id,name,cells,html) VALUES(?,?,?,?,?)", id(), db, "Bug", JSON.stringify({ topics: ["Row template"] }), "");
  await run("UPDATE databases SET settings=? WHERE page_id=?", JSON.stringify({ automations: [{ id: "a", actions: [{ type: "set", field: "topics", value: "Rule" }] }] }), db);
  const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const items = { ...defaultQueryConfig("items"), query: "type:document (tag:Query OR #Query)" };
  const taskBlock = defaultQueryConfig("tasks");
  taskBlock.tasks.tag = "Task";
  const text = await w.page("Text");
  await run(
    "UPDATE documents SET html=? WHERE page_id=?",
    `<p><span data-tag="${ids.Chip}" class="tag-mention">#Chip</span></p><div data-query-block="${attribute(serializeQueryConfig(items))}"></div><div data-query-block="${attribute(serializeQueryConfig(taskBlock))}"></div><div data-sub-pages="${attribute(JSON.stringify({ depth: 1, sort: "tree", tag: "Sub" }))}"></div>`,
    text,
  );
  await act({ action: "collection.create", workspaceId: w.wid, name: "Mine", query: "#Search type:document" }, emil);
  await run("INSERT INTO templates(id,workspace_id,name,kind,payload,created_by) VALUES(?,?,?,?,?,?)", id(), w.wid, "Offer", "document", JSON.stringify({ html: "<p>x</p>", meta: { tags: [{ name: "Template" }], properties: [] } }), olga.id);
  const flow = await w.page("Flow", [], w.team, "document");
  const running = id();
  await run("INSERT INTO workflows(page_id,workspace_id,active_version_id,created_at,updated_at) VALUES(?,?,?,?,?)", flow, w.wid, running, Date.now(), Date.now()).catch(async () => {
    await run("INSERT INTO workflows(page_id,workspace_id,active_version_id,updated_at) VALUES(?,?,?,?)", flow, w.wid, running, Date.now());
  });
  await run("INSERT INTO workflow_versions(id,page_id,number,graph,graph_hash,activated_at) VALUES(?,?,?,?,?,?)", running, flow, 1, JSON.stringify({ nodes: [{ id: "n", type: "trigger.tagged", config: { tags: [ids.Flow] } }] }), "h", Date.now());

  const usage = await w.usage();
  // "Up" and "Lone" were made with the paths below them.
  assert.deepEqual(Object.values(usage).filter((t) => t.unused).map((t) => t.name).sort(), ["Free", "Lone", "Lone/Leaf"]);
  assert.equal(usage.Trashed.pages, 1);
  assert.equal(usage.Private.pages, 1);
  assert.equal(usage.Record.records, 1);
  assert.equal(usage.Up.below, 1);
  for (const name of ["Chip", "Query", "Task", "Sub", "Search", "Filter", "Personal", "Template", "Flow", "Rule", "Row template"]) assert.equal(usage[name].elsewhere, 1, name);
  // The answer names no place.
  assert.doesNotMatch(JSON.stringify(usage), /Diary|Secret|Mine/);

  // Without `used` a tag in use stays, whatever the list says.
  const every = Object.values(usage).map((t) => t.id);
  const answer = await many({ action: "tag.deleteMany", workspaceId: w.wid, tagIds: every });
  assert.equal(answer.changed, 3);
  assert.equal(answer.results.length, every.length);
  const kept = answer.results.find((r) => r.name === "Record")!;
  assert.deepEqual([kept.result, kept.records], ["in_use", 1]);
  assert.ok(!(await w.names()).some((n) => ["Free", "Lone", "Lone/Leaf"].includes(n)));
  assert.equal((await w.names()).length, every.length - 3);
});

test("merging and deleting many does what the commands for one do", async () => {
  // The same content twice: once tag by tag, once at once.
  const build = async () => {
    const w = await world();
    const t: Record<string, string> = {};
    for (const name of ["Client", "customer", "Clients", "Old", "Old/Part", "Keep"]) t[name] = await w.tag(name);
    const pages = [await w.page("A", [t.customer, t.Client]), await w.page("B", [t.Clients, t.Old]), await w.page("C", [t["Old/Part"], t.Keep])];
    const db = await w.table();
    const rows = [await w.record(db, ["customer", "Clients", "Keep"]), await w.record(db, ["Old", "Old/Part"]), await w.record(db, ["Keep"])];
    const { version, fields, views } = await database(db);
    await act({ action: "database.update", pageId: db, version, fields, views: [{ ...views[0], filters: [{ field: "topics", op: "any_of", value: "", values: ["customer", "Keep"] }, { field: "topics", op: "any_of", value: "", values: ["Old"] }] }] });
    const state = async () => ({
      names: await w.names(),
      pages: await Promise.all(pages.map(w.carried)),
      rows: await Promise.all(rows.map(w.topics)),
      filters: (await database(db)).views[0].filters,
      options: (await database(db)).fields.find((f) => f.id === "topics")!.options,
    });
    return { w, t, db, rows, state };
  };
  const single = await build(),
    bulk = await build();
  await act({ action: "tag.merge", workspaceId: single.w.wid, tagId: single.t.customer, into: single.t.Client });
  await act({ action: "tag.merge", workspaceId: single.w.wid, tagId: single.t.Clients, into: single.t.Client });
  await act({ action: "tag.delete", workspaceId: single.w.wid, tagId: single.t.Old });
  const versions = async (db: string) => Number((await one<{ n: number }>("SELECT COUNT(*) n FROM snapshots WHERE page_id=?", db))!.n);
  const before = await versions(bulk.db);
  // The target among them stays; one that is gone is named, the rest goes on.
  const merged = await many({ action: "tag.mergeMany", workspaceId: bulk.w.wid, tagIds: [bulk.t.customer, bulk.t.Client, bulk.t.Clients, id()], into: bulk.t.Client });
  assert.deepEqual(merged.results.map((r) => r.result), ["merged", "merged", "refused"]);
  assert.equal(merged.changed, 2);
  await act({ action: "tag.deleteMany", workspaceId: bulk.w.wid, tagIds: [bulk.t.Old], used: true });
  assert.deepEqual(await bulk.state(), await single.state());
  assert.deepEqual((await bulk.state()).names, ["Client", "Keep", "Old/Part"]);
  assert.deepEqual(await bulk.w.topics(bulk.rows[0]), ["Client", "Keep"]);
  // One version of the database per step, not one per tag.
  assert.equal((await versions(bulk.db)) - before, 2);
  const audits = await all<{ detail: string }>("SELECT detail FROM audit WHERE action='tag.merge' AND resource_id=?", bulk.t.Client);
  assert.deepEqual(audits.map((a) => a.detail).sort(), ["Clients → Client", "customer → Client"]);
});

test("rights are those of the commands for one, for every tag", async () => {
  const w = await world();
  const ws = await w.tag("Everywhere"),
    sales = await w.tag("Lead", w.own, mia),
    sales2 = await w.tag("Leads", w.own, mia),
    team = await w.tag("Team tag", w.team);
  // A space's owner: the tags of that space, the others stay and are not named.
  const answer = await many({ action: "tag.deleteMany", workspaceId: w.wid, tagIds: [sales2, ws, team], used: true }, mia);
  assert.deepEqual(answer.results.map((r) => [r.result, r.name]), [["deleted", "Leads"], ["refused", undefined], ["refused", undefined]]);
  assert.match(answer.results[1].error!, /Eigentümer/);
  await assert.rejects(act({ action: "tag.deleteMany", workspaceId: w.wid, tagIds: [ws], used: true }, mia), /Eigentümer/);
  await assert.rejects(act({ action: "tag.mergeMany", workspaceId: w.wid, tagIds: [sales], into: ws }, mia), /Eigentümer/);
  await assert.rejects(act({ action: "tag.scopeMany", workspaceId: w.wid, tagIds: [sales], spaceId: null }, mia), /Eigentümer/);
  assert.deepEqual(Object.keys(await w.usage(mia)), ["Lead"]);
  // Nothing to manage: nothing to see.
  await assert.rejects(w.usage(emil), /Eigentümer/);
  await assert.rejects(act({ action: "tag.usage", workspaceId: w.wid, tagIds: [ws] }, emil), /Eigentümer/);
  await assert.rejects(act({ action: "tag.deleteMany", workspaceId: w.wid, tagIds: [ws] }, { ...olga, apiScope: "read" }), /nur lesen/);
  // Only into a tag every page of the source may carry.
  await assert.rejects(act({ action: "tag.mergeMany", workspaceId: w.wid, tagIds: [ws, team], into: team }), /desselben Bereichs/);
  assert.deepEqual(await w.names(), ["Everywhere", "Lead", "Team tag"]);
  // A tag of another workspace is not found.
  const foreign = await (await world()).tag("Foreign");
  await assert.rejects(act({ action: "tag.deleteMany", workspaceId: w.wid, tagIds: [foreign], used: true }), /nicht gefunden/);
});

test("the scope of several tags: copies, removals, refusals one by one", async () => {
  const w = await world();
  const a = await w.tag("A"),
    b = await w.tag("B"),
    c = await w.tag("C");
  const outside = await w.page("Outside", [a, b], w.own);
  const db = await w.table(w.own);
  const row = await w.record(db, ["A", "B", "C"]);
  // Used outside: refused one by one, the rest changes.
  await assert.rejects(act({ action: "tag.scopeMany", workspaceId: w.wid, tagIds: [a, b], spaceId: w.team }), /außerhalb/);
  const free = await w.tag("Free");
  const some = await many({ action: "tag.scopeMany", workspaceId: w.wid, tagIds: [a, free], spaceId: w.team });
  assert.deepEqual(some.results.map((r) => r.result), ["refused", "changed"]);
  await act({ action: "tag.scopeMany", workspaceId: w.wid, tagIds: [a], spaceId: w.team, resolve: "copy" });
  await act({ action: "tag.scopeMany", workspaceId: w.wid, tagIds: [b, c], spaceId: w.team, resolve: "remove" });
  assert.deepEqual(await w.carried(outside), ["A"]);
  assert.deepEqual(await w.topics(row), ["A"]);
  assert.deepEqual((await database(db)).fields.find((f) => f.id === "topics")!.options, ["A"]);
  // Both "A" at once back to the whole workspace: one takes in the other.
  const twins = (await all<{ id: string }>("SELECT id FROM page_tags WHERE workspace_id=? AND name='A' ORDER BY id", w.wid)).map((t) => t.id);
  assert.equal(twins.length, 2);
  await assert.rejects(act({ action: "tag.scopeMany", workspaceId: w.wid, tagIds: twins, spaceId: null }), /Gleichnamige/);
  const one_ = await many({ action: "tag.scopeMany", workspaceId: w.wid, tagIds: twins, spaceId: null, mergeSameName: true });
  assert.deepEqual(one_.results.map((r) => r.result), ["changed", "merged"]);
  assert.deepEqual(await w.carried(outside), ["A"]);
});

test("MCP: list_tags and manage_tags", async () => {
  const w = await world();
  const token = (u: Identity, apiScope: Identity["apiScope"] = "write"): Identity => ({ ...u, apiScope });
  const mcp = mcpClient(handleMcpMessage);
  const call = (as: Identity, name: string, args: McpArguments) => mcp.call(as, name, { workspaceId: w.wid, ...args });
  const listing = z.object({
    tags: z.array(z.object({ id: z.string(), name: z.string(), space: z.string().optional(), readOnly: z.boolean().optional(), unused: z.boolean().optional() })),
    total: z.number(),
    nextOffset: z.number().optional(),
  });
  const list_ = async (as: Identity, args: McpArguments) => mcpJson(await call(as, "list_tags", args), listing);
  const outcome = z.object({ changed: z.number(), unchanged: z.number().optional(), results: z.array(z.object({ result: z.string(), reason: z.string().optional() })) });
  const manage = async (as: Identity, args: McpArguments) => mcpJson(await call(as, "manage_tags", args), outcome);
  const secret = await made({ action: "space.create", workspaceId: w.wid, name: "Board only", private: true }, mia);
  await w.tag("Merger", secret, mia);
  const used = await w.tag("Used"),
    usde = await w.tag("Usde"),
    path = await w.tag("Health/Skin"),
    lead = await w.tag("Lead", w.own, mia);
  await w.page("P", [usde]);
  await w.page("Q", [used]);

  const listed = await mcp.list(token(olga));
  const tool = (name: string) => listed.find((x) => x.name === name)!;
  assert.equal(tool("list_tags").annotations.readOnlyHint, true);
  assert.equal(tool("manage_tags").annotations.destructiveHint, true);
  assert.match(tool("manage_tags").description, /first show the person/);
  assert.equal((await mcp.list(token(olga, "read"))).some((x) => x.name === "manage_tags"), false);

  const list = await list_(token(olga), {});
  assert.deepEqual(list.tags.map((t) => t.name), ["Health", "Health/Skin", "Lead", "Merger", "Usde", "Used"]);
  assert.deepEqual(list.tags.find((t) => t.name === "Lead"), { id: lead, name: "Lead", spaceId: w.own, space: "Sales", pages: 0, records: 0, unused: true });
  // The owner manages the tags of a private space but does not learn its name.
  assert.equal(list.tags.find((t) => t.name === "Merger")!.space, undefined);
  assert.doesNotMatch(JSON.stringify(list), /Board only/);
  // Somebody else sees neither that tag nor claims about use.
  const seen = await list_(token(emil), {});
  assert.ok(!seen.tags.some((t) => t.name === "Merger"));
  assert.ok(seen.tags.every((t) => t.readOnly && !t.unused));
  assert.equal((await list_(token(emil), { unused: true })).tags.length, 0);
  // Pages, a text, unused only – also with a read token.
  const first = await list_(token(olga, "read"), { limit: 2 });
  // (Read tokens see a private space's tags only where they may open it.)
  assert.deepEqual([first.total, first.nextOffset, first.tags.length], [5, 2, 2]);
  assert.deepEqual((await list_(token(olga, "read"), { unused: true, spaceId: null })).tags.map((t) => t.name), ["Health", "Health/Skin"]);
  assert.deepEqual((await list_(token(olga), { query: "us" })).tags.map((t) => t.name), ["Usde", "Used"]);

  assert.match((await call(token(olga), "manage_tags", { action: "merge", tagIds: [usde] })).text, /into/);
  assert.match((await call(token(olga), "manage_tags", { action: "scope", tagIds: [usde] })).text, /spaceId/);
  const kept = await manage(token(olga), { action: "delete", tagIds: [used, path] });
  assert.deepEqual([kept.changed, kept.unchanged, kept.results.map((r) => r.result)], [1, 1, ["in_use", "deleted"]]);
  const merged = await manage(token(olga), { action: "merge", tagIds: [usde, id()], into: used });
  assert.deepEqual(merged.results.map((r) => r.result), ["merged", "refused"]);
  assert.doesNotMatch(merged.results[1].reason!, /nicht gefunden/);
  assert.equal((await manage(token(olga), { action: "scope", tagIds: [lead], spaceId: null })).changed, 1);
  assert.equal((await call(token(emil), "manage_tags", { action: "delete", tagIds: [used], deleteUsed: true })).error, true);
  assert.equal((await manage(token(olga), { action: "delete", tagIds: [used], deleteUsed: true })).changed, 1);
  assert.deepEqual(await w.names(), ["Health", "Lead", "Merger"]);
});

test("1000 tags and thousands of records: each step in one pass", async (t) => {
  const w = await world();
  const db = await w.table();
  const tags = Array.from({ length: 1000 }, (_, i) => ({ id: id(), name: `Tag ${String(i).padStart(4, "0")}` }));
  await transaction(async () => {
    await run("DELETE FROM page_tags WHERE workspace_id=?", w.wid);
    for (const [i, x] of tags.entries()) await run("INSERT INTO page_tags(id,workspace_id,name,position,created_at) VALUES(?,?,?,?,?)", x.id, w.wid, x.name, i, Date.now());
    for (let i = 0; i < 5000; i++)
      await run("INSERT INTO rows(id,page_id,cells,position) VALUES(?,?,?,?)", id(), db, JSON.stringify({ topics: [0, 7, 13].map((k) => tags[(i * 3 + k) % 800].name) }), i);
  });
  const timed = async <Input extends { action: string }>(what: string, input: Input) => {
    const start = performance.now();
    const answer = await act({ workspaceId: w.wid, ...input });
    const ms = performance.now() - start;
    t.diagnostic(`${what}: ${Math.round(ms)} ms`);
    assert.ok(ms < 20_000, `${what} took ${Math.round(ms)} ms`);
    return answer;
  };
  const usage = usageAnswer.parse(await timed("tag.usage", { action: "tag.usage" }));
  assert.equal(usage.tags.filter((x) => x.unused).length, 200);
  const all_ = tags.map((x) => x.id);
  assert.equal(bulkAnswer.parse(await timed("tag.deleteMany, unused", { action: "tag.deleteMany", tagIds: all_ })).changed, 200);
  assert.equal(bulkAnswer.parse(await timed("tag.scopeMany, 200 tags", { action: "tag.scopeMany", tagIds: all_.slice(300, 500), spaceId: w.own, resolve: "remove" })).changed, 200);
  assert.equal(bulkAnswer.parse(await timed("tag.mergeMany, 299 tags", { action: "tag.mergeMany", tagIds: all_.slice(1, 300), into: all_[0] })).changed, 299);
  assert.equal(bulkAnswer.parse(await timed("tag.deleteMany, 300 used", { action: "tag.deleteMany", tagIds: all_.slice(500, 800), used: true })).changed, 300);
  const left = new Set((await all<{ cells: string }>("SELECT cells FROM rows WHERE page_id=?", db)).flatMap((r) => topicsIn(r.cells)));
  assert.deepEqual([...left], ["Tag 0000"]);
});
