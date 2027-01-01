import { z } from "zod";
import { all, one } from "@/modules/platform/db";
import { db } from "@/modules/platform/db-driver";
import { HttpError } from "@/modules/platform/http-error";
import { requireUnlocked } from "@/modules/workspaces/page-lock-check";
import { requirePage, type AccessRow } from "@/modules/workspaces/permissions";
import { visibleRows } from "@/modules/record-access/row-access";
import type { PagePropertyDef, PageMeta, PortableProperty } from "@/modules/shared/page-properties";
import type { Identity, Page } from "@/modules/shared/types";

export const MAX_LINKED_RECORDS = 500;
const id = z.string();
export const linkedIds = (value: PortableProperty["value"]): string[] => (Array.isArray(value) ? value.filter((v): v is string => id.safeParse(v).success) : []);

// ---- Setting a relation ----

// Whose rights a value is checked with, and what the page has already: a
// link the person cannot see stays when they add another one.
export type LinkWriter = { user: Identity; previous?: unknown };
export async function parseRelation(def: PagePropertyDef, value: PageMeta["values"][string], workspaceId: string, writer?: LinkWriter): Promise<string[] | null> {
  const list = Array.isArray(value) ? value : [value];
  if (list.length > MAX_LINKED_RECORDS || !list.every((v): v is string => id.safeParse(v).success)) throw new HttpError(400, `${def.name}: Ungültiger Wert.`);
  const ids = [...new Set(list)];
  if (!ids.length) return null;
  const kept = new Set(linkedIds(writer?.previous));
  if (writer && ids.every((id) => kept.has(id))) return ids;
  if (!def.relationPage) throw new HttpError(400, "Relationsziel fehlt.");
  const target = writer ? await requirePage(writer.user, def.relationPage) : await one<Page>("SELECT * FROM pages WHERE id=?", def.relationPage);
  if (writer) await requireUnlocked(writer.user, target!);
  if (target?.workspace_id !== workspaceId || target.kind !== "database") throw new HttpError(400, "Relation muss auf eine Datenbank im Arbeitsbereich zeigen.");
  const rows = await all<AccessRow>(`SELECT id,access,created_by FROM rows WHERE page_id=? AND id IN ${db.dialect.jsonValues()}`, target.id, JSON.stringify(ids));
  const allowed = new Set((writer ? await visibleRows(writer.user, target, rows) : rows).map((r) => r.id));
  // From a template, a copy or an import: the records that are here.
  if (!writer) {
    const here = ids.filter((id) => allowed.has(id));
    return here.length ? here : null;
  }
  if (ids.some((id) => !allowed.has(id) && !kept.has(id))) throw new HttpError(400, "Verknüpfter Eintrag fehlt.");
  return ids;
}
