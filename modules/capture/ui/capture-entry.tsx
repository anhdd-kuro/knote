"use client";
// Quick capture into an existing record (#1930): "In vorhandenen Eintrag …"
// under the database opens a search over the records the person may edit
// (GET /api/capture/entries, modules/mobile/capture-entries.ts); the chosen one takes
// the database's place in the form. A combobox like the destinations of
// "Verschieben" (modules/database-model/ui/move-target-picker.tsx, with the same keyboard controls):
// the focus stays in the field, ArrowUp/Down and Enter choose.
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { useCallback, useId, useRef, useState, type KeyboardEvent } from "react";
import { MagnifyingGlass, X } from "@phosphor-icons/react";
import { shownPageIcon } from "@/modules/shared/page-kind-icon";
import { useT } from "@/modules/i18n/ui/i18n";
import { api, friendlyError, PageIcon } from "@/modules/ui/ui/ui";

export type CaptureEntryHit = { pageId: string; rowId: string; name: string; database: string; icon: string; space: string };

const DELAY = 200;

export function CaptureEntrySearch({ workspaceId, onChoose, onCancel }: { workspaceId: string; onChoose: (entry: CaptureEntryHit) => void; onCancel: () => void }) {
  const t = useT();
  const id = useId();
  const [query, setQuery] = useState("");
  // The answer and the query it is for: an older one is never shown.
  const [found, setFound] = useState<{ workspaceId: string; query: string; entries: CaptureEntryHit[]; error?: string } | null>(null);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const asked = query.trim();
  const enough = [...asked].length >= 2;
  const load = useCallback(async (signal: AbortSignal) => {
    if (!enough) return null;
    const { entries } = await api<{ entries: CaptureEntryHit[] }>(
      `/api/capture/entries?${new URLSearchParams({ workspace: workspaceId, q: asked.slice(0, 200) })}`, undefined, {}, signal,
    );
    return { workspaceId, query: asked, entries };
  }, [asked, enough, workspaceId]);
  useAbortableTask(load, {
    delay: DELAY,
    onStart: () => setFound(null),
    onSuccess: (result) => {
      setFound(result);
      setActive(0);
    },
    onError: (error) => setFound({ workspaceId, query: asked, entries: [], error: friendlyError(error) }),
  });
  const shown = enough && found?.workspaceId === workspaceId && found.query === asked ? found : null;
  const entries = shown?.entries ?? [];
  useLayoutSync(() => {
    list.current?.querySelectorAll('[role="option"]').item(active)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (entries.length) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length);
    } else if (e.key === "Enter") {
      // Never saves the capture while a record is being looked for.
      e.preventDefault();
      if (entries[active]) onChoose(entries[active]);
    } else if (e.key === "Escape") {
      // The capture stays open (searchHoldsEscape) while there is text.
      setQuery("");
    }
  };
  return (
    <div className="field-group min-w-0">
      <span>{t("Eintrag", "Record")}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <div data-search-holds-escape="" className="flex min-w-0 flex-1 items-center gap-2 rounded-control border border-border bg-surface px-2.5 text-muted-foreground focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
          <MagnifyingGlass size={16} aria-hidden />
          <input
            type="search"
            role="combobox"
            className="min-w-0 flex-1 border-0 bg-transparent px-0 py-2 text-foreground shadow-none outline-none focus:shadow-none"
            autoFocus
            aria-label={t("Eintrag suchen …", "Search record …")}
            aria-expanded={entries.length > 0}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={entries.length ? `${id}-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            value={query}
            placeholder={t("Eintrag suchen …", "Search record …")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <button type="button" className="icon-button max-sm:min-h-11 max-sm:min-w-11" aria-label={t("Neuer Eintrag stattdessen", "New record instead")} title={t("Neuer Eintrag stattdessen", "New record instead")} onClick={onCancel}>
          <X size={16} aria-hidden />
        </button>
      </div>
      {shown && (
        <div className="relative display-grid max-h-[min(15rem,35vh)] content-start gap-fixed-1 overflow-y-auto overscroll-contain rounded-md border border-border bg-surface p-1" role="listbox" id={`${id}-list`} aria-label={t("Einträge", "Records")} ref={list}>
          {entries.map((entry, i) => (
            <div
              key={entry.rowId}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              className="flex min-h-8.5 min-w-0 cursor-pointer select-none items-center gap-2 rounded-control px-2 py-1.25 aria-selected:bg-hover aria-selected:font-medium aria-selected:text-primary max-sm:min-h-11 pointer-coarse:min-h-11"
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => onChoose(entry)}
            >
              <PageIcon name={shownPageIcon(entry.icon, "record")} />
              <span className="display-grid min-w-0 flex-1">
                <span className="truncate">{entry.name}</span>
                <span className="truncate text-sm font-normal text-muted-foreground">{[entry.space, entry.database].filter(Boolean).join(" / ")}</span>
              </span>
            </div>
          ))}
          {!entries.length && (
            <p className="m-0 px-2 py-1.75 text-muted-foreground" role="presentation">
              {shown.error || t("Nichts gefunden.", "Nothing found.")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// The chosen record, and whether the capture becomes a task in its text.
export function CaptureEntryChosen({ entry, task, onTask, onRemove }: { entry: CaptureEntryHit; task: boolean; onTask: (on: boolean) => void; onRemove: () => void }) {
  const t = useT();
  return (
    <>
      <div className="field-group min-w-0">
        <span>{t("Eintrag", "Record")}</span>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-surface px-2.5 py-1">
            <PageIcon name={shownPageIcon(entry.icon, "record")} />
            <span className="display-grid min-w-0 flex-1">
              <span className="truncate">{entry.name}</span>
              <span className="truncate text-sm font-normal text-muted-foreground">{entry.database}</span>
            </span>
          </span>
          <button type="button" className="icon-button max-sm:min-h-11 max-sm:min-w-11" aria-label={t("Neuer Eintrag stattdessen", "New record instead")} title={t("Neuer Eintrag stattdessen", "New record instead")} onClick={onRemove}>
            <X size={16} aria-hidden />
          </button>
        </div>
      </div>
      <label className="checkbox-label">
        <input type="checkbox" checked={task} onChange={(e) => onTask(e.target.checked)} />
        {t("Als Aufgabe", "As a task")}
      </label>
    </>
  );
}
