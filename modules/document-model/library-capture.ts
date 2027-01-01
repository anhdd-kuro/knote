// The library level of capture targets, also used by the list of readable pages.
import { one } from "@/modules/platform/db";
import { opensAsOverview } from "./library";
import type { Page, Space } from "@/modules/shared/types";
import { workspaceNavigation } from "@/modules/workspaces/workspace-navigation-server";

export type Placed = Pick<Page, "id" | "kind" | "space_id" | "workspace_id" | "parent_id" | "journal_date">;

// 0 for a book, 1 for a chapter; null for every other page.
export async function overviewLevel(page: Placed): Promise<0 | 1 | null> {
  if (page.journal_date || !opensAsOverview(page, 0)) return null;
  const space = await one<Space>("SELECT * FROM spaces WHERE id=?", page.space_id);
  if (!space || (!space.library && !(await workspaceNavigation(page.workspace_id)).library)) return null;
  // The own page "Aufgaben" of My tasks (modules/tasks/personal-tasks.ts) is a list, not a book.
  if (await one("SELECT 1 FROM personal_task_pages WHERE page_id=?", page.id)) return null;
  if (!page.parent_id) return 0;
  const parent = await one<{ parent_id: string | null }>("SELECT parent_id FROM pages WHERE id=?", page.parent_id);
  return parent && !parent.parent_id ? 1 : null;
}

// The title of the book a chapter is in, for the list of targets: chapters
// of different books often have the same name.
export async function chapterBook(page: Placed, titleOf: (id: string) => string | undefined) {
  return page.parent_id && (await overviewLevel(page)) === 1 ? titleOf(page.parent_id) : undefined;
}
