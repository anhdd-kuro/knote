import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
import { readExportZip } from "./helpers/read-export-zip";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-zip-records-"));
const { all, run, id } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command } = await import("../modules/api/api");
const { writeZip } = await import("../modules/import-export/archive");
const { importZip } = await import("../modules/import-export/zip-import");
const { matchRecordPages } = await import("../modules/import-export/importers/notion-tree");
const { exportMarkdown } = await import("../modules/import-export/markdown-export");
const { withContentLocale } = await import("../modules/platform/content-locale");
const { ensureCatalog } = await import("../modules/i18n/i18n-catalogs-server");

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Ada", "ada@example.test");
const owner: Identity = { id: uid, name: "Ada", email: "ada@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" };
const workspaceId = await withContentLocale("en", () => createWorkspace(uid, "ZIP"));
const create = async <Input extends { action: string }>(input: Input) => createdResult(await command(owner, { workspaceId, ...input })).id;
const space = (name: string, parentId?: string) => create({ action: "space.create", name, parentId });
const records = async (spaceId: string) =>
  (await all<{ cells: string; html: string | null }>(
    "SELECT r.cells, d.html FROM rows r JOIN pages p ON p.id=r.page_id LEFT JOIN row_documents d ON d.row_id=r.id WHERE p.space_id=? ORDER BY r.position",
    spaceId,
  )).map(({ cells, html }) => ({ cells: JSON.parse(cells), html }));

test("Notion's sorted _all.csv keeps duplicate titles with the right HTML bodies", async () => {
  const db = "Projects " + "a".repeat(32);
  const alpha = "b".repeat(32), beta = "c".repeat(32);
  const row = (id: string) => `<tr id="${id}"><td class="cell-title">Meeting</td></tr>`;
  const page = (project: string) =>
    `<article class="page"><header><h1 class="page-title">Meeting</h1><table class="properties"><tr class="property-row property-row-text"><th>Project</th><td>${project}</td></tr></table></header><div class="page-body"><p>${project} notes</p></div></article>`;
  const zip = await writeZip(new Map([
    [db + ".html", Buffer.from(`<table class="collection-content"><tbody>${row(alpha)}${row(beta)}</tbody></table>`)],
    [db + ".csv", Buffer.from("Name,Project\nMeeting,Alpha\nMeeting,Beta\n")],
    [db + "_all.csv", Buffer.from("Name,Project\nMeeting,Beta\nMeeting,Alpha\n")],
    [`Projects/Meeting ${alpha}.html`, Buffer.from(page("Alpha"))],
    [`Projects/Meeting ${beta}.html`, Buffer.from(page("Beta"))],
  ]));
  const target = await space("Notion");
  const result = await importZip(owner, workspaceId, target, zip);
  assert.equal(result.pages, 1);
  const rows = await records(target);
  assert.deepEqual(rows.map(({ cells }) => cells.f1), ["Beta", "Alpha"]);
  for (const { cells, html } of rows) assert.ok(html?.includes(cells.f1 + " notes"), `${cells.f1}: ${html}`);
});

test("a Notion page without some properties keeps the record its page id names", () => {
  const header = ["Name", "Status", "Team", "Project", "Code"];
  const rows = [["M", "Open", "Red", "Alpha", "A"], ["M", "Open", "Red", "", "B"]];
  const page = (id: string, columns: number[], row: number) => ({
    key: "M " + id.repeat(32),
    title: "M",
    properties: () => new Map(columns.map((c) => [header[c], rows[row][c]])),
  });
  for (const second of [[1, 2, 3, 4], [1, 2]]) {
    const pages = [page("a", [1, 2], 0), page("b", second, 1)];
    const { matched } = matchRecordPages(header, rows, pages, pages.map(({ key, title }) => ({ id: key.slice(-32), title })));
    assert.deepEqual([matched.get(0), matched.get(1)], pages.map((x) => x.key));
  }
});

test("a Notion page that contradicts its own record cannot take one another page fully agrees with", () => {
  const header = ["Name", "Team", "Status", "Code"];
  const rows = [["M", "Red", "Open", "A"], ["M", "Blue", "Closed", "B"], ["M", "Red", "Open", "C"]];
  const pages = rows.map((row, i) => ({
    key: "M " + "abc"[i].repeat(32),
    title: "M",
    properties: () => new Map([["Team", row[1]], ["Status", row[2]], ["Code", i ? row[3] : "B"]]),
  }));
  const { matched } = matchRecordPages(header, rows, pages, pages.map(({ key, title }) => ({ id: key.slice(-32), title })));
  assert.deepEqual([0, 1, 2].map((i) => matched.get(i)), pages.map((x) => x.key));
});

test("shared Notion properties cannot take a later unique match or displace an explicit page id", () => {
  const page = (id: string, project: string) => ({
    key: "Meeting " + id.repeat(32),
    title: "Meeting",
    properties: () => new Map([["Status", "Open"], ["Project", project]]),
  });
  const pages = [page("a", ""), page("b", "Beta")];
  const table = pages.map(({ key, title }) => ({ id: key.slice(-32), title }));
  const header = ["Name", "Status", "Project"];
  const rows = [["Meeting", "Open", "Beta"], ["Meeting", "Open", "Alpha"]];
  const sorted = matchRecordPages(header, rows, pages, table);
  assert.equal(sorted.matched.get(0), pages[1].key);
  assert.equal(sorted.matched.get(1), pages[0].key);
  const single = matchRecordPages(header, rows.slice(0, 1), pages, table.slice(1));
  assert.equal(single.matched.get(0), pages[1].key);
  assert.deepEqual(single.unmatched, [pages[0].key]);

  const gamma = page("c", "Gamma");
  const partial = matchRecordPages(header, [...rows, ["Meeting", "Open", "Gamma"]], [gamma, ...pages], [
    table[1],
    { id: "", title: "Meeting" },
    { id: "", title: "Meeting" },
  ]);
  assert.equal(partial.matched.get(2), gamma.key, "a page without a table id still matches by property");

  const bare = { ...page("d", ""), properties: () => new Map<string, string>() };
  const extra = { ...page("e", ""), properties: () => new Map<string, string>() };
  const displaced = matchRecordPages(header, rows, [extra, pages[1], bare], [bare, pages[1]].map(({ key, title }) => ({ id: key.slice(-32), title })));
  assert.equal(displaced.matched.get(0), pages[1].key);
  assert.equal(displaced.matched.get(1), bare.key);
  assert.deepEqual(displaced.unmatched, [extra.key], "a page of the table keeps a row before a page without a table id");
});

test("more than a hundred Notion pages with one title are matched by their properties, alone or together", () => {
  const header = ["Name", "Status", "Project", "Phase"];
  const cells = Array.from({ length: 120 }, (_, i) => i < 60 ? ["Open", `Project ${i}`, ""] : ["Open", `Shared ${i % 10}`, `Phase ${Math.floor(i / 10)}`]);
  const pages = cells.map((values, i) => ({
    key: `Meeting ${i.toString(16).padStart(32, "0")}`,
    title: "Meeting",
    properties: () => new Map(values.map((value, c) => [header[c + 1], value])),
  }));
  const table = pages.map(({ key, title }) => ({ id: key.slice(-32), title }));
  const { matched, unmatched } = matchRecordPages(header, cells.map((values) => ["Meeting", ...values]).reverse(), pages, table);
  assert.deepEqual(unmatched, []);
  assert.deepEqual(pages.map((_, i) => matched.get(119 - i)), pages.map(({ key }) => key));
});

test("in a large group of one title an empty column keeps its place and a page with a table id goes first", () => {
  const header = ["Name", "Left", "Right"];
  const page = (i: number, left: string, right: string) => ({
    key: `Meeting ${i.toString(16).padStart(32, "0")}`,
    title: "Meeting",
    properties: () => new Map([["Left", left], ["Right", right]]),
  });
  const ids = (pages: ReturnType<typeof page>[]) => pages.map(({ key, title }) => ({ id: key.slice(-32), title }));
  const cells = [["X", ""], ["", "X"], ["X", "Y"], ["Y", "X"], ...Array.from({ length: 116 }, () => ["", ""])];
  const pages = cells.map(([left, right], i) => page(i, left, right));
  const swapped = [cells[1], cells[0], ...cells.slice(2)].map((values) => ["Meeting", ...values]);
  const columns = matchRecordPages(header, swapped, pages, ids(pages));
  assert.equal(columns.matched.get(0), pages[1].key);
  assert.equal(columns.matched.get(1), pages[0].key);

  const linked = Array.from({ length: 120 }, (_, i) => page(i, `Value ${i}`, ""));
  const rows = linked.map((_, i) => ["Meeting", `Value ${i}`, ""]);
  const loose = page(500, "Value 0", "");
  const first = matchRecordPages(header, rows, [loose, ...linked], ids(linked));
  assert.equal(first.matched.get(0), linked[0].key);
  assert.deepEqual(first.unmatched, [loose.key]);

  const shared = Array.from({ length: 99 }, (_, i) => page(i, i % 2 ? "Alpha" : "Beta", ""));
  const alpha = page(500, "Alpha", "");
  const beta = page(501, "Beta", "");
  const rest = matchRecordPages(
    header,
    [...shared.map((_, i) => ["Meeting", i % 2 ? "Alpha" : "Beta", ""]), ["Meeting", "Alpha", ""], ["Meeting", "Beta", ""]],
    [beta, alpha, ...shared],
    [...ids(shared), { id: "", title: "Meeting" }, { id: "", title: "Meeting" }],
  );
  assert.equal(rest.matched.get(99), alpha.key);
  assert.equal(rest.matched.get(100), beta.key);
});

for (const locale of ["en", "ja", "fr"] as const) {
  test(`Markdown ZIP (${locale}) restores the tree and each unnamed or escaped record's body`, async () => {
    const source = await space("Parent");
    const spaceId = await space("Child", source);
    const root = await create({ action: "page.create", spaceId, title: "Root", kind: "document" });
    const pageId = await create({ action: "page.create", spaceId, title: "Notes", kind: "database", parentId: root });
    const titles = ["Normal", "", "Record", "@Team", "'@Team", "- Draft", "Team", ""];
    for (const [index, title] of titles.entries()) {
      const row = await create({ action: "row.create", pageId, cells: { title } });
      await run("UPDATE rows SET content=? WHERE id=?", `<p>Body ${index}</p>`, row);
      if (index === 1) await create({ action: "page.create", spaceId, title: "Leaf", kind: "document", parentId: pageId, parentRowId: row });
    }
    await ensureCatalog(locale);
    const { bytes } = await withContentLocale(locale, () => exportMarkdown(owner, { spaceId: source, format: "zip", includeSubpages: false }));
    const target = await space("Restored");
    const zip = locale === "en" ? await writeZip(new Map([...(await readExportZip(bytes))].reverse())) : bytes;
    await withContentLocale("en", () => importZip(owner, workspaceId, target, zip));
    const tree = await all<{ title: string; parent: string | null; position: number | null }>(
      "SELECT p.title, q.title AS parent, r.position FROM pages p LEFT JOIN pages q ON p.parent_id=q.id LEFT JOIN rows r ON p.parent_row_id=r.id WHERE p.space_id=? ORDER BY p.title",
      target,
    );
    assert.deepEqual(tree.map(({ title, parent, position }) => [title, parent, position]), [
      ["Child", null, null],
      ["Leaf", "Notes", 1],
      ["Notes", "Root", null],
      ["Root", "Child", null],
    ]);
    const rows = await records(target);
    assert.deepEqual(rows.map(({ html }) => html?.match(/Body \d+/)?.[0]), titles.map((_, index) => `Body ${index}`));
    assert.deepEqual(rows.map(({ cells }) => cells.title ?? ""), titles);
    assert.doesNotMatch(rows[1].html ?? "", /Leaf/);
  });
}
