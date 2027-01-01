// Copying pages (duplicatePages of modules/documents/page-tree.ts): the
// implementation registers itself here when page-tree is loaded, so that
// duplicating a space (./workspace-lifecycle.ts duplicateSpace) need not
// load page-tree – whose closure reaches back into this module through
// the seed and the record pages. The only caller of duplicateSpace is
// the command API (modules/api/api.ts), which loads page-tree statically,
// so the registration is in place wherever a space is duplicated; a
// process that loads workspace-lifecycle alone and calls duplicateSpace
// without page-tree gets an error instead of a copy.
import { AsyncLocalStorage } from "node:async_hooks";
import { id } from "@/modules/platform/db";
import type { Identity, Page } from "@/modules/shared/types";

export type DuplicatePages = (
  user: Identity,
  tree: Page[],
  workspaceId: string,
  spaceId: string,
  root?: Page,
  owner?: Identity,
  spaces?: ReadonlyMap<string, string>,
) => Promise<{ pageIds: Map<string, string>; pages: number }>;

let impl: DuplicatePages | undefined;
export function registerDuplicatePages(f: DuplicatePages) {
  impl = f;
}
export async function duplicatePages(user: Identity, tree: Page[], workspaceId: string, spaceId: string, root?: Page, owner?: Identity, spaces?: ReadonlyMap<string, string>) {
  if (!impl) throw new Error("duplicatePages is not loaded (modules/documents/page-tree.ts missing).");
  return await impl(user, tree, workspaceId, spaceId, root, owner, spaces);
}

// What takes long about a copy, done ahead of the command's transaction
// (modules/api/copy-ahead.ts), which holds up every other change while it runs:
// texts rewritten for the copies, documents converted for the editor, files
// copied next to the uploads folder. Only ever used where it is exactly what
// the transaction would make itself; whatever changed meanwhile it makes anew.
export type CopyPlan = {
  // The ids the copies get, by what they are copies of.
  ids: Map<string, string>;
  // readSources().print of the texts, and each text as rewritten.
  print: string;
  texts: Map<string, string>;
  // By the rewritten text.
  documents: Map<string, { html: string; state: Uint8Array }>;
  // By the file's id: the content copied and where it lies.
  files: Map<string, { key: string; path: string }>;
};
// By the root page of a tree, or by the space whose pages are copied;
// `spaces`: the ids of the copied spaces.
export type CopyPlans = { trees: Map<string, CopyPlan>; spaces: Map<string, string> };
export const copyPlans = new AsyncLocalStorage<CopyPlans>();
export const plannedId = (ids: Map<string, string>, from: string) => {
  if (!ids.has(from)) ids.set(from, id());
  return ids.get(from)!;
};
