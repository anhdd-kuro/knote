import type { Relation } from "@/modules/document-model/linked-sub-pages";
export { linkedSubPageGroups, MAX_SUBPAGE_FOLDS, parseSubPageFolds, SUBPAGE_FOLDS_KEY, withSubPageFold, type LinkedSubPageGroup } from "@/modules/document-model/linked-sub-pages";

// Kept only where it means something: a relation that is not the parent of subtasks.
export function cleanShowWithSubPages(fields: Relation[]) {
  for (const f of fields) if (f.type !== "relation" || f.parent || !f.showWithSubPages) delete f.showWithSubPages;
}
