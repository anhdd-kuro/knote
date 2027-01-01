// Capturing into a library (#2071): a book and a chapter of a space shown as
// a library open as their overview (modules/document-model/library.ts opensAsOverview), so text
// appended to one of them would only show as its description. A capture
// there becomes a page of its own: into the chosen chapter, or into the
// chapter "Eingang" of the chosen book, made with the first capture. Pages
// further down are written to as everywhere.
//
// Quick capture of the desktop app (modules/capture/desktop-capture.ts), the phones'
// widgets, share sheets and the watch (modules/mobile/mobile-widget-actions.ts
// subPage()) all ask here.
import { z } from "zod";
import { registeredCommandRunner } from "@/modules/platform/command-runner";
import { all, one } from "@/modules/platform/db";
import { ct } from "@/modules/platform/content-locale";
import { overviewLevel, type Placed } from "@/modules/document-model/library-capture";
import { requirePage, spaceRole } from "@/modules/workspaces/permissions";
import type { Identity, Page, Space } from "@/modules/shared/types";

// Whether a capture into the page becomes a page of its own. Not for
// somebody who may write the page but make none in its space: theirs is
// added to the text, as before.
export async function capturesAsPage(user: Identity, page: Placed) {
  if ((await overviewLevel(page)) === null) return false;
  const space = await one<Space>("SELECT * FROM spaces WHERE id=?", page.space_id);
  return !!space && ["editor", "owner"].includes((await spaceRole(user, space)) || "");
}

// The page the captured one goes below: a book's chapter "Eingang" (made
// when it is missing, inside the caller's transaction), else the target.
export async function captureParent(writer: Identity, target: Page): Promise<Page> {
  if ((await overviewLevel(target)) !== 0 || !(await capturesAsPage(writer, target))) return target;
  // Of whichever language the chapter was made in.
  const names = new Set([ct("Eingang", "Inbox"), "Eingang", "Inbox"].map((name) => name.toLowerCase()));
  const chapters = await all<Page>("SELECT * FROM pages WHERE parent_id=? AND kind='document' AND deleted_at IS NULL AND COALESCE(locked,0)=0 ORDER BY position", target.id);
  for (const chapter of chapters) {
    if (!names.has(chapter.title.trim().toLowerCase())) continue;
    try {
      return await requirePage(writer, chapter.id, true);
    } catch {
      // Not theirs to write: one of their own.
    }
  }
  const { id } = z.object({ id: z.string() }).parse(await registeredCommandRunner()(
    writer,
    { action: "page.create", workspaceId: target.workspace_id, spaceId: target.space_id, parentId: target.id, title: ct("Eingang", "Inbox"), kind: "document" },
    true,
  ));
  return await requirePage(writer, id, true);
}
