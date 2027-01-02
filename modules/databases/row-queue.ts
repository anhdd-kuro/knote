// Changes of one record (#104) – from a table cell, a board card, the record
// dialog or the record as a page – go through one path per record: they run
// one after the other, and each carries the newest version of the record
// this tab knows. The server answers every such change with the record's
// version after it (`rowVersion`, modules/api/api.ts), so the next change does not
// depend on the reloaded page having arrived and been rendered yet: a quick
// second edit (the title, then the status) used to carry the version from
// before the first save and was refused as a conflict.
import { idempotencyKeyOf, keyed } from "@/modules/platform/idempotency-key";
import { z } from "zod";
import { isCellNumber, isCellText } from "@/modules/database-model/empty-value";
import type { CommandRunner } from "@/modules/platform/command-runner";

type RowCommand = Parameters<CommandRunner>[1];

// Which property of a command holds the record's version: row.move and
// row.schedule carry the database's version in `version`.
const VERSION_KEYS = new Map<string, "version" | "rowVersion">([
  ["row.update", "version"],
  ["row.appearance", "version"],
  ["row.recurrence", "version"],
  ["row.repeat", "version"],
  ["row.detachOccurrence", "version"],
  ["row.move", "rowVersion"],
  ["row.schedule", "rowVersion"],
]);
export function rowVersionKey(body: RowCommand): "version" | "rowVersion" | null {
  const key = VERSION_KEYS.get(String(body.action));
  return key && isCellText(body.rowId) && isCellNumber(body[key]) ? key : null;
}

// One task after the other per record; a task of several records waits for
// all of them and holds each up. `fresh` tells the task that another one ran
// before it.
export function createRowQueue() {
  const tails = new Map<string, Promise<void>>();
  return function run<T>(rows: string | string[], task: (fresh: boolean) => Promise<T>): Promise<T> {
    const ids = Array.isArray(rows) ? rows : [rows];
    const previous = ids.map((id) => tails.get(id)).filter((tail) => tail !== undefined);
    const result = previous.length ? (previous.length === 1 ? previous[0] : Promise.all(previous)).then(() => task(true)) : task(false);
    const release = () => {
      for (const id of ids) if (tails.get(id) === tail) tails.delete(id);
    };
    const settled = () => queueMicrotask(release);
    const tail = result.then(settled, settled);
    for (const id of ids) tails.set(id, tail);
    return result;
  };
}

// The version to send: the newest of the one the change was made on, the
// one the shown data has and the one the server last answered with.
export function currentVersion(sent: number, ...known: (number | undefined)[]) {
  return known.reduce<number>((v, k) => (isCellNumber(k) && k > v ? k : v), sent);
}

// The version the server answered with, if it did (not for a change that
// waits offline).
export function answeredVersion(result: Awaited<ReturnType<CommandRunner>>): number | undefined {
  if ((!z.util.isObject(result) && !Array.isArray(result)) || !("rowVersion" in result)) return undefined;
  const v = result.rowVersion;
  return isCellNumber(v) && Number.isInteger(v) ? v : undefined;
}

// Several records in one command ("Alle wieder öffnen", "Erledigte löschen",
// the selection): each with the version it was chosen with.
type BulkRow = { id: string; version: number };
function bulkRows(body: RowCommand): BulkRow[] | null {
  if (body.action !== "rows.bulk" || !Array.isArray(body.rows) || !body.rows.length) return null;
  const rows: unknown[] = body.rows;
  return rows.every((r): r is BulkRow => z.util.isObject(r) && "id" in r && "version" in r && isCellText(r.id) && isCellNumber(r.version)) ? rows : null;
}

const KEPT = new Set(["row.update", "row.create", "row.delete"]);
export type Unsent = { body: RowCommand; done: Promise<void> };
export function createRowChanges() {
  const queue = createRowQueue();
  // Per record: the version the server answered last.
  const answered = new Map<string, number>();
  // Records created with an id chosen in the browser (#608): their dialog
  // opens before the server has them. Whatever is done to such a record
  // meanwhile (its title, a property, a comment, deleting it) waits behind
  // its creation; a creation the server refused takes those along – they
  // are not sent (null), the record is gone.
  const creating = new Set<string>();
  const refused = new Set<string>();
  // Changes without an answer yet: those on their way and those waiting
  // behind them. When the window goes they are kept on the device
  // (modules/offline/ui/offline-queue.tsx) and sent again with the same key.
  const open = new Set<Unsent>();
  const track = <T>(body: RowCommand, go: () => Promise<T>): Promise<T> => {
    if (!KEPT.has(String(body.action))) return go();
    idempotencyKeyOf(body, true);
    const entry: Unsent = { body, done: Promise.resolve() };
    open.add(entry);
    const result = go();
    const over = () => {
      open.delete(entry);
    };
    entry.done = result.then(over, over);
    return result;
  };
  // Records ticked off and "Alle wieder öffnen" right after: the command waits
  // for those changes and carries the versions they led to. Only this tab's
  // own ones: a record someone else changed since is still refused.
  const runBulk = <T>(body: RowCommand, rows: BulkRow[], send: (body: RowCommand) => Promise<T>): Promise<T | null> =>
    queue(rows.map((r) => r.id), async () => {
      const left = rows.filter((r) => !refused.has(r.id)).map((r) => ({ ...r, version: currentVersion(r.version, answered.get(r.id)) }));
      if (!left.length) return null;
      const same = idempotencyKeyOf(body);
      const next = { ...body, rows: left };
      try {
        const result = await send(same ? keyed(next, same) : next);
        // The server raises each changed record's version by one.
        if (result && body.operation === "update") for (const r of left) answered.set(r.id, r.version + 1);
        return result;
      } catch (e) {
        for (const r of left) answered.delete(r.id);
        throw e;
      }
    });
  const changes = {
    // Sends `body` once the record's earlier changes are done, with the
    // newest version known by then. A base supplied by an editor belongs
    // to the version it edited. A later version from another view would
    // bypass the server's base check, e.g. on Undo after closing the view.
    run<T>(body: RowCommand, shown: () => number | undefined, send: (body: RowCommand) => Promise<T>, baseSource: "editor" | "view" = "editor"): Promise<T | null> {
      const rowId = isCellText(body.rowId) ? body.rowId : null;
      if (body.action === "row.create" && rowId) {
        creating.add(rowId);
        return queue(rowId, async () => {
          try {
            return await send(body);
          } catch (e) {
            refused.add(rowId);
            throw e;
          } finally {
            creating.delete(rowId);
          }
        });
      }
      const several = bulkRows(body);
      if (several) return runBulk(body, several, send);
      // A pressed button (#2087): its automations see what was typed before,
      // and the next change carries the version they led to.
      if (body.action === "row.button" && rowId)
        return queue(rowId, async () => {
          if (refused.has(rowId)) return null;
          const result = await send(body);
          const now = answeredVersion(result);
          if (now !== undefined) answered.set(rowId, now);
          return result;
        });
      const key = rowVersionKey(body);
      if (!key || rowId === null) {
        if (!rowId || !creating.has(rowId)) return send(body);
        return queue(rowId, async () => (refused.has(rowId) ? null : send(body)));
      }
      return queue(rowId, async () => {
        if (refused.has(rowId)) return null;
        const seen = shown();
        let known = answered.get(rowId);
        // The shown data caught up (or someone else changed the record
        // since): it knows best from now on – also when the record's
        // version went back (a restored version of the database).
        if (known !== undefined && seen !== undefined && seen >= known) {
          answered.delete(rowId);
          known = undefined;
        }
        const original = body[key];
        const keepVersion = body.action === "row.update" && baseSource === "editor" && z.util.isObject(body.base);
        const version = !keepVersion && isCellNumber(original) ? currentVersion(original, seen, known) : original;
        // Still the same change: its key stays (modules/platform/idempotency-key.ts).
        const same = idempotencyKeyOf(body);
        const next = { ...body, [key]: version };
        const sent = version === body[key] ? body : same ? keyed(next, same) : next;
        try {
          const result = await send(sent);
          const now = answeredVersion(result);
          if (now !== undefined) answered.set(rowId, now);
          return result;
        } catch (e) {
          // A refusal: the next change starts from the shown data again.
          answered.delete(rowId);
          throw e;
        }
      });
    },
    // For tests and callers that learn a version elsewhere.
    known: (rowId: string) => answered.get(rowId),
    // The record's creation (#608) has not been answered yet.
    creating: (rowId: string) => creating.has(rowId),
    unsent: (): Unsent[] => [...open],
  };
  return { ...changes, run: <T>(...args: Parameters<typeof changes.run<T>>) => track(args[0], () => changes.run<T>(...args)) };
}

// One path for the whole tab: a record open in two views (the page and a
// split pane, a linked database) still saves one change after the other.
export const rowChanges = createRowChanges();
