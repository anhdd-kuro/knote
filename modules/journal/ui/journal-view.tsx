"use client";
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { journalError } from "./journal-error";
import { displayDate } from "@/modules/shared/display-date";
import { useT } from "@/modules/i18n/ui/i18n";
import { todayRollFailure } from "@/modules/journal/journal-offline";
import { moodFaces } from "../journal-trackers";
import { monthGrid, shiftDate, weekdayOrder } from "@/modules/shared/journal-nav";
import { LOCALE_TAG, WEEK_START, tr } from "@/modules/i18n/locale-tag";
import { isCellNumber } from "@/modules/database-model/empty-value";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { useCallback, useRef, useState, useMemo } from "react";
import { shows } from "@/modules/shared/journal-overview";
import type { PagePropertyDef } from "@/modules/shared/page-properties";
import { JournalHeatmap } from "./journal-heatmap";
import { JournalList, type JournalDay, type ListMember } from "./journal-list";
import {
  ArrowRight,
  CalendarBlank,
  CaretLeft,
  CaretRight,
  ClockCounterClockwise,
  Fire,
  GearSix,
  ListBullets,
  Lock,
  Notebook,
  SquaresFour,
} from "@phosphor-icons/react";
import {
  JournalReview,
  JournalSettingsDialog,
  type JournalSettings,
} from "./journal-parts";
import { announceLock } from "@/modules/page-locks/unlock-signal";
import { api, deviceOffline, isTransient } from "@/modules/ui/ui/ui";
import { flash } from "@/modules/ui/motion";
import { localDay } from "./journal-day";

export { localDay } from "./journal-day";

export type { JournalDay } from "./journal-list";
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
export const shiftDay = shiftDate;
const shiftMonths = (day: string, months: number) => {
  const d = utc(day);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return target.toISOString().slice(0, 10);
};
const monthName = new Intl.DateTimeFormat(LOCALE_TAG, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const weekday = new Intl.DateTimeFormat(LOCALE_TAG, {
  weekday: "long",
  timeZone: "UTC",
});
const longDate = (date: Date) => displayDate(date, "UTC");
const shortMonth = new Intl.DateTimeFormat(LOCALE_TAG, {
  month: "short",
  timeZone: "UTC",
});
// Days in a row up to today (or yesterday, while today is still open).
export function currentStreak(dates: Set<string>, today: string) {
  let day = dates.has(today) ? today : shiftDay(today, -1);
  let streak = 0;
  while (dates.has(day)) {
    streak++;
    day = shiftDay(day, -1);
  }
  return streak;
}
export function longestStreak(dates: string[]) {
  const sorted = [...new Set(dates)].sort();
  let best = 0;
  let run = 0;
  let previous = "";
  for (const day of sorted) {
    run = previous && shiftDay(previous, 1) === day ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  return best;
}
// Earlier days worth a look today: a month, half a year and whole years ago.
export function onThisDay(days: JournalDay[], today: string) {
  const byDate = new Map(days.map((d) => [d.journal_date, d]));
  const found: { label: string; day: JournalDay }[] = [];
  const add = (label: string, date: string) => {
    const day = byDate.get(date);
    if (day) found.push({ label, day });
  };
  add(tr("Vor einer Woche", "A week ago"), shiftDay(today, -7));
  add(tr("Vor einem Monat", "A month ago"), shiftMonths(today, -1));
  add(tr("Vor einem halben Jahr", "Half a year ago"), shiftMonths(today, -6));
  for (let years = 1; years <= 20; years++)
    add(
      years === 1 ? tr("Vor einem Jahr", "A year ago") : tr(`Vor ${years} Jahren`, `${years} years ago`),
      shiftMonths(today, -12 * years),
    );
  return found;
}
const NONE: never[] = [];

type RollResult = Partial<Awaited<ReturnType<typeof import("../journal").rollJournal>>>;

type JournalViewProps = {
  pageId: string;
  // The journal's workspace and space: saved templates for the day (#316).
  workspaceId?: string;
  spaceId?: string;
  days: JournalDay[];
  settings?: JournalSettings;
  // The page properties of the journal's space, and people's names for them.
  properties?: PagePropertyDef[];
  members?: ListMember[];
  editable: boolean;
  // "Alle Tage …" in the page tree: scroll to the days and focus them.
  revealDays?: boolean;
  onRevealed?: () => void;
  onOpen: (id: string) => void;
  // A past day without an entry, from the calendar (#743); as the day
  // page's month picker does (journal.roll with that day).
  onCreateDay?: (date: string) => void;
  onRoll: (pageId: string, date: string, recreate?: boolean) => Promise<RollResult | null>;
  // Today's entry when the day could not be asked for (offline, #333): the
  // stored page or the entry written on this device.
  onToday?: () => void;
  onChanged: () => Promise<void> | void;
  onError: (message: string) => void;
};

export function JournalView(props: JournalViewProps) {
  return <JournalPage key={props.pageId} {...props} />;
}

function JournalPage({
  pageId,
  workspaceId,
  spaceId,
  days,
  settings,
  properties = NONE,
  members = NONE,
  editable,
  onOpen,
  onCreateDay,
  onRoll,
  onToday,
  onChanged,
  onError,
  revealDays,
  onRevealed,
}: JournalViewProps) {
  const t = useT();
  const today = localDay();
  const current = days.find((d) => d.journal_date === today);
  // Opening the journal makes sure today's page exists.
  const rollRef = useLiveRef(async () => onRoll(pageId, today));
  const rolled = useRef<{ key: string; request: ReturnType<typeof onRoll> } | null>(null);
  // Today's page was deleted: say so instead of waiting for it.
  const [trashed, setTrashed] = useState<string | null>(null);
  // "Beim ersten Schreiben": today is a draft until somebody writes.
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Today's page could not be asked for (no connection): asked again once
  // the connection is back – and, while the device is online all along,
  // after a pause –; meanwhile "Heute" opens the offline entry. A refusal
  // of the server is shown as an error, not as "offline" (#456,
  // todayRollFailure in modules/journal/journal-offline.ts).
  const [unrolled, setUnrolled] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  const loadToday = useCallback(async (signal: AbortSignal, attempt: number) => {
    if (!editable || current || !rollRef.current) return;
    const key = `${today}:${attempt}`;
    if (rolled.current?.key !== key) rolled.current = { key, request: rollRef.current() };
    try {
      const result = await rolled.current.request;
      if (signal.aborted) return;
      failures.current = 0;
      setUnrolled(false);
      setTrashed(result?.trashed && result.dayId ? result.dayId : null);
      setDraft(result?.draft && result.dayId ? result.dayId : null);
    } catch (error) {
      if (signal.aborted) return;
      const failure = todayRollFailure(deviceOffline(), isTransient(error), ++failures.current);
      setUnrolled(failure.offline);
      if (!failure.offline) throw error instanceof Error ? error : new Error();
      let timer: number | undefined;
      const stop = () => {
        window.removeEventListener("online", again);
        if (timer !== undefined) window.clearTimeout(timer);
      };
      const again = () => {
        stop();
        setAttempt((n) => n + 1);
      };
      signal.addEventListener("abort", stop, { once: true });
      window.addEventListener("online", again);
      if (failure.retryIn !== null) timer = window.setTimeout(again, failure.retryIn);
    }
  }, [editable, current, today, rollRef]);
  useAbortableTask(loadToday, { reload: attempt, onError: (error) => onError(journalError(error)) });
  const todayId = current?.id || (!trashed && draft) || null;
  const offlineToday = !todayId && unrolled && !!onToday;
  const [layout, setLayout] = useState<"list" | "calendar">(() => {
    try {
      return localStorage.getItem("flowplan:journal-layout") === "calendar" ? "calendar" : "list";
    } catch {
      return "list";
    }
  });
  const chooseLayout = (next: "list" | "calendar") => {
    setLayout(next);
    if (next === "list") setShownDay(null);
    try {
      localStorage.setItem("flowplan:journal-layout", next);
    } catch {
      // When storage is blocked or full, the open journal still uses the selected layout.
    }
  };
  // The day whose month the heatmap shows on phones; `at` tells one tap from
  // the next. For this visit only: the layout chosen above stays the choice.
  const [shownDay, setShownDay] = useState<{ date: string; at: number } | null>(null);
  const showMonth = (date: string) => {
    setLayout("calendar");
    setShownDay((was) => ({ date, at: (was?.at ?? 0) + 1 }));
  };
  const [review, setReview] = useState(false);
  const reveal = (node: HTMLDivElement | null) => {
    if (!node || !revealDays) return;
    node.scrollIntoView({ block: "start" });
    node.focus({ preventScroll: true });
    onRevealed?.();
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const trackers = settings?.trackers || [];
  const mood = trackers.find((t) => t.kind === "mood");
  const past = useMemo(() => days.filter((d) => d.journal_date !== today), [days, today]);
  // Days that count for the streak: something written or tracked.
  const written = days.filter(
    (d) => (d.words || 0) > 0 || Object.keys(d.values || {}).length > 0 || d.image,
  );
  const writtenDates = useMemo(() => new Set(written.map((d) => d.journal_date)), [written]);
  const streak = currentStreak(writtenDates, today);
  const best = longestStreak([...writtenDates]);
  const totalWords = days.reduce((sum, d) => sum + (d.words || 0), 0);
  const options = settings?.options;
  const memories = shows(options, "showMemories") ? onThisDay(past, today) : [];
  const showStreak = shows(options, "showStreak"),
    showCounts = shows(options, "showCounts"),
    showHeatmap = shows(options, "showHeatmap");

  return (
    <div className="journal">
      <div className="journal-toolbar items-center flex-wrap">
        <div className="segmented" role="group" aria-label={t("Darstellung", "Display")}>
          <button
            type="button"
            aria-pressed={layout === "list"}
            onClick={() => chooseLayout("list")}
          >
            <ListBullets size={16} /> {t("Liste", "List")}
          </button>
          <button
            type="button"
            aria-pressed={layout === "calendar"}
            onClick={() => chooseLayout("calendar")}
          >
            <SquaresFour size={16} /> {t("Kalender", "Calendar")}
          </button>
        </div>
        <span className="journal-toolbar-gap flex-1" />
        <button type="button" className="button" onClick={() => setReview(true)}>
          <ClockCounterClockwise size={16} /> {t("Rückblick", "Review")}
        </button>
        {settings?.locked && (
          <button
            type="button"
            className="icon-button"
            aria-label={t("Journal jetzt sperren", "Lock journal now")}
            title={t("Journal jetzt sperren", "Lock journal now")}
            onClick={async () => {
              try {
                await api("/api/command", { action: "journal.relock", pageId });
                // The other tabs of this browser show the lock screen too.
                announceLock(`journal:${pageId}`);
                await onChanged();
              } catch (cause) {
                onError(journalError(cause));
              }
            }}
          >
            <Lock size={18} />
          </button>
        )}
        {editable && settings && (
          <button
            type="button"
            className="icon-button"
            aria-label={t("Journal einrichten", "Set up journal")}
            title={t("Journal einrichten", "Set up journal")}
            onClick={() => setSettingsOpen(true)}
          >
            <GearSix size={18} />
          </button>
        )}
      </div>
      <button
        type="button"
        className={`journal-today display-grid items-center w-full text-left${(!current && todayId) || offlineToday ? " draft" : ""}`}
        disabled={!todayId && !offlineToday}
        // Not written yet: the way "Heute" everywhere goes (onToday) – a
        // draft online, the entry on this device offline.
        onClick={() => (current ? onOpen(current.id) : onToday ? onToday() : todayId && onOpen(todayId))}
      >
        <span className="journal-today-date display-grid place-items-center w-fixed-58 h-fixed-62 [background:var(--bg)] overflow-hidden [font-variant-numeric:tabular-nums]" aria-hidden="true">
          <small>{shortMonth.format(utc(today))}</small>
          <strong>{Number(today.slice(8))}</strong>
        </span>
        <span className="journal-today-text display-grid gap-fixed-2 min-w-[0]">
          <small>{t("Heute", "Today")}</small>
          <strong>{weekday.format(utc(today))}</strong>
          <span>
            {current
              ? current.excerpt || t("Schreib auf, was ansteht und was passiert ist.", "Write down what is coming up and what happened.")
              : todayId
                ? t("Noch nichts geschrieben – die Seite entsteht mit deinem ersten Eintrag.", "Nothing written yet – the page is created with your first entry.")
              : offlineToday
                ? t("Du bist offline – schreib trotzdem: Die Seite entsteht, sobald die Verbindung zurück ist.", "You're offline – write anyway: the page is created once the connection is back.")
              : trashed
                ? t("Die Seite für heute liegt im Papierkorb.", "Today's page is in the trash.")
                : editable
                  ? t("Die Seite für heute wird erstellt …", "Creating today's page …")
                  : t("Für heute gibt es noch keinen Eintrag.", "There is no entry for today yet.")}
          </span>
        </span>
        {(todayId || offlineToday) && (
          <span className="journal-today-open items-center gap-fixed-6 text-primary [font-weight:600] [font-size:var(--text-md)]">
            {current ? t("Öffnen", "Open") : t("Schreiben", "Write")}{" "}<ArrowRight size={16} />
          </span>
        )}
      </button>

      {!current && trashed && editable && (
        <div className="journal-trashed flex flex-wrap items-center gap-[theme(--spacing-fixed-8)_theme(--spacing-fixed-10)] -mt-fixed-12 p-[theme(--spacing-fixed-10)_theme(--spacing-fixed-14)] [font-size:var(--text-md)] text-secondary-text" role="status">
          <span>{t("Du hast die heutige Seite gelöscht.", "You deleted today's page.")}</span>
          <button
            type="button"
            className="button primary compact"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onRoll(pageId, today, true);
                setTrashed(null);
              } catch (e) {
                onError(journalError(e));
              }
              setBusy(false);
            }}
          >
            {t("Neu erstellen", "Create again")}
          </button>
          <button
            type="button"
            className="button compact"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api("/api/command", { action: "page.restore", pageId: trashed });
                setTrashed(null);
                await onChanged();
              } catch (e) {
                onError(journalError(e));
              }
              setBusy(false);
            }}
          >
            {t("Aus dem Papierkorb holen", "Restore from trash")}
          </button>
        </div>
      )}
      {days.length > 0 && (showStreak || showCounts || showHeatmap) && (
        <section className={`journal-stats display-grid gap-fixed-10${showStreak !== showCounts ? " half" : ""}`} aria-label={t("Schreibstatistik", "Writing statistics")}>
          {showStreak && (
            <>
              <div className="journal-stat display-grid grid-cols-[auto_1fr] items-baseline gap-x-fixed-6 p-[theme(--spacing-fixed-10)_theme(--spacing-fixed-12)] [font-variant-numeric:tabular-nums]">
                <Fire size={18} weight={streak ? "fill" : "regular"} className={streak ? "hot" : ""} />
                <strong>{streak}</strong>
                <span>{streak === 1 ? t("Tag in Folge", "day in a row") : t("Tage in Folge", "days in a row")}</span>
              </div>
              <div className="journal-stat display-grid grid-cols-[auto_1fr] items-baseline gap-x-fixed-6 p-[theme(--spacing-fixed-10)_theme(--spacing-fixed-12)] [font-variant-numeric:tabular-nums]">
                <strong>{best}</strong>
                <span>{t("längste Serie", "longest streak")}</span>
              </div>
            </>
          )}
          {showCounts && (
            <>
              <div className="journal-stat display-grid grid-cols-[auto_1fr] items-baseline gap-x-fixed-6 p-[theme(--spacing-fixed-10)_theme(--spacing-fixed-12)] [font-variant-numeric:tabular-nums]">
                <strong>{written.length}</strong>
                <span>{written.length === 1 ? t("Eintrag", "entry") : t("Einträge", "entries")}</span>
              </div>
              <div className="journal-stat display-grid grid-cols-[auto_1fr] items-baseline gap-x-fixed-6 p-[theme(--spacing-fixed-10)_theme(--spacing-fixed-12)] [font-variant-numeric:tabular-nums]">
                <strong>{totalWords.toLocaleString(LOCALE_TAG)}</strong>
                <span>{t("Wörter", "words")}</span>
              </div>
            </>
          )}
          {showHeatmap && <JournalHeatmap days={days} today={today} onOpen={onOpen} onCreate={editable ? onCreateDay : undefined} onMonth={showMonth} />}
        </section>
      )}

      {memories.length > 0 && (
        <section className="journal-memories" aria-label={t("An diesem Tag", "On this day")}>
          <h2>{t("An diesem Tag", "On this day")}</h2>
          <div className="journal-memory-list display-grid grid-cols-[repeat(auto-fill,_minmax(theme(--spacing-fixed-220),_1fr))] gap-fixed-10">
            {memories.map(({ label, day }) => (
              <button key={day.id} type="button" className="journal-memory display-grid grid-cols-[auto_1fr] gap-fixed-10 [align-items:start] p-fixed-10 text-left" onClick={() => onOpen(day.id)}>
                {day.image && (
                  <img src={day.image} alt="" loading="lazy" />
                )}
                <span>
                  <small>{label}</small>
                  <strong>{longDate(utc(day.journal_date))}</strong>
                  {day.excerpt && <em>{day.excerpt}</em>}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {shows(options, "showTrends") && <TrackerTrends days={days} today={today} trackers={trackers} />}

      <div ref={reveal} className="journal-days" tabIndex={-1} aria-label={t("Alle Tage", "All days")} role="region">
      {layout === "calendar" ? (
        <JournalCalendar key={shownDay?.at ?? 0} show={shownDay?.date} days={days} today={today} mood={mood?.id} onOpen={onOpen} onCreate={editable ? onCreateDay : undefined} />
      ) : past.length ? (
        <JournalList journalId={pageId} days={past} today={today} settings={settings} properties={properties} members={members} onOpen={onOpen} />
      ) : (
        <p className="journal-empty">
          <CalendarBlank size={18} />
          {t("Frühere Tage erscheinen hier, sobald du an ihnen etwas eingetragen hast.", "Earlier days appear here once you have written something on them.")}
        </p>
      )}
      </div>
      <p className="journal-hint">
        <Notebook size={16} />
        {t("Jeden Tag entsteht hier eine neue Seite. Offene Aufgaben wandern automatisch in den nächsten Tag; Tage ohne eigenen Eintrag verschwinden wieder.", "A new page is created here every day. Open tasks move to the next day automatically; days without an entry of their own disappear again.")}
      </p>
      {review && (
        <JournalReview
          pageId={pageId}
          today={today}
          editable={editable}
          onChanged={onChanged}
          onClose={() => setReview(false)}
          onOpen={(id) => {
            setReview(false);
            onOpen(id);
          }}
          onError={onError}
        />
      )}
      {settingsOpen && settings && (
        <JournalSettingsDialog
          pageId={pageId}
          workspaceId={workspaceId}
          spaceId={spaceId}
          settings={settings}
          properties={properties}
          todayId={current?.id}
          onClose={() => setSettingsOpen(false)}
          onChanged={onChanged}
          onError={onError}
        />
      )}
    </div>
  );
}

// The last 30 days of every tracker: bars for numbers, dots for yes/no.
function TrackerTrends({
  days,
  today,
  trackers,
}: {
  days: JournalDay[];
  today: string;
  trackers: JournalSettings["trackers"];
}) {
  const t = useT();
  const byDate = new Map(days.map((d) => [d.journal_date, d]));
  const span = Array.from({ length: 30 }, (_, i) => shiftDay(today, i - 29));
  const shown = trackers
    .map((tracker) => {
      const values = span.map((date) => byDate.get(date)?.values?.[tracker.id]);
      const numbers = values.filter(isCellNumber);
      const checks = values.filter((v) => v === true).length;
      return { tracker, values, numbers, checks };
    })
    .filter((t) => t.numbers.length || t.checks);
  if (!shown.length) return null;
  return (
    <section className="journal-trends display-grid gap-fixed-8" aria-label={t("Tracker der letzten 30 Tage", "Trackers of the last 30 days")}>
      <h2>{t("Letzte 30 Tage", "Last 30 days")}</h2>
      {shown.map(({ tracker, values, numbers, checks }) => {
        const max =
          tracker.kind === "mood" || tracker.kind === "scale" ? 5 : Math.max(1, ...numbers);
        const average = numbers.length
          ? numbers.reduce((a, b) => a + b, 0) / numbers.length
          : 0;
        return (
          <div className="journal-trend display-grid [align-items:end]" key={tracker.id}>
            <span className="journal-trend-name display-grid [font-size:var(--text-md)] [font-weight:550]">
              {tracker.name}
              <small>
                {tracker.kind === "check"
                  ? t(`${checks} von 30 Tagen`, `${checks} of 30 days`)
                  : tracker.kind === "mood"
                    ? `Ø ${moodFaces[Math.round(average) - 1] || ""} ${average.toLocaleString(LOCALE_TAG, { maximumFractionDigits: 1 })}`
                    : `Ø ${average.toLocaleString(LOCALE_TAG, { maximumFractionDigits: 1 })}${tracker.unit ? ` ${tracker.unit}` : ""}`}
              </small>
            </span>
            <span className="journal-trend-bars display-grid grid-cols-[repeat(30,_1fr)] [align-items:end] gap-fixed-2 h-fixed-34" aria-hidden="true">
              {values.map((value, i) => (
                <i
                  key={span[i]}
                  title={`${longDate(utc(span[i]))}: ${value === undefined ? "–" : value === true ? t("ja", "yes") : value === false ? t("nein", "no") : value}`}
                  className={tracker.kind === "check" ? (value === true ? "yes" : "no") : value === undefined ? "none" : ""}
                  style={
                    tracker.kind === "check" || !isCellNumber(value)
                      ? undefined
                      : { height: `${Math.max(8, (value / max) * 100)}%` }
                  }
                />
              ))}
            </span>
          </div>
        );
      })}
    </section>
  );
}

// A month as a calendar with the first photo of each day.
// The grid is modules/shared/journal-nav.ts monthGrid(), as in the day page's month
// picker (#743): there as here a past day without an entry can be created.
// `show`: the day to start at, in view and with the focus.
function JournalCalendar({
  show,
  days,
  today,
  mood,
  onOpen,
  onCreate,
}: {
  show?: string;
  days: JournalDay[];
  today: string;
  mood?: string;
  onOpen: (id: string) => void;
  onCreate?: (date: string) => void;
}) {
  const t = useT();
  const [month, setMonth] = useState((show ?? today).slice(0, 7));
  const root = useRef<HTMLElement>(null);
  useLayoutSync(() => {
    if (!show || !root.current) return;
    root.current.scrollIntoView({ block: "center" });
    const day = root.current.querySelector<HTMLElement>(`[data-day="${show}"]`);
    (day?.matches("button") ? day : root.current).focus({ preventScroll: true });
    flash(day);
  }, [show]);
  const byDate = new Map(days.map((d) => [d.journal_date, d]));
  const first = `${month}-01`;
  const weekdays = weekdayOrder(t("Mo Di Mi Do Fr Sa So", "Mo Tu We Th Fr Sa Su").split(" "), WEEK_START);
  const cells = monthGrid(month, WEEK_START).flat();
  const move = (n: number) => setMonth(shiftMonths(first, n).slice(0, 7));
  return (
    <section ref={root} className="journal-calendar" tabIndex={-1} aria-label={t("Kalender", "Calendar")}>
      <header>
        <button type="button" className="icon-button" aria-label={t("Vorheriger Monat", "Previous month")} onClick={() => move(-1)}>
          <CaretLeft size={16} />
        </button>
        <h2>{monthName.format(utc(first))}</h2>
        <button type="button" className="icon-button" aria-label={t("Nächster Monat", "Next month")} onClick={() => move(1)}>
          <CaretRight size={16} />
        </button>
      </header>
      <div className="journal-calendar-grid display-grid grid-cols-7 gap-fixed-4">
        {weekdays.map((d) => (
          <span key={d} className="journal-calendar-head [font-size:var(--text-sm)] text-muted-foreground text-center pb-fixed-2">{d}</span>
        ))}
        {cells.map((date, i) => {
          if (!date) return <span key={`gap-${i}`} />;
          const day = byDate.get(date);
          const value = day && mood ? day.values?.[mood] : undefined;
          const content = (
            <>
              <b>{Number(date.slice(8))}</b>
              {isCellNumber(value) && <em>{moodFaces[value - 1]}</em>}
            </>
          );
          return day ? (
            <button
              key={date}
              type="button"
              data-day={date}
              className={`has-entry${date === today ? " today" : ""}${day.image ? " has-image" : ""}`}
              style={day.image ? { backgroundImage: `url(${day.image})` } : undefined}
              aria-label={t(`${longDate(utc(date))} öffnen`, `Open ${longDate(utc(date))}`)}
              onClick={() => onOpen(day.id)}
            >
              {content}
            </button>
          ) : onCreate && date <= today ? (
            <button
              key={date}
              type="button"
              data-day={date}
              className={`can-create${date === today ? " today" : ""}`}
              aria-label={t(`Eintrag für ${longDate(utc(date))} erstellen`, `Create an entry for ${longDate(utc(date))}`)}
              title={t("Eintrag erstellen", "Create entry")}
              onClick={() => onCreate(date)}
            >
              {content}
            </button>
          ) : (
            <span key={date} data-day={date} className={date === today ? "today" : ""}>
              {content}
            </span>
          );
        })}
      </div>
    </section>
  );
}

export { localZone } from "./journal-day";
