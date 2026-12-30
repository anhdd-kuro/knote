"use client";
// The screen #calendars, "Alle Kalender" (#1738), opened from the sidebar's
// Calendar tab: every calendar of the workspace in one month, week or week
// overview – the
// sources of the tab's agenda (modules/home/all-calendars.ts) and the scheduled
// meetings. The month and the week are the database calendar's
// (modules/screens/ui/database-calendar.tsx); its entries are read-only here: a
// click opens the record or the meeting. Who may plans a meeting from a day
// or, by double-click, from a time (#1901, the steps of
// modules/scheduling/ui/meeting-wizard.tsx). Entries have their calendar's colour: a device
// calendar's own (#1737), meetings theirs, the others one of the chart
// colours by their name, as in the agenda. Which calendars are hidden and
// the layout and the week numbers (#1904) are remembered per account on
// this device. Only the days
// shown are loaded; loaded with the screen only (dynamic import).
//
// Calendars by iCal link are among them (#1924): their events open in a small
// read-only view. So is "Meine Aufgaben": the person's dated tasks from
// documents, ticked off right here (modules/tasks/ui/calendar-tick.tsx); a click
// opens the task's page.
import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { Warning } from "@phosphor-icons/react";
import { useLocale, useT } from "@/modules/i18n/ui/i18n";
import { useSubscription } from "@/modules/ui/ui/effects";
import { LoadFailed, SlowLoad } from "@/modules/ui/ui/load-state";
import { api, reportError } from "@/modules/ui/ui/ui";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useMedia } from "@/modules/ui/ui/use-media";
import { zonedMs } from "@/modules/ui/ui/meeting-format";
import DatabaseCalendar from "@/modules/screens/ui/database-calendar";
import type { MeetingListItem } from "@/modules/calls/meetings";
import { TickBox, canTick, useTicks, type TickTask } from "@/modules/tasks/ui/calendar-tick";
import { CALENDAR_CHANGED_EVENT } from "@/modules/calendar/ui/calendar-wizard-event";
import { useExternalEvent, type ExternalEventItem } from "@/modules/calendar/ui/external-event-open";
import { displayDate } from "@/modules/shared/display-date";
import { planMeeting } from "@/modules/scheduling/ui/schedule-button";
import { meetingHash } from "@/modules/shared/meeting-rules";
import { PHONE_MEDIA } from "@/modules/ui/phone-media";
import { addDays } from "@/modules/shared/date-grid";
import { dateInZone, displayTimeZone, subscribeDisplayTimeZone } from "@/modules/shared/date-values";
import { calendarDays, calendarWeekStart, type CalendarConfig, calendarLayout, overviewDays, withLayout } from "@/modules/database-model/database-calendar";
import { pageLocationHash } from "@/modules/ui/page-location";
import { TASKS_CALENDAR } from "@/modules/shared/calendar-tick";
import { MEETINGS_CALENDAR, calendarSwatch, parseAllCalendarsPrefs, type AllCalendarsPrefs } from "@/modules/shared/calendar-color";
import type { AllCalendars } from "@/modules/home/all-calendars";
import type { Field, Row, View } from "@/modules/shared/types";

// The look (Tailwind; upstream's modules/screens/ui/all-calendars.css). The
// hook `all-calendars` stays for tests/browser and scripts/gallery. The week
// shows its seven days beside the list from a main area of 62.5rem on (the
// phone's column width of app/globals.css); below, it scrolls.
const SCREEN = "utility-content all-calendars w-full max-w-[90rem]";
const WEEK =
  "[&_.calendar-hours-scroll.week_.calendar-hours]:min-w-[calc(var(--calendar-columns)*6.75rem)] [&_.calendar-hours-scroll.week_.calendar-hours]:grid-cols-[repeat(var(--calendar-columns),minmax(6.75rem,1fr))]";
const BODY =
  "display-grid gap-4 *:min-w-0 @min-[62.5rem]/main:grid-cols-[minmax(0,1fr)_13.125rem] @min-[62.5rem]/main:items-start @min-[62.5rem]/main:[&>.calendar-view]:col-start-1 @min-[62.5rem]/main:[&>.calendar-view]:row-start-1";
const LIST = "@min-[62.5rem]/main:col-start-2 @min-[62.5rem]/main:row-start-1";
const LIST_ITEMS = "m-0 flex list-none flex-wrap gap-x-4 p-0 @min-[62.5rem]/main:display-grid";
const LIST_LABEL = "m-0 flex min-h-(--control-md) cursor-pointer flex-row items-center gap-2 text-md font-normal max-phone:min-h-11 pointer-coarse:min-h-11";
const DOT = "size-2.5 flex-none rounded-full [background:var(--swatch)] supports-[color:color-mix(in_srgb,red,blue)]:[background:color-mix(in_srgb,var(--swatch)_80%,var(--text))]";
const NOTE = "mt-0 mb-3 text-md text-secondary-text";
const swatchStyle = (color: string): CSSProperties & { "--swatch": string } => ({ "--swatch": color });

// The day the screen was left on: back from an event it opens there again
// (until the app loads anew).
let lastDay: string | undefined;

const FIELDS: Field[] = [
  { id: "title", name: "", type: "text" },
  { id: "start", name: "", type: "date" },
  { id: "end", name: "", type: "date" },
];

type Entry = { calendar: string; hash?: string; external?: ExternalEventItem; task?: TickTask; title: string; start: string; end: string };
// A link that was never read loads in the background: asked again this often.
const PENDING_TRIES = 6;
const PENDING_MS = 2000;
// An entry as the calendar's row: only its id and its cells are shown.
const entryRow = (id: string, { title, start, end }: Entry): Row => ({
  id,
  page_id: "",
  cells: { title, start, end },
  position: 0,
  created_at: "",
  updated_at: "",
  created_by: "",
  updated_by: "",
  version: 0,
});
// Per day: whole days first, then by time (a day sorts before its times).
const entryOrder = (entry: Entry) => `${entry.start} ${entry.title}`;

function storedPrefs(key: string) {
  try {
    return parseAllCalendarsPrefs(localStorage.getItem(key));
  } catch {
    return parseAllCalendarsPrefs(null);
  }
}

export default function AllCalendarsScreen({ workspaceId, userId, meetings, canPlan, navigate, onError }: { workspaceId: string; userId: string; meetings: boolean; canPlan: boolean; navigate: (hash: string) => void; onError: (message: string) => void }) {
  const t = useT();
  const locale = useLocale();
  const phone = useMedia(PHONE_MEDIA);
  // The zone the calendar shows: the instance's when it sets one.
  const zone = useSyncExternalStore(subscribeDisplayTimeZone, displayTimeZone, displayTimeZone);
  const key = `flowplan.all-calendars.${userId}.${workspaceId}`;
  const [prefs, setPrefs] = useState<AllCalendarsPrefs>(() => storedPrefs(key));
  const change = (next: AllCalendarsPrefs) => {
    setPrefs(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // No storage (private mode): the choice holds for this visit only.
    }
  };
  // The chosen day, today until one is picked, and the days its month or week shows.
  const [picked, setPicked] = useState(lastDay);
  const day = picked ?? dateInZone(zone);
  const calendar: CalendarConfig = useMemo(() => {
    const base: CalendarConfig = { mode: "month", timeZone: zone };
    if (prefs.weekNumbers) base.weekNumbers = true;
    return withLayout(base, prefs.mode);
  }, [prefs.mode, prefs.weekNumbers, zone]);
  const weekStart = calendarWeekStart(calendar, locale);
  // The week overview: on a phone with the next week's first day as well.
  const days = prefs.mode === "overview" ? overviewDays(day, zone, weekStart, { weekends: true, next: phone }) : calendarDays(day, prefs.mode, zone, weekStart);
  const from = days[0].date,
    to = days[days.length - 1].date;
  const [data, setData] = useState<AllCalendars | null>(null);
  const [planned, setPlanned] = useState<MeetingListItem[]>([]);
  const [failed, setFailed] = useState<unknown>(null);
  const [listOpen, setListOpen] = useState<boolean | null>(null);
  const [reload, setReload] = useState(0);
  const loadAgain = () => setReload((n) => n + 1);
  const { open: openExternal, dialog } = useExternalEvent(workspaceId);
  const { isTicked, tick } = useTicks(onError);
  const hiddenPages = prefs.hidden.filter((id) => id !== MEETINGS_CALENDAR).join(",");
  // A later range or choice drops the answer still on its way.
  const load = useCallback(
    async (signal: AbortSignal) => {
      const at = (date: string) => String(zonedMs(`${date}T00:00`, zone));
      return await Promise.allSettled([
        api<AllCalendars>("/api/home/calendars", { workspaceId, from, to, zone, hidden: hiddenPages ? hiddenPages.split(",") : [] }, undefined, signal),
        meetings
          ? api<{ meetings: MeetingListItem[] }>(`/api/scheduling/meetings?${new URLSearchParams({ workspace: workspaceId, from: at(from), to: at(addDays(to, 1)) })}`, undefined, undefined, signal)
          : { meetings: [] },
      ]);
    },
    [workspaceId, meetings, from, to, hiddenPages, zone],
  );
  useAbortableTask(load, {
    reload,
    onSuccess: ([found, list]) => {
      if (found.status === "fulfilled") setData(found.value);
      if (list.status === "fulfilled") setPlanned(list.value.meetings);
      setFailed(found.status === "rejected" ? found.reason : list.status === "rejected" ? list.reason : null);
    },
    onError: (error) => setFailed(error),
  });
  // A calendar connected or changed, a task ticked off (or that undone).
  useSubscription(() => {
    const again = () => setReload((n) => n + 1);
    window.addEventListener(CALENDAR_CHANGED_EVENT, again);
    return () => window.removeEventListener(CALENDAR_CHANGED_EVENT, again);
  }, []);
  const tries = useRef(0);
  useSubscription(() => {
    if (!data?.calendars.some((c) => c.state === "pending")) {
      tries.current = 0;
      return () => {};
    }
    if (tries.current >= PENDING_TRIES) return () => {};
    const timer = window.setTimeout(() => {
      tries.current++;
      setReload((n) => n + 1);
    }, PENDING_MS);
    return () => window.clearTimeout(timer);
  }, [data]);

  const calendars = useMemo(
    () => [
      ...(data?.calendars ?? []).map((c) => ({ id: c.id, name: c.name, swatch: calendarSwatch(c), state: c.state })),
      ...(data ? [{ id: TASKS_CALENDAR, name: t("Meine Aufgaben", "My tasks"), swatch: "var(--blue)", state: undefined }] : []),
      ...(meetings ? [{ id: MEETINGS_CALENDAR, name: t("Meetings", "Meetings"), swatch: "var(--ok)", state: undefined }] : []),
    ],
    [data, meetings, t],
  );
  const hidden = useMemo(() => new Set(prefs.hidden), [prefs.hidden]);
  const swatches = useMemo(() => new Map(calendars.map((c) => [c.id, c.swatch])), [calendars]);
  // The entries of the calendars shown, by id: what each one is and opens.
  const entries = useMemo(() => {
    const found = new Map<string, Entry>();
    const add = (id: string, entry: Entry) => {
      if (!hidden.has(entry.calendar) && !found.has(id)) found.set(id, entry);
    };
    // A meeting planned from a database's calendar is a record there as well:
    // once is enough, as the meeting – unless the meetings are hidden.
    const twice = new Set(hidden.has(MEETINGS_CALENDAR) ? [] : planned.flatMap((m) => (m.status === "scheduled" && m.calendar ? [`${m.calendar.pageId}/${m.calendar.rowId}`] : [])));
    if (data) {
      for (const e of data.events)
        if (!twice.has(`${e.pageId}/${e.rowId}`)) add(e.id, { calendar: e.pageId, hash: pageLocationHash({ pageId: e.pageId, rowId: e.rowId }), title: e.title, start: e.start, end: e.end });
      const names = new Map(data.calendars.map((c) => [c.id, c.name]));
      for (const e of data.external ?? []) {
        const day = e.timed ? displayDate(new Date(e.start), zone) : e.start;
        const external: ExternalEventItem = { ...e, zone, day: day < data.from ? data.from : day, name: names.get(e.calendar) ?? "", swatch: swatches.get(e.calendar) ?? "var(--chart-1)" };
        add(`${e.calendar}:${e.key}`, { calendar: e.calendar, external, title: e.title, start: e.start, end: e.end });
      }
      for (const { id, day, page: _page, pageId, rowId, ...done } of data.tasks ?? []) {
        const title = done.text || t("Ohne Text", "No text");
        add(id, { calendar: TASKS_CALENDAR, hash: rowId ? pageLocationHash({ pageId, rowId }) : pageLocationHash({ pageId }), task: { pageId, rowId, title, tick: done }, title, start: day, end: day });
      }
    }
    for (const m of planned)
      if (m.status === "scheduled")
        add(`${m.id}:${m.start}`, {
          calendar: MEETINGS_CALENDAR,
          hash: meetingHash(m.id),
          title: m.title,
          // A whole-day meeting is on its day wherever one is.
          ...(m.day ? { start: m.day, end: m.day } : { start: new Date(m.start).toISOString(), end: new Date(m.end).toISOString() }),
        });
    return new Map([...found].sort(([, a], [, b]) => (entryOrder(a) < entryOrder(b) ? -1 : 1)));
  }, [data, planned, hidden, swatches, t, zone]);
  const rows = useMemo(() => [...entries].map(([id, entry]) => entryRow(id, entry)), [entries]);
  const view: View = useMemo(
    () => ({ id: "all", name: "", type: "calendar", filters: [], sorts: [], dateField: "start", endDateField: "end", calendar }),
    [calendar],
  );
  const show = (id: string, on: boolean) => change({ ...prefs, hidden: on ? prefs.hidden.filter((h) => h !== id) : [...prefs.hidden, id] });
  // Planned here one stays here: the calendar shows the new meeting.
  const plan = (day: string, start?: number) =>
    planMeeting({
      start: start ?? zonedMs(`${day}T09:00`, zone),
      allDay: start === undefined,
      onPlanned: () => {
        if (hidden.has(MEETINGS_CALENDAR)) show(MEETINGS_CALENDAR, true);
        loadAgain();
      },
    });
  const shown = calendars.filter((c) => !hidden.has(c.id)).length;
  return (
    <div className={`${SCREEN} ${WEEK}`}>
      <header className="utility-title mb-5">
        <h1 className="m-0 text-[1.75rem] leading-[1.2] phone-sheet:text-[1.5rem]">{t("Alle Kalender", "All calendars")}</h1>
      </header>
      {failed !== null && <LoadFailed size="sm" error={failed} onRetry={loadAgain} />}
      {!data && failed === null && <SlowLoad onRetry={loadAgain} />}
      {data?.capped && (
        <p className={NOTE} role="status">
          {t("Es gibt mehr Termine, als hier Platz haben. Blende Kalender aus oder wechsle zur Woche, um alle zu sehen.", "There are more events than fit here. Hide calendars or switch to the week to see them all.")}
        </p>
      )}
      <div className={BODY} aria-busy={!data && failed === null}>
        {calendars.length > 0 && (
          <details className={LIST} open={listOpen ?? !phone} onToggle={(e) => setListOpen(e.currentTarget.open)}>
            <summary className="cursor-pointer py-1 text-md font-semibold">
              {t("Kalender", "Calendars")} <small className="ms-1 text-sm font-normal text-muted-foreground">{t(`${shown} von ${calendars.length}`, `${shown} of ${calendars.length}`)}</small>
            </summary>
            <ul className={LIST_ITEMS}>
              {calendars.map((c) => (
                <li key={c.id} className="max-w-full min-w-0">
                  <label className={LIST_LABEL}>
                    <input type="checkbox" className="m-0 w-auto flex-none" checked={!hidden.has(c.id)} onChange={(e) => show(c.id, e.target.checked)} />
                    <span className={DOT} style={swatchStyle(c.swatch)} aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate">{c.name}</span>
                      {c.state && (
                        // A calendar by iCal link that does not answer or still loads (#1924).
                        <small className="flex items-center gap-1 text-xs wrap-anywhere text-muted-foreground">
                          {c.state === "failed" ? <Warning size={12} aria-hidden /> : null}
                          {c.state === "failed" ? t("Antwortet gerade nicht", "Not answering right now") : t("Wird geladen …", "Loading …")}
                        </small>
                      )}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </details>
        )}
        {data && !data.calendars.length && !meetings && (
          <p className={NOTE}>
            {t("Noch kein Kalender.", "No calendar yet.")}{" "}
            <button type="button" className="text-button" onClick={() => navigate("#settings/connections/calendar")}>
              {t("Kalender verbinden", "Connect a calendar")}
            </button>
          </p>
        )}
        <DatabaseCalendar
          rows={rows}
          fields={FIELDS}
          view={view}
          version={0}
          pageId=""
          editable={false}
          viewEditable
          overview={{
            day,
            onDay: (next) => {
              lastDay = next;
              setPicked(next);
            },
            onPlan: canPlan ? plan : undefined,
          }}
          colorOf={(row) => swatches.get(entries.get(row.id)?.calendar ?? "")}
          onOpen={(id) => {
            const entry = entries.get(id);
            if (entry?.external) openExternal(entry.external);
            else if (entry?.hash) navigate(entry.hash);
          }}
          check={(row) => {
            const task = entries.get(row.id)?.task;
            if (!task) return undefined;
            return { done: isTicked(task), box: <TickBox title={task.title} checked={isTicked(task)} disabled={!canTick(task)} onTick={() => tick(task).catch(reportError)} /> };
          }}
          onView={async ({ calendar }) => {
            if (!calendar) return;
            const layout = calendarLayout(calendar);
            const next: AllCalendarsPrefs = { mode: layout === "day" ? "week" : layout, hidden: prefs.hidden };
            if (calendar.weekNumbers) next.weekNumbers = true;
            change(next);
          }}
          onCreate={async () => {}}
          onSchedule={async () => {}}
        />
      </div>
      {dialog}
    </div>
  );
}
