// The person's choices for "Verlinkt von", "Nicht verlinkte Erwähnungen" and
// "Verwandte Seiten" (#2011, modules/shared/discovery-lists.ts) on the server: kept in
// users.discovery_panels as `lists` beside the panels' switches, and applied
// to what a list may hold. The filter only takes entries away: what the
// person may read is decided by each list itself (modules/document-model/text-backlinks.ts,
// modules/databases/relation-backlinks.ts, modules/documents/page-graph.ts, modules/documents/related-pages.ts).
import { z } from "zod";
import type { DiscoveryFilter } from "@/modules/document-model/text-backlinks";
export type { DiscoveryFilter };
import { storedFieldsSchema } from "@/modules/shared/stored-fields";
import { all, one, run } from "@/modules/platform/db";
import { discoveryListsOf, discoveryListsSchema, DEFAULT_DISCOVERY_LISTS, sameDiscoveryLists, type DiscoveryLists } from "@/modules/shared/discovery-lists";
import { discoveryPanelsSchema, panelChoiceOf, type DiscoveryPanels } from "@/modules/shared/discovery-panels";
import { hiddenFieldsFor } from "@/modules/record-access/field-access";
import { linkedIds } from "./page-property-links";
import { contextProperties } from "./page-properties-server";
import { parseRecordLayout } from "@/modules/database-model/record-layout";
import type { Identity, Page } from "@/modules/shared/types";

async function stored(userId: string): Promise<Record<string, z.JSONType>> {
  try {
    const value = JSON.parse((await one<{ discovery_panels: string | null }>("SELECT discovery_panels FROM users WHERE id=?", userId))?.discovery_panels || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
// Both choices of the column together: the panels' switches (null: the
// workspace's default) and the lists; nothing chosen is NULL.
async function store(userId: string, panels: Partial<DiscoveryPanels> | null, lists: DiscoveryLists) {
  const value = { ...panels, ...(sameDiscoveryLists(lists, DEFAULT_DISCOVERY_LISTS) ? {} : { lists }) };
  await run("UPDATE users SET discovery_panels=? WHERE id=?", Object.keys(value).length ? JSON.stringify(value) : null, userId);
}

export async function userDiscoveryLists(userId: string): Promise<DiscoveryLists> {
  return discoveryListsOf((await stored(userId)).lists);
}
// profile.discoveryLists: all choices at once.
export async function setUserDiscoveryLists(user: Pick<Identity, "id">, input: unknown) {
  const lists = discoveryListsOf(discoveryListsSchema.parse(input));
  await store(user.id, panelChoiceOf(await stored(user.id)), lists);
  return { discoveryLists: lists };
}
// profile.discoveryPanels: all three, or null for the workspace's default;
// the lists' choices stay.
export async function setUserDiscoveryPanels(user: Pick<Identity, "id">, input: unknown) {
  const panels = discoveryPanelsSchema.nullable().parse(input);
  await store(user.id, panels, await userDiscoveryLists(user.id));
  return { discoveryPanels: panels };
}

// The records a page or record names in its own relation properties, as the
// person sees them: neither properties hidden from them nor ones the record
// page leaves out. Records that point here from a database whose relation
// has no counterpart here are in none of them and stay in the lists.
async function linkedInProperties(user: Identity, page: Page, rowId?: string | null): Promise<Set<string>> {
  const linked = new Set<string>();
  const add = (value: unknown) => linkedIds(value).forEach((id) => linked.add(id));
  if (!rowId) {
    const relations = new Set((await contextProperties(page.workspace_id, page.space_id)).filter((d) => d.type === "relation").map((d) => d.id));
    if (relations.size)
      for (const v of await all<{ property_id: string; value: string }>("SELECT property_id,value FROM page_property_values WHERE page_id=?", page.id))
        if (relations.has(v.property_id)) add(parsed(v.value));
    return linked;
  }
  const database = await one<{ fields: string; record_layout: string | null }>("SELECT fields,record_layout FROM databases WHERE page_id=?", page.id);
  const row = await one<{ cells: string }>("SELECT cells FROM rows WHERE id=? AND page_id=?", rowId, page.id);
  if (!database || !row) return linked;
  const fields = storedFieldsSchema.parse(JSON.parse(database.fields));
  const relations = fields.filter((f) => f.type === "relation");
  if (!relations.length) return linked;
  const hidden = await hiddenFieldsFor(user, page, fields);
  const left = new Set(parseRecordLayout(database.record_layout).hidden);
  const cells = z.record(z.string(), z.unknown()).parse(JSON.parse(row.cells));
  for (const f of relations) if (!hidden.has(f.id) && !left.has(f.id)) add(cells[f.id]);
  return linked;
}
const parsed = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

export async function discoveryFilter(user: Identity, page: Page, rowId?: string | null): Promise<DiscoveryFilter> {
  const lists = await userDiscoveryLists(user.id);
  const without = new Set(lists.spaces);
  const linked = lists.skipLinked ? await linkedInProperties(user, page, rowId) : new Set<string>();
  const names = new Map((await all<{ id: string; name: string }>("SELECT id,name FROM spaces WHERE workspace_id=?", page.workspace_id)).map((s) => [s.id, s.name]));
  return {
    spaces: lists.spaces,
    leavesOut: (source, row) => without.has(source.space_id) || (!!row && linked.has(row)),
    space: (source) => (names.has(source.space_id) ? { id: source.space_id, name: names.get(source.space_id)! } : undefined),
  };
}
