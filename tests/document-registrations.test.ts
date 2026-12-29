// What the documents ask of publishing, journal and workflows
// (modules/api/document-registrations.ts). Without a registration both slots
// throw: a rename never leaves the old title in a text whose readers are
// unknown, and no tag counts as unused because nobody was asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { write } from "./rights/pages-content";
import { as, open, owner, workspace } from "./rights/world";
import { createdResult } from "./helpers/created-result";
import { one, run } from "../modules/platform/db";
import { registeredServedPages, registerServedPages, SERVED_PAGES_NOT_REGISTERED } from "../modules/document-model/served-pages";
import { tagPlaces, TAG_PLACES_NOT_REGISTERED } from "../modules/documents/tag-places";
import { tagUsage } from "../modules/documents/tag-usage-server";
import { writeGraph } from "../modules/workflows/draft";
import { emptyGraph } from "../modules/workflows/graph";

const slots: typeof globalThis & { flowplanServedPages?: unknown; flowplanTagPlaces?: unknown } = globalThis;
const make = async (title: string, kind = "document") => createdResult(await as(owner, { action: "page.create", workspaceId: workspace, spaceId: open.space, title, kind })).id;

test("a rename that cannot ask what a link shows fails and changes nothing", async () => {
  const target = await make("Plan");
  const doc = await make("Links to it");
  const text = `<p><a href="/#page=${target}" data-page-link="">Plan</a></p>`;
  await write(doc, text);
  await as(owner, { action: "page.publish", pageId: doc, enabled: true });
  const rename = async () => await as(owner, { action: "page.update", pageId: target, patch: { title: "Plan B" } });
  const title = async () => (await one<{ title: string }>("SELECT title FROM pages WHERE id=?", target))?.title;
  const served = registeredServedPages();
  Reflect.deleteProperty(slots, "flowplanServedPages");
  try {
    assert.throws(() => registeredServedPages(), { code: SERVED_PAGES_NOT_REGISTERED, message: /modules\/api\/document-registrations/ });
    await assert.rejects(rename(), { code: SERVED_PAGES_NOT_REGISTERED });
    assert.equal(await title(), "Plan");
  } finally {
    registerServedPages(served);
  }
  // Registered: the publication shows the document but not the target, so the title is not written.
  await rename();
  assert.equal(await title(), "Plan B");
  const html = (await one<{ html: string }>("SELECT html FROM documents WHERE page_id=?", doc))?.html ?? "";
  assert.doesNotMatch(html, /Plan/);
});

test("a tag only a workflow's draft or a journal's template names is used", async () => {
  const tag = async (name: string) => createdResult(await as(owner, { action: "tag.save", workspaceId: workspace, name, spaceId: null })).id;
  const inDraft = await tag("Draft only"),
    inTemplate = await tag("Template only"),
    nowhere = await tag("Nowhere");
  const flow = await make("Flow", "workflow");
  const doc = new Y.Doc();
  writeGraph(doc, { ...emptyGraph(), nodes: [{ id: "n", type: "trigger.tagged", typeVersion: 1, label: "", note: "", disabled: false, position: { x: 0, y: 0 }, config: { tags: [inDraft] } }] });
  await run("UPDATE workflow_drafts SET state=? WHERE page_id=?", Y.encodeStateAsUpdate(doc), flow);
  const journal = await make("Journal", "journal");
  await run("INSERT INTO journal_templates(journal_id,hash,html,created_at) VALUES(?,?,?,?)", journal, "h", `<p><span data-tag="${inTemplate}">Template only</span></p>`, Date.now());
  const usage = await tagUsage(workspace);
  assert.deepEqual([inDraft, inTemplate, nowhere].map((id) => usage.get(id)?.elsewhere), [1, 1, 0]);

  const places = tagPlaces();
  Reflect.deleteProperty(slots, "flowplanTagPlaces");
  try {
    assert.throws(() => tagPlaces(), { code: TAG_PLACES_NOT_REGISTERED, message: /modules\/api\/document-registrations/ });
    await assert.rejects(tagUsage(workspace), { code: TAG_PLACES_NOT_REGISTERED });
  } finally {
    slots.flowplanTagPlaces = places;
  }
});
