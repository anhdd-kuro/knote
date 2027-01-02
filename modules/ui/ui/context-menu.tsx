"use client";
import { nodeOf } from "@/modules/ui/dom-target";
import { useSubscription, useLayoutSync } from "./effects";
import { CaretRight, DotsThreeOutline } from "@phosphor-icons/react";
import { lazy, Suspense, useEffectEvent, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { loadView } from "./load-view";
import { safeInsets } from "./safe-area";
import { useMedia } from "./use-media";
import { SHEET_MEDIA } from "@/modules/ui/sheet-media";
import { phoneChunk } from "@/modules/ui/phone-chunk";
import type { ContextMenuItem } from "./context-menu-item";
import { markFocus, returnFocus } from "./dialog-focus";
import { menuItems } from "./menu-keys";
import { nextMenuIndex } from "@/modules/ui/menu-keys";
import { useBackLayer } from "./use-back-layer";
import { onWindowResize } from "./window-resize";
import { useKeyboardHints } from "@/modules/ui/keyboard-hints";

// The phone's sheet loads when a menu first opens there: the Modal
// (modules/ui/ui/ui.tsx) stays out of the pages that only import this file
// for its floating menu (the PDF viewer of the shared shell, #1354).
type SheetChunk = { ContextMenuSheet: (props: { title: string; items: ContextMenuItem[]; onClose: () => void; onlyOpener?: boolean }) => ReactNode };
const loadSheet = phoneChunk<SheetChunk>(() => import("./context-menu-sheet"), SHEET_MEDIA);
const ContextMenuSheet = lazy(() => loadView(() => loadSheet().then((m) => ({ default: m.ContextMenuSheet })), { viewer: true }));

export type { ContextMenuItem, ContextMenuAction, ContextMenuLevel } from "./context-menu-item";

// The rarer entries under "Mehr", as in the page's menu; a single one stands
// for itself.
export const moreItems = (t: (de: string, en: string) => string, items: ContextMenuItem[]): ContextMenuItem[] =>
  items.length > 1 ? [{ icon: <DotsThreeOutline />, label: t("Mehr", "More"), items }] : items;

type Shortcut = string | { label: string; keys: string };
const isCombo = (combo: Shortcut | undefined): combo is string => typeof combo === "string";
export function MenuShortcut({ combo }: { combo: Shortcut }) {
  const hints = useKeyboardHints();
  const keys = isCombo(combo) ? hints.keys(combo) : hints.visible ? combo.label : "";
  return keys ? <kbd className="block-menu-shortcut" aria-hidden>{keys}</kbd> : null;
}

// `onlyOpener`: the focus goes back only to what opened the menu. When the
// chosen entry took that away, the caller finds the place itself; an older
// one would look to it as if someone had gone there.
// `above`: the top of the button that opened it below itself (`y`). Without
// room there the menu stands above the button instead of over it.
// `button`: that button, where pressing it again closes the menu: the press
// is not one beside the menu, which would close it before the click opens it
// again.
type ContextMenuProps = { x: number; y: number; above?: number; button?: HTMLElement; label: string; items: ContextMenuItem[]; onClose: () => void; onlyOpener?: boolean; className?: string };

// A small menu at the pointer (right-click, a long press): on phones the
// one sheet of dialogs and menus (#1354) – the same items as rows, the
// menu's label as the sheet's title.
export function ContextMenu(input: ContextMenuProps) {
  const props = { ...input, items: input.items.map((item): ContextMenuItem =>
    item !== "separator" && !item.items && item.submenu
      ? { label: item.label, icon: item.icon, disabled: item.disabled, items: item.submenu }
      : item,
  ) };
  const sheet = useMedia(SHEET_MEDIA);
  if (sheet)
    return (
      <Suspense fallback={null}>
        <ContextMenuSheet title={props.label} items={props.items} onClose={props.onClose} onlyOpener={props.onlyOpener} />
      </Suspense>
    );
  return <FloatingContextMenu {...props} />;
}

// At the pointer: arrow keys, Home and End move; Escape, Tab, scrolling or a
// click elsewhere close it. The focus goes back to where it was, unless the
// chosen entry or the caller moved it. A second level opens on pointing at
// its entry, a click, Right or Enter; Left and Escape close it alone.
function FloatingContextMenu({ x, y, above, button, label, items, onClose, onlyOpener, className }: ContextMenuProps) {
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  const [level, setLevel] = useState<{ index: number; entry: HTMLElement; focus: boolean } | null>(null);
  const keyHints = useKeyboardHints();
  const hover = useRef(0);
  useSubscription(() => {
    const shut = () => close();
    // Scrolling closes the menu – not the layout settling right after opening.
    const opened = Date.now();
    const scrolled = (e: Event) => Date.now() - opened > 300 && !root.current?.contains(nodeOf(e.target)) && shut();
    const away = (e: Event) => !root.current?.contains(nodeOf(e.target)) && !button?.contains(nodeOf(e.target)) && shut();
    // Not the Escape that closed the second level (React listens on the
    // document as well, so stopping it there is not enough).
    const key = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && shut();
    document.addEventListener("mousedown", away, true);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", scrolled, true);
    const unwatch = onWindowResize({ close: shut });
    const el = menu.current;
    // Opened with nothing focused (a right click on something that takes no
    // focus): nowhere to go back to.
    const opener = document.activeElement === document.body ? [] : markFocus(el);
    if (el) menuItems(el)[0]?.focus();
    return () => {
      window.clearTimeout(hover.current);
      returnFocus(onlyOpener ? opener.slice(-1) : opener, el);
      document.removeEventListener("mousedown", away, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scrolled, true);
      unwatch();
    };
  }, [onlyOpener, button]);
  useBackLayer(true, onClose);
  const closeLevel = () => {
    level?.entry.focus({ preventScroll: true });
    setLevel(null);
  };
  useBackLayer(level !== null, closeLevel);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Closed before the browser moves on: Tab goes on from where the menu
    // was opened.
    if (e.key === "Tab") return onClose();
    // The keys lead now, not where the pointer happens to rest.
    window.clearTimeout(hover.current);
    const inLevel = e.currentTarget !== menu.current;
    if (inLevel && (e.key === "ArrowLeft" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      return closeLevel();
    }
    const items = menuItems(e.currentTarget);
    const next = nextMenuIndex(e.key, items.findIndex((item) => item === document.activeElement), items.length);
    if (next === null) return;
    e.preventDefault();
    if (!inLevel) setLevel(null);
    items[next].focus();
  };
  // Stays inside the window and out of its safe areas (notch, home indicator).
  const height = items.length * 36;
  const safe = safeInsets();
  const left = Math.max(8 + safe.left, Math.min(x, (typeof window === "undefined" ? 1200 : window.innerWidth) - 240 - safe.right));
  const top = Math.max(8 + safe.top, Math.min(y, (typeof window === "undefined" ? 800 : window.innerHeight) - height - 16 - safe.bottom));
  const at = above !== undefined && top < y && above - height > 8 + safe.top ? { left, bottom: window.innerHeight - above } : { left, top };
  // Rows taller than reckoned (44 px for a finger): up, until the last one,
  // which deletes, is inside the window. One that stands above its button and
  // would reach out at the top goes below it, as far as there is room.
  useLayoutSync(() => {
    const el = menu.current!,
      insets = safeInsets(),
      first = 8 + insets.top,
      last = window.innerHeight - 8 - insets.bottom - el.offsetHeight;
    const over = !!el.style.bottom && el.style.bottom !== "auto" && el.offsetTop < first;
    if (!over && !(el.style.top && el.offsetTop > last)) return;
    el.style.bottom = "auto";
    el.style.top = `${Math.max(first, over ? Math.min(y, last) : last)}px`;
  }, [y]);
  const rows = (list: ContextMenuItem[], first: boolean) =>
    list.map((item, index) =>
      item === "separator" ? (
        <div key={index} className="dropdown-separator" />
      ) : item.items ? (
        <button
          key={index}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={level?.index === index}
          data-state={level?.index === index ? "open" : "closed"}
          disabled={item.disabled}
          className="dropdown-item page-menu-sub-trigger"
          // By Enter or Space (no pointer: detail 0) the focus goes along.
          onClick={(e) => setLevel({ index, entry: e.currentTarget, focus: e.detail === 0 })}
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight") return;
            e.preventDefault();
            setLevel({ index, entry: e.currentTarget, focus: true });
          }}
          onPointerEnter={(e) => pointAt(e.pointerType, { index, entry: e.currentTarget, focus: false })}
        >
          {item.icon}
          <span>{item.label}</span>
          <CaretRight className="page-menu-sub-caret" aria-hidden="true" />
        </button>
      ) : (
        <button
          key={index}
          type="button"
          role={item.checked === undefined ? "menuitem" : item.checkbox ? "menuitemcheckbox" : "menuitemradio"}
          aria-checked={item.checked}
          aria-keyshortcuts={isCombo(item.shortcut) ? keyHints.aria(item.shortcut) : item.shortcut?.keys}
          disabled={item.disabled}
          className={`dropdown-item${item.danger ? " danger" : ""}`}
          onPointerEnter={first ? (e) => pointAt(e.pointerType, null) : undefined}
          onClick={() => {
            if (!item.keepOpen) onClose();
            item.run();
          }}
        >
          {item.icon}
          <span>{item.label}</span>
          {item.hint && <span className="dropdown-item-hint">{item.hint}</span>}
          {item.shortcut && <MenuShortcut combo={item.shortcut} />}
        </button>
      ),
    );
  // A moment later, so that passing over an entry changes nothing.
  const pointAt = (pointer: string, to: typeof level) => {
    if (pointer === "touch") return;
    window.clearTimeout(hover.current);
    hover.current = window.setTimeout(() => {
      // Not away with the focus in it: that stays in the menu.
      const active = document.activeElement;
      if (!to && root.current?.contains(active) && !menu.current?.contains(active)) menu.current?.querySelector<HTMLElement>("[aria-expanded='true']")?.focus({ preventScroll: true });
      setLevel((now) => (now && to && now.index === to.index ? now : to));
    }, 140);
  };
  const open = level ? items[level.index] : undefined;
  return (
    <div ref={root} style={{ display: "contents" }}>
      <div ref={menu} className={`dropdown record-menu${className ? ` ${className}` : ""}`} role="menu" aria-label={label} data-layer="" style={{ position: "fixed", ...at, maxHeight: `calc(100dvh - ${16 + safe.top + safe.bottom}px)`, overflowY: "auto" }} onKeyDown={onKeyDown}>
        {rows(items, true)}
      </div>
      {level && open && open !== "separator" && open.items && (
        <SecondLevel key={level.index} entry={level.entry} focus={level.focus} label={open.label} onKeyDown={onKeyDown} onPointerEnter={() => window.clearTimeout(hover.current)}>
          {rows(open.items, false)}
        </SecondLevel>
      )}
    </div>
  );
}

// Right of its entry, left of it without room there.
function SecondLevel({ entry, focus, label, onKeyDown, onPointerEnter, children }: { entry: HTMLElement; focus: boolean; label: string; onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void; onPointerEnter: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutSync(() => {
    const el = ref.current;
    if (!el) return;
    const box = entry.getBoundingClientRect(),
      safe = safeInsets();
    const right = box.right + 6,
      width = el.offsetWidth;
    const left = right + width <= window.innerWidth - 8 - safe.right ? right : box.left - width - 6;
    el.style.left = `${Math.max(8 + safe.left, left)}px`;
    el.style.top = `${Math.max(8 + safe.top, Math.min(box.top - 6, window.innerHeight - el.offsetHeight - 8 - safe.bottom))}px`;
  }, [entry]);
  useLayoutSync(() => {
    if (focus && ref.current) menuItems(ref.current)[0]?.focus({ preventScroll: true });
  }, [focus]);
  return (
    <div ref={ref} className="dropdown record-menu context-submenu" role="menu" aria-label={label} data-layer="" style={{ position: "fixed", maxHeight: "calc(100dvh - 16px)", overflowY: "auto" }} onKeyDown={onKeyDown} onPointerEnter={onPointerEnter}>
      {children}
    </div>
  );
}
