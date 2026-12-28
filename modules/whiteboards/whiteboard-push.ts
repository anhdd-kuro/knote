import * as Y from "yjs";
import { isCellText } from "@/modules/database-model/empty-value";

export const PUSH_LIMIT = 65_536;
export const PUSH_BACKLOG = 4 * PUSH_LIMIT;
export const ACCESS_CHECK_MS = 15_000;
export const RECHECK_MS = 1000;

export function applyPushedChange(doc: Y.Doc, generation: string, signal: { update?: unknown; generation?: unknown }) {
  if (!isCellText(signal.update) || signal.generation !== generation) return false;
  const structs = doc.store.pendingStructs?.update,
    deletions = doc.store.pendingDs;
  try {
    Y.applyUpdate(doc, Uint8Array.from(atob(signal.update), (c) => c.charCodeAt(0)), "remote");
  } catch {
    return false;
  }
  return !opened(structs, doc.store.pendingStructs?.update) && !opened(deletions, doc.store.pendingDs);
}
const opened = (before: Uint8Array | null | undefined, now: Uint8Array | null | undefined) =>
  !!now && (before?.length !== now.length || now.some((byte, i) => byte !== before[i]));
