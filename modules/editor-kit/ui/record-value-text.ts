// How a record's property reads (#1885): shared by the text's element
// (modules/documents/ui/record-value-view.ts) and the picker (modules/documents/ui/
// mention-picker.tsx), without the editor.
import { cellLabel } from "@/modules/database-model/cell-label";
import { currentClockHours } from "@/modules/ui/clock";
import { readerZone } from "@/modules/document-model/date-chip-show";
import { LOCALE_TAG, tr } from "@/modules/i18n/locale-tag";
import { choiceChipClass } from "@/modules/shared/option-colors";
import type { RecordValue } from "@/modules/database-model/record-value";

// One line: dates, times and numbers in the reader's own format.
export function recordValueText(value: RecordValue): string {
  if (value.raw === undefined || !value.format) return value.text;
  return cellLabel({ id: "", name: "", ...value.format }, value.raw, { zone: readerZone(), hours: currentClockHours(), tag: LOCALE_TAG, t: tr });
}
// The classes of an option's chip, as in the database.
export const chipClass = (chip: NonNullable<RecordValue["chips"]>[number]) => (chip.color ? `tag tag-choice tag-colored opt-${chip.color}` : choiceChipClass(undefined, chip.text));
