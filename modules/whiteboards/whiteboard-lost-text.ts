// The text of a board's element is one value: when two people write it at
// once, one of the two stays (Yjs decides, the same for everybody). This
// notices when it was this person's text that went – not when somebody who
// had seen it changed it afterwards. Told by modules/databases/ui/replaced-draft.ts.
import * as Y from "yjs";
import { z } from "zod";

const entryOf = (item: Y.Map<unknown>, key: string) => item._map.get(key);
const written = (item: Y.Map<unknown>) => z.string().safeParse(item.get("text")).data;
// Whether `entry` was written by somebody who had the one with this id: each
// new value names the one it took the place of (Yjs `origin`).
function builtOn(doc: Y.Doc, entry: Y.Item, id: Y.ID) {
  for (let origin = entry.origin; origin; ) {
    if (origin.client === id.client && origin.clock >= id.clock) return true;
    const before = Y.getItem(doc.store, origin) as Y.Item | Y.GC;
    if (!(before instanceof Y.Item)) return true;
    origin = before.origin;
  }
  return false;
}

// `lost` gets the element and this person's text; `replaced` every text
// somebody else changed, for a field that is open on it.
export function watchTexts(items: Y.Map<Y.Map<unknown>>, on: { lost: (text: string, element: string) => void; replaced?: (element: string, text: string) => void }) {
  const mine = new Map<string, { id: Y.ID; text: string }>();
  const observe = (events: Y.YEvent<Y.AbstractType<unknown>>[], transaction: Y.Transaction) => {
    for (const event of events) {
      const item = event.target;
      if (!(event instanceof Y.YMapEvent) || !(item instanceof Y.Map) || !event.keysChanged.has("text") || item.parent !== items) continue;
      const element = String(event.path[0]),
        entry = entryOf(item, "text"),
        text = written(item);
      if (transaction.local) {
        if (entry && text !== undefined) mine.set(element, { id: entry.id, text });
        continue;
      }
      const own = mine.get(element);
      // Their change came, and mine stays (they are told).
      if (own && entry && Y.compareIDs(entry.id, own.id)) continue;
      mine.delete(element);
      const now = text ?? "";
      if (own && entry && own.text !== now && !builtOn(transaction.doc, entry, own.id)) on.lost(own.text, element);
      on.replaced?.(element, now);
    }
  };
  items.observeDeep(observe);
  // Texts of this person kept on the device by an earlier window (`update`,
  // just applied to the document): theirs as if written here, so what went
  // in between or goes later is told as well.
  const kept = (update: Uint8Array) => {
    const doc = items.doc!,
      texts = new Map<string, { id: Y.ID; text: string }>();
    for (const struct of Y.decodeUpdate(update).structs) {
      if (!(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentAny)) continue;
      const text = z.string().safeParse(struct.content.arr.at(-1)).data;
      if (text === undefined) continue;
      // The struct in the document knows its element, also once replaced.
      const item = struct.id.clock < Y.getState(doc.store, struct.id.client) ? Y.getItem(doc.store, struct.id) : null;
      if (!(item instanceof Y.Item) || item.parentSub !== "text" || !(item.parent instanceof Y.Map) || item.parent.parent !== items) continue;
      const element = item.parent._item?.parentSub,
        before = element && texts.get(element);
      if (element && (!before || before.id.client !== struct.id.client || before.id.clock < struct.id.clock)) texts.set(element, { id: struct.id, text });
    }
    for (const [element, own] of texts) {
      const item = items.get(element),
        entry = item && entryOf(item, "text");
      if (!item || !entry || mine.has(element)) continue;
      if (Y.compareIDs(entry.id, own.id)) mine.set(element, own);
      else if (item.get("text") !== own.text && !builtOn(doc, entry, own.id)) on.lost(own.text, element);
    }
  };
  return { stop: () => items.unobserveDeep(observe), kept };
}
