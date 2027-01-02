import { formsTable } from "@/modules/platform/db-schema/forms";
import { journalLocked } from "@/modules/workspaces/page-lock-check";
// Moving a page with its sub-pages to the trash (page.delete, and the
// sub-pages of a record that goes to the trash, modules/databases/record-pages.ts).
// Inside the command transaction. Cut verbatim out of ./page-trash.ts,
// which re-exports it, so that trashing a record's sub-pages need not
// load the workflow store: the workflow pause itself is the workflows' own
// (modules/workflows/run-control.ts pauseWorkflow), called through the
// platform slot (modules/platform/workflow-page-hooks.ts), and the record check
// is the store's own (modules/document-model/workflow-exists.ts hasWorkflowRecord).
import { and, eq, or } from "drizzle-orm";
import { all, nowText, run } from "@/modules/platform/db";
import { orm } from "@/modules/platform/orm";
import { pagesTable } from "@/modules/platform/db-schema/pages";
import { publicationPagesTable } from "@/modules/platform/db-schema/publication-pages";
import { publicationsTable } from "@/modules/platform/db-schema/publications";
import { shareLinkPagesTable } from "@/modules/platform/db-schema/share-link-pages";
import { shareLinksTable } from "@/modules/platform/db-schema/share-links";
import { hasWorkflowRecord } from "@/modules/document-model/workflow-exists";
import { pauseWorkflow } from "@/modules/platform/workflow-page-hooks";
import { pageRole, requirePage } from "@/modules/workspaces/permissions";
import { requireUnlocked } from "@/modules/page-locks/page-locks";
import { revokeRecordSharesOfPage } from "@/modules/workspaces/record-share-revoke";
import { dropLiveProjectionsOfRoot } from "@/modules/document-model/shared-live";
import { filterAsync, forEachAsync } from "@/modules/shared/each-async";
import type { Identity, Page } from "@/modules/shared/types";

// The pages moved to the trash, all with the same date (`deletedAt`), so
// restoring brings them back together. Sub-pages already in the trash stay
// there with their own date (modules/documents/trash.ts).
export async function trashPageTree(user: Identity, pageId: string, deletedAt = nowText()) {
  // Raw: WITH RECURSIVE has no builder form.
  const tree = await all<{ id: string; deleted_at: string | null }>(
    "WITH RECURSIVE tree(id) AS (SELECT id FROM pages WHERE id=? UNION ALL SELECT p.id FROM pages p JOIN tree t ON p.parent_id=t.id) SELECT p.id,p.deleted_at FROM pages p JOIN tree t ON t.id=p.id",
    pageId,
  );
  const subtree = tree.filter((p) => !p.deleted_at).map((p) => p.id);
  // Every page that goes along: editable, and behind no journal PIN the
  // person has not entered (a journal further down).
  await forEachAsync(subtree, async (child) => await requireUnlocked(user, await requirePage(user, child, true, true)));
  for (const child of subtree) {
    await orm.delete(publicationPagesTable).where(or(eq(publicationPagesTable.page_id, child), eq(publicationPagesTable.root_id, child)));
    await orm.delete(publicationsTable).where(eq(publicationsTable.page_id, child));
    await dropLiveProjectionsOfRoot(child);
    await orm.delete(shareLinksTable).where(eq(shareLinksTable.root_id, child));
    await orm.delete(shareLinkPagesTable).where(eq(shareLinkPagesTable.page_id, child));
    await revokeRecordSharesOfPage(child);
    await run("DELETE FROM collect_links WHERE page_id=?", child);
    await orm.update(formsTable).set({ enabled: 0 }).where(and(eq(formsTable.page_id, child), eq(formsTable.enabled, 1), eq(formsTable.internal, 0)));
    await orm.update(pagesTable).set({ deleted_at: deletedAt, public_token: null }).where(eq(pagesTable.id, child));
  }
  // Workflow pages in the trash behave as paused (#168).
  for (const pid of subtree)
    if (await hasWorkflowRecord(pid)) await pauseWorkflow(pid, { status: "paused", reason: "Im Papierkorb.", by: user.id });
  return subtree;
}

// Before the question "Its public link ends for good" ("page.trashCheck"):
// the pages of these trees with a way in from outside that trashPageTree
// ends and restoring does not bring back – published, a link to the page or
// to one of its records, a link to collect files. Only what opens now: no
// expired or paused link, none that a call made for its guests. A page that
// only goes along in the publication or link of a page above has none.
// Told are only pages the person may edit and has unlocked; with another one
// in the tree the trash refuses anyway. `forms`: those with an open public
// form, which the trash switches off.
export async function publicPagesOf(user: Identity, pageIds: string[]): Promise<{ linked: string[]; forms: string[] }> {
  await forEachAsync(pageIds, async (pageId) => await requirePage(user, pageId, true));
  const now = Date.now();
  const open = (table: string, where: string) => `EXISTS(SELECT 1 FROM ${table} l WHERE ${where} AND (l.expires_at IS NULL OR l.expires_at>?))`;
  const inTree = async (where: string, ...params: number[]) => {
    const pages = await all<Page>(
      `WITH RECURSIVE tree(id) AS (SELECT id FROM pages WHERE id IN (${pageIds.map(() => "?").join(",")}) UNION SELECT p.id FROM pages p JOIN tree t ON p.parent_id=t.id)
      SELECT p.* FROM pages p JOIN tree t ON t.id=p.id WHERE p.deleted_at IS NULL AND (${where})`,
      ...pageIds,
      ...params,
    );
    return (await filterAsync(pages, async (p) => ["editor", "owner"].includes((await pageRole(user, p)) || "") && !(await journalLocked(user, p)))).map((p) => p.id);
  };
  const linked = await inTree(
    `(p.public_token IS NOT NULL AND NOT EXISTS(SELECT 1 FROM publications u WHERE u.page_id=p.id AND u.expires_at<=?))
      OR ${open("share_links", "l.root_id=p.id AND l.call_id IS NULL")}
      OR ${open("record_shares", "l.page_id=p.id")}
      OR ${open("collect_links", "l.page_id=p.id AND l.enabled=1")}`,
    now, now, now, now,
  );
  return { linked, forms: await inTree("EXISTS(SELECT 1 FROM forms f WHERE f.page_id=p.id AND f.enabled=1 AND f.internal=0)") };
}
