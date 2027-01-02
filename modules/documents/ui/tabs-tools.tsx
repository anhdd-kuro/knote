"use client";
// The menu of a tab in a tabs block (#272, modules/document-model/tabs-view.ts): rename, icon
// and text colour (#1954, modules/document-model/tab-look.ts), move, delete – on phones a
// sheet. The strip's "⋯" asks for it with an event on the editor's element;
// each change is one step of the undo history.
import { useRef, useState } from "react";
import { useSubscription } from "@/modules/ui/ui/effects";
import dynamic from "@/modules/ui/ui/lazy-view";
import { flushSync } from "react-dom";
import { ArrowLeft, ArrowRight, Palette, PencilSimple, Smiley, Trash } from "@phosphor-icons/react";
import type { Editor } from "@tiptap/react";
import { useT } from "@/modules/i18n/ui/i18n";
import { BlockMenu, type BlockMenuItem, type BlockMenuView } from "@/modules/ui/ui/block-menu";
import { loadView } from "@/modules/ui/ui/load-view";
import { Modal } from "@/modules/ui/ui/ui";
import { BLOCK_COLOR_NAMES, blockColorLabels, type BlockColorName } from "@/modules/document-model/block-colors";
import { beginUndoStep, nodeTargetPosition, openedNode, type OpenedNode } from "@/modules/editor-kit/node-target";
import { setTabLook } from "@/modules/document-model/tabs-commands";
import { tabColor, tabIcon, type TabLook } from "@/modules/document-model/tab-look";
import { TAB_MENU_EVENT, type TabMenu } from "@/modules/document-model/tabs-view";
const IconChoice = dynamic(() => loadView(() => import("@/modules/ui/ui/icon-choice").then((m) => ({ default: m.IconChoice }))), { ssr: false });

type TabViews = { main: BlockMenuView; color?: BlockMenuView };
type Open = { menu: TabMenu; tab: OpenedNode | null; anchor: DOMRect };

export function TabsTools({ editor }: { editor: Editor }) {
  const t = useT();
  const [open, setOpen] = useState<Open | null>(null);
  // The icon dialog's tab.
  const [picking, setPicking] = useState<Open | null>(null);
  const shown = useRef<Open | null>(null);
  const close = () => {
    shown.current?.menu.closed();
    shown.current = null;
    setOpen(null);
  };

  useSubscription(() => {
    if (editor.isDestroyed) return () => {};
    const dom = editor.view.dom;
    const onMenu = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      event.preventDefault();
      const menu: TabMenu = event.detail;
      shown.current?.menu.closed();
      menu.close = () => {
        if (shown.current?.menu !== menu) return;
        menu.closed();
        shown.current = null;
        setOpen(null);
      };
      const next = { menu, tab: openedNode(editor.state, { getPos: menu.tabPos }), anchor: menu.button.getBoundingClientRect() };
      shown.current = next;
      setOpen(next);
    };
    dom.addEventListener(TAB_MENU_EVENT, onMenu);
    return () => dom.removeEventListener(TAB_MENU_EVENT, onMenu);
  }, [editor]);

  // Where the tab is now: others may have moved or deleted it meanwhile.
  const find = (from: Open) => {
    if (editor.isDestroyed) return null;
    const { doc } = editor.state;
    const pos = nodeTargetPosition(editor.state, { getPos: from.menu.tabPos }, from.tab);
    const node = pos !== undefined ? doc.nodeAt(pos) : null;
    if (pos === undefined || node?.type.name !== "tab") return null;
    const $pos = doc.resolve(pos);
    return { node, index: $pos.index(), count: $pos.parent.childCount, block: $pos.before() };
  };
  const change = (from: Open, look: TabLook) => {
    const tab = find(from);
    if (!tab || !editor.isEditable) return;
    const trn = editor.state.tr;
    if (setTabLook(trn, tab.block, tab.index, look)) {
      beginUndoStep(editor.state);
      editor.view.dispatch(trn);
      beginUndoStep(editor.state);
    }
    from.menu.focus(tab.index);
  };

  function views(from: Open): TabViews {
    const tab = find(from);
    if (!tab) return { main: { title: t("Tab-Aktionen", "Tab actions"), items: [] } };
    const { index, count } = tab;
    const color = tabColor(tab.node.attrs.color);
    const labels = blockColorLabels(t);
    // The menu is gone before the action runs: renaming needs the focus,
    // which the phone's sheet would take back.
    const run = (action: (at: number) => void) => () => {
      const now = find(from);
      flushSync(close);
      if (now && editor.isEditable) action(now.index);
    };
    const paint = (value: BlockColorName | null): BlockMenuItem => ({
      icon: (
        <span className="block-menu-color inline-grid place-items-center w-fixed-20 h-fixed-20 [font-size:var(--text-fixed-sm)] [font-weight:600] [line-height:1]" data-block-color-swatch={value || "default"} aria-hidden>
          A
        </span>
      ),
      label: value ? labels[value] : t("Standard", "Default"),
      checked: color === value,
      run: run(() => change(from, { color: value })),
    });
    const { menu } = from;
    return {
      main: {
        title: t("Tab-Aktionen", "Tab actions"),
        items: [
          { icon: <PencilSimple />, label: t("Umbenennen", "Rename"), run: run((at) => menu.rename(at)) },
          { icon: <Smiley />, label: tabIcon(tab.node.attrs.icon) ? t("Symbol ändern …", "Change icon …") : t("Symbol hinzufügen …", "Add icon …"), run: () => setPicking(from) },
          { icon: <Palette />, label: t("Textfarbe", "Text colour"), view: "color" },
          { icon: <ArrowLeft />, label: t("Nach links verschieben", "Move left"), disabled: index === 0, run: run((at) => menu.move(at, at - 1)) },
          { icon: <ArrowRight />, label: t("Nach rechts verschieben", "Move right"), disabled: index >= count - 1, run: run((at) => menu.move(at, at + 1)) },
          { icon: <Trash />, label: t("Tab löschen", "Delete tab"), danger: true, disabled: count < 2, run: run((at) => menu.remove(at)) },
        ],
      },
      color: { title: t("Textfarbe", "Text colour"), items: [paint(null), ...BLOCK_COLOR_NAMES.map(paint)] },
    };
  }

  const icon = picking && tabIcon(find(picking)?.node.attrs.icon);
  const chosen = (value: string | null) => {
    const from = picking;
    setPicking(null);
    if (from) change(from, { icon: value });
  };
  return (
    <>
      {open && (
        <BlockMenu
          placement="below"
          flyouts
          anchor={open.anchor}
          owner={open.menu.button}
          views={views(open)}
          onClose={(reason) => {
            const button = open.menu.button;
            if (!shown.current) return;
            close();
            if (reason === "escape") button.focus({ preventScroll: true });
          }}
        />
      )}
      {picking && (
        <Modal
          open
          sheet
          title={t("Symbol des Tabs", "Tab icon")}
          onClose={() => setPicking(null)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const tab = find(picking);
            if (tab) picking.menu.focus(tab.index);
          }}
        >
          <IconChoice current={icon || ""} onSelect={async (value) => chosen(value)} onRemove={icon ? () => chosen(null) : undefined} />
        </Modal>
      )}
    </>
  );
}
