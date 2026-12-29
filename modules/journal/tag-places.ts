// The journals' templates that may name a tag (modules/documents/tag-places.ts).
import { all, sql } from "@/modules/platform/db";

export async function journalTemplates(workspaceId: string, containing: readonly string[]): Promise<string[]> {
  // Raw: sql.instr() is the dialect's substring search.
  const rows = await all<{ html: string }>(
    `SELECT j.html FROM journal_templates j JOIN pages p ON p.id=j.journal_id WHERE p.workspace_id=? AND (${containing.map(() => `${sql.instr("j.html", "?")}>0`).join(" OR ")})`,
    workspaceId,
    ...containing,
  );
  return rows.map((row) => row.html);
}
