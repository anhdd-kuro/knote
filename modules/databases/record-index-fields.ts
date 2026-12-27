import { publicHiddenFieldIds } from "@/modules/shared/field-visibility";
import type { Field } from "@/modules/shared/types";

const TYPED = new Set<Field["type"]>(["text", "number", "date", "select", "multiselect", "checkbox", "url", "email", "phone", "checklist", "person", "relation", "files", "sprint"]);
export const isTypedField = (field: Field) => TYPED.has(field.type);

const STORED_VALUE = new Set<Field["type"]>(["text", "number", "date", "select", "multiselect", "url", "email", "phone"]);
const readAs = (field: Field) => (STORED_VALUE.has(field.type) ? "value" : field.type);

export function fieldsForEveryone(fields: Field[]) {
  const hidden = publicHiddenFieldIds(fields);
  return fields.filter((f) => f.type === "rollup" || !hidden.has(f.id));
}
export function propertyNamesChanged(before: Field[], after: Field[]) {
  const names = (fields: Field[]) => JSON.stringify(fieldsForEveryone(fields).map((f) => f.name));
  return names(before) !== names(after);
}

export function recordTextsChanged(before: Field[], after: Field[]) {
  const texts = (fields: Field[]) => {
    const hidden = publicHiddenFieldIds(fields);
    return {
      titles: JSON.stringify([fields[0]?.id, fields.find((f) => !hidden.has(f.id))?.id]),
      order: fields.filter((f) => !hidden.has(f.id)).map((f) => f.id),
      of: new Map(fields.map((f) => [f.id, JSON.stringify([readAs(f), hidden.has(f.id), f.searchable !== false, f.prefix || ""])])),
    };
  };
  const old = texts(before),
    now = texts(after);
  if (old.titles !== now.titles) return true;
  if (before.some((f) => old.of.get(f.id) !== now.of.get(f.id))) return true;
  if (JSON.stringify(old.order) !== JSON.stringify(now.order.filter((id) => old.of.has(id)))) return true;
  return after.some((f) => !old.of.has(f.id) && !isTypedField(f));
}
