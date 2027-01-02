"use client";
// The rarer actions of a PDF's header on phones, behind "…": in the viewer
// (pdf-viewer-dialog.tsx) and in the side panel (pdf-panel.tsx).
import { useState } from "react";
import { DotsThree } from "@phosphor-icons/react";
import type { ContextMenuItem } from "@/modules/ui/ui/context-menu-item";
import { ContextMenuSheet } from "@/modules/ui/ui/context-menu-sheet";
import { useT } from "@/modules/i18n/ui/i18n";

export function PdfMoreMenu({ items }: { items: ContextMenuItem[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = t("Weitere Aktionen", "More actions");
  return (
    <>
      <button type="button" className="icon-button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
        <DotsThree size={20} weight="bold" />
      </button>
      {open && <ContextMenuSheet title={label} items={items} aboveViewer onClose={() => setOpen(false)} />}
    </>
  );
}
