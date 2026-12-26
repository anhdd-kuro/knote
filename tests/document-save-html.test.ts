// An editor's save carries the change, not the document as HTML: the server
// renders the HTML from the merged document. An editor opened before that
// still sends it; the server does not read it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { z } from "zod";
import type { Identity } from "../modules/shared/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-save-html-"));
const { run, one, id } = await import("../modules/platform/db");
const { createWorkspace, createPage } = await import("../modules/workspaces/seed");
const { command, bootstrap, pageData } = await import("../modules/api/api");
const { ensureRowDocument } = await import("../modules/document-model/row-document");

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Ana", "ana@example.test");
const ana: Identity = { id: uid, name: "Ana", email: "ana@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" };
const wid = await createWorkspace(uid, "WS");
const space = (await bootstrap(ana, wid)).spaces[0].id;
const made = z.object({ id: z.string() });
const answer = z.object({ state: z.string() });
type Stored = { state: Uint8Array; html: string };

async function target(kind: "page" | "record") {
  if (kind === "page") {
    const pageId = await createPage(wid, space, uid, "Notes");
    const { generation } = z.object({ generation: z.string() }).parse(await pageData(ana, pageId));
    return {
      fields: { action: "document.sync", pageId, generation },
      stored: async () => (await one<Stored>("SELECT state,html FROM documents WHERE page_id=?", pageId))!,
    };
  }
  const { id: pageId } = made.parse(await command(ana, { action: "page.create", workspaceId: wid, spaceId: space, kind: "database", title: "Tasks" }));
  const { id: rowId } = made.parse(await command(ana, { action: "row.create", pageId, cells: { title: "One" } }));
  const { generation } = await ensureRowDocument((await one<Parameters<typeof ensureRowDocument>[0]>("SELECT * FROM rows WHERE id=?", rowId))!);
  return {
    fields: { action: "row.document.sync", pageId, rowId, generation },
    stored: async () => (await one<Stored>("SELECT state,html FROM row_documents WHERE row_id=?", rowId))!,
  };
}
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

for (const kind of ["page", "record"] as const)
  test(`${kind}: the first save, an ordinary one and the one on leaving store text and HTML without the editor's HTML`, async () => {
    const { fields, stored } = await target(kind);
    const editor = new Y.Doc();
    Y.applyUpdate(editor, new Uint8Array((await stored()).state));
    const write = (text: string) => {
      const before = Y.encodeStateVector(editor);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(text)]);
      const fragment = editor.getXmlFragment("default");
      fragment.insert(fragment.length, [paragraph]);
      return Y.encodeStateAsUpdate(editor, before);
    };
    const holds = async (...texts: string[]) => {
      const { html } = await stored();
      for (const text of texts) assert.equal(html.split(`<p>${text}</p>`).length, 2, `${text} once in ${html}`);
    };
    const client = crypto.randomUUID(), vector = () => base64(Y.encodeStateVector(editor));

    write("Erstes");
    answer.parse(await command(ana, { ...fields, client, vector: vector(), update: base64(Y.encodeStateAsUpdate(editor)) }));
    await holds("Erstes");
    const change = write("Zweites");
    answer.parse(await command(ana, { ...fields, client, vector: vector(), update: base64(change) }));
    await holds("Erstes", "Zweites");
    write("Drittes");
    answer.parse(await command(ana, { ...fields, update: base64(Y.encodeStateAsUpdate(editor)) }));
    await holds("Erstes", "Zweites", "Drittes");

    // An editor of the version before.
    const old = write("Viertes");
    answer.parse(await command(ana, { ...fields, client, vector: vector(), update: base64(old), html: "<p>Nicht gelesen</p>" }));
    await holds("Erstes", "Zweites", "Drittes", "Viertes");
    assert.doesNotMatch((await stored()).html, /Nicht gelesen/);
  });
