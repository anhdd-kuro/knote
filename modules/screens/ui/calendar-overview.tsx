"use client";
// The week overview of a calendar (#1900, modules/screens/ui/database-calendar.tsx):
// the week's days as cells that list their entries, whole days first and
// then by time, without an hour grid. Seven wide cells beside each other;
// on a phone two columns, with the next week's first day as the last cell.
// A cell grows with its list, so nothing is cut off: the page scrolls.
import type { ReactNode } from "react";
import { Plus } from "@phosphor-icons/react";
import { useT } from "@/modules/i18n/ui/i18n";
import { LOCALE_TAG } from "@/modules/i18n/locale-tag";
import { Temporal } from "@/modules/shared/date-values";
import { displayWeekdayDate } from "@/modules/shared/display-date";
import type { CalendarDay } from "@/modules/database-model/database-calendar";
import { cn } from "@/modules/ui/cn";

// The entries come from DatabaseCalendar. Keep their shared controls and
// show a calendar's colour even on timed entries without a filled card.
const ENTRIES = [
  "display-grid min-w-0 grid-cols-1 gap-1 [&_.calendar-chip]:m-0",
  "[&_.calendar-event]:whitespace-normal [&_.calendar-event]:wrap-anywhere [&_.calendar-event]:px-2 [&_.calendar-event]:py-1 [&_.calendar-event]:text-sm [&_.calendar-event]:leading-snug",
  "[&_.calendar-chip.whole-day_.calendar-event]:font-semibold",
  "[&_.calendar-chip.timed]:border-s-3 [&_.calendar-chip.timed]:border-s-primary [&_.calendar-chip.timed.calendar-tinted]:border-s-(--swatch)",
  "[&_.calendar-chip.timed]:bg-transparent [&_.calendar-chip.timed_.calendar-event]:bg-transparent [&_.calendar-chip.timed_.calendar-event]:text-foreground",
  "[&_.calendar-chip.timed_.calendar-event-time]:text-secondary-text [&_.calendar-chip.timed_.calendar-event-time]:tabular-nums",
  "max-phone:[&_.calendar-edit]:hidden main-phone:[&_.calendar-edit]:hidden pointer-coarse:[&_.calendar-event]:min-h-11",
].join(" ");

export function CalendarOverview({
  days,
  next,
  today,
  target,
  week,
  entries,
  add,
}: {
  days: CalendarDay[];
  // The day that already belongs to the week after.
  next?: string;
  today: string;
  // The day an entry is dragged over.
  target: string | null;
  // The week number of that day, where the view shows them (#1904).
  week?: number;
  entries: (day: CalendarDay) => ReactNode[];
  // The "+" of a day: its name and what it does; none without the right.
  add: (day: string) => { label: string; run: () => void } | undefined;
}) {
  const t = useT();
  const count = next ? days.length - 1 : days.length;
  return (
    <div
      className={cn("calendar-overview display-grid border-t border-s border-border max-phone:grid-cols-2 main-phone:grid-cols-2", count === 5 ? "grid-cols-5" : "grid-cols-7")}
      data-days={count}
    >
      {days.map((day) => {
        const date = Temporal.PlainDate.from(day.date);
        const plus = add(day.date);
        const list = entries(day);
        return (
          <section
            key={day.date}
            data-day={day.date}
            className={cn(
              "calendar-overview-day min-h-105 min-w-0 border-e border-b border-border p-2 max-phone:min-h-33 main-phone:min-h-33",
              day.date === today && "calendar-today",
              day.date === next && "next-week bg-surface",
              target === day.date && "touch-target outline-2 outline-dashed outline-primary -outline-offset-2",
            )}
            aria-label={displayWeekdayDate(new Date(day.date), LOCALE_TAG, "long", "UTC")}
            aria-current={day.date === today ? "date" : undefined}
          >
            <header className="mb-2 flex min-h-(--control-md) items-center gap-1">
              <span className={cn("display-grid h-7 min-w-7 flex-none place-items-center font-semibold tabular-nums", day.date === today ? "rounded-full bg-primary text-md text-primary-foreground" : "text-lg")}>
                {date.day}
              </span>
              <span className="display-grid min-w-0 flex-1 text-sm text-secondary-text">
                <span className="wrap-anywhere">{date.toLocaleString(LOCALE_TAG, { weekday: "short" })}</span>
                {day.date === next && <small className="truncate text-xs">{week === undefined ? t("Nächste Woche", "Next week") : `${t("KW", "W||calendar week")} ${week}`}</small>}
              </span>
              {plus && (
                <button type="button" className="calendar-add" aria-label={plus.label} title={plus.label} onClick={plus.run}>
                  <Plus size={16} aria-hidden />
                </button>
              )}
            </header>
            {list.length > 0 && <div className={ENTRIES}>{list}</div>}
          </section>
        );
      })}
    </div>
  );
}
