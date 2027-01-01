"use client";
// Connects a list that opens beside the caret (the "/" menu, tags after "#",
// emojis after ":") with the text that keeps the focus: only there does
// aria-activedescendant tell a screen reader which entry is chosen. Gone
// again when the list closes. No aria-expanded: it belongs to a combobox,
// which a text of several lines is not.
import { useListOwner } from "./use-list-owner";

// Tag, emoji and slash menus may name the same editor. Restore its original
// attributes only when the last open list closes.
export function useSuggestAria(text: Element | null | undefined, list: string | undefined, option: string | undefined) {
  useListOwner(text, null, option, list);
}
