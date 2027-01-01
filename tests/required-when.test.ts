// "Nur wenn …" of required properties (#1953, modules/database-model/field-required.ts): a
// property is required only in the records that match its conditions. The
// rule itself, every way a record is written, people who may not read what
// a condition looks at, and changes to the properties it names.
import { z } from "zod";
import { createdResult } from "./helpers/created-result";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Field, Filter as ViewFilter, FilterGroup, Identity, Row, View } from "../modules/shared/types";

type Filter = ViewFilter & { kind: "condition" };
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-required-when-"));
const { all, one, run, id } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command, bootstrap, database, pageData, rows } = await import("../modules/api/api");
const required = await import("../modules/database-model/field-required");
const { withDefaults } = await import("../modules/database-model/field-defaults");
const { applyQueue } = await import("../modules/offline/offline-queue");
const { databaseGroups } = await import("../modules/database-model/database-groups");
const { getForm, saveFormSubmission } = await import("../modules/forms/forms");
const forms = await import("../modules/database-model/form-settings");
const { validateSurvey } = await import("../modules/database-model/survey");
const { sharedContent, mutateSharedContent } = await import("../modules/publishing/shared-content");
const { importMarkdownRecords } = await import("../modules/import-export/markdown-records");
const { receiveInboundMail } = await import("../modules/capture/inbound-mail");
const { captureRecord } = await import("../modules/capture/capture");
const { exportArchive, importArchive } = await import("../modules/import-export/archive");
const { englishMessage } = await import("../modules/i18n/i18n-errors");

async function person(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await person("owner"),
  editor = await person("editor");
const wid = await createWorkspace(owner.id, "Catalogue");
await run("INSERT INTO members VALUES(?,?,?)", wid, editor.id, "editor");
const space = (await bootstrap(owner, wid)).spaces[0].id;

const is = (field: string, value: string): Filter => ({ kind: "condition", field, op: "eq", value });
const when = (join: "and" | "or", ...rules: FilterGroup["rules"]): FilterGroup => ({ kind: "group", join, rules });
function condition(rule: FilterGroup["rules"][number]) {
  assert.equal(rule.kind, "condition");
  return rule;
}
const title: Field = { id: "title", name: "Name", type: "text" };
const type: Field = { id: "type", name: "Type", type: "select", options: ["Price", "Text"] };
const quantity: Field = { id: "quantity", name: "Quantity", type: "number", required: true, requiredWhen: when("and", is("type", "Price")) };
const schema = [title, type, quantity];

async function databaseWith(name: string, fields: Field[], views?: unknown[]) {
  const pageId = createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: space, title: name, kind: "database" })).id;
  await save(owner, pageId, () => fields, views ? { views } : {});
  return pageId;
}
type Schema = { fields: Field[]; views: View[]; version: number };
const seen = async (user: Identity, pageId: string): Promise<Schema> => {
  const data = await pageData(user, pageId, { presence: false });
  assert.ok("database" in data && data.database);
  return data.database;
};
async function save(user: Identity, pageId: string, change: (fields: Field[]) => Field[], extra: { views?: unknown[]; optionRenames?: { field: string; from: string; to: string }[] } = {}) {
  const { fields, views, version } = await seen(user, pageId);
  await command(user, { action: "database.update", pageId, version, fields: change(structuredClone(fields)), views, ...extra });
}
const stored = async (pageId: string, fieldId = "quantity") => (await database(pageId)).fields.find((f) => f.id === fieldId);
const rowOf = async (pageId: string, rowId: string) => (await rows(pageId)).find((r) => r.id === rowId)!;
const byTitle = async (pageId: string, name: string) => (await rows(pageId)).find((r) => r.cells.title === name)!;
const create = async (pageId: string, cells: Row["cells"], user = owner) =>
  createdResult(await command(user, { action: "row.create", pageId, cells })).id;
const update = async (pageId: string, rowId: string, cells: Row["cells"], user = owner) =>
  command(user, { action: "row.update", pageId, rowId, version: (await rowOf(pageId, rowId)).version, cells });
const refused = (name: string) => new RegExp(`„${name}“ ist ein Pflichtfeld`);

/* ---------- The rule ---------- */

test("required only in the records that match, with And and Or", () => {
  assert.equal(required.requiredIn(quantity, { type: "Price" }, schema), true);
  assert.equal(required.requiredIn(quantity, { type: "Text" }, schema), false);
  assert.equal(required.requiredIn(quantity, {}, schema), false);
  const rule = when("or", is("type", "Text"), when("and", is("type", "Price"), { kind: "condition", field: "title", op: "contains", value: "x" }));
  const several: Field = { ...quantity, requiredWhen: rule };
  assert.deepEqual(
    [{ type: "Text" }, { type: "Price" }, { type: "Price", title: "Box" }].map((cells) => required.requiredIn(several, cells, [title, type, several])),
    [true, false, true],
  );
  // Without a condition: everywhere, as before.
  assert.equal(required.requiredIn({ ...quantity, requiredWhen: when("and") }, {}, schema), true);
  assert.equal(required.requiredIn({ ...quantity, required: undefined }, { type: "Price" }, schema), false);
  assert.deepEqual(required.missingRequired(schema, { type: "Price" }).map((f) => f.id), ["quantity"]);
  assert.deepEqual(required.missingRequired(schema, { type: "Text" }), []);
  assert.equal(required.missingCount(quantity, [{ cells: { type: "Price" } }, { cells: { type: "Text" } }, { cells: { type: "Price", quantity: 0 } }], schema), 1);
});

test("a change is judged on the values after it", () => {
  const cleared = (patch: Row["cells"], before: Row["cells"]) => required.clearedRequired(schema, patch, before)?.id;
  assert.equal(cleared({ quantity: null }, { type: "Price", quantity: 3 }), "quantity");
  assert.equal(cleared({ quantity: null }, { type: "Text", quantity: 3 }), undefined);
  assert.equal(cleared({ quantity: null, type: "Text" }, { type: "Price", quantity: 3 }), undefined, "the same change ends the rule");
  assert.equal(cleared({ quantity: null, type: "Price" }, { type: "Text", quantity: 3 }), "quantity", "the same change starts it");
  assert.equal(cleared({ type: "Price" }, { type: "Text" }), undefined, "required and empty afterwards: missing, not refused");
});

test("new records: plain defaults first, then what the rules ask for, in circles as well", () => {
  const unit = (rule: FilterGroup, extra: Partial<Field> = {}): Field => ({ id: "unit", name: "Unit", type: "select", options: ["Piece", "Kilo"], required: true, requiredWhen: rule, ...extra });
  const made = (fields: Field[], cells: Row["cells"] = {}, mode?: "missing") => withDefaults(fields, cells, { creator: null, mode });
  const ofPrice = when("and", is("type", "Price"));
  // The first option only where the condition holds.
  assert.deepEqual(made([title, type, unit(ofPrice)], { type: "Text" }), { type: "Text" });
  assert.equal(made([title, type, unit(ofPrice)], { type: "Price" }).unit, "Piece");
  // A default of the other property counts, wherever it stands.
  const priced: Field = { ...type, defaultValue: { kind: "value", value: "Price" } };
  assert.equal(made([unit(ofPrice), title, priced]).unit, "Piece");
  // A plain default is given either way.
  assert.equal(made([title, type, unit(ofPrice, { defaultValue: { kind: "value", value: "Kilo" } })]).unit, "Kilo");
  // An import's empty value stays unless the property is required there.
  assert.equal(made([title, type, unit(ofPrice)], { type: "Text", unit: "" }, "missing").unit, "");
  assert.equal(made([title, type, unit(ofPrice)], { type: "Price", unit: "" }, "missing").unit, "Piece");
  // One after the other, against the schema's order: c, then b, then a.
  const chain = (fid: string, rule: FilterGroup): Field => ({ id: fid, name: fid, type: "select", options: [`${fid}1`, `${fid}2`], required: true, requiredWhen: rule });
  assert.deepEqual(made([chain("a", when("and", is("b", "b1"))), chain("b", when("and", is("c", "c1"))), { ...chain("c", when("and")), requiredWhen: undefined }]), { c: "c1", b: "b1", a: "a1" });
  // Two that require each other: nothing starts by itself, one brings the other.
  const circle = [chain("a", when("and", is("b", "b1"))), chain("b", when("and", is("a", "a1")))];
  assert.deepEqual(made(circle), {});
  assert.deepEqual(made(circle, { a: "a1" }), { a: "a1", b: "b1" });
  // A value that ends the rule that asked for it stays: it ends.
  const empty = (field: string): Filter => ({ kind: "condition", field, op: "empty", value: "" });
  assert.deepEqual(made([chain("a", when("and", empty("b"))), chain("b", when("and", empty("a")))]), { a: "a1" });
  // Offline the same.
  const shown = applyQueue([], [{ id: "c1", kind: "create", pageId: "p", rowId: "r1", cells: { type: "Price" }, at: Date.now() }], "p", { fields: [title, type, unit(ofPrice)], creator: owner.id });
  assert.equal(shown[0].cells.unit, "Piece");
});

test("grouped by such a property, the empty group is the ordinary one", () => {
  const field: Field = { ...type, required: true, requiredWhen: when("and", is("title", "x")) };
  const row: Row = { id: "a", page_id: "p", cells: { type: "Price" }, position: 0, created_at: "", created_by: owner.id, updated_at: "", updated_by: owner.id, version: 1 };
  const groups = databaseGroups([row], field, {}, [], (de) => de);
  assert.equal(groups.find((g) => g.key === "empty")?.label, "Ohne Gruppe");
});

/* ---------- Stored ---------- */

test("what is stored: conditions that can be judged, only with the switch", async () => {
  const computed: Field = { id: "calc", name: "Calc", type: "formula", formula: "1" };
  const rule = when("and", is("type", "Price"), is("quantity", "1"), is("calc", "1"), is("title", "@me"), { kind: "condition", field: "type", op: "gt", value: "1" }, is("title", ""));
  const pageId = await databaseWith("Stored", [...schema.slice(0, 2), { ...quantity, requiredWhen: rule }, computed]);
  assert.deepEqual((await stored(pageId))?.requiredWhen?.rules.map((r) => condition(r).field), ["type"]);
  await save(owner, pageId, (fields) => fields.map((f) => (f.id === "quantity" ? { ...f, required: undefined } : f)));
  assert.equal((await stored(pageId))?.requiredWhen, undefined);
  // An empty group: required everywhere.
  await save(owner, pageId, (fields) => fields.map((f) => (f.id === "quantity" ? { ...f, required: true, requiredWhen: when("and") } : f)));
  assert.deepEqual([(await stored(pageId))?.required, (await stored(pageId))?.requiredWhen], [true, undefined]);
  // A property that never was there.
  await assert.rejects(
    save(owner, pageId, (fields) => fields.map((f) => (f.id === "quantity" ? { ...f, requiredWhen: when("and", is("nowhere", "x")) } : f))),
    (e: Error & { status?: number }) => e.status === 400 && /unbekannte Eigenschaft/.test(e.message) && !/nowhere/.test(e.message) && englishMessage(e.message) !== e.message,
  );
});

test("a condition goes with its property; without any the switch goes off", async () => {
  const kind: Field = { id: "kind", name: "Kind", type: "text" };
  const both = { ...quantity, requiredWhen: when("or", is("type", "Price"), is("kind", "Sale")) };
  const pageId = await databaseWith("Follow", [title, type, kind, both]);
  // Renamed option.
  await save(owner, pageId, (fields) => fields.map((f) => (f.id === "type" ? { ...f, options: ["Amount", "Text"] } : f)), { optionRenames: [{ field: "type", from: "Price", to: "Amount" }] });
  const amount = (await stored(pageId))?.requiredWhen?.rules[0];
  assert.ok(amount?.kind === "condition");
  assert.equal(amount.value, "Amount");
  // A removed option matches nothing: nobody has to fill it in.
  await save(owner, pageId, (fields) => fields.map((f) => (f.id === "type" ? { ...f, options: ["Text"] } : f)));
  const free = await create(pageId, { title: "Free", type: "Text", quantity: 1 });
  await update(pageId, free, { quantity: null });
  // Select to text keeps the meaning, text to number does not.
  await save(owner, pageId, (fields) => fields.map((f) => (f.id === "type" ? { id: "type", name: "Type", type: "text" } : f)));
  assert.equal((await stored(pageId))?.requiredWhen?.rules.length, 2);
  await save(owner, pageId, (fields) => fields.map((f) => (f.id === "kind" ? { ...f, type: "number" } : f)));
  assert.deepEqual((await stored(pageId))?.requiredWhen?.rules.map((r) => condition(r).field), ["type"]);
  // Deleted: the last condition, and the requirement with it.
  await save(owner, pageId, (fields) => fields.filter((f) => f.id !== "type"));
  assert.deepEqual([(await stored(pageId))?.required, (await stored(pageId))?.requiredWhen], [undefined, undefined]);
});

test("tags: renamed ones are followed, deleted ones leave the condition", async () => {
  const saveTag = async (values: { name: string; tagId?: string }) => command(owner, { action: "tag.save", workspaceId: wid, ...values });
  const tag = createdResult(await saveTag({ name: "Goods" })).id;
  const tags: Field = { id: "tags", name: "Tags", type: "multiselect", tagOptions: true };
  const pageId = await databaseWith("Tagged", [title, tags]);
  await save(owner, pageId, (fields) => [...fields, { ...quantity, requiredWhen: when("and", { kind: "condition", field: "tags", op: "any_of", value: "", values: ["Goods"] }) }]);
  await saveTag({ tagId: tag, name: "Wares" });
  const wares = (await stored(pageId))?.requiredWhen?.rules[0];
  assert.ok(wares?.kind === "condition");
  assert.deepEqual(wares.values, ["Wares"]);
  await command(owner, { action: "tag.delete", workspaceId: wid, tagId: tag });
  assert.equal((await stored(pageId))?.required, undefined);
});

/* ---------- Every way in ---------- */

test("the API: creating, changing, bulk changes, boards", async () => {
  const unit: Field = { id: "unit", name: "Unit", type: "select", options: ["Piece", "Kilo"], required: true, requiredWhen: when("and", is("type", "Price")) };
  const views = [{ id: "board", name: "Board", type: "board", filters: [], sorts: [], groupBy: "unit" }];
  const pageId = await databaseWith("Written", [...schema, unit], views);
  const text = await create(pageId, { title: "Text", type: "Text", quantity: 1 });
  assert.equal((await rowOf(pageId, text)).cells.unit, undefined);
  const price = await create(pageId, { title: "Price", type: "Price", quantity: 2 });
  assert.equal((await rowOf(pageId, price)).cells.unit, "Piece");
  await update(pageId, text, { quantity: null });
  // Another value makes it required while it is empty: taken, and missing.
  await update(pageId, text, { type: "Price" });
  assert.deepEqual(required.missingRequired((await database(pageId)).fields, (await rowOf(pageId, text)).cells).map((f) => f.id), ["quantity", "unit"]);
  await assert.rejects(() => update(pageId, price, { quantity: null }), refused("Quantity"));
  const selection = await Promise.all([text, price].map(async (rid) => ({ id: rid, version: (await rowOf(pageId, rid)).version })));
  const bulk = (cells: Row["cells"]) => command(owner, { action: "rows.bulk", pageId, operation: "update", rows: selection, cells });
  await assert.rejects(() => bulk({ quantity: null }), refused("Quantity"));
  // The empty column is there, but not for a card that needs a value.
  await assert.rejects(
    async () =>
      command(owner, { action: "row.move", pageId, viewId: "board", version: (await database(pageId)).version, rowId: price, rowVersion: (await rowOf(pageId, price)).version, targetId: text, placement: "after", group: { from: '"Piece"', to: "empty" } }),
    refused("Unit"),
  );
  await bulk({ quantity: null, type: "Text" });
  assert.equal((await rowOf(pageId, price)).cells.quantity ?? null, null);
  await command(owner, { action: "row.move", pageId, viewId: "board", version: (await database(pageId)).version, rowId: price, rowVersion: (await rowOf(pageId, price)).version, targetId: text, placement: "after", group: { from: '"Piece"', to: "empty" } });
  assert.ok(!(await rowOf(pageId, price)).cells.unit);
});

test("imports, record templates, quick capture and Markdown", async () => {
  const unit: Field = { id: "unit", name: "Unit", type: "select", options: ["Piece", "Kilo"], required: true, requiredWhen: when("and", is("type", "Price")) };
  const pageId = await databaseWith("Imported", [...schema, unit]);
  await command(owner, { action: "rows.import", pageId, rows: [{ title: "A", type: "Price", unit: "" }, { title: "B", type: "Text", unit: "" }] });
  assert.deepEqual([(await byTitle(pageId, "A")).cells.unit, (await byTitle(pageId, "B")).cells.unit], ["Piece", ""]);
  // Updating by a key: an empty column clears only where it may.
  await update(pageId, (await byTitle(pageId, "B")).id, { quantity: 5 });
  await command(owner, { action: "rows.import", pageId, rows: [{ title: "B", quantity: null }], match: { fieldId: "title" } });
  assert.equal((await byTitle(pageId, "B")).cells.quantity ?? null, null);
  await update(pageId, (await byTitle(pageId, "A")).id, { quantity: 5 });
  await assert.rejects(() => command(owner, { action: "rows.import", pageId, rows: [{ title: "A", quantity: null }], match: { fieldId: "title" } }), refused("Quantity"));
  await importMarkdownRecords(owner, pageId, new Map([["C.md", Buffer.from("---\nType: Price\n---\nText")], ["D.md", Buffer.from("---\nType: Text\n---\nText")]]));
  assert.deepEqual([(await byTitle(pageId, "C")).cells.unit, (await byTitle(pageId, "D")).cells.unit], ["Piece", undefined]);
  await captureRecord(owner, { pageId, title: "E", fields: { type: "Price" } });
  assert.equal((await byTitle(pageId, "E")).cells.unit, "Piece");
  const template = id();
  await run("INSERT INTO row_templates(id,page_id,name,cells,html,created_by) VALUES(?,?,?,?,?,?)", template, pageId, "Price list", JSON.stringify({ title: "F", type: "Price" }), "", owner.id);
  await command(owner, { action: "row.create", pageId, templateId: template, cells: {} });
  assert.equal((await byTitle(pageId, "F")).cells.unit, "Piece");
});

test("mail into a database and a page moved into one", async () => {
  const unit: Field = { id: "unit", name: "Unit", type: "select", options: ["Piece"], required: true, requiredWhen: when("and", is("type", "Price")) };
  const pageId = await databaseWith("Inbox", [title, { ...type, defaultValue: { kind: "value", value: "Price" } }, unit]);
  const address = createdResult(await command(owner, { action: "inbound.save", workspaceId: wid, pageId, senders: ["example.org"] })).id;
  const token = (await one<{ token: string }>("SELECT token FROM inbound_addresses WHERE id=?", address))!.token;
  await receiveInboundMail(token, { from: "ada@example.org", to: [], subject: "Mail", text: "Text", html: "", messageId: "m@example.org", date: new Date(), attachments: [] });
  assert.equal((await byTitle(pageId, "Mail")).cells.unit, "Piece");
  const loose = createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: space, title: "Moved", kind: "document" })).id;
  await command(owner, { action: "page.toRecord", pageId: loose, databaseId: pageId });
  assert.equal((await byTitle(pageId, "Moved")).cells.unit, "Piece");
});

test("automations: cleared only where the record does not need it", async () => {
  const pageId = await databaseWith("Automated", [...schema, { id: "go", name: "Go", type: "checkbox" }]);
  await command(owner, { action: "database.settings", pageId, settings: { automations: [{ id: "a", name: "Clear", trigger: { type: "changed", field: "go" }, actions: [{ type: "set", field: "quantity", value: "" }] }] } });
  const text = await create(pageId, { title: "T", type: "Text", quantity: 1 }),
    price = await create(pageId, { title: "P", type: "Price", quantity: 1 });
  await update(pageId, text, { go: true });
  // As for any required property, the change that starts such a rule is refused.
  await assert.rejects(() => update(pageId, price, { go: true }), refused("Quantity"));
  assert.ok(!(await rowOf(pageId, text)).cells.quantity);
  assert.equal((await rowOf(pageId, price)).cells.quantity, 1);
});

test("share links: the rule holds, its conditions are not sent", async () => {
  const pageId = await databaseWith("Shared", schema);
  const row = await create(pageId, { title: "P", type: "Price", quantity: 1 });
  const token = z.object({ token: z.string() }).parse(await command(owner, { action: "share.create", pageId, role: "editor", includeChildren: false, name: "Guests" })).token;
  assert.ok(!JSON.stringify(await sharedContent(token, pageId)).includes("requiredWhen"));
  const change = async (cells: Row["cells"]) => mutateSharedContent(token, { action: "cells", pageId, rowId: row, version: (await sharedContent(token, pageId, row)).version, cells });
  await assert.rejects(() => change({ quantity: null }), refused("Quantity"));
  await change({ quantity: null, type: "Text" });
  assert.equal((await rowOf(pageId, row)).cells.quantity ?? null, null);
});

/* ---------- Forms ---------- */

test("forms ask while the answers match, and the server checks again", async () => {
  const pageId = await databaseWith("Form", schema);
  await command(owner, { action: "form.update", pageId, enabled: true, internal: false, anonymous: true });
  await saveFormSubmission(pageId, null, { title: "Text", type: "Text" });
  await assert.rejects(() => saveFormSubmission(pageId, null, { title: "Price", type: "Price" }), /Quantity: Bitte ausfüllen/);
  await saveFormSubmission(pageId, null, { title: "Price", type: "Price", quantity: "3" });
  const config = forms.formConfigSchema.parse({});
  const asked = (values: Row["cells"], fields = schema, settings = config) => forms.withRequiredProperties(fields, settings, values).requiredFields;
  assert.deepEqual(asked({}), []);
  assert.deepEqual(asked({ type: "Price" }), ["quantity"]);
  assert.deepEqual(forms.withRequiredProperties(schema, config).requiredFields, [], "without answers: only what is always required");
  // Numbers come as text.
  const note: Field = { id: "note", name: "Note", type: "text", required: true, requiredWhen: when("and", { kind: "condition", field: "quantity", op: "gt", value: "9" }) };
  assert.deepEqual(asked({ quantity: "10" }, [title, { ...quantity, required: undefined, requiredWhen: undefined }, note]), ["note"]);
});

test("forms: a condition on a property that is not asked is answered and not sent", async () => {
  const token = async (pageId: string) => (await one<{ token: string }>("SELECT token FROM forms WHERE page_id=?", pageId))!.token;
  const make = async (name: string, defaultValue?: string) => {
    const pageId = await databaseWith(name, [title, { ...type, ...(!!(defaultValue) && { defaultValue: { kind: "value", value: defaultValue } }) }, quantity]);
    await command(owner, { action: "form.update", pageId, enabled: true, internal: false, anonymous: true, config: { ...forms.formConfigSchema.parse({}), hiddenFields: ["type"] } });
    const form = await getForm(await token(pageId), null);
    assert.ok(form && "fields" in form);
    assert.ok(!JSON.stringify(form.fields).includes('"type","op"'), "no condition");
    assert.ok(!JSON.stringify(form.fields).includes("Price"));
    return pageId;
  };
  // The record will be a price: always asked for. Otherwise never.
  const price = await make("Hidden price", "Price");
  await assert.rejects(() => saveFormSubmission(price, null, { title: "A" }), /Quantity: Bitte ausfüllen/);
  const none = await make("Hidden none");
  await saveFormSubmission(none, null, { title: "B" });
  // Partly settled: the asked rest stays.
  const mixed: Field = { ...quantity, requiredWhen: when("or", is("type", "Price"), is("title", "Now")) };
  const settled = (cells: Row["cells"]) => required.settledRules([title, type, mixed], new Set(["title"]), cells)[2];
  assert.deepEqual([settled({ type: "Price" }).required, settled({ type: "Price" }).requiredWhen], [true, undefined]);
  assert.deepEqual(settled({}).requiredWhen?.rules, [is("title", "Now")]);
});

test("surveys follow the same rule", () => {
  const survey = forms.formConfigSchema.parse({
    survey: { enabled: true, items: [{ kind: "question", id: "q1", type: "single", field: "type" }, { kind: "question", id: "q2", type: "number", field: "quantity" }] },
  }).survey!;
  const errors = (values: Row["cells"]) => Object.keys(validateSurvey(forms.surveyRequired(survey, schema, values), schema, values).errors);
  assert.deepEqual(errors({ type: "Text" }), []);
  assert.deepEqual(errors({ type: "Price" }).length, 1);
});

/* ---------- Rights ---------- */

const secret: Field = { id: "secret", name: "Margin", type: "select", options: ["Low", "High"], access: { read: "owners", write: "owners" } };
test("a condition on a hidden property: nothing told, nothing refused, nothing lost", async () => {
  const unit: Field = { id: "unit", name: "Unit", type: "select", options: ["Piece"], required: true, requiredWhen: when("and", is("secret", "High")) };
  const pageId = await databaseWith("Secret", [title, { ...secret, defaultValue: { kind: "value", value: "High" } }, { ...quantity, requiredWhen: when("and", is("secret", "High")) }, unit]);
  const mine = await seen(editor, pageId);
  assert.ok(!mine.fields.some((f) => f.id === "secret"), "hidden from the editor");
  assert.ok(!/requiredWhen|"required"|High|Margin/.test(JSON.stringify(await pageData(editor, pageId, { presence: false }))));
  // The value cannot be found out by trying to clear, nor by a filled-in option.
  const rid = await create(pageId, { title: "A", quantity: 1 }, editor);
  assert.equal((await rowOf(pageId, rid)).cells.unit, undefined);
  await update(pageId, rid, { quantity: null }, editor);
  // Whoever sees it is held to it.
  await update(pageId, rid, { quantity: 2 });
  await assert.rejects(() => update(pageId, rid, { quantity: null }), refused("Quantity"));
  // The editor saves the schema: the rule stays, whatever they send for it.
  await save(editor, pageId, (fields) => fields.map((f) => (f.id === "quantity" ? { ...f, name: "Amount", required: true } : f)));
  const kept = await stored(pageId);
  assert.deepEqual([kept?.name, kept?.required, kept?.requiredWhen?.rules], ["Amount", true, [is("secret", "High")]]);
  // Guessing: a hidden property answers like one that is not there.
  const guess = async (field: string) => {
    try {
      await save(editor, pageId, (fields) => fields.map((f) => (f.id === "title" ? { ...f, required: true, requiredWhen: when("and", is(field, "High")) } : f)));
    } catch (e) {
      assert.ok(e instanceof Error);
      return e.message;
    }
    return "saved";
  };
  assert.match(await guess("secret"), /unbekannte Eigenschaft/);
  assert.equal(await guess("secret"), await guess("nowhere"));
  // A copy the editor makes does not carry it either.
  const copy = createdResult(await command(editor, { action: "page.duplicate", pageId })).id;
  assert.ok(!JSON.stringify((await database(copy)).fields).includes("requiredWhen"));
  // Guests of a link and of a form: the same.
  const token = z.object({ token: z.string() }).parse(await command(owner, { action: "share.create", pageId, role: "editor", includeChildren: false, name: "Guests" })).token;
  await mutateSharedContent(token, { action: "cells", pageId, rowId: rid, version: (await sharedContent(token, pageId, rid)).version, cells: { quantity: null } });
  await command(owner, { action: "form.update", pageId, enabled: true, internal: false, anonymous: true });
  await saveFormSubmission(pageId, null, { title: "Guest" });
  assert.equal((await byTitle(pageId, "Guest")).cells.unit, undefined);
});

test("a record link that does not show the property of a condition", async () => {
  const pageId = await databaseWith("Record link", schema);
  const row = await create(pageId, { title: "P", type: "Price", quantity: 1 });
  const link = async () => z.object({ token: z.string() }).parse(await command(owner, { action: "record.share.create", pageId, rowId: row, role: "editor", name: "Guest" })).token;
  const show = (fields: string[]) => command(owner, { action: "record.share.fields", pageId, rowId: row, fields });
  const clear = async (token: string) => mutateSharedContent(token, { action: "cells", pageId, rowId: row, version: (await sharedContent(token, pageId, row)).version, cells: { quantity: null } });
  const token = await link();
  await show(["type", "quantity"]);
  await assert.rejects(() => clear(token), refused("Quantity"));
  await show(["quantity"]);
  await clear(token);
  assert.equal((await rowOf(pageId, row)).cells.quantity ?? null, null);
});

/* ---------- Copies ---------- */

test("duplicates, templates, archives and JSON exports keep the rule with their own records", async () => {
  const pageId = await databaseWith("Copied", schema);
  const first = await create(pageId, { title: "First", type: "Text" });
  await save(owner, pageId, (fields) => [
    ...fields.filter((f) => f.id !== "quantity"),
    { id: "part", name: "Part of", type: "relation", relationPage: pageId },
  ]);
  await save(owner, pageId, (fields) => [...fields, { ...quantity, requiredWhen: when("or", is("type", "Price"), is("part", first)) }]);
  const check = async (copy: string) => {
    const record = (await all<{ id: string }>("SELECT id FROM rows WHERE page_id=?", copy))[0].id;
    assert.notEqual(record, first);
    const rule = await stored(copy);
    assert.equal(rule?.required, true);
    assert.deepEqual(rule?.requiredWhen?.rules.map((r) => condition(r).value), ["Price", record]);
  };
  const template = createdResult(await command(owner, { action: "template.save", pageId, name: "Copied" })).id;
  await check(createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: space, title: "From template", templateId: template })).id);
  await check(createdResult(await command(owner, { action: "page.duplicate", pageId })).id);
  const target = await createWorkspace(owner.id, "Restored");
  await importArchive(owner, target, await exportArchive(owner, wid));
  await check((await one<{ id: string }>("SELECT id FROM pages WHERE workspace_id=? AND title='Copied' AND kind='database'", target))!.id);
  const again = (await one<{ id: string }>("SELECT id FROM templates WHERE workspace_id=?", target))!.id;
  await check(createdResult(await command(owner, { action: "page.create", workspaceId: target, spaceId: (await bootstrap(owner, target)).spaces[0].id, title: "Again", templateId: again })).id);
  const plain = await createWorkspace(owner.id, "JSON");
  const dataPage = await pageData(owner, pageId, { presence: false });
  assert.ok("database" in dataPage && dataPage.database && dataPage.rows);
  const { rows: data, database: d } = dataPage;
  await command(owner, { action: "workspace.import", workspaceId: plain, spaceId: (await bootstrap(owner, plain)).spaces[0].id, backup: { format: "flowplan-1", pages: [{ id: pageId, title: "Copied", kind: "database", parent_id: null, data: { database: d, rows: data } }] } });
  await check((await one<{ id: string }>("SELECT id FROM pages WHERE workspace_id=? AND title='Copied'", plain))!.id);
  // A relation that lost its database takes its condition along.
  const lost = required.copiedRequiredRules([type, { id: "part", name: "Part", type: "relation" }, { ...quantity, requiredWhen: when("and", is("part", "r")) }], new Map())[2];
  assert.deepEqual([lost.required, lost.requiredWhen], [undefined, undefined]);
});
