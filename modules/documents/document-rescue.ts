// Changes a device could not send before the document got a new generation
// (#943: a version restored, a Git import, a record template meanwhile).
// The editor keeps them on the device under the old generation (IndexedDB)
// and sends its whole document of that generation here once it is back
// (modules/screens/ui/editor.tsx). They merge into the current document when they
// fit onto it (modules/document-model/document-lineage.ts); otherwise the device's document is
// kept as a version of its own, "Nicht gesendete Änderungen von …", and the
// person is told. A whiteboard's changes always become a version. Nothing of it is lost silently, nothing is overwritten.
import * as Y from "yjs";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { id, nowText } from "@/modules/platform/db";
import { orm } from "@/modules/platform/orm";
import { documentsTable } from "@/modules/platform/db-schema/documents";
import { pagesTable } from "@/modules/platform/db-schema/pages";
import { rowDocumentsTable } from "@/modules/platform/db-schema/row-documents";
import { rowSnapshotsTable } from "@/modules/platform/db-schema/row-snapshots";
import { rowsTable } from "@/modules/platform/db-schema/rows";
import { snapshotsTable } from "@/modules/platform/db-schema/snapshots";
import { HttpError } from "@/modules/platform/http-error";
import { ct } from "@/modules/platform/content-locale";
import { htmlState } from "../document-model/document-server";
import { requireDocumentSize } from "@/modules/document-model/document-size";
import { mergeUnsent } from "@/modules/document-model/document-lineage";
import { syncDocTasks } from "@/modules/tasks/doc-tasks";
import { ensureRowDocument } from "@/modules/document-model/row-document";
import { requireRow } from "@/modules/record-access/require-row";
import { whiteboardsTable } from "@/modules/platform/db-schema/whiteboards";
import { whiteboardItems, whiteboardSummary } from "@/modules/whiteboards/whiteboard";
import { withoutPrivateChanges } from "@/modules/whiteboards/whiteboard-private-guard";
import type { Identity, Page } from "@/modules/shared/types";

const input = z.object({
  update: z.string().max(8_000_000),
  // Which device the changes are from ("Chrome · macOS", modules/shared/device-name.ts).
  device: z.string().max(100).optional(),
});
export type RescueOutcome = "none" | "merged" | "kept";
type Rescued = { outcome: RescueOutcome; generation: string; update?: string };

// The device's document matches what was saved before (a version): it held
// nothing unsent. Versions are where the state before a replacement went.
const RECENT_VERSIONS = 20;
const unsentTitle = (device: string | undefined) => {
  const name = device?.trim() || ct("einem anderen Gerät", "another device");
  return ct(`Nicht gesendete Änderungen von ${name}`, `Unsent changes from ${name}`);
};

// A page's document (the page checked for writing by the caller).
export async function rescuePageDocument(user: Identity, page: Page, body: { update?: unknown; device?: unknown }): Promise<Rescued> {
  if (page.kind === "whiteboard") return await rescueWhiteboard(user, page, body);
  if (page.kind !== "document") throw new HttpError(400, "Kein Dokument.");
  const b = input.parse(body);
  const [existing] = (await orm
    .select({ state: documentsTable.state, html: documentsTable.html, generation: documentsTable.generation })
    .from(documentsTable)
    .where(eq(documentsTable.page_id, page.id))
    .limit(1)
    .for("update"));
  if (!existing?.generation) throw new HttpError(404, "Seite nicht gefunden.");
  const current = existing.state || htmlState(existing.html ?? "");
  const found = merge(current, b.update);
  if (found.outcome === "none") return { outcome: "none", generation: existing.generation };
  if (found.outcome === "merged") {
    requireDocumentSize(found.state, current.byteLength);
    await orm.update(documentsTable).set({ state: found.state, html: found.html, updated_at: nowText() }).where(eq(documentsTable.page_id, page.id));
    await orm.update(pagesTable).set({ updated_at: nowText() }).where(eq(pagesTable.id, page.id));
    await withDoc(found.state, (doc) => syncDocTasks(user, page, null, doc));
    return { outcome: "merged", generation: existing.generation, update: Buffer.from(found.update).toString("base64") };
  }
  const versions = await orm
    .select({ html: snapshotsTable.html })
    .from(snapshotsTable)
    .where(eq(snapshotsTable.page_id, page.id))
    .orderBy(desc(snapshotsTable.created_at), desc(snapshotsTable.seq))
    .limit(RECENT_VERSIONS);
  if (versions.some((v) => v.html === found.html)) return { outcome: "none", generation: existing.generation };
  await orm
    .insert(snapshotsTable)
    .values({ id: id(), page_id: page.id, state: found.state, html: found.html, title: unsentTitle(b.device), created_by: user.id, kind: "unsent" });
  return { outcome: "kept", generation: existing.generation };
}

// A whiteboard's changes of an older generation: only what the server did
// not have, on top of the version they were made on (kept when the board was
// restored, modules/whiteboards/whiteboard.ts) as a version of its own.
async function rescueWhiteboard(user: Identity, page: Page, body: Parameters<typeof rescuePageDocument>[2]): Promise<Rescued> {
  if (page.locked) throw new HttpError(409, "Diese Seite ist schreibgeschützt.");
  const b = input.parse(body);
  const [board] = await orm
    .select({ state: whiteboardsTable.state, generation: whiteboardsTable.generation })
    .from(whiteboardsTable)
    .where(eq(whiteboardsTable.page_id, page.id))
    .limit(1)
    .for("update");
  if (!board) throw new HttpError(404, "Seite nicht gefunden.");
  const { generation } = board;
  const update = await withoutPrivateChanges(page.id, Buffer.from(b.update, "base64"));
  const versions = await orm
    .select({ state: snapshotsTable.state })
    .from(snapshotsTable)
    .where(eq(snapshotsTable.page_id, page.id))
    .orderBy(desc(snapshotsTable.created_at), desc(snapshotsTable.seq))
    .limit(RECENT_VERSIONS);
  const states = versions.flatMap((v) => (v.state ? [v.state] : []));
  // Sent before the board was replaced, or kept already.
  let kept: Uint8Array | null = null;
  for (const state of [board.state, ...states]) {
    const found = await withDoc(state, async (doc) => {
      let changed = false;
      doc.on("update", () => (changed = true));
      try {
        Y.applyUpdate(doc, update);
      } catch {
        throw new HttpError(400, "Ungültige Änderung.");
      }
      if (doc.store.pendingStructs || doc.store.pendingDs) return null;
      return changed ? Y.encodeStateAsUpdate(doc) : "known";
    });
    if (found === "known") return { outcome: "none", generation };
    // The newest version they fit on, never the board they were replaced by.
    if (found && state !== board.state) kept ??= found;
  }
  if (!kept) throw new HttpError(409, "Eine neue Version des Whiteboards ist verfügbar. Es wird neu geladen.");
  const html = await withDoc(kept, async (doc) => whiteboardSummary(whiteboardItems(doc)));
  await orm.insert(snapshotsTable).values({ id: id(), page_id: page.id, state: kept, html, title: unsentTitle(b.device), created_by: user.id, kind: "unsent" });
  return { outcome: "kept", generation };
}

// A record's document.
export async function rescueRowDocument(user: Identity, pageId: string, rowId: string, body: { update?: unknown; device?: unknown }): Promise<Rescued> {
  const b = input.parse(body);
  const { row, page } = await requireRow(user, pageId, rowId, true);
  const previous = await ensureRowDocument(row, true);
  const found = merge(previous.state, b.update);
  if (found.outcome === "none") return { outcome: "none", generation: previous.generation };
  if (found.outcome === "merged") {
    requireDocumentSize(found.state, previous.state.byteLength);
    await orm.update(rowDocumentsTable).set({ state: found.state, html: found.html, updated_at: nowText() }).where(eq(rowDocumentsTable.row_id, row.id));
    await orm.update(rowsTable).set({ content: found.html, updated_at: nowText(), updated_by: user.id }).where(eq(rowsTable.id, row.id));
    await orm.update(pagesTable).set({ updated_at: nowText() }).where(eq(pagesTable.id, pageId));
    await withDoc(found.state, (doc) => syncDocTasks(user, page, row.id, doc));
    return { outcome: "merged", generation: previous.generation, update: Buffer.from(found.update).toString("base64") };
  }
  const versions = await orm
    .select({ html: rowSnapshotsTable.html })
    .from(rowSnapshotsTable)
    .where(eq(rowSnapshotsTable.row_id, row.id))
    .orderBy(desc(rowSnapshotsTable.created_at), desc(rowSnapshotsTable.seq))
    .limit(RECENT_VERSIONS);
  if (versions.some((v) => v.html === found.html)) return { outcome: "none", generation: previous.generation };
  await orm.insert(rowSnapshotsTable).values({ id: id(), row_id: row.id, state: found.state, html: found.html, created_by: user.id, kind: "unsent" });
  return { outcome: "kept", generation: previous.generation };
}

// The device's document merged onto the current one; an update that is
// no Yjs document at all is refused (400), not a server error.
function merge(current: Uint8Array, update: string) {
  try {
    return mergeUnsent(current, Buffer.from(update, "base64"));
  } catch {
    throw new HttpError(400, "Ungültige Änderung.");
  }
}
async function withDoc<T>(state: Uint8Array, use: (doc: Y.Doc) => Promise<T>) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return await use(doc);
  } finally {
    doc.destroy();
  }
}
