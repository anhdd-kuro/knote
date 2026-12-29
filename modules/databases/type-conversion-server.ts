// database.update: the records and record templates follow a property that
// changes its type (modules/databases/type-conversion.ts), inside the caller's
// transaction (the version from before: modules/databases/type-undo.ts). People and linked
// records become names the acting person may read, others "not available".
import { all, run } from "@/modules/platform/db";
import { localeTag } from "@/modules/i18n/i18n";
import { decimalSeparator } from "@/modules/database-model/number-input";
import { typeChanges } from "@/modules/database-model/type-changes";
import { namesFor } from "@/modules/database-model/type-names";
import { convertStored } from "./type-conversion";
import { userLocale } from "@/modules/platform/user-locale";
import type { Field, Row, Identity, Page } from "@/modules/shared/types";

export async function convertTypes(user: Identity, page: Page, before: Field[], after: Field[]) {
  const changes = typeChanges(before, after);
  if (!changes.length) return;
  const decimal = decimalSeparator(localeTag(await userLocale(user.id)));
  const nameOf = await namesFor(user, page, changes),
    pageId = page.id;
  for (const table of ["rows", "row_templates"] as const)
    for (const row of await all<{ id: string; cells: string }>(`SELECT id,cells FROM ${table} WHERE page_id=?`, pageId)) {
      const cells: Row["cells"] = JSON.parse(row.cells || "{}");
      let changed = false;
      for (const c of changes) {
        if (!Object.hasOwn(cells, c.after.id)) continue;
        const next = convertStored(cells[c.after.id], c, decimal, nameOf);
        if (next === cells[c.after.id]) continue;
        cells[c.after.id] = next;
        changed = true;
      }
      if (!changed) continue;
      await run(`UPDATE ${table} SET cells=? WHERE id=?`, JSON.stringify(cells), row.id);
      if (table === "rows") await run("INSERT INTO search_dirty(page_id,row_id) VALUES(?,?) ON CONFLICT DO NOTHING", pageId, row.id);
    }
}
