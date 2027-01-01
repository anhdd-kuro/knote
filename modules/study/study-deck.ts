// A deck of flashcards (docs/specs/flashcards.md): a database with a card
// mapping (databases.settings.study); its records are cards.
// - study_cards is a derived index, drained per deck before it is read (the
//   triggers of modules/platform/db.ts migrateFlashcards fill study_dirty);
//   every instance may drain (claimed by DELETE … RETURNING, upserts) –
//   cluster-safe.
// - Reading is enough to study (§7.1): the cards a person may study are
//   those of readable records whose sides the person may read.
import { createHash } from "node:crypto";
import { z } from "zod";
import { inTransaction, transaction } from "@/modules/platform/db";
import { parseDatabaseSettings } from "@/modules/shared/database-settings-schema";
import { and, eq, exists, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { CommandRunner } from "@/modules/platform/command-runner";
import { orm } from "@/modules/platform/orm";
import { databasesTable } from "@/modules/platform/db-schema/databases";
import { membersTable } from "@/modules/platform/db-schema/members";
import { pagesTable } from "@/modules/platform/db-schema/pages";
import { rowDocumentsTable } from "@/modules/platform/db-schema/row-documents";
import { rowsTable } from "@/modules/platform/db-schema/rows";
import { cardStatesTable } from "./db-schema/card-states";
import { studyCardsTable } from "./db-schema/study-cards";
import { studyDirtyTable } from "./db-schema/study-dirty";
import { HttpError } from "@/modules/platform/http-error";
import { requirePage } from "@/modules/workspaces/permissions";
import { requireUnlocked } from "@/modules/page-locks/page-locks";
import { labelsFor } from "@/modules/document-model/link-labels-server";
import { databaseSettings, storeSettings } from "@/modules/databases/database-settings-store";
import { hiddenFieldsFor, stripCells } from "@/modules/record-access/field-access";
import { rowRoleResolver } from "@/modules/record-access/row-access";
import { documentHtml } from "@/modules/document-model/row-document-html";
import { effectiveFilterGroup, filterCount, matchesFilterGroup } from "@/modules/database-model/database-filters";
import { cardKey, type QueueCard } from "./study-queue";
import { deriveCards, needsDocument, studyFieldIds, type DerivedCard } from "./study-content";
import { STUDY_FIELD_TYPES, studySettingsSchema, type StudySettings } from "@/modules/shared/study-schema";
import type { Field, Identity, Page, Row, View } from "@/modules/shared/types";
import { MEMORY, memoryOf, type MemoryRow } from "./study-state";

export const deckSettings = async (pageId: string): Promise<StudySettings | undefined> => (await databaseSettings(pageId)).study;
// The card mapping and the deck's defaults (write access; `settings: null`
// removes the mapping – everyone's learning state rests and returns with it).
export async function saveStudySettings(user: Identity, page: Page, raw: Parameters<CommandRunner>[1]) {
  const input = z.object({ settings: z.unknown() }).parse(raw);
  const current = await databaseSettings(page.id);
  if (input.settings === null) {
    const { study: _removed, ...rest } = current;
    await storeSettings(page.id, rest);
    return { settings: null };
  }
  const next = studySettingsSchema.parse(input.settings);
  const [db] = await orm.select({ fields: databasesTable.fields }).from(databasesTable).where(eq(databasesTable.page_id, page.id)).limit(1);
  const fields: Field[] = JSON.parse(db?.fields || "[]");
  // A property the person does not read is unknown to them; one the mapping
  // already names may stay.
  const hidden = await hiddenFieldsFor(user, page, fields);
  const kept = new Set(current.study ? studyFieldIds(current.study) : []);
  for (const id of studyFieldIds(next)) {
    const field = fields.find((f) => f.id === id);
    if (!field || (hidden.has(id) && !kept.has(id))) throw new HttpError(400, "Einstellung verweist auf eine unbekannte Eigenschaft.");
    if (!STUDY_FIELD_TYPES.has(field.type)) throw new HttpError(400, `„${field.name}“ lässt sich nicht als Kartenseite verwenden.`);
  }
  if (JSON.stringify(next.front) === JSON.stringify(next.back)) throw new HttpError(400, "Vorder- und Rückseite brauchen verschiedene Inhalte.");
  if (next.subdeck && fields.find((f) => f.id === next.subdeck!.field)?.type !== "select") throw new HttpError(400, "Unterstapel brauchen eine Auswahl-Eigenschaft.");
  await storeSettings(page.id, { ...current, study: next });
  return { settings: next };
}

// `reader`: whoever the deck is shown to (cardsOfRows).
export type Deck = { page: Page; fields: Field[]; views: View[]; settings: StudySettings | undefined; reader?: Identity };
export async function deckOf(user: Identity, pageId: string): Promise<Deck> {
  const page = await requirePage(user, pageId);
  if (page.kind !== "database") throw new HttpError(400, "Keine Datenbank.");
  await requireUnlocked(user, page);
  const [raw] = await orm.select({ fields: databasesTable.fields, views: databasesTable.views }).from(databasesTable).where(eq(databasesTable.page_id, pageId)).limit(1);
  if (!raw) throw new HttpError(404, "Datenbank nicht gefunden.");
  return { page, fields: JSON.parse(raw.fields), views: JSON.parse(raw.views), settings: await deckSettings(pageId), reader: user };
}
export const requireDeck = (deck: Deck) => {
  if (!deck.settings) throw new HttpError(409, "Für diese Datenbank sind noch keine Lernkarten eingerichtet.");
  return deck.settings;
};

// ---- The card index ----

const STORED_ROW = { id: rowsTable.id, page_id: rowsTable.page_id, cells: rowsTable.cells, content: rowsTable.content, position: rowsTable.position };
type StoredRow = { id: string; page_id: string | null; cells: string; content: string | null; position: number | null };
const hashOf = (card: DerivedCard) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        card.occlusion
          ? [card.front, card.back, card.occlusion.src, card.occlusion.mode, card.occlusion.masks]
          : card.choices
            ? [card.front, card.back, card.choices]
            : [card.front, card.back],
      ),
    )
    .digest("hex")
    .slice(0, 32);
// The HTML of a record's document without creating it: modules/document-model/row-document-html.ts.
export { documentHtml };
async function documentsOf(rows: Pick<StoredRow, "id">[]) {
  const out = new Map<string, string>();
  for (let i = 0; i < rows.length; i += 500) {
    const ids = rows.slice(i, i + 500).map((r) => r.id);
    if (!ids.length) continue;
    for (const d of await orm.select({ row_id: rowDocumentsTable.row_id, html: rowDocumentsTable.html }).from(rowDocumentsTable).where(inArray(rowDocumentsTable.row_id, ids)))
      out.set(d.row_id, d.html);
  }
  return out;
}
export async function rowsOf(pageId: string, ids?: string[]): Promise<StoredRow[]> {
  if (!ids) return await orm.select(STORED_ROW).from(rowsTable).where(eq(rowsTable.page_id, pageId));
  const out: StoredRow[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    out.push(...(await orm.select(STORED_ROW).from(rowsTable).where(and(eq(rowsTable.page_id, pageId), inArray(rowsTable.id, part)))));
  }
  return out;
}
const rowCells = (cells: string): Row["cells"] => JSON.parse(cells || "{}");
// Documents are read only for the records whose cards need them (document
// sides, image occlusion records).
// `user`: whoever is shown the cards; links name only pages they may open.
export async function cardsOfRows(settings: StudySettings, fields: Field[], rows: StoredRow[], user?: Identity) {
  const parsed = rows.map((row) => ({ row, cells: rowCells(row.cells) }));
  const needing = parsed.filter((p) => needsDocument(settings, p.cells));
  const docs = needing.length ? await documentsOf(needing.map((p) => p.row)) : new Map<string, string>();
  if (user) for (const [rowId, html] of docs) docs.set(rowId, await labelsFor(user, html));
  return new Map(parsed.map(({ row, cells }) => [row.id, deriveCards(settings, fields, cells, needsDocument(settings, cells) ? documentHtml(row, docs.get(row.id)) : null)]));
}
// Brings the card index of a deck up to date with the records changed since
// (or all of them after a change of the mapping): in parts, each with its
// marks in one transaction – an interrupted one leaves its marks for the
// next reader, and whoever reads the deck meanwhile helps with the rest
// instead of taking a half-filled index for the whole. Returns the number of
// records read.
const DRAIN_ROWS = 500;
export async function drainStudyCards(pageId: string) {
  for (let read = 0; ; ) {
    const [next] = await orm.select({ row_id: studyDirtyTable.row_id }).from(studyDirtyTable).where(eq(studyDirtyTable.page_id, pageId)).orderBy(studyDirtyTable.row_id).limit(1);
    if (!next) return read;
    if (read) await nextTurn();
    // The mark "" stands for the whole deck.
    read += next.row_id === "" ? await wholeDeck(pageId) : await transaction(() => drainPart(pageId));
  }
}
// Others get a turn between the parts of a large deck.
async function nextTurn() {
  if (!inTransaction()) await new Promise((resolve) => setImmediate(resolve));
}
async function drainPart(pageId: string) {
  // Locked in order (PostgreSQL): a second reader waits for the same records
  // and finds them done.
  const marked = (await orm.select({ row_id: studyDirtyTable.row_id }).from(studyDirtyTable)
    .where(and(eq(studyDirtyTable.page_id, pageId), ne(studyDirtyTable.row_id, "")))
    .orderBy(studyDirtyTable.row_id).limit(DRAIN_ROWS).for("update")).map((m) => m.row_id);
  if (marked.length) await indexRecords(pageId, marked);
  return marked.length;
}
// Every record of the deck, and those that only have a card left. The deck's
// mark goes last, so that whoever reads it meanwhile, or after a restart,
// starts here as well. The records get no marks of their own for it: a save
// of several records would wait for some of them, and this for the save's
// (PostgreSQL then ends one of the two).
async function drainWhole(pageId: string) {
  const [deck] = await orm.select({ settings: databasesTable.settings }).from(databasesTable).where(eq(databasesTable.page_id, pageId));
  const settings = deck?.settings;
  const records = await orm.select({ id: rowsTable.id }).from(rowsTable).where(eq(rowsTable.page_id, pageId));
  const cards = await orm.selectDistinct({ id: studyCardsTable.row_id }).from(studyCardsTable).where(eq(studyCardsTable.page_id, pageId));
  const ids = [...new Set([...records, ...cards].map((r) => r.id))].sort();
  const whole = and(eq(studyDirtyTable.page_id, pageId), eq(studyDirtyTable.row_id, ""));
  const marked = async () => (await orm.select({ id: studyDirtyTable.row_id }).from(studyDirtyTable).where(whole).for("update"))[0];
  let read = 0;
  do {
    const part = ids.slice(read, read + DRAIN_ROWS);
    const current = await transaction(async () => {
      if (!(await marked())) return false;
      if (part.length) await orm.select({ id: studyDirtyTable.row_id }).from(studyDirtyTable)
        .where(and(eq(studyDirtyTable.page_id, pageId), inArray(studyDirtyTable.row_id, part)))
        .orderBy(studyDirtyTable.row_id).for("update");
      return await indexRecords(pageId, part, settings);
    });
    // Done by another process, or the mapping changed: whatever is still
    // marked from the start.
    if (!current) return read;
    read += part.length;
    await nextTurn();
  } while (read < ids.length);
  await transaction(async () => {
    await marked();
    const [now] = await orm.select({ settings: databasesTable.settings }).from(databasesTable).where(eq(databasesTable.page_id, pageId)).for("update");
    if (now?.settings === settings) await orm.delete(studyDirtyTable).where(whole);
  });
  return read;
}
// Readers of the same deck share one pass (not inside a transaction: on
// SQLite the pass would wait for it).
const passes = new Map<string, Promise<number>>();
function wholeDeck(pageId: string) {
  if (inTransaction()) return drainWhole(pageId);
  const pass = passes.get(pageId) ?? drainWhole(pageId).finally(() => passes.delete(pageId));
  passes.set(pageId, pass);
  return pass;
}
// The cards of these records, in one transaction with their marks.
// `expected`: only while these are the database's settings, else false.
async function indexRecords(pageId: string, ids: string[], expected?: string) {
  const now = Date.now();
  const [page] = await orm.select({ workspace_id: pagesTable.workspace_id }).from(pagesTable).where(eq(pagesTable.id, pageId));
  const [raw] = await orm.select({ fields: databasesTable.fields, settings: databasesTable.settings }).from(databasesTable).where(eq(databasesTable.page_id, pageId));
  if (expected !== undefined && raw?.settings !== expected) return false;
  const settings = page && raw ? parseDatabaseSettings(raw.settings).study : undefined;
  if (!page || !settings || !raw) {
    await orm.delete(studyDirtyTable).where(eq(studyDirtyTable.page_id, pageId));
    await orm.delete(studyCardsTable).where(eq(studyCardsTable.page_id, pageId));
    await orm
      .update(cardStatesTable)
      .set({ orphaned_at: now })
      .where(and(eq(cardStatesTable.page_id, pageId), isNull(cardStatesTable.orphaned_at)));
    return true;
  }
  if (!ids.length) return true;
  await orm.delete(studyDirtyTable).where(and(eq(studyDirtyTable.page_id, pageId), inArray(studyDirtyTable.row_id, ids)));
  // A record whose cells cannot be read has no cards; it must not keep the
  // others of the deck from theirs.
  const rows = (await rowsOf(pageId, ids)).filter((r) => {
    try {
      return !!JSON.parse(r.cells || "{}");
    } catch {
      return false;
    }
  });
  const derived = await cardsOfRows(settings, JSON.parse(raw.fields), rows);
  const existing = await orm.select({ row_id: studyCardsTable.row_id, sub: studyCardsTable.sub, kind: studyCardsTable.kind, content_hash: studyCardsTable.content_hash, position: studyCardsTable.position })
    .from(studyCardsTable).where(and(eq(studyCardsTable.page_id, pageId), inArray(studyCardsTable.row_id, ids)));
  const changed: (typeof studyCardsTable.$inferInsert)[] = [];
  const before = new Map(existing.map((e) => [cardKey(e.row_id, e.sub), e]));
  const position = new Map(rows.map((r) => [r.id, r.position]));
  const kept = new Set<string>();
  for (const [rowId, cards] of derived)
    for (const card of cards) {
      const key = cardKey(rowId, card.sub);
      kept.add(key);
      const hash = hashOf(card);
      const at = position.get(rowId) ?? 0;
      const old = before.get(key);
      // The kind is not in the hash: a new card type with the same sides
      // must still reach the index (the weights of its part depend on it).
      if (old?.content_hash !== hash || old.kind !== card.kind || old.position !== at)
        changed.push({ page_id: pageId, row_id: rowId, sub: card.sub, kind: card.kind, position: at, content_hash: hash, created_at: now });
    }
  for (const part of chunks(changed, 200))
    await orm.insert(studyCardsTable).values(part).onConflictDoUpdate({
      target: [studyCardsTable.page_id, studyCardsTable.row_id, studyCardsTable.sub],
      set: { kind: sql`excluded.kind`, position: sql`excluded.position`, content_hash: sql`excluded.content_hash` },
    });
  for (const part of chunks(existing.filter((e) => !kept.has(cardKey(e.row_id, e.sub))), 200)) {
    await orm.delete(studyCardsTable).where(and(eq(studyCardsTable.page_id, pageId),
      or(...part.map((e) => and(eq(studyCardsTable.row_id, e.row_id), eq(studyCardsTable.sub, e.sub))))));
    await orm.update(cardStatesTable).set({ orphaned_at: now }).where(and(eq(cardStatesTable.page_id, pageId), isNull(cardStatesTable.orphaned_at),
      or(...part.map((e) => and(eq(cardStatesTable.row_id, e.row_id), eq(cardStatesTable.sub, e.sub))))));
  }
  if (page.workspace_id !== null)
    await orm.update(cardStatesTable).set({ orphaned_at: null, page_id: pageId }).where(and(
      eq(cardStatesTable.workspace_id, page.workspace_id), inArray(cardStatesTable.row_id, ids),
      or(isNotNull(cardStatesTable.orphaned_at), ne(cardStatesTable.page_id, pageId)),
      exists(orm.select({ sub: studyCardsTable.sub }).from(studyCardsTable).where(and(
        eq(studyCardsTable.page_id, pageId), eq(studyCardsTable.row_id, cardStatesTable.row_id), eq(studyCardsTable.sub, cardStatesTable.sub)))),
    ));
  return true;
}
export const chunks = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));
// Records of the deck hidden from the person (others' private records).
export async function invisibleRows(user: Identity, deck: Deck) {
  const resolve = await rowRoleResolver(user, deck.page);
  const restricted = await orm
    .select({ id: rowsTable.id, access: rowsTable.access, created_by: rowsTable.created_by })
    .from(rowsTable)
    .where(and(eq(rowsTable.page_id, deck.page.id), eq(rowsTable.access, "private")));
  return new Set(restricted.filter((r) => !resolve(r)).map((r) => r.id));
}
// Cards the person may study in this deck (and view): readable records,
// the view's filters (sub-decks), not suspended. Each with its marks
// (#811): suspended, the study day it was buried on, its flag, leech.
export type StudyableCard = QueueCard & { suspended: boolean; buried: string | null; flag: number; leech: boolean };
export async function studyable(user: Identity, deck: Deck, settings: StudySettings, viewId?: string, withSuspended = false): Promise<{ cards: StudyableCard[]; blocked: "hidden" | null }> {
  const hidden = await hiddenFieldsFor(user, deck.page, deck.fields);
  // A side the person may not read: no cards at all (rather none than half).
  if (studyFieldIds(settings).some((id) => hidden.has(id) || !deck.fields.some((f) => f.id === id))) return { cards: [], blocked: "hidden" };
  const invisible = await invisibleRows(user, deck);
  const view = viewId ? deck.views.find((v) => v.id === viewId) : undefined;
  const group = view ? effectiveFilterGroup(view) : null;
  let matching: Set<string> | null = null;
  if (group && filterCount(group) > 0) {
    matching = new Set();
    const now = new Date();
    // Properties the person may not read count as empty, as in the
    // database's own query (filterSql/queryDatabaseRows).
    for (const r of await orm.select({ id: rowsTable.id, cells: rowsTable.cells }).from(rowsTable).where(eq(rowsTable.page_id, deck.page.id)))
      if (matchesFilterGroup(stripCells(rowCells(r.cells), hidden), group, deck.fields, now)) matching.add(r.id);
  }
  const rows: (MemoryRow & { row_id: string; sub: string; position: number; suspended: number | null; buried_day: string | null; flag: number | null; leech: number | null })[] = await orm
    .select({ row_id: studyCardsTable.row_id, sub: studyCardsTable.sub, position: studyCardsTable.position, ...MEMORY, suspended: cardStatesTable.suspended, buried_day: cardStatesTable.buried_day, flag: cardStatesTable.flag, leech: cardStatesTable.leech })
    .from(studyCardsTable)
    .leftJoin(cardStatesTable, and(eq(cardStatesTable.user_id, user.id), eq(cardStatesTable.row_id, studyCardsTable.row_id), eq(cardStatesTable.sub, studyCardsTable.sub)))
    .where(eq(studyCardsTable.page_id, deck.page.id));
  const cards = rows
    .filter((r) => !invisible.has(r.row_id) && (!matching || matching.has(r.row_id)) && (withSuspended || !Number(r.suspended)))
    .map(
      (r): StudyableCard => ({
        rowId: r.row_id,
        sub: r.sub,
        position: Number(r.position),
        memory: memoryOf(r),
        suspended: !!Number(r.suspended),
        buried: r.buried_day ?? null,
        flag: Number(r.flag || 0),
        leech: !!Number(r.leech),
      }),
    );
  return { cards, blocked: null };
}
export async function isCard(pageId: string, rowId: string, sub: string) {
  const [card] = await orm
    .select({ sub: studyCardsTable.sub })
    .from(studyCardsTable)
    .where(and(eq(studyCardsTable.page_id, pageId), eq(studyCardsTable.row_id, rowId), eq(studyCardsTable.sub, sub)))
    .limit(1);
  return !!card;
}
// The card must be one the person may study now.
export async function requireCard(user: Identity, deck: Deck, settings: StudySettings, rowId: string, sub: string) {
  await drainStudyCards(deck.page.id);
  if (!(await isCard(deck.page.id, rowId, sub))) throw new HttpError(404, "Karte nicht gefunden.");
  const hidden = await hiddenFieldsFor(user, deck.page, deck.fields);
  if (studyFieldIds(settings).some((id) => hidden.has(id))) throw new HttpError(404, "Karte nicht gefunden.");
  const [row] = await orm
    .select({ id: rowsTable.id, access: rowsTable.access, created_by: rowsTable.created_by })
    .from(rowsTable)
    .where(and(eq(rowsTable.id, rowId), eq(rowsTable.page_id, deck.page.id)))
    .limit(1);
  if (!row || !(await rowRoleResolver(user, deck.page))(row)) throw new HttpError(404, "Karte nicht gefunden.");
}
export async function isMember(workspaceId: string, userId: string) {
  const [member] = await orm
    .select({ user_id: membersTable.user_id })
    .from(membersTable)
    .where(and(eq(membersTable.workspace_id, workspaceId), eq(membersTable.user_id, userId)))
    .limit(1);
  return !!member;
}
