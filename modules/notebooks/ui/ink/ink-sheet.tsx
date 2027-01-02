"use client";
// The phone form of the small menus and pickers of the ink and notebook
// toolbars (.ink-menu): the one bottom sheet of dialogs and menus (the
// Modal's, modules/ui/ui/ui.tsx) with their name as its title. Its handle, the
// X, Escape, the phone's back and a tap beside it close it.
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { nextMenuIndex, type MenuOrientation } from "@/modules/ui/menu-keys";
import { usingKeyboard } from "@/modules/ui/ui/input-modality";
import { focusMenu, menuItems } from "@/modules/ui/ui/menu-keys";
import { Modal } from "@/modules/ui/ui/ui";

export function InkSheet({ label, className = "", menu = false, orientation, close, children }: { label: string; className?: string; menu?: boolean; orientation?: MenuOrientation; close: () => void; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  // By keyboard the first entry, as in the floating menu; after a tap the
  // sheet itself (the Modal's rule).
  const focus = (event: Event) => {
    if (!menu || !usingKeyboard()) return;
    focusMenu(body.current);
    if (body.current?.contains(document.activeElement)) event.preventDefault();
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = menuItems(event.currentTarget);
    const next = nextMenuIndex(event.key, items.findIndex((item) => item === document.activeElement), items.length, orientation);
    if (next === null) return;
    event.preventDefault();
    items[next].focus();
  };
  return (
    <Modal open title={label} onClose={close} onOpenAutoFocus={focus} className="context-menu-sheet ink-sheet">
      <div ref={body} className={`ink-menu ${className}`.trim()} {...(menu ? { role: "menu", "aria-label": label, onKeyDown: keys } : {})}>
        {children}
      </div>
    </Modal>
  );
}
