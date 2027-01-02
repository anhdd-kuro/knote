import type { Row } from "@/modules/shared/record-types";
import { z } from "zod";
import { spacesTable } from "@/modules/platform/db-schema/spaces";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { HttpError } from "@/modules/platform/http-error";
import { all, one } from "@/modules/platform/db";
import { orm } from "@/modules/platform/orm";
import { pagePropertyValuesTable } from "@/modules/platform/db-schema/page-property-values";
import { pagesTable } from "@/modules/platform/db-schema/pages";
import { pageRole, requireMember } from "@/modules/workspaces/permissions";
import { lockedPageIds } from "@/modules/workspaces/page-locks";
import { isEncryptedPage } from "@/modules/workspaces/encrypted-space";
import { isInfoProperty, isLinkProperty } from "@/modules/shared/page-properties";
import { pageLinks } from "./page-property-links";
import { contextProperties, valuesOf, workspaceProperties } from "./page-properties-server";
import { MAX_CARD_PROPERTIES, cardFieldsOf } from "@/modules/workspaces/subspace-tree";
import { spaceProperty } from "@/modules/workspaces/subspaces";
import type { Identity, Page, Space } from "@/modules/shared/types";

const uuid = z.string().uuid();

// GET /api/space-cards?space=…[&properties=id,id] (#858): the values of the
// properties the sub-space's cards show (the stored choice, or the
// properties named – the choice just made, before it is saved), for its
// top-level pages the person may open – no page behind a journal PIN not
// entered, nothing of an end-to-end encrypted space (pages there carry no
// properties), nothing in the trash or archived. Values by page and
// property id; empty ones left out. Properties named must be ones the
// space's pages can have (of the workspace or this space); others are
// left out.
type CardValues = Record<string, Record<string, z.util.JSONType>>;
export async function spaceCardValues(user: Identity, spaceId: string, named?: string[]): Promise<{ values: CardValues }> {
  const space = await one<Space>("SELECT * FROM spaces WHERE id=?", spaceId);
  if (!space || space.deleted_at) throw new HttpError(404, "Bereich nicht gefunden.");
  await requireMember(user, space.workspace_id);
  const properties: string[] = [];
  for (const propertyId of named ? new Set(z.array(uuid).max(MAX_CARD_PROPERTIES).parse(named)) : cardFieldsOf(space.card_fields).properties)
    if (await spaceProperty(propertyId, space))
      properties.push(propertyId);
  const values: CardValues = {};
  if (!properties.length || (await isEncryptedPage({ space_id: space.id }))) return { values };
  const locked = await lockedPageIds(user, space.workspace_id);
  const pages = await all<Page>(
    "SELECT * FROM pages WHERE space_id=? AND parent_id IS NULL AND parent_row_id IS NULL AND deleted_at IS NULL AND archived_at IS NULL AND COALESCE(synced,0)=0 AND template_draft IS NULL",
    space.id,
  );
  const readable = new Set<string>();
  for (const p of pages) if (!locked.has(p.id) && (await pageRole(user, p))) readable.add(p.id);
  if (!readable.size) return { values };
  const pv = pagePropertyValuesTable;
  for (const v of await orm
    .select({ page_id: pv.page_id, property_id: pv.property_id, value: pv.value })
    .from(pv)
    .innerJoin(pagesTable, eq(pagesTable.id, pv.page_id))
    .where(and(eq(pagesTable.space_id, space.id), inArray(pv.property_id, properties)))) {
    if (!readable.has(v.page_id)) continue;
    try {
      (values[v.page_id] ||= {})[v.property_id] = JSON.parse(v.value);
    } catch {}
  }
  await linkTexts(user, space, properties, [...readable], values);
  return { values };
}
// Relations and rollups among them as text: the linked records' titles and
// the results as this person reads them (#1972).
async function linkTexts(user: Identity, space: Space, properties: string[], pageIds: string[], values: Record<string, Row["cells"]>) {
  const defs = await contextProperties(space.workspace_id, space.id);
  const wanted = defs.filter((d) => properties.includes(d.id) && isLinkProperty(d.type));
  if (!wanted.length) return;
  const relations = await valuesOf(defs.filter((d) => d.type === "relation").map((d) => d.id));
  const links = (await pageLinks(user, space.workspace_id, defs, pageIds.map((id) => ({ id, values: relations.get(id) ?? {} }))))!;
  for (const pageId of pageIds)
    for (const def of wanted) {
      const linked = relations.get(pageId)?.[def.type === "rollup" ? (def.relationField ?? "") : def.id];
      const text = linked === undefined ? "" : def.type === "rollup" ? links.text(def, pageId) : links.titles(def, linked).join(", ");
      if (text) (values[pageId] ||= {})[def.id] = text;
      else delete values[pageId]?.[def.id];
    }
}

// Read through the same page, space and property checks as the cards.
export async function topPageValues(user: Identity, workspaceId: string, propertyId: string, spaceId?: string) {
  const def = (await workspaceProperties(workspaceId)).find((d) => d.id === propertyId);
  if (!def || isInfoProperty(def.type)) return {};
  const stored = def.type === "rollup" ? def.relationField : def.id;
  if (!stored) return {};
  const s = spacesTable, p = pagesTable, v = pagePropertyValuesTable;
  const spaces = await orm.selectDistinct({ id: s.id }).from(v)
    .innerJoin(p, eq(p.id, v.page_id)).innerJoin(s, eq(s.id, p.space_id))
    .where(and(eq(v.property_id, stored), eq(s.workspace_id, workspaceId), isNull(s.deleted_at),
      isNull(p.parent_id), isNull(p.deleted_at), spaceId ? eq(s.id, spaceId) : undefined));
  const out: Record<string, z.util.JSONType> = {};
  for (const space of spaces) {
    const { values } = await spaceCardValues(user, space.id, [def.id]);
    for (const [pageId, fields] of Object.entries(values)) {
      if (Object.hasOwn(fields, def.id)) out[pageId] = fields[def.id];
    }
  }
  return out;
}
