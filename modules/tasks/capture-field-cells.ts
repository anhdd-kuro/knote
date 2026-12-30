// Quick capture and task shorthand validate the same explicit property values.
import { z } from "zod";
import { database } from "@/modules/databases/database-row";
import { validateCellPatch } from "@/modules/databases/database-operations";
import { localToInstant, validZone } from "@/modules/shared/date-values";
import type { Identity, Page, Row } from "@/modules/shared/types";
import { capturableFields } from "./capture-relations";

export const MAX_CAPTURE_FIELDS = 30;
const wallTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

// The values the person set with "+ Eigenschaft", checked one by one with
// their rights (validateCellPatch: options, members, records they may read,
// dates, numbers). A value that does not fit is left out and named in
// `skipped`, the capture is saved anyway – it may have waited offline.
// A date with a time is the capturing computer's wall time in `zone`.
export async function captureFieldCells(user: Identity, page: Page, input: Row["cells"], zone?: string | null) {
  const cells: Row["cells"] = {};
  const skipped: string[] = [];
  const entries = Object.entries(input).slice(0, MAX_CAPTURE_FIELDS);
  if (!entries.length || page.kind !== "database") return { cells, skipped };
  const allowed = new Map((await capturableFields(user, page)).map((x) => [x.field.id, x.field]));
  const fields = (await database(page.id)).fields;
  for (const [key, value] of entries) {
    const f = allowed.get(key);
    if (!f) {
      skipped.push(fields.find((x) => x.id === key)?.name || key.slice(0, 100));
      continue;
    }
    // An empty value sets nothing.
    if (value === null || value === "" || (Array.isArray(value) && !value.length)) continue;
    try {
      const local = f.type === "date" ? wallTime.safeParse(value).data : undefined;
      const cell = local ? (zone && validZone(zone) && !f.noTime ? localToInstant(local, zone, "earlier") : local.slice(0, 10)) : value;
      Object.assign(cells, await validateCellPatch(user, page, fields, { [key]: cell }));
    } catch {
      // Not a value of this property for this person (or a time that
      // does not exist in the zone).
      skipped.push(f.name);
    }
  }
  return { cells, skipped };
}
