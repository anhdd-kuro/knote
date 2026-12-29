// How the people and linked records of properties that change their type are
// called (./type-changes.ts): by names the acting person may read, others
// "not available". Used by the conversion of the values
// (modules/databases/type-conversion-server.ts) and of the options
// (./select-conversion-server.ts).
import { workspaceMembers } from "@/modules/workspaces/bootstrap-pages";
import { ct } from "@/modules/platform/content-locale";
import { all } from "@/modules/platform/db";
import { isGuest } from "@/modules/workspaces/permissions";
import { visibleRows } from "@/modules/record-access/row-access";
import { computedCells } from "./database";
import { relatedForRows, schemaReader } from "./related-data";
import { titleDisplayText } from "./title-input";
import { becomesNames, namedIds, type TypeChange } from "./type-changes";
import type { Identity, Page, Row } from "@/modules/shared/types";

async function linkedTitles(user: Identity, page: Page, databaseId: string, ids: string[], members: { id: string; name: string; email: string }[]) {
  const titles = new Map<string, string>();
  const schema = await schemaReader(user, page)(databaseId);
  const title = schema?.fields[0];
  if (!schema || !title) return titles;
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const stored = await all<Row & { cells: string }>(`SELECT * FROM rows WHERE page_id=? AND id IN (${part.map(() => "?").join(",")})`, databaseId, ...part);
    const rows = await visibleRows(user, schema.page, stored.map((r): Row => ({ ...r, cells: JSON.parse(r.cells) })));
    // A title worked out by a formula or rollup is stored nowhere.
    const linked = title.type === "formula" || title.type === "rollup" ? await relatedForRows(user, schema.page, schema.fields, rows) : null;
    for (const r of rows) {
      const cells = linked ? computedCells(r, schema.fields, linked.related, linked.relatedSchemas) : r.cells;
      titles.set(r.id, titleDisplayText(title, cells[title.id], { members, fields: schema.fields, schemas: linked?.relatedSchemas }) || ct("Ohne Titel", "Untitled"));
    }
  }
  return titles;
}
// How the people and linked records of these changes are called.
export async function namesFor(user: Identity, page: Page, changes: TypeChange[]) {
  const wanted = changes.filter(becomesNames);
  if (!wanted.length) return undefined;
  const ids = new Map(wanted.map((c) => [c, new Set<string>()]));
  for (const table of ["rows", "row_templates"] as const)
    for (const row of await all<{ cells: string }>(`SELECT cells FROM ${table} WHERE page_id=?`, page.id)) {
      const cells: Row["cells"] = JSON.parse(row.cells || "{}");
      for (const [c, set] of ids) for (const one of namedIds(cells[c.after.id])) set.add(one);
    }
  const { members } = await workspaceMembers(user, page.workspace_id, await isGuest(user, page.workspace_id));
  const names = new Map(members.map((m) => [m.id, m.name.trim() || m.email]));
  for (const [c, set] of ids)
    if (c.before.type === "relation" && c.before.relationPage)
      for (const [row, title] of await linkedTitles(user, page, c.before.relationPage, [...set], members)) names.set(row, title);
  return (one: string) => names.get(one) || ct("Nicht verfügbar", "Not available");
}
