// Titles of pages in the texts of a whiteboard, for those who may open them
// only: modules/document-model/link-labels-server.ts for the mentions on a board.
import { z } from "zod";
import { linkLabel, targetKey, type LabelReader, type LabelTarget } from "@/modules/document-model/link-labels-server";
import { relabelMentions } from "./whiteboard-richtext";

const boardText = z.string();

// The mentions in the texts of a whiteboard's elements (./whiteboard-richtext.ts)
// as one reader sees them.
export async function boardLabels(texts: Iterable<unknown>, read: LabelReader): Promise<(text: string) => string> {
  const labels = new Map<string, string>();
  const key = (mention: LabelTarget, text: string) => `${targetKey(mention)}\n${text}`;
  const asked: [LabelTarget, string][] = [];
  for (const value of texts) {
    const text = boardText.safeParse(value).data;
    if (text) relabelMentions(text, (mention, label) => (asked.push([mention, label]), null));
  }
  for (const [mention, text] of asked) if (!labels.has(key(mention, text))) labels.set(key(mention, text), await linkLabel(read, mention, text));
  return (text) => relabelMentions(text, (mention, label) => labels.get(key(mention, label)) ?? null);
}
export async function labelledItems<T extends { text?: string }>(items: T[], read: LabelReader): Promise<T[]> {
  const shown = await boardLabels(items.map((item) => item.text), read);
  return items.map((item) => {
    const text = boardText.safeParse(item.text).data;
    return text === undefined ? item : { ...item, text: shown(text) };
  });
}
