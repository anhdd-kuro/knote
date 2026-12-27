import { all, sql } from "@/modules/platform/db";
import { bootstrapChangedOnCommit, treeChangedOnCommit } from "@/modules/workspaces/workspace-live";

export async function recordNamesChanged(rowIds: Iterable<string>) {
  const ids = [...rowIds];
  if (!ids.length) return;
  const keepers = await all<{ user_id: string }>(`SELECT DISTINCT user_id FROM row_favorites WHERE row_id IN ${sql.jsonValues()}`, JSON.stringify(ids));
  if (keepers.length) bootstrapChangedOnCommit(keepers.map((k) => k.user_id));
  const parents = await all<{ workspace_id: string }>(`SELECT DISTINCT workspace_id FROM pages WHERE parent_row_id IN ${sql.jsonValues()}`, JSON.stringify(ids));
  for (const { workspace_id } of parents) treeChangedOnCommit(workspace_id);
}

export async function recordsAdded(pageIds: Iterable<string>) {
  const ids = [...pageIds];
  if (!ids.length) return;
  const sorters = await all<{ user_id: string }>(`SELECT DISTINCT user_id FROM capture_targets WHERE page_id IN ${sql.jsonValues()}`, JSON.stringify(ids));
  if (sorters.length) bootstrapChangedOnCommit(sorters.map((s) => s.user_id));
}

export async function manyRecordsAdded(pageIds: Iterable<string>) {
  const ids = [...pageIds];
  if (!ids.length) return;
  const workspaces = await all<{ workspace_id: string }>(`SELECT DISTINCT workspace_id FROM pages WHERE id IN ${sql.jsonValues()}`, JSON.stringify(ids));
  for (const { workspace_id } of workspaces) treeChangedOnCommit(workspace_id);
}
