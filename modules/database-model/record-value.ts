// The value of a record's property shown in a text (#1885), as the server
// answers it (modules/databases/record-values-server.ts) and the editor shows it.
import type { OptionColor } from "@/modules/shared/option-colors";
import type { Field } from "@/modules/shared/types";

export type RecordValue = {
  // The property's name and type, and the record's title: the element's label.
  property: string;
  type: Field["type"];
  record: string;
  // One line; empty for an empty property.
  text: string;
  // Select and multi-select: one chip per option.
  chips?: { text: string; color?: OptionColor }[];
  // Dates, times and numbers: the stored value and how it is written.
  raw?: string | number;
  format?: Pick<Field, "type" | "format" | "timeFormat" | "decimals" | "unit">;
};
export type RecordProperty = RecordValue & { id: string };
