// Which properties change their type in a step, and for which of them the ids
// of people and linked records are written as names. Shared by the conversion
// of the stored values (modules/databases/type-conversion.ts) and of the
// options (./select-conversion-server.ts). Pure.
import { isFormattedText } from "@/modules/shared/inline-markdown";
import { isTagField } from "@/modules/shared/tag-field";
import type { Field, FieldType, Row } from "@/modules/shared/types";
import { isCellText } from "./empty-value";

export type TypeChange = { before: Field; after: Field; formatted: boolean };

// The properties whose values this step rewrites.
export function typeChanges(before: Field[], after: Field[]): TypeChange[] {
  return after.flatMap((next) => {
    const old = before.find((f) => f.id === next.id);
    if (!old || old.type === next.type || isTagField(next)) return [];
    return [{ before: old, after: next, formatted: isFormattedText(old, before) }];
  });
}

// People and links that become something written: their ids are given as
// names, also where a name does not fit (a number, a date) – like "ca. 5" it
// stays readable there. Types that hold ids themselves, or only yes and no,
// show nothing of it and keep the ids, so changing back shows them again.
export const NAMED_TYPES: readonly FieldType[] = ["text", "select", "multiselect", "number", "date", "url", "email", "phone"];
const linked = (type: FieldType) => type === "person" || type === "relation";
export const becomesNames = (change: { before: Pick<Field, "type">; after: Pick<Field, "type"> }) => linked(change.before.type) && NAMED_TYPES.includes(change.after.type);
// …and those whose people or links are no longer shown.
export const hidesLinks = (change: { before: Pick<Field, "type">; after: Pick<Field, "type"> }) =>
  linked(change.before.type) && change.before.type !== change.after.type && !becomesNames(change);
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// The ids in such a value (anything else is text already).
export const namedIds = (value: Row["cells"][string]) => (Array.isArray(value) ? value : [value]).filter((v): v is string => isCellText(v) && ID.test(v));
