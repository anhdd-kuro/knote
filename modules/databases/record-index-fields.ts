// What a change of a database's properties does to the texts its records have
// in the indexes: the search in the database (./cell-search.ts), the search
// over everything (modules/search/index-maintenance.ts indexRow) and the AI's
// (modules/ai/sources.ts). In doubt a change counts as one, and every record
// is written anew.
import { publicHiddenFieldIds } from "@/modules/shared/field-visibility";
import type { Field } from "@/modules/shared/types";

// Properties whose whole value is what somebody put into the record's cell:
// a new one says nothing about a record without such a value. The others have
// a text of their own (computed, the ticket number, created and edited) or
// are filled in by the server.
const TYPED = new Set<Field["type"]>(["text", "number", "date", "select", "multiselect", "checkbox", "url", "email", "phone", "checklist", "person", "relation", "files", "sprint"]);
export const isTypedField = (field: Field) => TYPED.has(field.type);

// Whether a record's text for everybody can differ between two states of the
// properties, given that no record holds a value of a new property: what
// counts is whether a property is read by everybody in the end (a new rule
// also hides what is derived from it), not its own rule alone. The values
// stand in the order of the properties, so words of two of them are only
// found next to each other in that order; the AI's text also has those that
// are not searched.
export function recordTextsChanged(before: Field[], after: Field[]) {
  const texts = (fields: Field[]) => {
    const hidden = publicHiddenFieldIds(fields);
    return {
      titles: JSON.stringify([fields[0]?.id, fields.find((f) => !hidden.has(f.id))?.id]),
      order: fields.filter((f) => !hidden.has(f.id)).map((f) => f.id),
      of: new Map(fields.map((f) => [f.id, JSON.stringify([f.type, hidden.has(f.id), f.searchable !== false, f.prefix || ""])])),
    };
  };
  const old = texts(before),
    now = texts(after);
  if (old.titles !== now.titles) return true;
  if (before.some((f) => old.of.get(f.id) !== now.of.get(f.id))) return true;
  if (JSON.stringify(old.order) !== JSON.stringify(now.order.filter((id) => old.of.has(id)))) return true;
  return after.some((f) => !old.of.has(f.id) && !isTypedField(f));
}
