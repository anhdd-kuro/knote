// The graphs of a workspace's workflows that may name a tag
// (modules/documents/tag-places.ts): the draft and the version that runs.
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { orm } from "@/modules/platform/orm";
import { workflowsTable } from "@/modules/platform/db-schema/workflows";
import { workflowDraftsTable } from "./db-schema/workflow-drafts";
import { workflowVersionsTable } from "./db-schema/workflow-versions";
import { draftGraph } from "./draft";

function graphOf(state: Uint8Array) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return draftGraph(doc);
  } finally {
    doc.destroy();
  }
}

export async function workflowGraphs(workspaceId: string) {
  const w = workflowsTable,
    d = workflowDraftsTable,
    v = workflowVersionsTable;
  const rows = await orm
    .select({ state: d.state, active: v.graph })
    .from(w)
    .leftJoin(d, eq(d.page_id, w.page_id))
    .leftJoin(v, eq(v.id, w.active_version_id))
    .where(eq(w.workspace_id, workspaceId));
  return rows.map((row) => ({ draft: row.state ? graphOf(row.state) : null, active: row.active }));
}
