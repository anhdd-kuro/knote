// A property that changes its type keeps the values the new type can hold,
// written its way: "12,5" becomes the number 12.5, a choice a list with one
// choice, a list the text "A, B". What does not fit stays in the record as
// it was – nothing is dropped, and changing the type back shows it again.
// People and linked records become their names in whatever is written; for
// other types, and for files and sprints, the ids stay.
// Text that becomes options: modules/database-model/select-conversion.ts (#1410). Pure; the
// records of a database: modules/databases/type-conversion-server.ts.
import { aliasList } from "@/modules/shared/aliases";
import { cellText } from "@/modules/shared/cell-text";
import { dateFrom, validDateValue } from "@/modules/shared/date-values";
import { toPlain } from "@/modules/shared/inline-markdown";
import { numberDraft, parseNumberInput, type DecimalSeparator } from "@/modules/database-model/number-input";
import { becomesNames, namedIds, type TypeChange } from "@/modules/database-model/type-changes";
import { parseCheckbox, readNumber } from "@/modules/database-model/table-database";
import { isCellNumber, isCellText } from "@/modules/database-model/empty-value";
import type { FieldType, Row } from "@/modules/shared/types";
export { becomesNames, hidesLinks, namedIds, NAMED_TYPES, typeChanges, type TypeChange } from "@/modules/database-model/type-changes";

const TEXTLIKE = new Set<FieldType>(["text", "url", "email", "phone"]);
// Types whose stored value says the same as text.
const SAYS_TEXT = new Set<FieldType>(["number", "select", "multiselect", "aliases", "date"]);

type CellValue = Row["cells"][string];

// The value as the new type stores it; `value` itself when it stays. Text
// comes out plain: modules/platform/formatted-text.ts escapes it where it is formatted.
// `nameOf`: how a person or linked record is called.
// `decimal`: the separator of the person's language, for "1.234".
export function convertStored(value: CellValue, change: TypeChange, decimal: DecimalSeparator, nameOf?: (id: string) => string): CellValue {
  if (value === undefined || value === null || value === "") return value;
  const from = change.before.type,
    to = change.after.type;
  if (nameOf && becomesNames(change)) {
    if (!namedIds(value).length) return isCellText(value) ? value : "";
    return (Array.isArray(value) ? value : [value]).map((v) => (namedIds(v).length ? nameOf(v) : String(v ?? ""))).filter(Boolean).join(", ");
  }
  if (TEXTLIKE.has(to)) {
    if (isCellText(value) || !SAYS_TEXT.has(from)) return from === "checkbox" && (value === true || value === false) && to === "text" ? (value ? "✓" : "") : value;
    return isCellNumber(value) ? numberDraft(value, decimal) : cellText(value);
  }
  if (from === "select" && to === "multiselect") return isCellText(value) ? [value] : value;
  // Several choices stay together: one of them alone would lose the others.
  if (from === "multiselect" && to === "select") return Array.isArray(value) && value.length < 2 ? (value[0] ?? "") : value;
  if (to === "aliases") return TEXTLIKE.has(from) && isCellText(value) ? aliasList(read(value, change)) : value;
  if (!isCellText(value) || !(TEXTLIKE.has(from) || from === "select")) return value;
  const text = read(value, change);
  if (to === "number") return parseNumberInput(text, decimal) ?? readNumber(text) ?? value;
  if (to === "date") return validDateValue(text.trim()) ? text.trim() : (dateFrom(text) ?? value);
  if (to === "checkbox") return parseCheckbox(text) ?? value;
  return value;
}
const read = (value: string, change: TypeChange) => (change.formatted ? toPlain(value) : value);
