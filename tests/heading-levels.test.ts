// A page has one main heading, its title: the document's own headings are one
// level lower for screen readers, in the editor and where it is only read,
// and stay as written in what is stored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { installDom } from "./helpers/dom-window";
import { generateJSON } from "@tiptap/html/server";
const { documentExtensions, documentSchema } = await import("../modules/document-model/document-schema");
const { headingLevels } = await import("../modules/editor-kit/heading-levels");
const { applyHeadingLevels } = await import("../modules/editor-kit/heading-levels-shown");

const nodeAttrs = z.object({ type: z.object({ attrs: z.record(z.string(), z.string()) }) });
const html = "<h1>Ergebnisse</h1><p>Text</p><h2>Offen</h2><h4>Klein</h4>";

test("a document's headings are one level below the page's title", (t) => {
  installDom(t);
  const doc = documentSchema().nodeFromJSON(generateJSON(html, documentExtensions));
  const levels = headingLevels(doc)
    .find()
    .map((d) => nodeAttrs.parse(d).type.attrs["aria-level"]);
  assert.deepEqual(levels, ["2", "3", "5"]);
  const root = document.createElement("div");
  root.innerHTML = html;
  applyHeadingLevels(root);
  assert.deepEqual([...root.querySelectorAll("[aria-level]")].map((h) => `${h.tagName} ${h.getAttribute("aria-level")}`), ["H1 2", "H2 3", "H4 5"]);
});

test("a document without level 1 headings already fits below the title", (t) => {
  installDom(t);
  const without = html.replace("<h1>Ergebnisse</h1>", "");
  assert.equal(headingLevels(documentSchema().nodeFromJSON(generateJSON(without, documentExtensions))).find().length, 0);
  const root = document.createElement("div");
  root.innerHTML = without;
  applyHeadingLevels(root);
  assert.equal(root.querySelectorAll("[aria-level]").length, 0);
});

test("every editor of a page's text has them, and the open page's heading says its title", () => {
  for (const file of ["screens/ui/editor", "screens/ui/encrypted-editor", "publishing/ui/shared-editor"]) assert.match(readFileSync(`modules/${file}.tsx`, "utf8"), /^\s+HeadingLevels,$/m, file);
  assert.match(readFileSync("modules/documents/ui/read-only-document.tsx", "utf8"), /applyHeadingLevels\(root\)/);
});
