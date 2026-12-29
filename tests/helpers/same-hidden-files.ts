import assert from "node:assert/strict";
import type { Identity } from "../../modules/shared/types";

export async function sameHiddenFiles(readers: Identity[], pageId: string): Promise<{ hidden: number; shown: number }> {
  const { all } = await import("../../modules/platform/db");
  const { requirePage } = await import("../../modules/workspaces/permissions");
  const { fileHidden } = await import("../../modules/files/file-containers");
  const { hiddenFileIds } = await import("../../modules/databases/row-files");
  const files = await all<{ id: string }>("SELECT id FROM files WHERE page_id=? ORDER BY id", pageId);
  let hidden = 0;
  for (const reader of readers) {
    const page = await requirePage(reader, pageId);
    const listed = await hiddenFileIds(reader, page);
    for (const file of files) {
      const answer = await fileHidden(reader, page, file.id);
      assert.equal(answer, listed.has(file.id), `file ${file.id} for ${reader.name}`);
      if (answer) hidden++;
    }
  }
  return { hidden, shown: files.length * readers.length - hidden };
}
