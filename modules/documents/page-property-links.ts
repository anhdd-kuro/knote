// Reading, setting and checking page relations. The shared rollup calculation
// lives in modules/database-model/page-link-values.ts.
import { z } from "zod";
import { all, run } from "@/modules/platform/db";
import { HttpError } from "@/modules/platform/http-error";
import { requireUnlocked } from "@/modules/workspaces/page-lock-check";
import { requirePage } from "@/modules/workspaces/permissions";
import { schemaReader, validateDatabaseRelations } from "@/modules/database-model/related-data";
import { visibleRows } from "@/modules/record-access/row-access";
import { storedLinkConfig } from "@/modules/document-model/page-meta-read";
export { storedLinkConfig };
import { isLinkProperty, type PagePropertyDef } from "@/modules/shared/page-properties";
import { foldName } from "@/modules/shared/fold-name";
import type { Identity, Row } from "@/modules/shared/types";

import { asFields, pseudoPage, recordTitle, titleOnly } from "@/modules/database-model/page-link-values";
export { asFields, pageLinks } from "@/modules/database-model/page-link-values";
import { linkedIds } from "@/modules/document-model/page-relation";
export { linkedIds, parseRelation, MAX_LINKED_RECORDS, type LinkWriter } from "@/modules/document-model/page-relation";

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
export async function recordsByName(user: Identity, def: PagePropertyDef, workspaceId: string, names: readonly string[], previous: Parameters<typeof linkedIds>[0] = []) {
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
