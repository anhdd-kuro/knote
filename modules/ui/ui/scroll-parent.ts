"use client";
/** The nearest ancestor of `el` (or `el` itself) that scrolls up and down. */
export function scrollParent(el: Element | null): HTMLElement | null {
  for (let node = el instanceof HTMLElement ? el : el?.parentElement ?? null; node; node = node.parentElement)
    if (node.scrollHeight > node.clientHeight + 1 && /(auto|scroll|overlay)/.test(getComputedStyle(node).overflowY)) return node;
  return null;
}
