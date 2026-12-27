import { isDeepStrictEqual } from "node:util";
import { publicHiddenFieldIds } from "@/modules/shared/field-visibility";
import type { Field } from "@/modules/shared/types";

const TYPED = new Set<Field["type"]>(["text", "number", "date", "select", "multiselect", "checkbox", "url", "email", "phone", "checklist", "person", "relation", "files", "sprint"]);
export const isTypedField = (field: Field) => TYPED.has(field.type);

export function onlyAddsTypedFields(before: Field[], after: Field[]) {
  const known = new Set(before.map((f) => f.id));
  const visible = (fields: Field[]) => {
    const hidden = publicHiddenFieldIds(fields);
    return fields.filter((f) => !hidden.has(f.id)).map((f) => f.id);
  };
  const [old, now] = [visible(before), visible(after)];
  return (
    after.every((f) => known.has(f.id) || isTypedField(f)) &&
    isDeepStrictEqual(JSON.parse(JSON.stringify(after.filter((f) => known.has(f.id)))), before) &&
    after[0].id === before[0]?.id &&
    now[0] === old[0] &&
    isDeepStrictEqual(now.filter((id) => known.has(id)), old)
  );
}
