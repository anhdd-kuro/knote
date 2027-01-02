"use client";
// Choosing a free time (#1655): a month of days, the times of the chosen
// one, and the visitor's time zone. The page only learns which times are
// free (`load`), so a day without any is simply not to be chosen. Used to
// book and to move an appointment.
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { GlobeSimple } from "@phosphor-icons/react";
import { addMonths } from "@/modules/shared/date-grid";
import { displayTime, displayWeekdayDate } from "@/modules/shared/display-date";
import { LOCALE_TAG } from "@/modules/i18n/locale-tag";
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { CalendarGrid } from "@/modules/ui/ui/calendar-grid";
import { useT } from "@/modules/i18n/ui/i18n";
import { Select } from "@/modules/ui/ui/select";
import { LoadState } from "@/modules/ui/ui/load-state";
import { localOf, timeZones } from "@/modules/ui/ui/meeting-format";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { BOOKING_HEADING, BOOKING_QUIET } from "./styles";

const DAY = 86_400_000;
const dayIn = (ms: number, zone: string) => localOf(ms, zone).slice(0, 10);
// Days a phone's width holds; free ones are tinted, with a gap between them.
const CALENDAR = "max-[43.8125rem]:[&.with-weeks]:[--calendar-cell:min(var(--control-touch),calc((100vw-3.75rem-var(--calendar-week))/7))] [&_.dp-day]:border-2! [&_.dp-day]:border-transparent! [&_.dp-day]:bg-clip-padding! [&_.today:not(.selected)]:inset-ring [&_.today:not(.selected)]:inset-ring-border [--calendar-cell:var(--control-touch)] max-[43.8125rem]:justify-self-center max-[43.8125rem]:[--calendar-cell:min(var(--control-touch),calc((100vw-3.75rem)/7))]";
const FREE_DAY = { className: "booking-day [&:not(.selected)]:bg-hover font-semibold focus-visible:relative focus-visible:z-1" };
const NO_DAY = { disabled: true };
const TIME = "button booking-time min-h-11 w-full aria-pressed:border-primary aria-pressed:bg-blue-light aria-pressed:text-accent-strong hover-hover:hover:border-primary";
// A month with a day around it, whatever the zone.
const spanOf = (month: string) => ({ from: Math.max(0, Date.parse(`${month}-01T00:00:00Z`) - DAY), to: Date.parse(`${addMonths(`${month}-01`, 1)}T00:00:00Z`) + DAY });

// `back`: the time chosen before, when one returns to choose another one. The
// picker opens on its day and the focus goes there.
export function SlotPicker({ load, zone, onZone, lastDay, start, back = null, onPick }: { load: (from: number, to: number, signal?: AbortSignal) => Promise<number[]>; zone: string; onZone: (zone: string) => void; lastDay: number; start: number | null; back?: number | null; onPick: (start: number) => void }) {
  const t = useT();
  const id = useId();
  const [now] = useState(() => Date.now());
  const [months, setMonths] = useState<Record<string, number[]>>({});
  const asked = useRef(new Map<string, symbol>());
  // Months whose times could not be loaded: not "nothing free".
  const [failed, setFailed] = useState<Record<string, Error>>({});
  const [retry, setRetry] = useState(0);
  const [backDay] = useState(() => (back === null ? null : dayIn(back, zone)));
  const [month, setMonth] = useState<string | null>(null);
  const [first, setFirst] = useState<string | null>(null);
  const [day, setDay] = useState(backDay);
  const heading = useRef<HTMLHeadingElement>(null);
  const today = dayIn(now, zone),
    last = dayIn(lastDay, zone);
  const fetchMonth = useCallback(
    async (month: string, signal?: AbortSignal) => {
      const request = Symbol(month);
      asked.current.set(month, request);
      setFailed((current) => {
        if (!current[month]) return current;
        const next = { ...current };
        delete next[month];
        return next;
      });
      try {
        const { from, to } = spanOf(month);
        const starts = await load(from, to, signal);
        if (signal?.aborted || asked.current.get(month) !== request) return null;
        setMonths((m) => ({ ...m, [month]: starts }));
        return starts;
      } catch (e) {
        if (signal?.aborted || asked.current.get(month) !== request) return null;
        asked.current.delete(month);
        setFailed((f) => ({ ...f, [month]: e instanceof Error ? e : new Error() }));
        return null;
      }
    },
    [load],
  );
  // Retry from the month that failed, including a previously selected day.
  const resume = useRef(0);
  const findFirst = useCallback(
    async (signal: AbortSignal) => {
      const from = dayIn(now, "UTC").slice(0, 7);
      const until = dayIn(lastDay, "UTC").slice(0, 7);
      const order = new Set<string>();
      if (backDay) order.add(backDay.slice(0, 7));
      for (let m = from; m <= until; m = addMonths(`${m}-01`, 1).slice(0, 7)) order.add(m);
      for (const m of [...order].slice(resume.current)) {
        const starts = await fetchMonth(m, signal);
        if (starts === null || signal.aborted) return null;
        if (starts.length) return new Date(starts[0]).toISOString();
        resume.current++;
      }
      return `${from}-01`;
    },
    [backDay, fetchMonth, lastDay, now],
  );
  useAbortableTask(findFirst, { reload: retry, onSuccess: setFirst, onError: (error) => setFailed({ initial: error }) });
  useLayoutSync(() => {
    if (first && backDay) heading.current?.focus();
  }, [first, backDay]);
  const days = useMemo(() => {
    const out = new Map<string, number[]>();
    for (const ms of [...new Set(Object.values(months).flat())].sort((a, b) => a - b)) {
      const key = dayIn(ms, zone);
      out.set(key, [...(out.get(key) ?? []), ms]);
    }
    return out;
  }, [months, zone]);
  // Another zone may put the times on another day, and the last time of a day
  // may be taken meanwhile: then the next day with a free one.
  const free = [...days.keys()];
  const shown = free.find((d) => !day || d >= day) ?? free.at(-1) ?? null;
  const times = shown ? (days.get(shown) ?? []) : [];
  const zones = useMemo(() => [...new Set([zone, ...timeZones()])], [zone]);
  const dayName = shown && displayWeekdayDate(Date.parse(`${shown}T00:00:00Z`), LOCALE_TAG, "long", "UTC");
  const loading = <p role="status" className={BOOKING_QUIET}>{t("Freie Zeiten werden geladen …", "Loading free times …")}</p>;
  if (!first)
    return (
      <LoadState size="sm" error={Object.values(failed)[0] ?? null} onRetry={() => {
        setFailed({});
        setRetry((n) => n + 1);
      }}>
        {loading}
      </LoadState>
    );
  const open = month !== null && !months[month];
  return (
    <div className="display-grid grid-cols-[minmax(0,1fr)] items-start gap-6 min-[43.875rem]:grid-cols-[auto_minmax(0,1fr)]">
      <div className="display-grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        <CalendarGrid
          className={CALENDAR}
          label={t("Tag wählen", "Choose a day")}
          selected={shown}
          focusDay={shown ?? dayIn(Date.parse(first), zone)}
          today={today}
          min={today}
          max={last}
          outsideDays="hide"
          onSelect={setDay}
          onMonthChange={(month) => {
            setMonth(month);
            if (!asked.current.has(month)) fetchMonth(month).catch(console.error);
          }}
          dayState={(d) => (days.has(d) ? FREE_DAY : NO_DAY)}
        />
        <div className="display-grid min-w-0 gap-1">
          <label htmlFor={`${id}-zone`} className="m-0 flex flex-row items-center gap-1 text-sm font-normal text-muted-foreground">
            <GlobeSimple size={16} aria-hidden /> {t("Zeitzone", "Time zone")}
          </label>
          <Select id={`${id}-zone`} className="w-full min-w-0 hover-none:min-h-11 pointer-coarse:text-lg" value={zone} onChange={(e) => onZone(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <section className="booking-times flex min-w-0 flex-col gap-3" aria-labelledby={`${id}-day`}>
        <h2 ref={heading} tabIndex={-1} id={`${id}-day`} aria-live="polite" className={BOOKING_HEADING}>
          {dayName ?? (open ? t("Freie Zeiten", "Free times") : t("Keine freien Zeiten", "No free times"))}
        </h2>
        {open && (
          <LoadState size="sm" error={failed[month] ?? null} onRetry={() => fetchMonth(month).catch(console.error)}>
            {loading}
          </LoadState>
        )}
        {!shown && !open && <p className={BOOKING_QUIET}>{t("Hier ist gerade nichts frei. Schau später noch einmal vorbei.", "Nothing is free here right now. Please look again later.")}</p>}
        <ul className="-m-1 display-grid list-none grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2 p-1 min-[43.875rem]:max-h-100 min-[43.875rem]:overflow-y-auto">
          {times.map((ms) => (
            <li key={ms}>
              <button type="button" className={TIME} aria-pressed={ms === start} onClick={() => onPick(ms)}>
                {displayTime(ms, zone)}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
