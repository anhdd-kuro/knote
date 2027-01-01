// Relations and rollups as page properties (#1972), server side: which
// records a page is linked to and what is worked out over them, always as
// one person may read them. The evaluation is the databases' own
// (modules/database-model/related-data.ts, modules/database-model/database.ts): a page counts as a record whose
// cells are its property values.
//
// A value is a list of record ids, as in a database. A record the reader may
// not read – or one of a database behind a password they have not entered –
// comes without a name, and rollups leave it out.
import { z } from "zod";
import { cellLabel, listedDatabase, ROLLUP_ERROR_TEXT } from "@/modules/database-model/cell-label";
import { ct } from "@/modules/platform/content-locale";
import { computedCells } from "@/modules/database-model/database";
import { all, run } from "@/modules/platform/db";
import { HttpError } from "@/modules/platform/http-error";
import { requireUnlocked } from "@/modules/workspaces/page-lock-check";
import { requirePage } from "@/modules/workspaces/permissions";
import { relatedForRows, schemaReader, validateDatabaseRelations } from "@/modules/database-model/related-data";
import { visibleRows } from "@/modules/record-access/row-access";
import { cellText } from "@/modules/shared/cell-text";
import { toPlain } from "@/modules/shared/inline-markdown";
import { storedLinkConfig } from "@/modules/document-model/page-meta-read";
export { storedLinkConfig };
import { isLinkProperty, type PagePropertyDef } from "@/modules/shared/page-properties";
import { foldName } from "@/modules/shared/fold-name";
import type { Field, Identity, Page, Row } from "@/modules/shared/types";

import { linkedIds } from "@/modules/document-model/page-relation";
export { linkedIds, parseRelation, MAX_LINKED_RECORDS, type LinkWriter } from "@/modules/document-model/page-relation";

// Definitions as the databases' helpers read properties.
export const asFields = (defs: readonly PagePropertyDef[]): Field[] =>
  defs.map((d) => ({ id: d.id, name: d.name, type: d.type, options: d.options, relationPage: d.relationPage, relationField: d.relationField, rollupField: d.rollupField, aggregate: d.aggregate }));
// Root for the database resolver only. It has no stored page or records.
const pseudoPage = (workspaceId: string): Page => ({
  id: "", workspace_id: workspaceId, space_id: "", parent_id: null, title: "", icon: "", cover: "",
  kind: "document", position: 0, deleted_at: null, created_by: "", updated_at: "", locked: 0,
  public_token: null, full_width: 0, font: "",
});
const emptyRecord = { position: 0, created_by: "", updated_by: "", created_at: "", updated_at: "", version: 0 };

type PageValues = { id: string; values: Record<string, unknown> };
// The relations and rollups among `defs` for some pages, as `user` reads
// them. `null` where there are none: pages without them cost no query.
export async function pageLinks(user: Identity, workspaceId: string, defs: readonly PagePropertyDef[], pages: readonly PageValues[], members: readonly { id: string; name: string }[] = []) {
  const links = defs.filter((d) => isLinkProperty(d.type));
  if (!links.length) return null;
  const fields = asFields(defs);
  const rows = pages.map((p) => ({ ...emptyRecord, id: p.id, page_id: "", cells: p.values }));
  // A count per relation loads its records, for their names.
  const names: Field[] = links.filter((d) => d.type === "relation").map((d) => ({ id: `names:${d.id}`, name: "", type: "rollup", relationField: d.id, aggregate: "count" }));
  const { related, relatedSchemas } = await relatedForRows(user, pseudoPage(workspaceId), [...fields, ...names], rows);
  const rollups = new Set(links.filter((d) => d.type === "rollup").map((d) => d.id));
  const results = new Map<string, Record<string, unknown>>();
  if (rollups.size)
    for (const row of rows) {
      const cells = computedCells(row, fields, related, relatedSchemas, undefined, rollups);
      results.set(row.id, Object.fromEntries([...rollups].map((id) => [id, cells[id]])));
    }
  const ctx = { fields, members, related, schemas: relatedSchemas, t: ct };
  const byDatabase = new Map(Object.entries(related).map(([id, list]) => [id, new Map(list.map((r) => [r.id, r]))]));
  const def = (id: string) => fields.find((f) => f.id === id);
  return {
    related,
    relatedSchemas,
    // The rollups' results of a page (error codes included, modules/database-model/cell-label.ts).
    rollups: (pageId: string) => results.get(pageId) ?? {},
    // The names of the records of a relation the reader may read.
    titles: (d: PagePropertyDef, value: unknown): string[] =>
      linkedIds(value).flatMap((id) => {
        const row = byDatabase.get(d.relationPage ?? "")?.get(id);
        return row ? [recordTitle(row, relatedSchemas[d.relationPage!])] : [];
      }),
    title: (d: PagePropertyDef, id: string): string | undefined => {
      const row = byDatabase.get(d.relationPage ?? "")?.get(id);
      return row && recordTitle(row, relatedSchemas[d.relationPage!]);
    },
    // Whether the reader may open the database of a relation at all.
    readable: (d: PagePropertyDef) => !!relatedSchemas[d.relationPage ?? ""],
    // A rollup as text; "" where it has no result.
    text: (d: PagePropertyDef, pageId: string): string => {
      const value = results.get(pageId)?.[d.id];
      return typeof value === "string" && Object.hasOwn(ROLLUP_ERROR_TEXT, value) ? "" : cellLabel(def(d.id)!, value, ctx);
    },
    // A rollup's result to compare with (modules/shared/page-properties.ts
    // matchesPropertyFilter): numbers and dates as such, the rest as text.
    filterValue(d: PagePropertyDef, pageId: string): number | string {
      const value = results.get(pageId)?.[d.id];
      if (typeof value === "number") return value;
      const label = this.text(d, pageId);
      return label && typeof value === "string" ? value : label;
    },
    // What the browser needs of it for `values`: the records it names, with
    // icon and title only, and the properties they are written with.
    forClient(values: Record<string, unknown>) {
      const shown = new Map<string, Set<string>>();
      const props = new Map<string, Set<string>>();
      const need = (databaseId: string | undefined, fieldId: string | undefined) => {
        const own = databaseId ? relatedSchemas[databaseId] : undefined;
        const field = own?.find((f) => f.id === fieldId);
        if (!databaseId || !own || !field) return;
        let set = props.get(databaseId);
        if (!set) props.set(databaseId, (set = new Set()));
        if (set.has(field.id)) return;
        set.add(field.id);
        if (field.type === "rollup") {
          need(databaseId, field.relationField);
          need(own.find((f) => f.id === field.relationField)?.relationPage, field.rollupField);
        }
      };
      for (const field of fields) {
        if (field.type === "rollup") need(fields.find((f) => f.id === field.relationField)?.relationPage, field.rollupField);
        const listed = isLinkProperty(field.type) ? listedDatabase(field, ctx) : undefined;
        if (!listed || !relatedSchemas[listed]) continue;
        need(listed, relatedSchemas[listed][0]?.id);
        // An empty entry says that the database is readable.
        const ids = shown.get(listed) ?? new Set<string>();
        for (const id of linkedIds(values[field.id])) ids.add(id);
        shown.set(listed, ids);
      }
      return {
        related: Object.fromEntries(
          [...shown].map(([databaseId, ids]) => [databaseId, [...ids].flatMap((id) => (byDatabase.get(databaseId)?.has(id) ? [titleOnly(byDatabase.get(databaseId)!.get(id)!, relatedSchemas[databaseId])] : []))]),
        ),
        relatedSchemas: Object.fromEntries(Object.entries(relatedSchemas).flatMap(([databaseId, list]) => (props.has(databaseId) ? [[databaseId, list.filter((f) => props.get(databaseId)!.has(f.id))]] : []))),
      };
    },
  };
}
const titleField = (schema: readonly Field[] | undefined) => schema?.[0]?.id ?? "title";
// The title as the relation picker shows it (modules/databases/relation-matching.ts).
const recordTitle = (row: Pick<Row, "cells">, schema: readonly Field[] | undefined) => toPlain(cellText(row.cells[titleField(schema)] ?? row.cells.title)) || ct("Ohne Titel", "Untitled");
function titleOnly(row: Row, schema: readonly Field[] | undefined): Row {
  const key = titleField(schema);
  return { ...emptyRecord, id: row.id, page_id: row.page_id, icon: row.icon, cells: { title: row.cells.title, [key]: row.cells[key] } };
}

// The records of a database with their titles, for the picker, for names in
// Markdown and for the tools of AI assistants; null where the person cannot
// open it.
export async function linkableRecords(user: Identity, workspaceId: string, databaseId: string) {
  const there = await schemaReader(user, pseudoPage(workspaceId))(databaseId);
  if (!there) return null;
  const rows = (await all<Omit<Row, "cells"> & { cells: string }>("SELECT * FROM rows WHERE page_id=? ORDER BY position", databaseId)).map((r) => ({ ...r, cells: z.record(z.string(), z.unknown()).parse(JSON.parse(r.cells)) }));
  return { page: there.page, fields: there.fields, rows: (await visibleRows(user, there.page, rows)).map((r) => titleOnly(r, there.fields)) };
}
// Ids or titles as ids (Markdown, AI assistants). Of several records with
// the same title the one that is linked already; `unknown` and `several` are
// what names none or more than one.
export async function recordsByName(user: Identity, def: PagePropertyDef, workspaceId: string, names: readonly string[], previous: unknown = []) {
  const kept = new Set(linkedIds(previous));
  const found = def.relationPage ? await linkableRecords(user, workspaceId, def.relationPage) : null;
  const ids: string[] = [],
    unknown: string[] = [],
    several: string[] = [];
  const byTitle = new Map<string, string[]>();
  for (const r of found?.rows ?? []) {
    const key = foldName(recordTitle(r, found!.fields));
    byTitle.set(key, [...(byTitle.get(key) ?? []), r.id]);
  }
  const readable = new Set(found?.rows.map((r) => r.id));
  for (const name of names) {
    if (readable.has(name) || kept.has(name)) ids.push(name);
    else {
      const same = byTitle.get(foldName(name)) ?? [];
      const open = same.filter((id) => !ids.includes(id));
      const chosen = open.find((id) => kept.has(id)) ?? (same.length === 1 ? same[0] : undefined);
      if (chosen) ids.push(chosen);
      else (same.length ? several : unknown).push(name);
    }
  }
  return { ids: [...new Set(ids)], unknown, several, hidden: [...kept].filter((id) => !readable.has(id)) };
}
// `property.target`: what the picker of a page's relation offers, and the
// properties a rollup over it can read.
export async function propertyTarget(user: Identity, workspaceId: string, databaseId: string) {
  const found = await linkableRecords(user, workspaceId, databaseId);
  if (!found) throw new HttpError(404, "Seite nicht gefunden.");
  return { fields: found.fields, rows: found.rows };
}

// ---- Definitions ----

// A relation's database and a rollup's relation, property and calculation,
// checked as a database's own properties are. `defs` are the others of the
// context (modules/shared/page-properties.ts contextOf).
export async function checkLinkConfig(user: Identity, workspaceId: string, def: PagePropertyDef, defs: readonly PagePropertyDef[], before?: PagePropertyDef) {
  if (!isLinkProperty(def.type)) return;
  const others = defs.filter((d) => d.id !== def.id && d.type === "relation");
  const fields = asFields([...others, def]);
  await validateDatabaseRelations(user, pseudoPage(workspaceId), fields, asFields([...others, ...(before ? [before] : [])]));
  if (def.type === "relation" && def.relationPage !== before?.relationPage) await requireUnlocked(user, await requirePage(user, def.relationPage!));
}
// A record that became part of another one (merged contacts,
// modules/contacts/contact-duplicates.ts): pages linked to it link to the kept one.
export async function repointPageRelations(databaseId: string, from: string, to: string) {
  for (const v of await all<{ page_id: string; property_id: string; value: string; config: string | null }>(
    "SELECT v.page_id,v.property_id,v.value,d.config FROM page_property_values v JOIN page_property_defs d ON d.id=v.property_id WHERE d.type='relation' AND v.value LIKE ?",
    `%${from}%`,
  )) {
    if (storedLinkConfig(v.config).relationPage !== databaseId) continue;
    const ids = linkedIds(JSON.parse(v.value));
    await run("UPDATE page_property_values SET value=? WHERE page_id=? AND property_id=?", JSON.stringify([...new Set(ids.map((id) => (id === from ? to : id)))]), v.page_id, v.property_id);
  }
}
