"use client";
// The items of a "Checkliste" property (modules/databases/ui/cell-input.tsx): ticked,
// renamed in place, removed with ✕ or by emptying the text, added at the end.
// What is typed is saved with Enter and when the field loses the focus or goes
// away (a record closed with Escape); Escape in a table's cell drops it.
import { KEPT_CURRENT_VALUE } from "@/modules/databases/row-patch";
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import { X } from "@phosphor-icons/react";
import { checklistItems, withItemAdded, withItemRemoved, withItemRenamed, CHECKLIST_ITEMS_MAX, CHECKLIST_TEXT_MAX, type ChecklistItem } from "@/modules/shared/checklist-items";
import { useT } from "@/modules/i18n/ui/i18n";
import type { CommandAnswer } from "@/modules/shared/command-answer";
import { reportError } from "@/modules/ui/ui/ui";
import { dismissToast, showUndo } from "@/modules/ui/ui/toast";

export function ChecklistInput({
  name,
  value,
  disabled,
  autoFocus,
  dropOnEscape,
  onChange,
  onTyping,
}: {
  name: string;
  value: unknown;
  disabled?: boolean;
  autoFocus?: boolean;
  dropOnEscape: boolean;
  onChange: (items: ChecklistItem[], from?: { value: unknown }) => void | Promise<CommandAnswer>;
  // Text not saved yet: what it was typed on (null: taken back).
  onTyping: (from: { value: unknown } | null) => void;
}) {
  const t = useT();
  const items = checklistItems(value);
  const box = useRef<HTMLDivElement>(null);
  // One's own last change counts until the value has it: two in a row (leaving
  // a renamed item by its ✕) both stay.
  const list = useRef({ value, items, change: onChange });
  // A row keeps its key when one above it goes, so a press on its ✕ that
  // empties another item first never lands on the row that moved up.
  const [identity, setIdentity] = useState(() => ({ keys: items.map((_, i) => i), next: items.length }));
  if (identity.keys.length !== items.length) {
    const keys = identity.keys.slice(0, items.length);
    let next = identity.next;
    while (keys.length < items.length) keys.push(next++);
    setIdentity({ keys, next });
  }
  // The list with what is being typed.
  const typed = useRef<ChecklistItem[] | null>(null);
  useLayoutSync(() => {
    const draft = list.current;
    draft.change = onChange;
    if (draft.value !== value) {
      draft.value = value;
      draft.items = items;
    }
  }, [value, onChange, items]);
  const register = useCallback((node: HTMLDivElement | null) => {
    box.current = node;
    if (!node && typed.current) {
      const next = typed.current;
      typed.current = null;
      list.current.change(next)?.catch(reportError);
    }
  }, []);
  const save = (next: ChecklistItem[], { addField, from, settled }: {
    addField?: HTMLInputElement;
    from?: { value: unknown };
    settled?: (saved: boolean) => void;
  } = {}) => {
    const before = list.current.items;
    const text = addField?.value;
    typed.current = null;
    list.current.items = next;
    const finish = (saved: CommandAnswer) => {
      if (addField) addField.readOnly = false;
      const failed = saved === false || saved === null;
      const written = !failed && saved !== KEPT_CURRENT_VALUE;
      if (!written) {
        // A tick just after a blur already includes the addition. Only roll
        // back this save if no later edit or incoming value has replaced it.
        if (list.current.items === next) list.current.items = before;
      }
      if (!failed && addField && addField.value === text) addField.value = "";
      settled?.(written);
    };
    const result = list.current.change(next, from);
    if (!result) return finish(undefined);
    if (addField) addField.readOnly = true;
    result.then(finish).catch((error) => {
      finish(false);
      reportError(error);
    });
  };
  const typing = (next: ChecklistItem[]) => {
    typed.current = next === list.current.items ? null : next;
    onTyping(typed.current && { value });
  };
  const remove = (index: number) => {
    const item = list.current.items[index];
    if (!item) return;
    setIdentity((current) => ({ ...current, keys: current.keys.filter((_, i) => i !== index) }));
    // A refused removal already restored the item. Wait for its own
    // answer even when Undo was pressed while the write was pending.
    const removed = new Promise<boolean>((settled) => {
      save(withItemRemoved(list.current.items, index), { settled });
    });
    const offer = showUndo(t(`„${item.text}“ entfernt.`, `“${item.text}” removed.`), async () => {
      if (!(await removed)) return;
      // The toast outlives this editor. A reopened cell may already hold a
      // newer list, so submit the list we actually based this undo on.
      const value = list.current.items;
      save([...value.slice(0, index), item, ...value.slice(index)], { from: { value } });
    });
    removed.then((saved) => {
      if (!saved) dismissToast(offer);
    }).catch(reportError);
  };
  // The ✕ that had the focus is gone: on to the next one, or the last, or the
  // field below.
  const refocus = (index: number) =>
    requestAnimationFrame(() => {
      // The panel around the list takes the focus of a button that goes.
      const now = document.activeElement;
      if (now && !now.contains(box.current)) return;
      const all = box.current?.querySelectorAll<HTMLElement>(".cell-check-remove");
      (all?.length ? all[Math.min(index, all.length - 1)] : box.current?.querySelector<HTMLElement>(".cell-check-add"))?.focus({ preventScroll: true });
    });
  const escape = (e: KeyboardEvent) => {
    if (e.key === "Escape" && dropOnEscape && !e.nativeEvent.isComposing) typed.current = null;
  };
  const add = (input: HTMLInputElement) => {
    if (input.readOnly) return;
    const next = withItemAdded(list.current.items, input.value);
    if (next === list.current.items) input.value = "";
    else save(next, { addField: input });
  };
  return (
    <div className="cell-checklist" ref={register} role="group" aria-label={name}>
      {items.map((item, index) =>
        disabled ? (
          <label className="checkbox-label" key={identity.keys[index]}>
            <input type="checkbox" disabled checked={item.done} readOnly />
            {item.text}
          </label>
        ) : (
          <div className="cell-check-item" key={identity.keys[index]}>
            <label className="cell-check-tick">
              <input type="checkbox" aria-label={item.text} checked={item.done} onChange={(e) => save(list.current.items.map((x, i) => (i === index ? { ...x, done: e.target.checked } : x)))} />
            </label>
            <ItemText
              text={item.text}
              onTyping={(text) => typing(withItemRenamed(list.current.items, index, text))}
              onSave={(text) => {
                if (!typed.current) return;
                if (text.trim()) save(withItemRenamed(list.current.items, index, text));
                else {
                  remove(index);
                  refocus(index);
                }
              }}
              onEscape={escape}
            />
            <button
              type="button"
              className="icon-button cell-check-remove"
              aria-label={t(`„${item.text}“ entfernen`, `Remove “${item.text}”`)}
              title={t("Entfernen", "Remove")}
              onClick={() => {
                remove(index);
                refocus(index);
              }}
            >
              <X size={14} aria-hidden />
            </button>
          </div>
        ),
      )}
      {!disabled && items.length < CHECKLIST_ITEMS_MAX && (
        <input
          className="cell-check-add"
          aria-label={t("Punkt hinzufügen", "Add an item")}
          placeholder={t("Punkt hinzufügen, dann Enter", "Add an item, then Enter")}
          autoFocus={autoFocus}
          maxLength={CHECKLIST_TEXT_MAX}
          onChange={(e) => typing(withItemAdded(list.current.items, e.target.value))}
          onBlur={(e) => typed.current && add(e.currentTarget)}
          onKeyDown={(e) => {
            escape(e);
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            add(e.currentTarget);
          }}
        />
      )}
    </div>
  );
}

// An item's text: grows with it (app/globals.css, .cell-check-text), Enter
// saves.
function ItemText({ text, onTyping, onSave, onEscape }: { text: string; onTyping: (text: string) => void; onSave: (text: string) => void; onEscape: (e: KeyboardEvent) => void }) {
  const t = useT();
  const [draft, setDraft] = useState(text);
  const [previous, setPrevious] = useState(text);
  if (text !== previous) {
    setPrevious(text);
    setDraft(text);
  }
  return (
    <span className="cell-check-text" data-text={draft}>
      <textarea
        rows={1}
        aria-label={t(`Punkt „${text}“`, `Item “${text}”`)}
        maxLength={CHECKLIST_TEXT_MAX}
        value={draft}
        onChange={(e) => {
          const next = e.target.value.replace(/\n/g, " ");
          setDraft(next);
          onTyping(next);
        }}
        onBlur={() => onSave(draft)}
        onKeyDown={(e) => {
          onEscape(e);
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          onSave(draft);
        }}
      />
    </span>
  );
}
