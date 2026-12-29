// The "/…" word an open "/" menu belongs to, followed through every change
// – also of others writing above it (modules/editor-kit/held-position.ts); shared by the
// editors with the menu.
import type { EditorState } from "@tiptap/pm/state";
import { heldRange, holdRange, type HeldRange } from "./held-position";

// `bare`: the menu of a block's "+" – no "/" stands in the text, all that is
// typed into the block is the query.
export type SlashWord = { from: number; query: string; bare?: boolean; held?: HeldRange };

// The word now, or null when the caret left it, it broke off or it is no
// "/" word (any more): the menu closes.
export function followSlash(state: EditorState, word: SlashWord): SlashWord | null {
  const { selection, doc } = state;
  const { bare } = word;
  const { parent } = selection.$from;
  // Nothing typed into the empty block yet: the word starts at the caret.
  const waiting = !!bare && !word.held && parent.isTextblock && !parent.content.size;
  const from = waiting ? selection.from : word.held ? heldRange(state, word.held)?.from : word.from;
  if (from === undefined || !selection.empty || selection.from < from || (!bare && selection.from === from)) return null;
  if (doc.resolve(from).parent !== parent) return null;
  const text = doc.textBetween(from, selection.from, "\n", "\ufffc");
  if ((!bare && !text.startsWith("/")) || /[\n\ufffc]/.test(text) || text.length > 40) return null;
  const query = bare ? text : text.slice(1);
  // "/ " is a plain slash: a space right after it closes the menu.
  if (/^\s/.test(query)) return null;
  if ((word.held || waiting) && from === word.from && query === word.query) return word;
  // Held once the word is in the text (the menu opens right before it).
  const held = word.held ?? (text ? holdRange(state, { from, to: from }) : undefined);
  return { from, query, ...(bare && { bare }), ...(held && { held }) };
}
