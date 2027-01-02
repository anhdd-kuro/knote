"use client";
// Beyond the toolbar's preset colours: an own colour (colour picker with
// recent colours) – a button with its small menu (.ink-menu, placed by
// menu-placement.ts; on phones a bottom sheet, ink-sheet.tsx). The free
// width, the text size and face are in the tool's panel (ink-panel.tsx).
import { useEventListener } from "@/modules/ui/ui/browser-effects";
import { useRef, useState } from "react";
import { Plus } from "@phosphor-icons/react";
import { useT } from "@/modules/i18n/ui/i18n";
import type { InkEditor } from "./use-ink-editor";
import { SHEET_MEDIA } from "@/modules/ui/sheet-media";
import { useMedia } from "@/modules/ui/ui/use-media";
import { InkSheet } from "./ink-sheet";
import { useMenuPlacement } from "./menu-placement";
import { ColorPicker } from "./color-picker";
import { useBackLayer } from "@/modules/ui/ui/use-back-layer";

// A button with a menu under it; closes on a tap elsewhere and on Escape.
export function InkPopover({
  label,
  title,
  className,
  pressed,
  button,
  floating = false,
  children,
}: {
  label: string;
  title?: string;
  className?: string;
  pressed?: boolean;
  // No sheet on phones either: a sheet takes the focus from the text being
  // typed, which ends the typing (ink-layer.tsx).
  floating?: boolean;
  button: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const place = useMenuPlacement();
  const sheet = useMedia(SHEET_MEDIA) && !floating;
  useEventListener(open && !sheet ? globalThis.document : null, "pointerdown", (event) => {
    if (!(event.target instanceof Node) || !anchor.current?.contains(event.target)) setOpen(false);
  }, true);
  useEventListener(open && !sheet ? globalThis.window : null, "keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus();
  }, true);
  useBackLayer(open && !sheet, () => setOpen(false));
  return (
    <div className="ink-menu-anchor relative" ref={anchor}>
      <button
        ref={trigger}
        type="button"
        // With the value the button shows ("Schrift: Helvetica").
        aria-label={title || label}
        title={title || label}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-pressed={pressed}
        className={`${className || ""}${pressed ? " active" : ""}`}
        onClick={() => setOpen((o) => !o)}
      >
        {button}
      </button>
      {open && sheet && (
        <InkSheet label={label} className="ink-picker" close={() => setOpen(false)}>
          {children}
        </InkSheet>
      )}
      {open && !sheet && (
        <div ref={place} className="ink-menu ink-picker" role="dialog" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

// "+" after the colours: the colour picker. Shows the own colour in use.
export function InkCustomColor({ editor }: { editor: InkEditor }) {
  const t = useT();
  const color = editor.style.color;
  const custom = !editor.palette.includes(color);
  return (
    <InkPopover
      label={t("Eigene Farbe", "Custom colour")}
      className="ink-swatch ink-swatch-custom"
      pressed={custom}
      button={custom ? <span className="ink-swatch-custom-dot w-fixed-16 h-fixed-16 rounded-[theme(--spacing-fixed-5)] [box-shadow:0_0_0_theme(--spacing-fixed-2)_var(--ink-bar-bg),_inset_0_0_0_theme(--spacing-fixed-1)_#0003]" style={{ background: color }} /> : <Plus size={14} weight="bold" />}
    >
      <ColorPicker value={color} onChange={(c) => editor.setStyle({ color: c })} onCommit={editor.rememberCustomColor} recent={editor.recentColors} />
    </InkPopover>
  );
}
