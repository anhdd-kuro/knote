"use client";
import { useHydrated } from "@tanstack/react-router";
import { checkShareResponse, publishingError, usePublishingAction } from "./publishing-action";
import { serverFetch } from "@/modules/platform/server-fetch";
import { useT } from "@/modules/i18n/ui/i18n";
import { z } from "zod";
import type { Row } from "@/modules/shared/types";
import { useState, type CSSProperties, Fragment } from "react";
import { ArrowsLeftRight } from "@phosphor-icons/react";
import { announce } from "@/modules/ui/announce";
import type { OptionColor } from "@/modules/shared/option-colors";
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { focusSoon } from "@/modules/ui/ui/focus-after";
import { Modal } from "@/modules/ui/ui/ui";

export type PublicCalendarEntry = {
  rowId: string;
  title: string;
  href: string;
  start: string;
  end: string;
  occurrence: boolean;
  // The option's colour ("Farbe nach", #2093).
  color?: OptionColor;
};
const shift = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
// The visitor's own day (YYYY-MM-DD), in their time zone.
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const between = (a: string, b: string) =>
  Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000,
  );

// Month grid of a published calendar. Edit links move entries by drag and
// drop or with a date field; times of day and durations are kept.
export function PublicCalendarGrid({
  days,
  month,
  labels,
  weekends,
  weeks,
  entries,
  editable,
  token,
  pageId,
  startField,
  endField,
}: {
  days: string[];
  month: string;
  labels: string[];
  weekends: boolean;
  // The week numbers of the rows, where the view shows them (#1904).
  weeks?: number[];
  entries: PublicCalendarEntry[];
  editable: boolean;
  token: string;
  pageId: string;
  startField: string;
  endField?: string;
}) {
  const t = useT();
  const hydrated = useHydrated();
  const { busy, begin, finish, cancel } = usePublishingAction(JSON.stringify([pageId, token, editable]));
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState(""),
    [over, setOver] = useState<string | null>(null),
    [movingId, setMovingId] = useState<string | null>(null),
    [dialogOpen, setDialogOpen] = useState(false);
  // Today is marked once in the browser (#740): the server does not know
  // the visitor's time zone, and the marker must not differ on hydration.
  const [localDay] = useState(localToday);
  const today = hydrated ? localDay : "";
  const shown = entries.find((entry) => entry.rowId === movingId && !entry.occurrence);
  const gridStyle: CSSProperties & { "--calendar-weekdays": number } = { "--calendar-weekdays": weekends ? 7 : 5 };
  // This route reloads from the server after a move. Restore focus only on
  // this history entry, once, using the new page's visible entries.
  useLayoutSync(() => {
    const { movedCalendarRow, ...rest } = history.state ?? {};
    if (!movedCalendarRow || movedCalendarRow.pageId !== pageId) return;
    try {
      history.replaceState(rest, "");
    } catch {
      return;
    }
    const entry = entries.find((e) => e.rowId === movedCalendarRow.rowId && !e.occurrence);
    if (!editable || !entry) return;
    announce(t(`„${entry.title}“ verschoben`, `Moved “${entry.title}”`));
    focusSoon(() => document.querySelector(`[data-move-row="${CSS.escape(entry.rowId)}"]`), document.body);
  }, [entries, editable, pageId, t]);
  async function move(entry: PublicCalendarEntry, day: string) {
    if (!editable || entry.occurrence || day === entry.start) return setDialogOpen(false);
    const signal = begin();
    if (!signal) return;
    setError("");
    try {
      const query = new URLSearchParams({ pageId, rowId: entry.rowId });
      const current = await serverFetch(t, `/api/share/${token}?${query}`, {
        cache: "no-store", signal,
      });
      const data = await current.json();
      if (signal.aborted) return;
      checkShareResponse(current, data);
      const offset = between(entry.start, day);
      const keep = (value: Row["cells"][string]) => {
        const date = z.string().regex(/^\d{4}-\d{2}-\d{2}/).safeParse(value);
        return date.success ? shift(date.data.slice(0, 10), offset) + date.data.slice(10) : value;
      };
      const cells: Row["cells"] = {
        [startField]: keep(data.cells[startField]),
      };
      if (endField && data.cells[endField])
        cells[endField] = keep(data.cells[endField]);
      setWriting(true);
      const response = await serverFetch(t, `/api/share/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "cells",
          pageId,
          rowId: entry.rowId,
          version: data.version,
          cells,
        }),
      });
      const result = await response.json();
      if (signal.aborted) return;
      checkShareResponse(response, result);
      try {
        history.replaceState({ ...history.state, movedCalendarRow: { pageId, rowId: entry.rowId } }, "");
      } catch {
        announce(t(`„${entry.title}“ verschoben`, `Moved “${entry.title}”`));
      }
      setDialogOpen(false);
      location.reload();
    } catch (e) {
      if (!signal.aborted) setError(publishingError(e, token));
    } finally {
      if (!signal.aborted) setWriting(false);
      finish(signal);
    }
  }
  const failed = error && (
    <p role="alert" className="field-error">
      {error}
    </p>
  );
  const close = () => {
    if (busy && writing) return;
    cancel();
    setDialogOpen(false);
    setError("");
  };
  return (
    <>
      <div
        className={`public-calendar-grid${weeks ? " with-weeks" : ""}`}
        style={gridStyle}
      >
        {weeks && (
          <div className="public-calendar-week" title={t("Kalenderwoche", "Calendar week")}>
            {t("KW", "W||calendar week")}
          </div>
        )}
        {labels.map((d) => (
          <div key={d} className="public-calendar-weekday [font-size:var(--text-sm)] text-secondary-text text-center">
            {d}
          </div>
        ))}
        {days.map((day, i) => (
          <Fragment key={day}>
          {weeks && i % labels.length === 0 && (
            <div className="public-calendar-week" title={t("Kalenderwoche", "Calendar week")}>
              <span className="sr-only">{t("Kalenderwoche", "Calendar week")} </span>
              {weeks[i / labels.length]}
            </div>
          )}
          <div
            className={`public-calendar-day flex flex-col gap-fixed-2${day.startsWith(month) ? "" : " outside"}${over === day ? " drop" : ""}${day === today ? " calendar-today" : ""}`}
            data-day={day}
            aria-current={day === today ? "date" : undefined}
            onDragOver={(e) => {
              if (!editable || busy) return;
              e.preventDefault();
              setOver(day);
            }}
            onDragLeave={() => setOver((d) => (d === day ? null : d))}
            onDrop={async (e) => {
              e.preventDefault();
              setOver(null);
              const entry = entries.find(
                (x) =>
                  x.rowId === e.dataTransfer.getData("text/x-flowplan-row") &&
                  !x.occurrence,
              );
              if (entry) await move(entry, day);
            }}
          >
            <span className="public-calendar-date [font-size:var(--text-sm)]">{Number(day.slice(8))}</span>
            {entries
              .filter((e) => e.start <= day && e.end >= day)
              .map((e) => (
                <span
                  key={`${e.rowId}:${e.start}`}
                  className="public-calendar-item flex items-center gap-fixed-2 min-w-[0]"
                >
                  <a
                    className={`public-calendar-entry p-[theme(--spacing-fixed-1)_theme(--spacing-fixed-4)] [text-decoration:none] overflow-hidden text-ellipsis whitespace-nowrap${e.occurrence ? " occurrence" : ""}${e.color ? ` calendar-option opt-${e.color}` : ""}`}
                    href={e.href}
                    draggable={hydrated && editable && !e.occurrence && !busy}
                    onDragStart={(event) =>
                      event.dataTransfer.setData("text/x-flowplan-row", e.rowId)
                    }
                  >
                    {e.title}
                  </a>
                  {editable && !e.occurrence && day === e.start && (
                    <button
                      type="button"
                      className="public-calendar-move place-items-center"
                      data-move-row={e.rowId}
                      aria-label={t(`${e.title} verschieben`, `Move ${e.title}`)}
                      title={t("Verschieben", "Move")}
                      disabled={!hydrated || busy}
                      onClick={() => {
                        setError("");
                        setMovingId(e.rowId);
                        setDialogOpen(true);
                      }}
                    >
                      <ArrowsLeftRight size={14} aria-hidden="true" />
                    </button>
                  )}
                </span>
              ))}
          </div>
          </Fragment>
        ))}
      </div>
      <Modal open={editable && dialogOpen && !!shown} onClose={close} title={shown ? t(`${shown.title} verschieben`, `Move ${shown.title}`) : ""}>
        {editable && shown && (
          <form
            key={shown.rowId}
            onSubmit={async (e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get("day");
              if (value === shown.start) close();
              else if (dialogOpen && value && !(value instanceof File)) await move(shown, value);
            }}
          >
            <label>
              {t("Neuer Beginn", "New start")}
              <input
                disabled={busy}
                type="date"
                name="day"
                defaultValue={shown.start}
                autoFocus
                required
              />
            </label>
            {failed}
            <div className="modal-actions">
              <button type="button" className="button" disabled={busy && writing} onClick={close}>
                {t("Abbrechen", "Cancel")}
              </button>
              <button className="button primary" disabled={busy}>
                {t("Verschieben", "Move")}
              </button>
            </div>
          </form>
        )}
      </Modal>
      {(!dialogOpen || !shown) && failed}
    </>
  );
}
