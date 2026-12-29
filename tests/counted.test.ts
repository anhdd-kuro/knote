// Numbers with their noun (modules/i18n/counted.ts), the line an import ends with, and
// the start of a text cut at a word (modules/shared/excerpt.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { keysOf } from "./helpers/keys-of";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-counted-"));
const { counted, COUNTED, importedLine } = await import("../modules/i18n/counted");
const { excerpt } = await import("../modules/shared/excerpt");
const { MoreValues } = await import("../modules/databases/ui/more-values");
const { zipSummary } = await import("../modules/import-export/import-wizard");
const { importZip } = await import("../modules/import-export/zip-import");
const { run, id } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { bootstrap } = await import("../modules/api/api");
const { writeZip } = await import("../modules/import-export/archive");
import type { Identity } from "../modules/shared/types";

const en = (_: string, text: string) => text;
const de = (text: string) => text;

test("one of a thing is singular, in both source languages", () => {
  for (const what of keysOf(COUNTED))
    for (const t of [de, en]) {
      assert.match(counted(t, what, 1), /^1 /);
      assert.notEqual(counted(t, what, 1).slice(2), (what === "chapters" || what === "errors") && t === de ? "" : counted(t, what, 3).slice(2), what);
    }
  assert.equal(counted(en, "databases", 1), "1 database");
  assert.equal(counted(en, "reportNotes", 1), "1 note in the import report");
  assert.equal(counted(de, "openQuestions", 1), "1 offene Frage");
});

test("an import ends with the numbers its preview showed", async () => {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Counter", "counter@example.test");
  const user: Identity = { id: uid, name: "Counter", email: "counter@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" };
  const workspace = await createWorkspace(uid, "Count");
  const space = (await bootstrap(user, workspace)).spaces[0].id;
  const files = { "Wiki/Start.md": "# Start\n", "Wiki/Team/Plan.md": "# Plan\n", "Wiki/Team/Guests.csv": "Name,City\nMia,Bonn\nBo,Kiel\n" };
  const preview = zipSummary(Object.entries(files).map(([name, text]) => ({ name, size: text.length, dir: false })));
  const result = await importZip(user, workspace, space, await writeZip(new Map(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]))));
  assert.deepEqual([preview.pages, preview.databases], [2, 1]);
  assert.deepEqual([result.pages, result.databases, result.whiteboards], [3, 1, 0]);
  const shown = { ...result, pages: result.pages - result.databases - result.whiteboards };
  assert.equal(importedLine(en, shown), "Imported: 2 pages, 1 database, 2 records.");
  assert.equal(importedLine(en, {}), "Imported: 0 pages.");
});

test("an excerpt ends at a word", () => {
  assert.equal(excerpt("Planted the first row of beans today", 20), "Planted the first…");
  assert.equal(excerpt("Short"), "Short");
});

test("what a cell has no room for is a number with the names as its title", () => {
  // Compiled by the React Compiler: only a render gives it its memo.
  assert.match(renderToStaticMarkup(createElement(MoreValues, { names: ["Mia", "Bo"] })), /title="Mia, Bo"/);
});

test("no count is put before a noun that only has its plural", () => {
  // `{rows.length} {t("Einträge", "records")}` says "1 records".
  const noun = /\} (?:\{" "\})?\$?\{t\("(?:Einträge|Seiten|Dateien|Gruppen|Links|Bedingungen|Tage|Ports|Journaltage|Karten|Kommentare|Datenbanken)[ "]/;
  // Always more than one, and "3 / 7 files".
  const fine = /=== 1 \?|die ersten 100 von|\} \/ \{/;
  const found: string[] = [];
  for (const file of readdirSync("modules", { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    readFileSync(join("modules", file), "utf8")
      .split("\n")
      .forEach((line, i) => noun.test(line) && !fine.test(line) && found.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`));
  }
  assert.deepEqual(found, [], "counted() in modules/i18n/counted.ts has both");
});
