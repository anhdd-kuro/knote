"use client";
// The rows of a long table, drawn only in and near the visible part (#1417):
// a table of 10,000 records keeps a few dozen rows in the page, whatever
// scrolls it (the page, a document with the table inline, a split view's
// frame, a dialog). Spacer rows above and below stand for the others, so
// the scrollbar covers every record and End or a dragged scrollbar reach
// the last one. Rows are measured once drawn; the others count with the
// average height. Kept drawn wherever they are: the focused row (a cell
// being edited, a handle lifted with the keyboard) and the rows the view
// names (`keep`: the open record, the edited cell's row) or holds
// (holdRow(): the row being dragged). A window of a
// large database (modules/databases/ui/row-window.ts) has fewer records loaded than
// it shows (`total`): `onNeed` asks for more as the window nears them.
// Printing draws the rows that are not drawn too (withAllRows(),
// modules/ui/ui/print-page.ts).
//
// Rows above the visible part that turn out taller or shorter than expected
// must not move what one reads: the list scrolls by the difference itself
// (`pin`). Safari has no scroll anchoring, and Chromium's misses some of
// these changes; it rests while the list draws, or both would scroll. For
// the same reason the average height of the rows not
// measured yet is taken once, from the first ones, and then stays.
import { memo, useEffectEvent, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { cutAtEnd, nextWindow, rowAt, rowInPlace, rowOffsets, rowRuns } from "@/modules/ui/virtual-rows";

// Tables with at least this many records draw only the visible ones; all
// others keep drawing their rows in steps (MoreRows, modules/screens/ui/database-view.tsx).
export const VIRTUAL_MIN = 1000;
// A row's height until one is measured, and the rows drawn before then.
const ESTIMATE = 45;
const FIRST = 40;
/** How many rows of a table are printed at most; the copy says how many are missing. */
export const PRINT_ROWS_MAX = 1000;
// Drawing and measuring settle after one or two rounds; should they ever
// not, the next frame goes on instead of React giving up on the page.
const ROUNDS = 10;

type Instance = {
  /** Draws up to `limit` rows whatever is visible (0: no longer). */
  all: (limit: number) => void;
  reveal: (key: string) => boolean;
  anchor: () => Element | null;
  keys: () => string[];
  /** Whether this list draws the row element. */
  has: (row: Element) => boolean;
  /** The element of a row, drawn if it is not. */
  element: (index: number) => HTMLElement | null;
  now: () => void;
  placeOf: (node: Element) => End;
  focused: (key: string) => void;
  resume: (after: string | null) => void;
  spans: () => boolean;
  records: boolean;
};
const instances = new Set<Instance>();
type RowAttribute = "data-row-id" | "data-virtual-row";
const keyOf = (el: Element, attribute: RowAttribute) => (el instanceof HTMLElement && el.getAttribute(attribute)) || "";
// The lists inside `root`, in the order of the page.
function listsIn(root: Element) {
  return [...instances]
    .filter((i) => {
      const anchor = i.anchor();
      return !!anchor && root.contains(anchor);
    })
    .sort((a, b) => (a.anchor()!.compareDocumentPosition(b.anchor()!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}
const recordLists = (root: Element) => listsIn(root).filter((i) => i.records);
// The row being dragged: gone from the page, a finger's touch would end with it.
let held: string | null = null;
/** Keeps a row drawn wherever the list scrolls (null: no longer). */
export function holdRow(key: string | null) {
  if (held === key) return;
  held = key;
  updateAll();
}
// Raised whenever a list draws other rows: boxes measured before are stale
// (the drag's rowBoxes() in modules/screens/ui/database-view.tsx).
let drawn = 0;
export const virtualDrawn = () => drawn;

/** Runs `copy` with the rows of the lists inside `root` drawn (printing copies the page). */
export function withAllRows<T>(root: Element, copy: () => T): T {
  const list = listsIn(root);
  if (!list.length) return copy();
  flushSync(() => list.forEach((i) => i.all(PRINT_ROWS_MAX)));
  try {
    return copy();
  } finally {
    list.forEach((i) => i.all(0));
  }
}

const awaited = new Set<Element>();
export function keepRowOf(element: Element) {
  awaited.add(element);
  return () => {
    awaited.delete(element);
  };
}

let finding = false;
export function drawForFind(on: boolean) {
  finding = on;
  for (const i of instances) i.all(0);
}

export function useLongList(count: number, view: string) {
  const [opened, setOpened] = useState<{ view: string; long: boolean | null }>({ view, long: null });
  if (opened.view === view && (opened.long !== null || !count)) return !!opened.long;
  const long = count ? count >= VIRTUAL_MIN : null;
  setOpened({ view, long });
  return !!long;
}

/** Draws the row with this key (scrolled to it) when a list inside `root` has it but does not draw it. */
export function revealRow(root: Element | null | undefined, key: string) {
  if (!root) return;
  for (const i of recordLists(root)) if (i.reveal(key)) return;
}

/** The rows' keys of the lists inside `root` in the order of the page, drawn or not (null: no such list). */
export function virtualKeys(root: Element | null | undefined): string[] | null {
  const lists = root ? recordLists(root) : [];
  return lists.length ? lists.flatMap((i) => i.keys()) : null;
}

/**
 * The row after (1) or before (-1) `row` in the lists inside `root`, drawn
 * if it is not: null at either end, undefined when no list draws `row`.
 */
export function rowBeside(root: Element | null | undefined, row: HTMLElement, step: 1 | -1): HTMLElement | null | undefined {
  const lists = root ? recordLists(root) : [];
  let at = lists.findIndex((i) => i.has(row));
  if (at < 0) return undefined;
  let index = lists[at].keys().indexOf(row.dataset.rowId || "") + step;
  while (index < 0 || index >= lists[at].keys().length) {
    at += step;
    if (!lists[at]) return null;
    index = step > 0 ? 0 : lists[at].keys().length - 1;
  }
  return lists[at].element(index);
}

/** The first or last row of the lists inside `root`, drawn if it is not (undefined: no such list). */
export function endRow(root: Element | null | undefined, last: boolean): HTMLElement | null | undefined {
  const list = (root ? listsIn(root) : []).filter((i) => i.keys().length).at(last ? -1 : 0);
  return list?.element(last ? list.keys().length - 1 : 0);
}

const CLIPS = /^(auto|scroll|overlay|hidden|clip)$/;
// The ancestors that may clip the list vertically.
function clippers(from: Element) {
  const list: HTMLElement[] = [];
  for (let el = from.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement)
    if (CLIPS.test(getComputedStyle(el).overflowY)) list.push(el);
  return list;
}
// The part of the screen the list can be seen in (top and bottom, client coordinates).
function visibleBand(list: HTMLElement[]) {
  let top = 0,
    bottom = window.innerHeight;
  for (const el of list) {
    // A sideways scroller that is as tall as its content clips nothing.
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const box = el.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  return { top, bottom: Math.max(top, bottom) };
}
let bands: Map<HTMLElement | undefined, ReturnType<typeof visibleBand>> | null = null;
function sharedBand(list: HTMLElement[]) {
  const band = bands?.get(list[0]) ?? visibleBand(list);
  bands?.set(list[0], band);
  return band;
}
let frame = 0;
function updateAll() {
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    bands = new Map();
    for (const i of instances) i.now();
    bands = null;
  });
}
const marginOf = (band: { top: number; bottom: number }) => Math.max(400, band.bottom - band.top);
// The nearest ancestor that scrolls vertically (null: the window).
function scroller(list: HTMLElement[]) {
  return list.find((el) => el.scrollHeight > el.clientHeight + 1 && /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) || null;
}

const corrections = new WeakMap<HTMLElement, number>();
const correctedIn = (el: HTMLElement) => corrections.get(el) ?? 0;

// The browser's own scroll anchoring rests for this frame (note()).
const resting = new Set<HTMLElement>();
function restAnchoring(el: HTMLElement) {
  if (resting.has(el)) return;
  resting.add(el);
  const was = el.style.getPropertyValue("overflow-anchor");
  el.style.setProperty("overflow-anchor", "none");
  // The frame after the one that shows the change.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      resting.delete(el);
      if (was) el.style.setProperty("overflow-anchor", was);
      else el.style.removeProperty("overflow-anchor");
    }),
  );
}
const restedIn = new WeakMap<HTMLElement, CSSNumberish | null>();
const thisFrame = () => document.timeline.currentTime;
function restNow(el: HTMLElement) {
  if (!resting.has(el)) restedIn.set(el, thisFrame());
  restAnchoring(el);
}
const wasAnchored = (el: HTMLElement) => CSS.supports("overflow-anchor", "auto") && (!resting.has(el) || restedIn.get(el) === thisFrame());

// `held`: the keys drawn beside the window (the focused row, a held one).
type Window = { start: number; end: number; held: string };
// The heights measured so far, and the height the other rows count with.
type Sizes = { heights: ReadonlyMap<string, number>; average: number; look: string };
const NONE: Sizes = { heights: new Map(), average: 0, look: "" };
// What a drawing was made from: any change of it draws, and is measured.
type Drawing = { render: (index: number) => ReactNode; keys: string[]; count: number; range: Window; all: number; sizes: Sizes };

export function rowMemory() {
  let list = "";
  const sizes = new Map<string, Sizes>();
  return {
    get: (key: string, name: string) => (key === list ? sizes.get(name) : undefined),
    set: (key: string, name: string, now: Sizes) => {
      if (key !== list) sizes.clear();
      list = key;
      sizes.set(name, now);
    },
  };
}
export type RowMemory = ReturnType<typeof rowMemory>;

const precedes = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
type Start = { range: Range; list?: Instance; at: End };
let start: Start | null = null;
const contentsOf = (node: Node) => {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range;
};
function startAt(target: EventTarget | null) {
  const node = target instanceof Element ? target : document.documentElement;
  const list = [...instances].find((i) => i.anchor()?.parentElement?.contains(node));
  start = { range: contentsOf(node), list, at: list?.placeOf(node) ?? null };
  return start;
}
function onFocus(event: Event) {
  const { list, at } = startAt(event.target);
  if (!list || !at) return;
  if (at.key) list.focused(at.key);
  list.now();
}
export function bringIntoView(el: Element | null | undefined, options: ScrollIntoViewOptions) {
  if (!el) return;
  el.scrollIntoView(options);
  const { list, at } = startAt(el);
  if (at) list?.now();
}
function onPress(event: Event) {
  const { list, at } = startAt(event.target);
  if (at) list?.now();
}
let beside: { focus: Element | null; from: Start | null; before?: Element; after?: Element } | null = null;
function listsBesideFocus() {
  const focus = document.activeElement;
  const from = start;
  if (beside?.focus === focus && beside.from === from) return beside;
  if (!beside) requestAnimationFrame(() => (beside = null));
  beside = { focus, from };
  const place = from?.range.startContainer;
  const focused = focus && focus !== document.body && focus !== place;
  const range = focused ? contentsOf(focus) : place?.isConnected ? from!.range : null;
  for (const i of instances) {
    const list = i.anchor();
    if (!list || (range && list.parentElement?.contains(range.startContainer))) continue;
    const side = range?.comparePoint(list, 0);
    if (side !== -1 && (!beside.after || precedes(list, beside.after))) beside.after = list;
    if ((side ?? -1) === -1 && (!beside.before || precedes(beside.before, list))) beside.before = list;
  }
  return beside;
}
function rowAround(node: Node | null | undefined, list: Element | null | undefined, attribute: RowAttribute) {
  const row = (node instanceof Element ? node : node?.parentElement)?.closest(`[${attribute}]`);
  return row && row.parentElement === list ? keyOf(row, attribute) : null;
}
let extending = false;
function selectsRows(list: Element | null | undefined, attribute: RowAttribute) {
  const selection = window.getSelection();
  if (!list || !selection?.rangeCount || selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  const inside = range.commonAncestorContainer;
  const editor = (inside instanceof HTMLElement ? inside : inside.parentElement)?.isContentEditable;
  return !editor && range.intersectsNode(list) && !rowAround(inside, list, attribute);
}
type End = { key: string | null; after: boolean } | null;
const typesIn = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || el.matches("input:not([type=checkbox]), textarea"));
function endIn(list: Element, attribute: RowAttribute, node: Node | null, offset: number): End {
  if (node !== list) {
    const key = rowAround(node, list, attribute);
    return key ? { key, after: false } : null;
  }
  let row: Node | null = list.childNodes[offset - 1] ?? null;
  while (row && !(row instanceof Element && keyOf(row, attribute))) row = row.previousSibling;
  return { key: row instanceof Element ? keyOf(row, attribute) : null, after: true };
}
function onSelection() {
  extending &&= [...instances].some((i) => i.spans());
  for (const i of instances) i.all(0);
}
let checking = 0;
function checkSelection() {
  checking ||= requestAnimationFrame(() => {
    checking = 0;
    onSelection();
  });
}
function onCopy(event: Event) {
  if (!typesIn(event.target)) flushSync(onSelection);
}
const EXTENDS = /^(Arrow|Page|Home$|End$)/;
function staysInText(event: KeyboardEvent, selection: Selection) {
  const { focusNode: text, focusOffset: at } = selection;
  return /^Arrow(Left|Right)$/.test(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey && text instanceof Text && at > 0 && at < text.length;
}
function onKey(event: KeyboardEvent) {
  const selection = window.getSelection();
  if (event.key === "Tab") {
    beside = null;
    flushSync(() => instances.forEach((i) => i.now()));
    const from = start;
    if (from?.at?.after && document.activeElement === document.body) {
      from.list?.resume(from.at.key);
      start = from;
    }
  } else if (event.shiftKey && EXTENDS.test(event.key) && selection?.rangeCount) {
    if (typesIn(event.target) || event.target instanceof HTMLSelectElement || staysInText(event, selection)) return;
    extending = true;
    for (const i of instances) i.all(0);
    checkSelection();
  }
}

const DrawnRow = memo(function DrawnRow({ render, index }: { render: (index: number) => ReactNode; index: number }) {
  return render(index);
});

type SpacerElement = HTMLTableRowElement & HTMLLIElement;
type SpacerItem = { gap: number; side: "top" | "bottom" };
function Spacer({ height, colSpan, ref, loading = false, item }: { height: number; colSpan?: number; ref?: RefObject<SpacerElement | null>; loading?: boolean; item?: SpacerItem }) {
  const className = `virtual-spacer${loading ? " virtual-spacer-loading" : ""}`;
  if (item)
    return (
      <li
        ref={ref}
        className={className}
        aria-hidden="true"
        style={{ height, padding: 0, border: 0, background: "none", userSelect: "none", overflowAnchor: "none", [item.side === "top" ? "marginBottom" : "marginTop"]: -item.gap }}
      />
    );
  return (
    <tr ref={ref} className={className} aria-hidden="true" style={{ overflowAnchor: "none" }}>
      <td colSpan={colSpan} style={{ height, padding: 0, border: 0 }} />
    </tr>
  );
}

export function VirtualRows({
  keys,
  total = keys.length,
  render,
  colSpan,
  keep = [],
  onNeed,
  first = FIRST,
  notPrinted,
  as = "tr",
  attribute = "data-row-id",
  gap = 0,
  memory,
  list = "",
  name = "",
}: {
  // The rows' keys (record ids), in order; only these can be drawn.
  keys: string[];
  // How many rows the list stands for (more than `keys` while a window loads).
  total?: number;
  render: (index: number) => ReactNode;
  colSpan?: number;
  keep?: (string | null | undefined)[];
  onNeed?: (count: number) => void;
  // How many rows to draw before anything is measured (fewer for a group
  // further down).
  first?: number;
  // The line after the last printed row when there are more than are printed.
  notPrinted?: (count: number) => ReactNode;
  as?: "tr" | "li";
  attribute?: RowAttribute;
  gap?: number;
  memory?: RowMemory;
  list?: string;
  name?: string;
}) {
  const top = useRef<SpacerElement>(null);
  const bottom = useRef<SpacerElement>(null);
  const [sizes, setSizes] = useState<Sizes>(() => memory?.get(list, name) ?? NONE);
  const resize = (now: Sizes) => {
    setSizes(now);
    memory?.set(list, name, now);
  };
  const [range, setRange] = useState<Window>(() => ({ start: 0, end: Math.min(total, first), held: "" }));
  const whole = (limit: number, selecting = false) => (as === "li" ? (limit || finding || extending || selecting ? Infinity : 0) : limit);
  const [all, setAll] = useState(() => (as === "li" && finding ? Infinity : 0));
  const count = Math.max(total, keys.length);
  const index = useMemo(() => new Map(keys.map((k, i) => [k, i])), [keys]);
  const offsets = useMemo(() => {
    const other = sizes.average || ESTIMATE;
    return rowOffsets(count, (i) => (i < keys.length && sizes.heights.get(keys[i])) || other);
  }, [keys, count, sizes]);
  const live = useLiveRef({ offsets, keys, index });
  const clip = useRef<HTMLElement[] | null>(null);
  // The first row in view and where it is, noted before the list draws other rows or other heights.
  const pin = useRef<(({ row: Element; top: number } | { row?: undefined; height: number }) & { scroll: number; corrected: number; relaid?: boolean }) | null>(null);
  // A row about to take the focus (rowBeside()).
  const wanted = useRef<string | null>(null);
  // How far onNeed was asked last (a request that failed is not sent again until the list moves).
  const asked = useRef("");
  const spacers = useRef<IntersectionObserver | null>(null);
  const rounds = useRef(0);
  const letGo = useRef<(() => void) | null>(null);
  const seen = useRef({ top: 0, end: 0, scroll: 0, corrected: 0 });

  const ends = useRef<End[]>([]);
  const placing = useRef(false);
  const lastFocused = useRef("");
  const lastKeys = useRef(keys);
  const lastAll = useRef(all);

  const drawnRows = () => {
    const list: HTMLElement[] = [];
    for (let el = top.current?.nextElementSibling; el && el !== bottom.current; el = el.nextElementSibling)
      if (el instanceof HTMLElement && keyOf(el, attribute)) list.push(el);
    return list;
  };
  const heightOf = (el: HTMLElement) => {
    const own = el.getBoundingClientRect().height;
    return own && own + gap;
  };
  const pane = () => (clip.current && scroller(clip.current)) || document.documentElement;
  const scrollTop = () => (clip.current && scroller(clip.current)?.scrollTop) ?? window.scrollY;
  const scrollBy = (by: number) => {
    const own = clip.current && scroller(clip.current);
    if (own) own.scrollTop += by;
    else window.scrollBy(0, by);
  };
  const place = () => ({ scroll: scrollTop(), corrected: correctedIn(pane()) });
  const shown = () => !!bottom.current?.getClientRects().length;
  const edges = () => {
    const from = top.current?.getBoundingClientRect().top ?? 0;
    return { top: from, end: (shown() ? bottom.current?.getBoundingClientRect().bottom : undefined) ?? from };
  };
  const heightAbove = (view: number, { top: from, end } = edges()) => (as === "li" && end > from && end <= view ? end - from : undefined);
  const holdHeight = () => {
    const box = as === "li" && !letGo.current ? top.current?.parentElement : null;
    if (!box) return;
    box.style.minHeight = `${box.getBoundingClientRect().height}px`;
    letGo.current = () => {
      box.style.minHeight = "";
      letGo.current = null;
    };
  };
  const note = () => {
    holdHeight();
    if (!clip.current) return;
    const band = visibleBand(clip.current);
    const row = drawnRows().find((el) => el.getBoundingClientRect().bottom > band.top);
    const at = row?.getBoundingClientRect().top;
    const height = heightAbove(band.top);
    pin.current = null;
    if (row && at !== undefined && at < band.bottom) pin.current = { row, top: at, ...place() };
    else if (height !== undefined) pin.current = { height, ...place() };
    if (pin.current) restNow(pane());
  };
  const settle = () => {
    const was = pin.current;
    pin.current = null;
    if (!was || !clip.current || !(was.row ? was.row.isConnected : shown())) return;
    const from = scrollTop();
    const end = pane().scrollHeight - pane().clientHeight;
    const band = visibleBand(clip.current);
    const missing = cutAtEnd(from, end, was.scroll + correctedIn(pane()) - was.corrected);
    if (was.row === undefined) {
      const list = edges();
      const grown = list.end - list.top - was.height;
      if (Math.abs(grown) < 1 || list.top + was.height - missing > band.top + 1) return;
      corrections.set(pane(), correctedIn(pane()) + grown);
      scrollBy(grown + missing);
      return;
    }
    corrections.set(pane(), correctedIn(pane()) - missing);
    const byOthers = correctedIn(pane()) - was.corrected;
    const expected = was.top - (from - was.scroll - byOthers);
    const by = was.row.getBoundingClientRect().top - expected;
    if (Math.abs(by) < 1 || expected > band.bottom) return;
    scrollBy(by);
    corrections.set(pane(), correctedIn(pane()) + scrollTop() - from);
  };
  const look = () => {
    const box = as === "li" && top.current?.parentElement;
    return box && box.clientWidth ? JSON.stringify([list, box.clientWidth, getComputedStyle(box).fontSize]) : sizes.look;
  };
  const startHere = () => {
    const from = as === "li" ? start : null;
    return from && from.list?.anchor() === top.current ? from : null;
  };
  const endsNow = () => {
    const box = top.current?.parentElement;
    const selection = window.getSelection();
    if (as !== "li" || !box || !selection?.rangeCount) return [];
    return [endIn(box, attribute, selection.anchorNode, selection.anchorOffset), endIn(box, attribute, selection.focusNode, selection.focusOffset)];
  };
  const readEnds = () => {
    if (!placing.current) ends.current = endsNow();
  };
  const placeEnds = () => {
    const box = top.current?.parentElement;
    const selection = window.getSelection();
    const typing = selection?.isCollapsed && typesIn(document.activeElement);
    placing.current = false;
    if (!box || !selection?.rangeCount || typing) return;
    const rows = new Map(drawnRows().map((el) => [keyOf(el, attribute), el]));
    const place = (end: End, node: Node | null, offset: number) => {
      if (!end?.after) return { node, offset };
      const row = end.key === null ? top.current : rows.get(end.key);
      return row ? { node: box, offset: [...box.childNodes].indexOf(row) + 1 } : null;
    };
    const anchor = place(ends.current[0], selection.anchorNode, selection.anchorOffset);
    const focus = place(ends.current[1], selection.focusNode, selection.focusOffset);
    placing.current = !anchor || !focus;
    if (anchor?.node && focus?.node) selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
  };
  const followEnds = () => {
    const before = lastKeys.current;
    const turned = lastAll.current !== all;
    lastKeys.current = keys;
    lastAll.current = all;
    if (as !== "li") return;
    const moved = (end: End) => {
      const key = end && rowInPlace(before, keys, end.key);
      return end && { key, after: end.after || key !== end.key };
    };
    if (before === keys || (before.length === keys.length && before.every((k, i) => k === keys[i]))) readEnds();
    else {
      const from = startHere();
      if (from && from.at?.key !== rowAround(document.activeElement, top.current?.parentElement, attribute)) from.at = moved(from.at);
      if (all) return checkSelection();
      ends.current = endsNow().map((now, i) => moved(now?.after ? (ends.current[i] ?? now) : now));
    }
    if ((!all || turned) && ends.current.some((end) => end?.after)) placeEnds();
    else placing.current = false;
  };
  const beyond = (anchor: Element) => {
    const box = anchor.parentElement;
    const focused = index.get(rowAround(document.activeElement, box, attribute) ?? "");
    const around = focused === undefined ? [] : [keys[focused - 1], keys[focused], keys[focused + 1]];
    if (as === "li") {
      const near = listsBesideFocus();
      readEnds();
      for (const element of awaited) around.push(rowAround(element, box, attribute) ?? "");
      if (near.after === anchor) around.push(keys[0]);
      if (near.before === anchor) around.push(keys[keys.length - 1]);
      for (const end of [...ends.current, startHere()?.at]) {
        const at = end ? (end.key === null ? -1 : (index.get(end.key) ?? -1)) : -2;
        if (at > -2) around.push(keys[at - 1], keys[at], keys[at + 1]);
      }
    }
    return [...around, lastFocused.current, held, wanted.current].filter((k) => k && index.has(k)).join(" ");
  };
  const update = useEffectEvent(() => {
    const anchor = top.current;
    if (all || !anchor || !anchor.isConnected) return;
    clip.current ??= clippers(anchor);
    const band = sharedBand(clip.current);
    const listTop = anchor.getBoundingClientRect().top;
    seen.current = { ...edges(), ...place() };
    const { next, end } = nextWindow(offsets, range, band.top - listTop, band.bottom - listTop, marginOf(band));
    // A window of a large database: more records as the drawn rows near the loaded end.
    if (onNeed && total > keys.length && end > keys.length - 20) {
      const ask = `${keys.length}:${end}`;
      if (asked.current !== ask) {
        asked.current = ask;
        // After the commit: this can run in a layout effect, before the view
        // around the list has its own refs (useLiveRef) back.
        const need = onNeed;
        queueMicrotask(() => need(Math.min(total, end + 200)));
      }
    }
    // The focused row of this list stays drawn (an open editor, a lifted
    // handle), a dragged one too.
    const now = beyond(anchor);
    if (range.start === next.start && range.end === next.end && range.held === now) return;
    note();
    setRange({ ...next, held: now });
  });
  const measure = useEffectEvent(() => {
    const now = look();
    const known = sizes.look === now ? sizes : NONE;
    const measured = new Map<string, number>();
    for (const el of drawnRows()) {
      const key = keyOf(el, attribute);
      // A drag renders the view on its way: only rows not measured yet.
      if (held && known.heights.has(key)) continue;
      const h = heightOf(el);
      const before = known.heights.get(key);
      if (h > 0 && (before === undefined ? Math.abs(known.average - h) > 0.01 : Math.abs(before - h) > 0.5)) measured.set(key, h);
    }
    for (let el: Element | null = top.current; el; el = el === bottom.current ? null : el.nextElementSibling)
      if (el.classList.contains("virtual-spacer")) spacers.current?.observe(el);
    if (!measured.size && (known === sizes || !sizes.heights.size)) return update();
    note();
    // The window follows once the new heights count.
    const heights = new Map([...known.heights, ...measured]);
    let sum = 0;
    if (!known.average) for (const h of heights.values()) sum += h;
    resize({ heights, average: known.average || sum / (heights.size || 1), look: now });
  });
  // Measured after every drawing: the rows' heights, then the window.
  const drew = useEffectEvent((_drawing: Drawing) => {
    letGo.current?.();
    settle();
    followEnds();
    if (all) return;
    // Drawing and measuring settle after one or two rounds; should they
    // ever not, the next frame goes on.
    if (!rounds.current++) requestAnimationFrame(() => (rounds.current = 0));
    if (rounds.current > ROUNDS) {
      requestAnimationFrame(() => update());
      return;
    }
    measure();
  });
  const scrolledTo = (row: Element, kept: number) => {
    const { top: listTop, scroll, corrected } = seen.current;
    const moved = scrollTop() - scroll - (correctedIn(pane()) - corrected);
    if (!wasAnchored(pane())) return kept - moved;
    const listGrew = top.current!.getBoundingClientRect().top - listTop + moved;
    const rowGrew = row.getBoundingClientRect().top - kept + moved;
    const byReader = [moved, moved - listGrew, moved - rowGrew].sort((x, y) => Math.abs(x) - Math.abs(y));
    return kept - byReader[0];
  };
  const relaid = useEffectEvent((scrolled = false) => {
    const anchor = top.current;
    if (all || !anchor || !sizes.heights.size || look() === sizes.look) return false;
    clip.current ??= clippers(anchor);
    const rows = drawnRows();
    if (scrolled && !rows.length) return false;
    const from = visibleBand(clip.current).top;
    const read = rowAt(offsets, from - seen.current.top);
    const passed = heightAbove(from, seen.current);
    const height = passed !== undefined && wasAnchored(pane()) ? edges().end - edges().top : passed;
    const row = height === undefined && from > seen.current.top ? rows.find((el) => keyOf(el, attribute) === keys[read]) : undefined;
    const kept = seen.current.top + offsets[read];
    const waiting = pin.current?.relaid ? pin.current : null;
    const at = row && scrolled ? scrolledTo(row, kept) : kept;
    measure();
    if (waiting) pin.current = waiting;
    else if (row) pin.current = { row, top: at, ...place(), relaid: true };
    else if (height !== undefined) pin.current = { height, ...place(), relaid: true };
    return true;
  });
  const follow = useEffectEvent(() => {
    if (!relaid(true)) update();
  });
  const backToWindow = () => {
    const anchor = top.current;
    if (!anchor || !clip.current) return;
    const heights = new Map(drawnRows().map((el) => [keyOf(el, attribute), heightOf(el)]));
    const measured = rowOffsets(count, (i) => heights.get(keys[i]) || sizes.average || ESTIMATE);
    const band = visibleBand(clip.current);
    const listTop = anchor.getBoundingClientRect().top;
    resize({ heights, average: sizes.average, look: look() });
    setRange({ ...nextWindow(measured, range, band.top - listTop, band.bottom - listTop, marginOf(band)).next, held: beyond(anchor) });
  };
  const draw = useEffectEvent((limit: number) => {
    const next = whole(limit, selectsRows(top.current?.parentElement, attribute));
    if (as === "li" && next !== all) {
      if (top.current) clip.current ??= clippers(top.current);
      note();
      if (!next) backToWindow();
    }
    readEnds();
    setAll(next);
    if (!next && ends.current.some(Boolean)) update();
  });
  const counted = useRef<object[]>([]);
  useLayoutSync(() => {
    if (counted.current[0] !== range || counted.current[1] !== sizes) drawn++;
    counted.current = [range, sizes];
    drew({ render, keys, count, range, all, sizes });
  }, [render, keys, count, range, all, sizes]);
  useSubscription(() => {
    const resized = () => {
      clip.current = null;
      relaid();
      updateAll();
    };
    window.addEventListener("scroll", updateAll, { capture: true, passive: true });
    window.addEventListener("resize", resized);
    document.addEventListener("focusin", updateAll);
    document.addEventListener("copy", onCopy, true);
    document.addEventListener("cut", onCopy, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("selectionchange", onSelection);
    const width = as === "li" && "ResizeObserver" in globalThis ? new ResizeObserver(() => relaid()) : null;
    if (top.current?.parentElement) width?.observe(top.current.parentElement);
    // A gap that comes into view without scrolling: something above the
    // table folded, a pane grew, a hidden tab shown.
    const gaps = "IntersectionObserver" in globalThis ? new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && updateAll()) : null;
    spacers.current = gaps;
    if (top.current) gaps?.observe(top.current);
    if (bottom.current) gaps?.observe(bottom.current);
    const drawnRow = (key: string) => {
      for (let el = top.current?.nextElementSibling; el && el !== bottom.current; el = el.nextElementSibling)
        if (el instanceof HTMLElement && keyOf(el, attribute) === key) return el;
      return null;
    };
    const instance: Instance = {
      all: draw,
      anchor: () => top.current,
      keys: () => live.current?.keys ?? [],
      now: () => follow(),
      placeOf: (node) => (as === "li" && top.current?.parentElement ? endIn(top.current.parentElement, attribute, node, 0) : null),
      focused: (key) => (lastFocused.current = key),
      resume: (after) => {
        const next = (after === null ? top.current : drawnRow(after))?.nextElementSibling;
        if (!(next instanceof HTMLElement)) return;
        next.tabIndex = -1;
        next.focus({ preventScroll: true });
        next.blur();
        next.removeAttribute("tabindex");
      },
      spans: () => as === "li" && selectsRows(top.current?.parentElement, attribute),
      records: attribute === "data-row-id",
      has: (row) => !!row.parentElement && row.parentElement === top.current?.parentElement && row instanceof HTMLElement && drawnRow(keyOf(row, attribute)) === row,
      element: (i) => {
        const key = live.current?.keys[i];
        if (key === undefined) return null;
        const there = drawnRow(key);
        if (there) return there;
        wanted.current = key;
        flushSync(() => follow());
        wanted.current = null;
        return drawnRow(key);
      },
      reveal: (key) => {
        const i = live.current?.index.get(key);
        const anchor = top.current;
        if (!live.current || i === undefined || !anchor) return false;
        if (drawnRow(key)) return true;
        clip.current ??= clippers(anchor);
        const band = visibleBand(clip.current);
        const by = anchor.getBoundingClientRect().top + live.current.offsets[i] - (band.top + (band.bottom - band.top) / 3);
        const own = scroller(clip.current);
        if (own) own.scrollTop += by;
        else window.scrollBy(0, by);
        flushSync(() => follow());
        return true;
      },
    };
    instances.add(instance);
    beside = null;
    const beforePrint = () => flushSync(() => draw(PRINT_ROWS_MAX));
    const redraw = () => draw(0);
    if (as === "li") {
      document.addEventListener("focusin", onFocus, true);
      document.addEventListener("mousedown", onPress, true);
      window.addEventListener("beforeprint", beforePrint);
      window.addEventListener("afterprint", redraw);
    }
    return () => {
      window.removeEventListener("beforeprint", beforePrint);
      window.removeEventListener("afterprint", redraw);
      gaps?.disconnect();
      letGo.current?.();
      spacers.current = null;
      window.removeEventListener("resize", resized);
      width?.disconnect();
      instances.delete(instance);
      if (start?.list === instance) start.list = undefined;
      beside = null;
      if (instances.size) return;
      extending = false;
      window.removeEventListener("scroll", updateAll, { capture: true });
      document.removeEventListener("focusin", updateAll);
      document.removeEventListener("copy", onCopy, true);
      document.removeEventListener("cut", onCopy, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("selectionchange", onSelection);
    };
  }, [live, attribute, as]);

  const item = (side: SpacerItem["side"]) => (as === "li" ? { gap, side } : undefined);
  const kept = [...keep, ...range.held.split(" ")].flatMap((k) => {
    const i = k ? index.get(k) : undefined;
    return i === undefined ? [] : [i];
  });
  // Only loaded rows are drawn; the others are in the spacer below.
  const runs: [number, number][] = all ? [[0, Math.min(all, keys.length)]] : rowRuns(range.start, Math.min(range.end, keys.length), kept, keys.length);
  const out: ReactNode[] = [<Spacer key="virtual-top" ref={top} height={runs.length ? offsets[runs[0][0]] : 0} colSpan={colSpan} item={item("top")} />];
  runs.forEach(([from, to], n) => {
    if (n > 0) out.push(<Spacer key={`virtual-gap-${from}`} height={offsets[from] - offsets[runs[n - 1][1]]} colSpan={colSpan} item={item("top")} />);
    for (let i = from; i < to; i++) out.push(<DrawnRow key={keys[i]} render={render} index={i} />);
  });
  const last = runs.at(-1)?.[1] ?? 0;
  if (all && count > last) out.push(notPrinted?.(count - last));
  out.push(<Spacer key="virtual-bottom" ref={bottom} height={all ? 0 : offsets[count] - offsets[last]} colSpan={colSpan} loading={!all && total > keys.length && last === keys.length} item={item("bottom")} />);
  return <>{out}</>;
}
