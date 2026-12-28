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
import { nextWindow, rowAt, rowOffsets, rowRuns } from "@/modules/ui/virtual-rows";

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
  update: () => void;
  now: () => void;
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
  for (const i of instances) i.update();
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

let finding = false;
export function drawForFind(on: boolean) {
  finding = on;
  for (const i of instances) i.all(0);
}

export function useLongList(count: number, key: string, busy = false) {
  const [now, setNow] = useState<{ key: string | null; long: boolean }>({ key: null, long: false });
  const long = count >= VIRTUAL_MIN;
  const next =
    now.key !== key ? { key: count ? key : null, long } : long && !now.long && !busy && !held && count >= VIRTUAL_MIN + 100 ? { key, long } : now;
  if (next.key !== now.key || next.long !== now.long) setNow(next);
  return next.long;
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
let beside: { focus: Element | null; before?: Element; after?: Element } | null = null;
function listsBesideFocus() {
  const focus = document.activeElement;
  if (beside?.focus === focus) return beside;
  if (!beside) requestAnimationFrame(() => (beside = null));
  beside = { focus };
  if (!focus || focus === document.body) return beside;
  for (const i of instances) {
    const list = i.anchor();
    if (!list || list.parentElement?.contains(focus)) continue;
    if (precedes(focus, list)) {
      if (!beside.after || precedes(list, beside.after)) beside.after = list;
    } else if (!beside.before || precedes(beside.before, list)) beside.before = list;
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
function onSelection() {
  if (window.getSelection()?.isCollapsed !== false) extending = false;
  for (const i of instances) i.all(0);
}
const EXTENDS = /^(Arrow|Page|Home$|End$)/;
function onKey(event: KeyboardEvent) {
  if (event.key === "Tab") {
    beside = null;
    for (const i of instances) i.now();
  } else if (event.shiftKey && EXTENDS.test(event.key) && window.getSelection()?.rangeCount) {
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.matches("input:not([type=checkbox]), textarea, select"))) return;
    extending = true;
    for (const i of instances) i.all(0);
    requestAnimationFrame(onSelection);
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
        style={{ height, padding: 0, border: 0, background: "none", [item.side === "top" ? "marginBottom" : "marginTop"]: -item.gap }}
      />
    );
  return (
    <tr ref={ref} className={className} aria-hidden="true">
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
  const [all, setAll] = useState(() => whole(0));
  const count = Math.max(total, keys.length);
  const index = useMemo(() => new Map(keys.map((k, i) => [k, i])), [keys]);
  const offsets = useMemo(() => {
    const other = sizes.average || ESTIMATE;
    return rowOffsets(count, (i) => (i < keys.length && sizes.heights.get(keys[i])) || other);
  }, [keys, count, sizes]);
  const live = useLiveRef({ offsets, keys, index });
  const clip = useRef<HTMLElement[] | null>(null);
  // The first row in view and where it is, noted before the list draws other rows or other heights.
  const pin = useRef<{ row: Element; top: number; scroll: number; corrected: number } | null>(null);
  // A row about to take the focus (rowBeside()).
  const wanted = useRef<string | null>(null);
  // How far onNeed was asked last (a request that failed is not sent again until the list moves).
  const asked = useRef("");
  const spacers = useRef<IntersectionObserver | null>(null);
  const rounds = useRef(0);
  const seenTop = useRef(0);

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
  const note = () => {
    if (!clip.current) return;
    const band = visibleBand(clip.current);
    const row = drawnRows().find((el) => el.getBoundingClientRect().bottom > band.top);
    const at = row?.getBoundingClientRect().top;
    pin.current = row && at !== undefined && at < band.bottom ? { row, top: at, scroll: scrollTop(), corrected: correctedIn(pane()) } : null;
    if (pin.current) restAnchoring(pane());
  };
  const settle = () => {
    const was = pin.current;
    pin.current = null;
    if (!was || !was.row.isConnected || !clip.current) return;
    const from = scrollTop();
    const byOthers = correctedIn(pane()) - was.corrected;
    const expected = was.top - (from - was.scroll - byOthers);
    const by = was.row.getBoundingClientRect().top - expected;
    if (Math.abs(by) < 1 || expected > visibleBand(clip.current).bottom) return;
    scrollBy(by);
    corrections.set(pane(), correctedIn(pane()) + scrollTop() - from);
  };
  const look = () => {
    const box = as === "li" && top.current?.parentElement;
    return box && box.clientWidth ? JSON.stringify([list, box.clientWidth, getComputedStyle(box).fontSize]) : sizes.look;
  };
  const beyond = (anchor: Element) => {
    const box = anchor.parentElement;
    const focused = index.get(rowAround(document.activeElement, box, attribute) ?? "");
    const around = focused === undefined ? [] : [keys[focused - 1], keys[focused], keys[focused + 1]];
    if (as === "li") {
      const near = listsBesideFocus();
      const selection = window.getSelection();
      if (near.after === anchor) around.push(keys[0]);
      if (near.before === anchor) around.push(keys[keys.length - 1]);
      for (const end of [selection?.anchorNode, selection?.focusNode]) around.push(rowAround(end, box, attribute) ?? "");
    }
    return [...around, held, wanted.current].filter((k) => k && index.has(k)).join(" ");
  };
  const update = useEffectEvent(() => {
    const anchor = top.current;
    if (all || !anchor || !anchor.isConnected) return;
    clip.current ??= clippers(anchor);
    const band = visibleBand(clip.current);
    const listTop = anchor.getBoundingClientRect().top;
    seenTop.current = listTop;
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
  const measure = () => {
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
  };
  // Measured after every drawing: the rows' heights, then the window.
  const drew = useEffectEvent((_drawing: Drawing) => {
    settle();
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
  const relaid = useEffectEvent(() => {
    const anchor = top.current;
    if (all || !anchor || !sizes.heights.size || look() === sizes.look) return;
    clip.current ??= clippers(anchor);
    const above = visibleBand(clip.current).top - seenTop.current;
    const read = rowAt(offsets, above);
    const row = above > 0 && drawnRows().find((el) => keyOf(el, attribute) === keys[read]);
    measure();
    if (row) pin.current = { row, top: seenTop.current + offsets[read], scroll: scrollTop(), corrected: correctedIn(pane()) };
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
    setAll(next);
  });
  const counted = useRef<object[]>([]);
  useLayoutSync(() => {
    if (counted.current[0] !== range || counted.current[1] !== sizes) drawn++;
    counted.current = [range, sizes];
    drew({ render, keys, count, range, all, sizes });
  }, [render, keys, count, range, all, sizes]);
  useSubscription(() => {
    let frame = 0;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          update();
        });
    };
    const resized = () => {
      clip.current = null;
      relaid();
      schedule();
    };
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", resized);
    document.addEventListener("focusin", schedule);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("selectionchange", onSelection);
    const width = as === "li" && "ResizeObserver" in globalThis ? new ResizeObserver(() => relaid()) : null;
    if (top.current?.parentElement) width?.observe(top.current.parentElement);
    // A gap that comes into view without scrolling: something above the
    // table folded, a pane grew, a hidden tab shown.
    const gaps = "IntersectionObserver" in globalThis ? new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && schedule()) : null;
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
      update: schedule,
      now: () => update(),
      records: attribute === "data-row-id",
      has: (row) => !!row.parentElement && row.parentElement === top.current?.parentElement && row instanceof HTMLElement && drawnRow(keyOf(row, attribute)) === row,
      element: (i) => {
        const key = live.current?.keys[i];
        if (key === undefined) return null;
        const there = drawnRow(key);
        if (there) return there;
        wanted.current = key;
        flushSync(() => update());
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
        flushSync(() => update());
        return true;
      },
    };
    instances.add(instance);
    beside = null;
    const beforePrint = () => flushSync(() => draw(PRINT_ROWS_MAX));
    const redraw = () => draw(0);
    if (as === "li") {
      window.addEventListener("beforeprint", beforePrint);
      window.addEventListener("afterprint", redraw);
    }
    return () => {
      window.removeEventListener("beforeprint", beforePrint);
      window.removeEventListener("afterprint", redraw);
      cancelAnimationFrame(frame);
      gaps?.disconnect();
      spacers.current = null;
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", resized);
      document.removeEventListener("focusin", schedule);
      width?.disconnect();
      instances.delete(instance);
      beside = null;
      if (instances.size) return;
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
