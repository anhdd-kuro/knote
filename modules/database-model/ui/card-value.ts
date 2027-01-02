// How a page property reads where a list of pages shows it: on the cards of a
// space's overview (#858) and below the names of the start page's "In your
// workspace" (#2121). Relations and rollups come as text (modules/workspaces/subspaces.ts);
// a ticked checkbox reads as its name.
import { browserZone } from "@/modules/shared/date-values";
import { formatDateValueHere } from "@/modules/ui/clock-date";
import { isLinkProperty, propertyText, type PageMeta, type PagePropertyDef } from "@/modules/shared/page-properties";

export function cardValueText(def: PagePropertyDef, value: PageMeta["values"][string], people: (id: string) => string | undefined): string {
  if (isLinkProperty(def.type)) return String(value ?? "");
  if (def.type === "date") return formatDateValueHere(String(value ?? ""), browserZone());
  return def.type === "checkbox" ? def.name : propertyText(def, value, people);
}
