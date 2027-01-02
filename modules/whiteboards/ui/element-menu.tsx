"use client";
// What the handles of an element change by dragging, without dragging
// (#2026): "Größe …" with width, height and rotation, and for a line
// "Start …" and "Ende …", the element each end is attached to. The entries
// are in the ⋯ menu of the style bar: for elements with text that is "Mehr"
// (item-tools.tsx), for the others the button here. What they store is in
// modules/whiteboards/whiteboard-element-menu.ts.
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { ARRANGE_ANCHOR, ARRANGE_MENU } from "./arrange-styles";
import { useRef, useState } from "react";
import { DotsThree } from "@phosphor-icons/react";
import { aroundMiddle, elementEntries, endChoices, endPatch, keepsRatio, sizeFields, sizePatch, type ElementEntry } from "@/modules/whiteboards/whiteboard-element-menu";
import type { WhiteboardItem } from "@/modules/whiteboards/whiteboard-model";
import { itemName } from "@/modules/whiteboards/whiteboard-reader";
import { rotationOf } from "@/modules/whiteboards/whiteboard-turned";
import { useT } from "@/modules/i18n/ui/i18n";
import { useMenuKeys } from "@/modules/ui/ui/menu-keys";
import { Select } from "@/modules/ui/ui/select";
import { SizeDialog } from "@/modules/ui/ui/size-dialog";
import { Modal } from "@/modules/ui/ui/ui";
import type { BoardApi } from "./board-context";
import { BarMenu, useBoardSheet } from "./board-sheet";
import { fitBarMenu } from "./item-tools";

export type ElementDialog = { id: string; entry: ElementEntry };

export function ElementMenu({ item, onOpen }: { item: WhiteboardItem; onOpen: (dialog: ElementDialog) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const sheet = useBoardSheet();
  const { ref: menuAnchor, onKeyDown } = useMenuKeys<HTMLSpanElement>({ open: open && !sheet, close: () => setOpen(false), trigger: button });
  useLayoutSync(() => {
    if (open && !sheet) fitBarMenu(menuAnchor.current);
  }, [open, sheet, menuAnchor]);
  const names = {
    size: t("Größe …", "Size …"),
    from: t("Start …", "Start …"),
    to: t("Ende …", "End …"),
  } satisfies Record<ElementEntry, string>;
  return (
    <span data-wb-arrange="" className={ARRANGE_ANCHOR}>
      <button ref={button} aria-label={t("Mehr", "More")} title={t("Mehr", "More")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <DotsThree size={16} weight="bold" />
      </button>
      {open && (
        <BarMenu role="menu" className={`${ARRANGE_MENU} wb-element-menu`} panel={{ ref: menuAnchor, onKeyDown }} label={t("Mehr", "More")} onClose={() => setOpen(false)}>
          {elementEntries(item).map((entry) => (
            <button
              key={entry}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpen({ id: item.id, entry });
              }}
            >
              {names[entry]}
            </button>
          ))}
        </BarMenu>
      )}
    </span>
  );
}

export function ElementDialogs({
  board,
  dialog,
  card,
  comments,
  onClose,
  returnFocus,
}: {
  board: BoardApi;
  dialog: ElementDialog;
  // The title of the page or record of a card.
  card: (item: WhiteboardItem) => string;
  // Whether comments are shown on the board.
  comments: boolean;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const item = board.byId.get(dialog.id);
  if (!item) return null;
  // One undo step of its own.
  const store = (fn: () => void) => {
    board.stopCapturing();
    board.transact(fn);
    board.stopCapturing();
  };
  const end = dialog.entry;
  if (end !== "size")
    return (
      <EndDialog
        line={item}
        end={end}
        board={board}
        card={card}
        comments={comments}
        onSave={(target) => store(() => board.setProps(item.id, endPatch(item, end, target, board.byId)))}
        onClose={onClose}
        returnFocus={returnFocus}
      />
    );
  return (
    <SizeDialog
      values={sizeFields(item, Array.isArray(item.collapsed))}
      keepRatio={keepsRatio(item)}
      onSave={(changed) => {
        const before = board.live(item.id);
        if (!before) return;
        store(() => {
          board.transact(() => board.setProps(item.id, sizePatch(before, changed)));
          // The text's height is measured by now (modules/whiteboards/whiteboard-text-fit.ts):
          // a turned element that grew with it keeps its middle too.
          const now = board.live(item.id);
          if (now && (rotationOf(before) || rotationOf(now)) && (now.w !== before.w || now.h !== before.h)) board.setProps(item.id, aroundMiddle(before, now));
        });
      }}
      onClose={onClose}
      returnFocus={returnFocus}
    />
  );
}

function EndDialog({
  line,
  end,
  board,
  card,
  comments,
  onSave,
  onClose,
  returnFocus,
}: {
  line: WhiteboardItem;
  end: "from" | "to";
  board: BoardApi;
  card: (item: WhiteboardItem) => string;
  comments: boolean;
  onSave: (target: string | null) => void;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const t = useT();
  const field = useRef<HTMLSelectElement>(null);
  const [choices] = useState(() => {
    const listed = endChoices(t, line, end, comments ? board.items : board.items.filter((i) => i.type !== "comment"), board.byId, card);
    // Attached to something not in view (a topic in a folded branch).
    const at = line[end]?.id,
      hidden = at && !listed.some((c) => c.id === at) ? board.live(at) : undefined;
    return hidden ? [...listed, { id: hidden.id, name: itemName(t, hidden, board.byId, card) }] : listed;
  });
  const [start] = useState(() => choices.find((c) => c.id === line[end]?.id)?.id ?? "");
  const [target, setTarget] = useState(start);
  return (
    <Modal
      open
      onClose={onClose}
      title={end === "from" ? t("Start der Verbindung", "Start of the connection") : t("Ende der Verbindung", "End of the connection")}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        field.current?.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        returnFocus();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (target !== start) onSave(target || null);
          onClose();
        }}
      >
        <label>
          {t("Verbunden mit", "Connected to")}
          <Select
            ref={field}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            // Enter saves here too; Space and the arrow keys open the list.
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.currentTarget.closest(".fp-select")?.classList.contains("open")) return;
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}
          >
            <option value="">{t("Nicht verbunden", "Not connected")}</option>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </Select>
        </label>
        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose}>
            {t("Abbrechen", "Cancel")}
          </button>
          <button className="button primary">{t("Speichern", "Save")}</button>
        </div>
      </form>
    </Modal>
  );
}
