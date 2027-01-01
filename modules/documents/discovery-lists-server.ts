// Save discovery preferences beside the switches for the three panels.
import { run } from "@/modules/platform/db";
import { discoveryListsOf, discoveryListsSchema, DEFAULT_DISCOVERY_LISTS, sameDiscoveryLists, type DiscoveryLists } from "@/modules/shared/discovery-lists";
import { discoveryPanelsSchema, panelChoiceOf, type DiscoveryPanels } from "@/modules/shared/discovery-panels";
import type { Identity } from "@/modules/shared/types";
import { stored, userDiscoveryLists } from "@/modules/database-model/discovery-filter";

export { discoveryFilter, userDiscoveryLists } from "@/modules/database-model/discovery-filter";
export type { DiscoveryFilter } from "@/modules/document-model/text-backlinks";

// Both choices of the column together: the panels' switches (null: the
// workspace's default) and the lists; nothing chosen is NULL.
async function store(userId: string, panels: Partial<DiscoveryPanels> | null, lists: DiscoveryLists) {
  const value = { ...panels, ...(!sameDiscoveryLists(lists, DEFAULT_DISCOVERY_LISTS) && { lists }) };
  await run("UPDATE users SET discovery_panels=? WHERE id=?", Object.keys(value).length ? JSON.stringify(value) : null, userId);
}

// profile.discoveryLists: all choices at once.
export async function setUserDiscoveryLists(user: Pick<Identity, "id">, input: Parameters<typeof discoveryListsSchema.parse>[0]) {
  const lists = discoveryListsOf(discoveryListsSchema.parse(input));
  await store(user.id, panelChoiceOf(await stored(user.id)), lists);
  return { discoveryLists: lists };
}
// profile.discoveryPanels: all three, or null for the workspace's default;
// the lists' choices stay.
export async function setUserDiscoveryPanels(user: Pick<Identity, "id">, input: Parameters<typeof discoveryPanelsSchema.parse>[0]) {
  const panels = discoveryPanelsSchema.nullable().parse(input);
  await store(user.id, panels, await userDiscoveryLists(user.id));
  return { discoveryPanels: panels };
}
