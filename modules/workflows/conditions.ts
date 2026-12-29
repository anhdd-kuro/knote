// One condition of Find, If or Switch: how the editor changes it and the
// filter it stands for (modules/database-model/database-filters.ts). Client-safe.
import { filterOperators, isZonedDateCondition, movedByOperator, multiValueOperators, usesMovingDate } from "@/modules/database-model/database-filters";
import { isRelativeOperator, relativeCellDay } from "@/modules/database-model/relative-dates";
import { isOneOf } from "@/modules/shared/is-one-of";
import { isCellNumber, isCellText } from "@/modules/database-model/empty-value";
import type { Field, Filter, Row } from "@/modules/shared/types";
import type { WorkflowCondition, WorkflowConditionGroup } from "./catalog";
import { renderCompare, type RenderScope } from "./placeholders";
import { compareNumberText } from "./values";

export type Comparison = { op: string; value?: string; values?: string[]; to?: string; days?: number };

// How many conditions a group has: one without any restricts nothing.
export const conditionCount = (g: WorkflowConditionGroup): number => g.rules.reduce((n, r) => n + (r.kind === "group" ? conditionCount(r) : 1), 0);

// The values of "is any of", "is none of" and "contains all". The editor
// used to write `value` only: a lone value counts as a list of one.
export const comparedValues = (c: Comparison): string[] => (c.values?.length ? c.values : c.value?.trim() ? [c.value] : []);

// Whether a condition compares with a moving date such as "@today" (#1863).
export const comparesMovingDate = (c: Comparison, field?: Pick<Field, "type">) => isOneOf(filterOperators, c.op) && usesMovingDate({ op: c.op, value: c.value, to: c.to }, field);

// Another operator: the value goes along where both have one, as in the
// filter editor (modules/databases/ui/database-filter-editor.tsx).
export function withOperator<C extends Comparison>(c: C, op: string): C {
  const relative = isRelativeOperator(c.op);
  // Periods and moving dates (#1863) turn into each other.
  const moved = isOneOf(filterOperators, c.op) ? movedByOperator({ op: c.op, value: c.value }, op) : null;
  const kept = moved?.value ?? c.value ?? "";
  const values = multiValueOperators.has(c.op) ? comparedValues(c) : kept.trim() ? [kept] : [];
  const next: C = { ...c, op, value: moved?.value ?? (values[0] || c.value || "") };
  delete next.values;
  delete next.to;
  delete next.days;
  if (multiValueOperators.has(op)) return { ...next, value: "", values };
  if (isRelativeOperator(op)) {
    const days = relative ? c.days : moved?.days;
    return days !== undefined ? { ...next, days } : next;
  }
  return op === "between" ? { ...next, to: moved?.to ?? c.to ?? "" } : next;
}

const DAY = 86_400_000;
const DATE_ORDER = new Set(["before", "after", "on_or_before", "on_or_after", "between"]);
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
// The filter of a condition, its placeholders filled in. Dates are compared
// by the day in the workflow's time zone (or the condition's own), a point
// in time on the right-hand side too.
export function conditionFilter(c: Omit<WorkflowCondition, "kind" | "left">, scope: RenderScope, timeZone: string, field: Pick<Field, "id" | "type">, cell: Row["cells"][string]): Filter & { kind: "condition" } {
  const zone = c.timeZone || timeZone;
  const byDay = DATE_ORDER.has(c.op) || isZonedDateCondition(c, field);
  const numeric = field.type === "number" || isCellNumber(cell);
  const text = (template: string) => {
    const rendered = compareNumberText(c.op, renderCompare(template, scope), numeric);
    if (!byDay || rendered.length <= 10) return rendered;
    if (LOCAL_TIME.test(rendered.trim())) return rendered.trim().slice(0, 10);
    const day = relativeCellDay(rendered.trim(), zone);
    return Number.isFinite(day) ? new Date(day * DAY).toISOString().slice(0, 10) : rendered;
  };
  const filter: Filter & { kind: "condition" } = { kind: "condition", field: field.id, op: c.op, value: text(c.value || ""), timeZone: byDay && isCellText(cell) && LOCAL_TIME.test(cell) ? undefined : zone };
  if (multiValueOperators.has(c.op)) filter.values = comparedValues(c).filter((v) => v.trim()).map((v) => renderCompare(v, scope));
  if (c.to !== undefined) filter.to = text(c.to);
  if (c.days !== undefined) filter.days = c.days;
  return filter;
}
