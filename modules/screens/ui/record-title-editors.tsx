import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { useEffectEvent, useId, useRef, useState } from "react";
import { parseTitleInput, titleDisplayText, titleEditText, titlePlaceholder } from "@/modules/database-model/title-input";
import { useT } from "@/modules/i18n/ui/i18n";
import { sameCell } from "@/modules/databases/row-patch";
import type { CommandAnswer } from "@/modules/shared/command-answer";
import type { Field, MemberProfile, Row } from "@/modules/shared/types";

// `from`: what the title was typed over, so the save can ask which one counts
// when somebody else changed it meanwhile.
type SaveTitle<T> = (title: T, from: { value: T }) => void | Promise<CommandAnswer>;

function fitTitle(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function useTitleTextarea(focus: boolean, shown: string, save: () => void) {
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutSync(() => {
    if (!focus) return;
    input.current?.focus();
    input.current?.select();
  }, [focus]);
  const fitted = useRef<string | null>(null);
  useLayoutSync(() => {
    if (!input.current || fitted.current === shown) return;
    fitTitle(input.current);
    fitted.current = shown;
  }, [shown]);
  const saveOnClose = useEffectEvent(save);
  useSubscription(() => {
    const el = input.current;
    if (!el) return () => {};
    const observer = new ResizeObserver(() => fitTitle(el));
    observer.observe(el);
    return () => {
      observer.disconnect();
      saveOnClose();
    };
  }, []);
  return input;
}

// Title of a record, edited in place. Enter, leaving the field and closing
// the record save. Escape closes the record (the dialog hears it before the
// field) and unmounts the field without a blur, so what was typed is saved
// when the field goes – like the record's text.
export function RowTitle({
  value,
  focus,
  onSave,
}: {
  value: string;
  focus: boolean;
  onSave: SaveTitle<string>;
}) {
  const t = useT();
  // `typing`: typed and not saved yet. It stays when somebody else changes the
  // title meanwhile; saving asks which one counts (`from`: typed over what).
  const [draft, setDraft] = useState({ value, text: value, typing: false });
  const typed = useRef<string | null>(null);
  const from = useRef(value);
  if (draft.value !== value) setDraft({ value, text: draft.typing ? draft.text : value, typing: draft.typing });
  const showStored = () => {
    if (typed.current === null) setDraft((shown) => ({ ...shown, text: shown.value, typing: false }));
  };
  function save() {
    if (typed.current === null) return;
    const title = typed.current.replace(/\s+/g, " ").trim();
    typed.current = null;
    if (title === value || title === from.current) return showStored();
    setDraft((shown) => ({ ...shown, typing: false }));
    const replaced = from.current !== value;
    const result = onSave(title, { value: from.current });
    if (replaced) Promise.resolve(result).then(showStored, showStored);
  }
  const input = useTitleTextarea(focus, draft.text, save);
  return (
    <textarea
      ref={input}
      className="row-title-input"
      aria-label={t("Titel des Eintrags", "Record title")}
      placeholder={t("Ohne Titel", "Untitled")}
      rows={1}
      value={draft.text}
      onChange={(e) => {
        if (typed.current === null) from.current = value;
        const text = e.target.value.replace(/\n/g, "");
        typed.current = text;
        setDraft({ value, text, typing: true });
      }}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") e.stopPropagation();
      }}
    />
  );
}

// A title of another type than text (#529) – a date, number, select or
// person: shown as the table shows it ("23. Nov. 2026", "12,5 kg"), typed
// as text on focus ("23.11.2026") and read into the stored value
// (modules/database-model/title-input.ts). What cannot be read stays in the field with a hint
// below it; nothing is saved then.
export function TypedTitle({
  field,
  value,
  members,
  focus,
  onSave,
}: {
  field: Field;
  value: Row["cells"][string];
  members: MemberProfile[];
  focus: boolean;
  onSave: SaveTitle<Row["cells"][string]>;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<{
    text: string;
    saved?: { field: Field; value: Row["cells"][string]; members: MemberProfile[] };
  } | null>(null);
  const [error, setError] = useState("");
  const errorId = useId();
  // Typed and not saved yet.
  const typed = useRef<string | null>(null);
  // The value it was typed over, as in RowTitle.
  const from = useRef(value);
  const saved = draft?.saved;
  if (saved && (saved.field !== field || !Object.is(saved.value, value) || saved.members !== members)) {
    setDraft(null);
  }
  function save() {
    if (typed.current === null) return true;
    const result = parseTitleInput(field, typed.current, { t, members, current: value });
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    const text = typed.current;
    typed.current = null;
    setError("");
    if (sameCell(result.value, value) || sameCell(result.value, from.current)) {
      setDraft(null);
      return true;
    }
    setDraft({ text, saved: { field, value, members } });
    const replaced = !sameCell(from.current, value);
    const answer = onSave(result.value, { value: from.current });
    const showStored = () => {
      if (typed.current === null) setDraft(null);
    };
    if (replaced) Promise.resolve(answer).then(showStored, showStored);
    return true;
  }
  const shown = editing || error
    ? draft?.text ?? titleEditText(field, value, { members })
    : titleDisplayText(field, value, { members });
  const input = useTitleTextarea(focus, shown, save);
  return (
    <span className="row-title-typed min-w-[0] flex">
      <textarea
        ref={input}
        className="row-title-input"
        aria-label={t(`Titel des Eintrags (${field.name})`, `Record title (${field.name})`)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder={titlePlaceholder(field, t)}
        rows={1}
        value={shown}
        onFocus={() => setEditing(true)}
        onChange={(e) => {
          if (typed.current === null) from.current = value;
          typed.current = e.target.value.replace(/\n/g, "");
          setDraft({ text: typed.current });
          setError("");
        }}
        onBlur={() => {
          save();
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            // A value that cannot be read keeps the focus with its hint.
            if (save()) e.currentTarget.blur();
          } else if (e.key === "Escape") e.stopPropagation();
        }}
      />
      {error && (
        <span id={errorId} className="row-title-error block mt-fixed-4 [font-size:var(--text-md)] [font-weight:400] [letter-spacing:normal] text-(--required-missing) whitespace-normal" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
