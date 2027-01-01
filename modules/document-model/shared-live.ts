import { createHash } from "node:crypto";
import * as Y from "yjs";
import { Node } from "prosemirror-model";
import { updateYFragment } from "y-prosemirror";
import { eq, lt, sql } from "drizzle-orm";
import { id } from "@/modules/platform/db";
import { orm } from "@/modules/platform/orm";
import { shareLiveTable } from "@/modules/platform/db-schema/share-live";
import { tokenPrefix } from "@/modules/workspaces/live-projections";
import { cleanHtml, htmlState, stateHtml, htmlJson } from "@/modules/document-model/document-server";
import { documentSchema } from "@/modules/document-model/document-schema";

// Live editing for guests. Each share link works on its own projection of
// the document (a Yjs document with only what the link may see). Guests
// merge their changes into it like members do; the server checks the
// result and carries it over into the real document as a minimal Yjs
// change, so members see guest edits live and vice versa.
// `source_html`: what the projection was made from – a document's HTML, of a
// whiteboard what the link shows of it (modules/publishing/share-canvas.ts shownAs()).
export type LiveEntry = {
  state: Uint8Array;
  source_html: string;
  generation: string;
  pgen: string;
};
export const liveKey = (token: string, pageId: string, rowId = "") =>
  tokenPrefix(token) +
  createHash("sha256")
    .update(`${token}\u0000${pageId}\u0000${rowId}`)
    .digest("hex");
export { dropLiveProjections, dropLiveProjectionsOfRoot } from "@/modules/workspaces/live-projections";
export async function loadLive(key: string) {
  const s = shareLiveTable;
  const [entry]: ((LiveEntry & { updated_at: number }) | undefined)[] = await orm
    .select({ state: s.state, source_html: s.source_html, generation: s.generation, pgen: s.pgen, updated_at: s.updated_at })
    .from(s)
    .where(eq(s.key, key))
    .limit(1);
  return entry;
}
export async function saveLive(key: string, entry: LiveEntry) {
  const s = shareLiveTable;
  await orm
    .insert(s)
    .values({ key, state: entry.state, source_html: entry.source_html, generation: entry.generation, pgen: entry.pgen, updated_at: Date.now() })
    .onConflictDoUpdate({
      target: s.key,
      set: {
        state: sql`excluded.state`,
        source_html: sql`excluded.source_html`,
        generation: sql`excluded.generation`,
        pgen: sql`excluded.pgen`,
        updated_at: sql`excluded.updated_at`,
      },
    });
  // Projections of links nobody used for a month are rebuilt when needed.
  if (Date.now() - swept < SWEEP_MS) return;
  swept = Date.now();
  await orm.delete(s).where(lt(s.updated_at, Date.now() - 30 * DAY));
}
const DAY = 86_400_000;
const SWEEP_MS = 3_600_000;
let swept = 0;
// A projection used as it is, nothing to save: noted once a day, so it does
// not count as forgotten.
export async function touchLive(key: string, entry: { updated_at: number }) {
  if (Date.now() - Number(entry.updated_at) > DAY) await orm.update(shareLiveTable).set({ updated_at: Date.now() }).where(eq(shareLiveTable.key, key));
}
// Replaces the content of `doc` with `html`, changing only what differs.
export function applyHtml(doc: Y.Doc, html: string) {
  const node = Node.fromJSON(
    documentSchema(),
    htmlJson(cleanHtml(html) || "<p></p>"),
  );
  doc.transact(() =>
    updateYFragment(doc, doc.getXmlFragment("default"), node, {
      mapping: new Map(),
      isOMark: new Map(),
    }),
  );
}
export function newProjection(html: string) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, htmlState(html));
  return { doc, pgen: id() };
}
export { stateHtml };
