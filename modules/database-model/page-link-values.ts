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
import { cellLabel, listedDatabase, ROLLUP_ERROR_TEXT } from "./cell-label";
import { ct } from "@/modules/platform/content-locale";
import { computedCells } from "./database";
import { cellText } from "@/modules/shared/cell-text";
import { toPlain } from "@/modules/shared/inline-markdown";
import { relatedForRows } from "./related-data";
import { isLinkProperty, type PagePropertyDef, type PortableProperty } from "@/modules/shared/page-properties";
import type { Field, Identity, Page, Row } from "@/modules/shared/types";
import { linkedIds } from "@/modules/document-model/page-relation";

// Definitions as the databases' helpers read properties.
export const asFields = (defs: readonly PagePropertyDef[]): Field[] =>
  defs.map((d) => ({ id: d.id, name: d.name, type: d.type, options: d.options, relationPage: d.relationPage, relationField: d.relationField, rollupField: d.rollupField, aggregate: d.aggregate }));
// Root for the database resolver only. It has no stored page or records.
export const pseudoPage = (workspaceId: string): Page => ({
  id: "", workspace_id: workspaceId, space_id: "", parent_id: null, title: "", icon: "", cover: "",
  kind: "document", position: 0, deleted_at: null, created_by: "", updated_at: "", locked: 0,
  public_token: null, full_width: 0, font: "",
});
const rollupText = z.string();
const rollupNumber = z.number();
const emptyRecord = { position: 0, created_by: "", updated_by: "", created_at: "", updated_at: "", version: 0 };

type PageValues = { id: string; values: Row["cells"] };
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
  const results = new Map<string, Row["cells"]>();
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
    titles: (d: PagePropertyDef, value: PortableProperty["value"]): string[] =>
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
      const text = rollupText.safeParse(value).data;
      return text && Object.hasOwn(ROLLUP_ERROR_TEXT, text) ? "" : cellLabel(def(d.id)!, value, ctx);
    },
    // A rollup's result to compare with (modules/shared/page-properties.ts
    // matchesPropertyFilter): numbers and dates as such, the rest as text.
    filterValue(d: PagePropertyDef, pageId: string): number | string {
      const value = results.get(pageId)?.[d.id];
      const number = rollupNumber.safeParse(value);
      if (number.success) return number.data;
      const label = this.text(d, pageId);
      return label ? (rollupText.safeParse(value).data ?? label) : label;
    },
    // What the browser needs of it for `values`: the records it names, with
    // icon and title only, and the properties they are written with.
    forClient(values: Row["cells"]) {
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
export const recordTitle = (row: Pick<Row, "cells">, schema: readonly Field[] | undefined) => toPlain(cellText(row.cells[titleField(schema)] ?? row.cells.title)) || ct("Ohne Titel", "Untitled");
export function titleOnly(row: Row, schema: readonly Field[] | undefined): Row {
  const key = titleField(schema);
  return { ...emptyRecord, id: row.id, page_id: row.page_id, icon: row.icon, cells: { title: row.cells.title, [key]: row.cells[key] } };
}
