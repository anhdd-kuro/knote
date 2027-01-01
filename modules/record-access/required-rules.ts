import type { Field, Filter, FilterGroup, FilterNode } from "@/modules/shared/types";

const conditions = (node: FilterNode): Filter[] => (node.kind === "condition" ? [node] : node.rules.flatMap(conditions));
export const ruleFieldIds = (field: Pick<Field, "requiredWhen">) => new Set(field.requiredWhen ? conditions(field.requiredWhen).map((c) => c.field) : []);

export function withRule<F extends Field>(field: F, rule: FilterGroup | null): F {
  const next = { ...field };
  if (rule) {
    next.required = true;
    next.requiredWhen = rule;
  } else {
    delete next.required;
    delete next.requiredWhen;
  }
  return next;
}
// For someone who does not see `hidden`: without the rules that name one of
// those properties, as if they were not there.
export function withoutHiddenRules(fields: Field[], hidden: ReadonlySet<string>): Field[] {
  if (!hidden.size || !fields.some((f) => f.requiredWhen)) return fields;
  return fields.map((f) => (f.requiredWhen && [...ruleFieldIds(f)].some((id) => hidden.has(id)) ? withRule(f, null) : f));
}
