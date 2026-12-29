import type { CalendarRange } from "@/modules/database-model/database-calendar";
import { icsRecurrenceLines, parseRecurrence } from "@/modules/shared/recurrence";
import type { Row } from "@/modules/shared/types";
import type { EventDecor } from "./calendar-event-context";
import { addDays, compactDate, icsText, utc } from "./ical-format";

export function rowEventLines(row: Row, range: CalendarRange, options: {
  title: string;
  decor: EventDecor | null;
  zone: string;
  uid: string;
  stamp: string;
  link: string;
}) {
  const { decor, zone, uid, stamp, link } = options;
  const title = options.title || "Ohne Titel";
  const lines = [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `SUMMARY:${icsText(decor ? decor.title(row, title) : title)}`,
    `URL:${link}`,
    `DESCRIPTION:${icsText(decor ? decor.description(row, link) : link)}`,
  ];
  if (range.timed) lines.push(`DTSTART:${utc(range.start)}`, `DTEND:${utc(range.end)}`);
  else lines.push(`DTSTART;VALUE=DATE:${compactDate(range.start)}`, `DTEND;VALUE=DATE:${compactDate(addDays(range.end, 1))}`);
  const rule = parseRecurrence(row.recurrence);
  if (rule) lines.push(...icsRecurrenceLines(rule, range.start, range.timed, zone));
  lines.push("END:VEVENT");
  return lines;
}
