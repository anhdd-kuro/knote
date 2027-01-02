"use client";
// Menus as the one sheet on phones (#1354, mobile track): every dropdown
// and context menu (Radix DropdownMenu) renders through MenuContent (its
// submenus through MenuSubContent, which stay popovers). On wider screens
// they are Radix's Content as before; up to 600 px (SHEET_MEDIA, the dialogs' sheet, modules/ui/ui/ui.tsx) the same
// menu rises from the bottom edge as a sheet with the grab handle and the
// SheetHeader (title, close) of the building blocks, is swiped down to
// close (modules/ui/ui/sheet-drag.ts) and keeps clear of the home indicator
// and the keyboard (app/mobile-ux.css, .menu-sheet). Its items and arrow
// keys stay Radix's. The sheet is a dialog with the menu in it: a title and
// a close button are no entries of a menu (screen readers count those).
import * as Dropdown from "@/modules/ui/ui/dropdown-menu";
import { forwardRef, lazy, Suspense, useCallback, useState, type ComponentProps, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { loadView } from "./load-view";
import { useMedia } from "./use-media";
import { useSubscription } from "./effects";
import { swallowLiftedFinger } from "./lifted-finger";
import { SHEET_MEDIA } from "@/modules/ui/sheet-media";
import { mediaStore } from "@/modules/ui/phone-media";
import { phoneChunk } from "@/modules/ui/phone-chunk";
import { cn } from "@/modules/ui/cn";
import type { MenuSheetChrome as LoadedChrome } from "./menu-sheet-chrome";

// The sheet's parts (title, grab handle, swiping) load
// once the screen is a phone's: desktop pages keep them out of their
// bundles (the document budget, scripts/quality).
type ChromeChunk = { MenuSheetChrome: (props: ComponentProps<typeof LoadedChrome>) => ReactNode };
const loadChrome = phoneChunk<ChromeChunk>(() => import("./menu-sheet-chrome"), SHEET_MEDIA);
const MenuSheetChrome = lazy(() => loadView(() => loadChrome().then((m) => ({ default: m.MenuSheetChrome })), { quiet: true }));
// Nothing waits for it here: the sheet asks again as it opens.
const prefetchChrome = () => {
  loadChrome().catch(() => console.debug("Menu sheet not loaded yet"));
};

// A menu opens as its button is pressed, and Radix takes any release over an
// entry as choosing it (press, drag, release). When what the button sits in
// moves in that moment – a dialog that grows while its content loads – the
// menu comes to lie under the resting pointer, and the release of a plain
// click ran whatever entry was there ("Drucken / PDF" in a record's "⋯"). The
// same with a phone's sheet, which rises under the mouse of a right click.
// Such a release counts only after the pointer was moved to the entry, and a
// finger's click after it (the browser looks for its target anew) never.
let press: { x: number; y: number; inMenu: boolean } | null = null;
if (typeof window !== "undefined")
  window.addEventListener("pointerdown", (e) => (press = { x: e.clientX, y: e.clientY, inMenu: e.target instanceof Element && !!e.target.closest("[data-fp-menu-content]") }), true);
const openingPress = (e: MouseEvent) => !!press && !press.inMenu && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 8;

/** The class a menu presented as a sheet carries (app/mobile-ux.css). */
export const MENU_SHEET = "menu-sheet";
// The sheet spans the screen: these replace a menu's own width utilities, which
// outrank app/mobile-ux.css (layer legacy).
const SHEET_WIDTH = "w-full min-w-0 max-w-none";

type Extra = {
  // The sheet's title on phones; by default the menu's aria-label or the
  // name of the button that opened it.
  sheetTitle?: string;
  // What stands above the entries and is none, e.g. a search field: with it
  // the popup is a dialog with the menu in it on wider screens too.
  head?: ReactNode;
};

type ContentProps = ComponentPropsWithoutRef<typeof Dropdown.Content> & Extra;

/** Radix's DropdownMenu.Content; a bottom sheet on phones. */
export const MenuContent = forwardRef<HTMLDivElement, ContentProps>(function MenuContent({ sheetTitle, head, className, children, ...props }, ref) {
  const phone = useMedia(SHEET_MEDIA);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      setElement(node);
      if (ref instanceof Function) ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  // Fetched as soon as the screen is a phone's, before a menu opens.
  useSubscription(() => {
    const sheet = mediaStore(SHEET_MEDIA);
    const fetchOnPhone = () => {
      if (sheet.snapshot()) prefetchChrome();
    };
    fetchOnPhone();
    return sheet.subscribe(fetchOnPhone);
  }, []);
  // The finger of the long press that opened the sheet chooses nothing.
  useSubscription(() => (phone && element ? swallowLiftedFinger(element) : () => {}), [phone, element]);
  // The menu inside the sheet has the sheet's name (without a label of its
  // own: its button's).
  const nameItems = useCallback((node: HTMLDivElement | null) => {
    const name = node?.parentElement?.getAttribute("aria-labelledby");
    if (name) node?.setAttribute("aria-labelledby", name);
  }, []);
  return (
    <Dropdown.Content
      {...props}
      {...(phone ? { role: "dialog", "aria-orientation": undefined, side: "bottom" as const, align: "center" as const, avoidCollisions: false, sideOffset: 0 } : head ? { role: "dialog", "aria-orientation": undefined } : {})}
      ref={setRef}
      onPointerUpCapture={(e) => {
        props.onPointerUpCapture?.(e);
        if (openingPress(e.nativeEvent)) e.stopPropagation();
      }}
      onClickCapture={(e) => {
        props.onClickCapture?.(e);
        // detail 0: from the keyboard, or Radix's own after a release.
        if (!e.detail || !openingPress(e.nativeEvent)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      className={phone ? cn(className, MENU_SHEET, SHEET_WIDTH) : className}
    >
      {phone && (
        <Suspense fallback={null}>
          <MenuSheetChrome element={element} label={props["aria-label"]} sheetTitle={sheetTitle} />
        </Suspense>
      )}
      {head}
      {phone || head ? (
        <div ref={nameItems} role="menu" aria-orientation="vertical" aria-label={props["aria-label"]} className="menu-sheet-items">
          {children}
        </div>
      ) : (
        children
      )}
    </Dropdown.Content>
  );
});

type SubContentProps = ComponentPropsWithoutRef<typeof Dropdown.SubContent> & Extra;

/** Radix's DropdownMenu.SubContent. A submenu stays Radix's popover beside
 *  its entry on phones too, over the menu's sheet: a second sheet on top
 *  broke Radix's pointer grace between the entry and its submenu. */
export const MenuSubContent = forwardRef<HTMLDivElement, SubContentProps>(function MenuSubContent({ sheetTitle: _title, head: _head, ...props }, ref) {
  return <Dropdown.SubContent {...props} ref={ref} />;
});
