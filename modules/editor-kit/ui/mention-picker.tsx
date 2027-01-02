"use client";
// The mention dialog of "@" (documents, modules/screens/ui/editor.tsx, and
// whiteboard texts, modules/whiteboards/ui/board-mention.tsx, #567): the
// day of the journal ("@heute", "@2026-10-27"), pages (by title or alias),
// records (the workspace search, only what the person may read) and
// people – and, where the caller takes them, files of the media library
// (#947: images and documents, only what the person may read). The arrows move the highlight while the focus stays in the
// search field, Enter picks, Escape closes. What is picked goes back to
// the caller, which writes it into its own text.
//
// Dates (#983, where the caller takes them – documents): a text that is a
// date ("morgen", "next friday 2pm", modules/documents/date-chip-parse.ts) offers it as
// a date chip under "Datum einfügen", first in the list. Only "@heute" /
// "@today" (also while typed, "heu") keep their journal day first, under
// "Link zum Journal-Tag", with today's date chip right below. A word still
// being typed ("übermo") offers its date after the pages
// (dateChipPlace()).
//
// People the search names come before the pages ("@Ben" is Ben, not a
// passage that says "Ben"), passages of pages after everything else
// (modules/editor-kit/mention-people.ts). At the caret people always do.
//
// In a task's line (#997, peopleFirst): the people come first, the person
// writing first among them – picking one gives the task to them (#998,
// modules/screens/ui/editor.tsx).
//
// Properties of a record (#1885, where the caller takes them – documents):
// the arrow to the right on a highlighted record, or the small arrow at its
// row's end, opens its properties with their current values
// (GET /api/record-values: only what the person may read); one picked is
// shown live in the text. Escape and the arrow to the left go back. With
// `properties="only"` ("/Eigenschaft eines Eintrags") the dialog finds
// records only, and one picked goes straight on to its properties.
import { LoadFailed, SearchFailed } from "@/modules/ui/ui/load-state";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { displayWeekdayDate } from "@/modules/shared/display-date";
import { Fragment, useCallback, useEffectEvent, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, CalendarBlank, CalendarDots, CaretRight, FilePlus } from "@phosphor-icons/react";
import { nodeOf } from "@/modules/ui/dom-target";
import { useEscapeLayer } from "@/modules/ui/ui/escape-layers";
import { layerHost } from "@/modules/ui/ui/layer-host";
import { caretPopoverSpot, type CaretSpot } from "@/modules/ui/ui/caret-popover-spot";
import { usePhone } from "@/modules/ui/ui/use-phone";
import { useLocale, useT } from "@/modules/i18n/ui/i18n";
import type { OwnRecord } from "@/modules/editor-kit/record-value-input";
import { api, ApiError, Modal, PageIcon } from "@/modules/ui/ui/ui";
import { matchedAlias, pageAliases } from "@/modules/shared/aliases";
import { journalDayQuery, localDate as todayLocal } from "@/modules/shared/journal-links";
import { LOCALE_TAG } from "@/modules/i18n/locale-tag";
import { shownPageIcon } from "@/modules/document-model/page-link-icons";
import { chipIso, type DateChipValue } from "@/modules/document-model/date-chip";
import { dateChipPlace, dateChipSuggestions } from "@/modules/editor-kit/date-chip-parse";
import { readerZone, shownDateChip } from "@/modules/document-model/date-chip-show";
import type { RecordProperty } from "@/modules/database-model/record-value";
import { cn } from "@/modules/ui/cn";
import { currentClockHours } from "@/modules/ui/clock";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useBackLayer } from "@/modules/ui/ui/use-back-layer";
import { chipClass, recordValueText } from "@/modules/editor-kit/ui/record-value-text";
import { mentionOrder, mentionPeople, namedBy, ownProperties, type MentionPart } from "@/modules/editor-kit/mention-people";

// A page as the dialog needs it (the person's page list: only what they may read).
export type MentionPage = {
  id: string;
  title: string;
  icon?: string;
  kind?: string;
  journal_date?: string | null;
  aliases?: string | null;
};
export type MentionMember = { id: string; name: string };
export type RecordHit = { id: string; rowId: string; title: string; pageTitle?: string; alias?: string; icon?: string };
// A file of the media library (GET /api/media).
export type FileHit = { id: string; name: string; url: string; kind: string; pageTitle: string };
export type MentionChoice =
  // `title` is what the link shows: the alias it was found by, else the title.
  | { kind: "page"; page: MentionPage; title: string }
  | { kind: "record"; record: RecordHit; title: string }
  | { kind: "person"; member: MentionMember }
  | { kind: "file"; file: FileHit }
  | { kind: "day"; date: string }
  // A property of a record, shown live (#1885).
  | { kind: "property"; record: RecordHit; fieldId: string }
  // A date chip (#983).
  | { kind: "date"; value: DateChipValue };
// One hit of the dialog: an option of its list.
export type ReferenceOptionProps = ComponentProps<"button"> & { "data-active": boolean };
type Item = { key: string; pick: () => void };

const dayFormat = (date: Date) => displayWeekdayDate(date, LOCALE_TAG, "long", "UTC");
const dayLabel = (date: string) => dayFormat(new Date(`${date}T00:00:00Z`));

// The day of the journal for a "@heute" pick: the server creates today's
// entry when it is missing and answers with the day's page.
export function linkJournalDay(workspaceId: string, fromPageId: string, date: string) {
  return api<{ dayId: string; title: string }>("/api/command", {
    action: "journal.link",
    workspaceId,
    fromPageId,
    date,
    today: todayLocal(),
  });
}

export function MentionPicker({
  open,
  query,
  onQuery,
  onPick,
  onClose,
  onUnmatched,
  onCloseAutoFocus,
  pages,
  members,
  workspaceId,
  excludePageId,
  excludeRowId,
  extra,
  files = false,
  dates = false,
  properties,
  own,
  peopleFirst = false,
  selfId,
  anchor,
  onCreatePage,
}: {
  open: boolean;
  query: string;
  onQuery: (query: string) => void;
  onPick: (choice: MentionChoice) => void;
  onClose: () => void;
  // Escape, or Enter without a hit (opened by "@": the caller types the
  // "@" and the search into the text).
  onUnmatched?: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  pages: MentionPage[];
  members: MentionMember[];
  workspaceId?: string;
  // The page (and record) the text belongs to: not offered.
  excludePageId?: string;
  excludeRowId?: string;
  // More hits after pages and records (the document's headings and blocks).
  extra?: { items: Item[]; search?: ServerSearch; render: (option: (key: string) => ReferenceOptionProps) => ReactNode };
  // Files of the media library too (the caller links them, #947).
  files?: boolean;
  // Dates as date chips too (#983).
  dates?: boolean;
  // Properties of records too, or nothing else (#1885).
  properties?: "too" | "only";
  own?: OwnRecord | null;
  // People first, the person writing first among them (#997: "@" in a
  // task line, where a person is who the task is given to).
  peopleFirst?: boolean;
  selfId?: string;
  // Where the caret is: the picker is a small popover there (Notion's "@"),
  // not a dialog. Then the dates come first (today and tomorrow while
  // nothing is typed), then people and pages; records and files only once
  // something is typed, "New page" last. On a phone it stays a sheet.
  // `host`: the editor, so the popover stays inside a dialog around it.
  anchor?: { left: number; top: number; bottom: number; host?: Element | null } | null;
  // "Neue Seite": a sub-page linked where the "@" was.
  onCreatePage?: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const listId = useId();
  const phone = usePhone();
  const popover = !!anchor && !phone;
  const panel = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const only = properties === "only";
  const [chosen, setChosen] = useState<RecordHit | null>(null);
  // Back to the records: the search is still there.
  const back = () => setChosen(null);
  useBackLayer(open && !!chosen, back);
  const term = query.trim().toLowerCase();
  // Pages match by title or by an alias ("Chauffage · PAC"). Only while the
  // dialog is open: a workspace with years of journal days has thousands.
  const found = !open
    ? []
    : pages
        .flatMap((p): { page: MentionPage; alias?: string }[] => {
          if (p.id === excludePageId) return [];
          if (!term || p.title.toLowerCase().includes(term)) return [{ page: p, alias: undefined }];
          const alias = matchedAlias(p.title, pageAliases(p), term);
          return alias ? [{ page: p, alias }] : [];
        })
        // Journal days after all other pages (a journal has hundreds).
        .sort((a, b) => Number(!!a.page.journal_date) - Number(!!b.page.journal_date));
  // The popover without a search: a few pages, journal days left out.
  const pageHits = popover && !term ? found.filter(({ page }) => !page.journal_date).slice(0, 5) : found;
  // "@heute", "@gestern", "@2026-10-27": a link to that day of the journal.
  const day = journalDayQuery(term);
  const journalDays = new Set(open ? pages.filter((p) => p.journal_date).map((p) => p.journal_date) : []);
  // A day without a journal entry (other than today) cannot be linked.
  const dayOpen = !!day && (day.date === todayLocal() || journalDays.has(day.date));
  const recordSearch = useRecordReferences(workspaceId, open ? query : "", only ? undefined : excludeRowId);
  const records = recordSearch.hits;
  const fileSearch = useFileReferences(files ? workspaceId : undefined, open ? query : "");
  const fileHits = fileSearch.hits;
  const searches = [recordSearch, fileSearch, ...(extra?.search ? [extra.search] : [])];
  const failed = searches.filter((s) => s.failed);
  // In a task line (#997): yourself first.
  const people = open ? mentionPeople(members, term, peopleFirst ? selfId : null) : [];
  const peopleItems = people.map((member) => ({ key: `member:${member.id}`, pick: () => onPick({ kind: "person", member }) }));
  const untitled = t("Ohne Titel", "Untitled");
  // The text is a date: first; a word being typed: after the pages.
  const dateContext = { today: todayLocal(), locale, zone: readerZone() };
  const dateHits = !dates || !open
    ? { exact: false, dates: [] }
    : popover && !term
      ? // Nothing typed yet: today and tomorrow, as Notion offers them.
        { exact: true, dates: ["today", "tomorrow"].flatMap((word) => dateChipSuggestions(word, dateContext).dates.slice(0, 1)) }
      : dateChipSuggestions(query, dateContext);
  const dateItems = dateHits.dates.map((value) => ({ key: `date:${chipIso(value)}`, pick: () => onPick({ kind: "date", value }) }));
  const place = dateChipPlace({ exact: dateHits.exact, journalToday: !!day && dayOpen && day.label === "today" });
  // At the caret people stand before the pages, whatever is typed.
  const named = popover || (!!term && people.some((u) => namedBy(u.name, term)));
  const ownNamed = open && own && !only ? ownProperties(own.fields, term) : [];
  const ownValues = useOwnValues(ownNamed.length ? own! : null);
  const ownHits = ownNamed.filter((f) => !ownValues || ownValues.has(f.id));
  const order: MentionPart[] = only ? ["records"] : mentionOrder({ own: !!own, peopleFirst, named, dates: place });
  const itemsOf = {
    own: ownHits.map((f) => ({ key: `own:${f.id}`, pick: () => onPick({ kind: "property", record: { id: own!.pageId, rowId: own!.rowId, title: "" }, fieldId: f.id }) })),
    people: peopleItems,
    dates: dateItems,
    day: day && dayOpen ? [{ key: "day", pick: () => onPick({ kind: "day", date: day.date }) }] : [],
    pages: pageHits.map(({ page, alias }) => ({
      key: `page:${page.id}`,
      // Found by an alias: the alias is the link text.
      pick: () => onPick({ kind: "page", page, title: alias || page.title || untitled }),
    })),
    records: records.map((record) => ({
      key: `record:${record.rowId}`,
      pick: () => (only ? setChosen(record) : onPick({ kind: "record", record, title: record.alias || record.title || untitled })),
    })),
    passages: extra?.items || [],
    files: fileHits.map((file) => ({ key: `file:${file.id}`, pick: () => onPick({ kind: "file", file }) })),
  } satisfies Record<MentionPart, Item[]>;
  // "Neue Seite" only before a search: the new page has no title yet.
  const offerNewPage = popover && !!onCreatePage && !term && !only;
  const items: Item[] = [...order.flatMap((part) => itemsOf[part]), ...(offerNewPage ? [{ key: "new-page", pick: () => onCreatePage() }] : [])];
  // The highlight follows its hit, not its place: records and blocks that
  // arrive later from the server do not move it. It starts at the first hit
  // when the dialog opens or the search changes, and goes back there when
  // its hit is gone. It stays in view; the field names it
  // (aria-activedescendant).
  const activeFound = items.findIndex((item) => item.key === active);
  const index = Math.max(0, activeFound);
  const optionId = useCallback((i: number) => `${listId}-option-${i}`, [listId]);
  const [activeFor, setActiveFor] = useState({ open, query });
  if (activeFor.open !== open || activeFor.query !== query) {
    setActiveFor({ open, query });
    setActive(null);
    // On opening, not on closing: the closing dialog keeps what it shows.
    if (open && !activeFor.open) setChosen(null);
  }
  const gone = active !== null && activeFound < 0;
  if (gone) setActive(null);
  useLayoutSync(() => {
    if (open) document.getElementById(optionId(index))?.scrollIntoView({ block: "nearest" });
  }, [open, index, optionId]);
  const indexes = new Map(items.map((item, i) => [item.key, i]));
  const option = (key: string): ReferenceOptionProps => {
    const i = indexes.get(key) ?? -1;
    return {
      type: "button",
      role: "option",
      id: optionId(i),
      "aria-selected": i === index,
      "data-active": i === index,
      onMouseMove: () => i !== index && setActive(key),
      onClick: () => items[i]?.pick(),
    };
  };
  const dateGroup = dateHits.dates.length > 0 && (
    <div role="group" aria-labelledby={`${listId}-dates`}>
      <h3 id={`${listId}-dates`} role="presentation">{t("Datum einfügen", "Insert date")}</h3>
      {dateHits.dates.map((value) => {
        const shown = shownDateChip(value);
        return (
          <button key={chipIso(value)} className="reference-date" {...option(`date:${chipIso(value)}`)}>
            <CalendarDots />
            <span>
              {shown.label}
              <small className="muted"> · {shown.title}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
  const peopleGroup = people.length > 0 && (
    <div role="group" aria-labelledby={`${listId}-people`}>
      <h3 id={`${listId}-people`} role="presentation">{peopleFirst ? t("Aufgabe zuweisen", "Assign task") : t("Personen", "People")}</h3>
      {people.map((u) => (
        <button key={u.id} {...option(`member:${u.id}`)}>
          @{u.name}
          {u.id === selfId && peopleFirst && <small className="muted"> · {t("du", "you")}</small>}
        </button>
      ))}
    </div>
  );
  const groups = {
    own: ownHits.length > 0 && (
      <div role="group" aria-labelledby={`${listId}-own`}>
        <h3 id={`${listId}-own`} role="presentation">{t("Dieser Eintrag", "This record")}</h3>
        {ownHits.map((f) => {
          const value = ownValues?.get(f.id);
          return (
            <button key={f.id} className="reference-property" {...option(`own:${f.id}`)}>
              <span className="reference-property-name">{f.name}</span>
              {value && <PropertyValue value={value} />}
            </button>
          );
        })}
      </div>
    ),
    people: peopleGroup,
    dates: dateGroup,
    day: day && (
      <div role="group" aria-labelledby={`${listId}-day`}>
        <h3 id={`${listId}-day`} role="presentation">{dates ? t("Link zum Journal-Tag", "Link to journal day") : t("Journal", "Journal")}</h3>
        <button
          className="reference-day"
          disabled={!dayOpen}
          {...(dayOpen ? option("day") : { role: "option", "aria-selected": false, "aria-disabled": true })}
        >
          <CalendarBlank />
          <span>
            {day.label === "today" ? t("Heute", "Today") : day.label === "yesterday" ? t("Gestern", "Yesterday") : day.date}
            <small className="muted"> · {dayLabel(day.date)}</small>
            {!dayOpen && <small className="muted"> · {t("kein Eintrag", "no entry")}</small>}
          </span>
        </button>
      </div>
    ),
    pages: pageHits.length > 0 && (
      <div role="group" aria-labelledby={`${listId}-pages`}>
        <h3 id={`${listId}-pages`} role="presentation">{popover ? t("Link zur Seite", "Link to page") : t("Seiten", "Pages")}</h3>
        {pageHits.map(({ page: p, alias }) => (
          <button key={p.id} {...option(`page:${p.id}`)}>
            <PageIcon name={shownPageIcon(p.icon || "", p.kind || "document")} />
            {p.title}
            {alias && <span className="alias-hit text-secondary-text [font-weight:400]"> · {alias}</span>}
          </button>
        ))}
      </div>
    ),
    records: (!popover || term || only) && (
      <RecordReferences hits={records} query={query} labelId={`${listId}-records`} option={option} onProperties={properties === "too" ? setChosen : undefined} />
    ),
    passages: extra?.render(option),
    files: fileHits.length > 0 && (
      <div role="group" aria-labelledby={`${listId}-files`}>
        <h3 id={`${listId}-files`} role="presentation">{t("Dateien", "Files")}</h3>
        {fileHits.map((file) => (
          <button key={file.id} {...option(`file:${file.id}`)}>
            <PageIcon name={file.kind === "image" ? file.url : "document"} />
            <span>
              {file.name}
              {file.pageTitle && <small className="muted"> · {file.pageTitle}</small>}
            </span>
          </button>
        ))}
      </div>
    ),
  } satisfies Record<MentionPart, ReactNode>;
  // Nothing to choose: still searching, or nothing there (a failed search
  // says so itself, below). A day without an entry is an answer too.
  const nothing =
    !term || items.length || (day && !only) || failed.length
      ? ""
      : searches.some((s) => s.loading)
        ? t("Wird gesucht …", "Searching …")
        : t("Nichts gefunden.", "Nothing found.");
  const activeRecord = properties ? records.find((r) => items[index]?.key === `record:${r.rowId}`) : undefined;
  const chosenName = chosen?.title || untitled;
  const heading = only ? t("Eigenschaft eines Eintrags", "Property of a record") : t("Seite, Eintrag oder Person erwähnen", "Mention a page, record or person");
  const title = chosen ? t(`Eigenschaften von „${chosenName}“`, `Properties of “${chosenName}”`) : heading;
  const close = (unmatched: boolean) => {
    if (unmatched) onUnmatched?.();
    onClose();
    if (popover) {
      const event = new Event("focus", { cancelable: true });
      onCloseAutoFocus?.(event);
    }
  };
  const content = chosen ? (
      <RecordProperties key={chosen.rowId} record={chosen} popover={popover} onBack={back} onPick={(fieldId) => onPick({ kind: "property", record: chosen, fieldId })} />
  ) : (
      <div className={`reference-list${popover ? " reference-popover-list" : ""}`}>
        <input
          className="input"
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={`${listId}-list`}
          aria-autocomplete="list"
          aria-activedescendant={items.length ? optionId(index) : undefined}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            // The arrows move the highlight while the focus stays here.
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const count = items.length;
              if (count) setActive(items[(index + (e.key === "ArrowDown" ? 1 : count - 1)) % count].key);
            } else if (e.key === "Enter") {
              e.preventDefault();
              const item = items[index];
              if (item) item.pick();
              else onUnmatched?.();
            } else if (popover && e.key === "Backspace" && !query) {
              // Back over the "@": the popover goes, as in the text.
              e.preventDefault();
              close(false);
            } else if (e.key === "ArrowRight" && activeRecord && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
              // Only at the end of what is typed: before it the caret moves.
              const field = e.currentTarget;
              if (field.selectionStart !== field.value.length || field.selectionEnd !== field.value.length) return;
              e.preventDefault();
              setChosen(activeRecord);
            }
          }}
          placeholder={popover && !only ? t("Seite, Person oder Datum …", "Page, person or date …") : t("Suchen …", "Search …")}
          aria-label={only ? t("Einträge suchen", "Search records") : t("Seiten, Einträge und Personen suchen", "Search pages, records and people")}
        />
        <div id={`${listId}-list`} role="listbox" aria-label={heading}>
          {order.map((part) => (
            <Fragment key={part}>{groups[part]}</Fragment>
          ))}
          {offerNewPage && (
            <div role="group" aria-label={t("Neu", "New")} className="reference-new">
              <button {...option("new-page")}>
                <FilePlus />
                {t("Neue Seite", "New page")}
              </button>
            </div>
          )}
        </div>
        <div role="status">{nothing && <p className="muted reference-hint">{nothing}</p>}</div>
        {failed.length > 0 && <SearchFailed onRetry={() => failed.forEach((s) => s.retry())} />}
        {!only && activeRecord && <p className="muted reference-hint reference-keys">{t("→ zeigt die Eigenschaften des Eintrags", "→ shows the record's properties")}</p>}
      </div>
  );
  // The popover: under the caret, above it without room; a press elsewhere
  // or Escape closes it (Escape types the "@" and the search back).
  const [spot, setSpot] = useState<CaretSpot | null>(null);
  useLayoutSync(() => {
    if (!popover || !open || !anchor) return;
    const el = panel.current;
    if (!el) return;
    // Under the caret, above it without room, else on the side with more
    // room and no taller than it.
    const place = () => setSpot(caretPopoverSpot(anchor, { width: el.offsetWidth, height: el.offsetHeight }, 4));
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [popover, open, anchor]);
  const onOutside = useEffectEvent((event: PointerEvent) => {
    if (!panel.current?.contains(nodeOf(event.target))) close(false);
  });
  useSubscription(() => {
    if (!popover || !open) return () => {};
    const outside = (event: PointerEvent) => onOutside(event);
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [popover, open]);
  useEscapeLayer(popover && open, (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (chosen) back();
    else close(true);
  });
  if (popover) {
    if (!open || typeof document === "undefined") return null;
    return createPortal(
      <div
        ref={panel}
        data-layer=""
        role="dialog"
        aria-label={title}
        className="mention-popover"
        style={{ position: "fixed", left: spot?.left ?? -9999, top: spot?.top ?? 0, maxHeight: spot?.maxHeight }}
      >
        {content}
      </div>,
      layerHost(anchor?.host),
    );
  }
  return (
    <Modal sheet
      onCloseAutoFocus={onCloseAutoFocus}
      open={open}
      onEscapeKeyDown={(event) => {
        if (!chosen) return onUnmatched?.();
        event.preventDefault();
        back();
      }}
      onClose={onClose}
      title={title}
    >
      {content}
    </Modal>
  );
}

const loadProperties = (page: string, row: string, signal: AbortSignal) =>
  api<{ properties: RecordProperty[] }>(
    `/api/record-values?${new URLSearchParams({ page, row, zone: readerZone(), hours: String(currentClockHours()) })}`,
    undefined,
    {},
    signal,
  );
function useOwnValues(record: OwnRecord | null) {
  const [found, setFound] = useState<{ page: string; row: string; values: Map<string, RecordProperty> } | null>(null);
  const page = record?.pageId,
    row = record?.rowId;
  const load = useCallback(async (signal: AbortSignal) => {
    if (!page || !row) return null;
    try {
      const { properties } = await loadProperties(page, row, signal);
      return { page, row, values: new Map(properties.map((p) => [p.id, p])) };
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) return { page, row, values: new Map<string, RecordProperty>() };
      throw error;
    }
  }, [page, row]);
  useAbortableTask(load, { onStart: () => setFound(null), onSuccess: setFound, onError: () => setFound(null) });
  return found && found.page === page && found.row === row ? found.values : null;
}
function PropertyValue({ value }: { value: RecordProperty }) {
  const t = useT();
  const text = recordValueText(value);
  return (
    <span className={cn("reference-property-value", !text && "muted")}>
      {value.chips?.length
        ? value.chips.map((chip, at) => (
            <span key={at} className={chipClass(chip)}>
              {chip.text}
            </span>
          ))
        : text || t("Leer", "Empty")}
    </span>
  );
}

// The second step (#1885): the record's properties with their values.
function RecordProperties({ record, popover, onBack, onPick }: { record: RecordHit; popover: boolean; onBack: () => void; onPick: (fieldId: string) => void }) {
  const t = useT();
  const listId = useId();
  const [found, setFound] = useState<RecordProperty[] | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const load = useCallback((signal: AbortSignal) => loadProperties(record.id, record.rowId, signal), [record.id, record.rowId]);
  useAbortableTask(load, { reload: attempt, onStart: () => setFailed(null), onSuccess: (answer) => setFound(answer.properties), onError: setFailed });
  const term = query.trim().toLowerCase();
  const shown = (found || []).filter((p) => !term || p.property.toLowerCase().includes(term));
  const index = Math.min(active, Math.max(0, shown.length - 1));
  const optionId = useCallback((i: number) => `${listId}-option-${i}`, [listId]);
  useLayoutSync(() => {
    document.getElementById(optionId(index))?.scrollIntoView({ block: "nearest" });
  }, [index, optionId]);
  const label = t("Eigenschaften", "Properties");
  return (
    <div className={cn("reference-list", popover && "reference-popover-list")}>
      <div className="reference-properties-head">
        <button type="button" className="icon-button" onClick={onBack} aria-label={t("Zurück zu den Einträgen", "Back to the records")}>
          <ArrowLeft />
        </button>
        <input
          className="input"
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={`${listId}-list`}
          aria-autocomplete="list"
          aria-activedescendant={shown.length ? optionId(index) : undefined}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (shown.length) setActive((index + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (shown[index]) onPick(shown[index].id);
            } else if (e.key === "ArrowLeft" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
              e.preventDefault();
              onBack();
            }
          }}
          placeholder={t("Eigenschaft suchen …", "Search properties …")}
          aria-label={t("Eigenschaft suchen", "Search properties")}
        />
      </div>
      <div id={`${listId}-list`} role="listbox" aria-label={label} aria-busy={!found && failed === null}>
        {shown.map((p, i) => {
          return (
            <button
              key={p.id}
              type="button"
              role="option"
              id={optionId(i)}
              className="reference-property"
              aria-selected={i === index}
              data-active={i === index}
              onMouseMove={() => i !== index && setActive(i)}
              onClick={() => onPick(p.id)}
            >
              <span className="reference-property-name">{p.property}</span>
              <PropertyValue value={p} />
            </button>
          );
        })}
      </div>
      {!found && failed === null && <p className="muted reference-hint" role="status">{t("Wird geladen …", "Loading …")}</p>}
      {failed !== null && <LoadFailed size="sm" name={label} error={failed} onRetry={() => setAttempt((n) => n + 1)} />}
      {found && !shown.length && <p className="muted reference-hint" role="status">{t("Keine passende Eigenschaft.", "No matching property.")}</p>}
    </div>
  );
}

// What the server finds for the dialog, a moment after the last letter
// (`url`: null while there is nothing to ask). The hits so far stay until
// the next answer; a search that failed is not one without hits.
export type ServerSearch = { loading: boolean; failed: boolean; retry: () => void };
const NO_ANSWER = { url: null, hits: [], failed: false };
export function useServerHits<Answer, Hit>(url: string | null, delay: number, hitsOf: (answer: Answer) => Hit[]): ServerSearch & { hits: Hit[] } {
  const [answered, setAnswered] = useState<{ url: string | null; hits: Hit[]; failed: boolean }>(NO_ANSWER);
  const [attempt, setAttempt] = useState(0);
  const load = useCallback(async (signal: AbortSignal) => url ? { url, answer: await api<Answer>(url, undefined, {}, signal) } : null, [url]);
  useAbortableTask(load, {
    delay: url ? delay : undefined,
    reload: attempt,
    onSuccess: (result) => setAnswered(result ? { url: result.url, hits: hitsOf(result.answer), failed: false } : NO_ANSWER),
    onError: () => setAnswered({ url, hits: [], failed: true }),
  });
  return {
    hits: url ? answered.hits : [],
    loading: !!url && answered.url !== url,
    failed: !!url && url === answered.url && answered.failed,
    retry: () => {
      setAnswered(NO_ANSWER);
      setAttempt((n) => n + 1);
    },
  };
}

// Records for the mention dialog: the workspace search (kind "row") finds
// them and leaves out what the person may not read.
function useRecordReferences(workspaceId: string | undefined, query: string, exclude?: string) {
  const term = query.trim();
  return useServerHits(workspaceId && term ? `/api/search?workspace=${workspaceId}&kind=row&q=${encodeURIComponent(term)}` : null, 200, (found: (RecordHit & { rowId?: string })[]) => {
    const seen = new Set<string>();
    return found
      .filter((hit): hit is RecordHit => {
        if (!hit.rowId || hit.rowId === exclude || seen.has(hit.rowId)) return false;
        seen.add(hit.rowId);
        return true;
      })
      .slice(0, 20);
  });
}
// Files for the mention dialog (#947): the media library's search by name,
// images and documents (no videos or sound), only what the person may read.
function useFileReferences(workspaceId: string | undefined, query: string) {
  const term = query.trim();
  return useServerHits(workspaceId && term ? `/api/media?${new URLSearchParams({ workspace: workspaceId, q: term, names: "1" })}` : null, 250, (found: { items: FileHit[] }) =>
    found.items.filter((f) => f.kind !== "video" && f.kind !== "audio").slice(0, 8),
  );
}
function RecordReferences({
  hits,
  query,
  labelId,
  option,
  onProperties,
}: {
  hits: RecordHit[];
  query: string;
  labelId: string;
  option: (key: string) => ReferenceOptionProps;
  // Opens a record's properties (#1885).
  onProperties?: (hit: RecordHit) => void;
}) {
  const t = useT();
  if (query.trim() && !hits.length) return null;
  return (
    <div role="group" aria-labelledby={labelId}>
      <h3 id={labelId} role="presentation">{t("Einträge", "Records")}</h3>
      {!query.trim() && <p className="muted reference-hint">{t("Tippe, um Einträge aus Datenbanken zu finden.", "Type to find records in databases.")}</p>}
      {hits.map((hit) => {
        const row = (
          <button key={hit.rowId} {...option(`record:${hit.rowId}`)}>
            <PageIcon name={shownPageIcon(hit.icon, "record")} />
            <span>
              {hit.title || t("Ohne Titel", "Untitled")}
              {hit.alias && <span className="alias-hit text-secondary-text [font-weight:400]"> · {hit.alias}</span>}
              {hit.pageTitle && <small className="muted"> · {hit.pageTitle}</small>}
            </span>
          </button>
        );
        if (!onProperties) return row;
        const label = t("Eigenschaft einfügen", "Insert a property");
        return (
          <div key={hit.rowId} className="reference-record" role="presentation">
            {row}
            <button type="button" role="option" aria-selected={false} className="reference-more" tabIndex={-1} aria-label={label} title={label} onClick={() => onProperties(hit)}>
              <CaretRight />
            </button>
          </div>
        );
      })}
    </div>
  );
}
