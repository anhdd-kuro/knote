import { LOCALE_TAG } from "@/modules/i18n/locale-tag";
import { ALL_DAY_REMIND, type MeetingProblem } from "@/modules/shared/meeting-rules";
import { displayDateTime, displayTime, displayWeekdayDate } from "@/modules/shared/display-date";
// Times of the meetings' interface (#953) in the browser: in a zone, the
// zones to choose from, formatted. No server imports.

export function browserZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
export function timeZones(): string[] {
  try {
    const list = Intl.supportedValuesOf?.("timeZone");
    if (list?.length) return list.includes("UTC") ? list : ["UTC", ...list];
  } catch {}
  return ["UTC", "Europe/Berlin", "Europe/London", "Europe/Paris", "America/New_York", "America/Los_Angeles", "Asia/Shanghai", "Asia/Tokyo"];
}
// "2026-12-10T10:00" of an instant in a zone (for <input type=datetime-local>).
export function localOf(ms: number, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
// The instant of "2026-12-10T10:00" in a zone (NaN when it is no time):
// the zone's offset at that moment, corrected once for a change between.
export function zonedMs(local: string, zone: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return NaN;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  const asUtc = (ms: number) => {
    const [y, mo, d, h, mi] = localOf(ms, zone).split(/[-T:]/).map(Number);
    return Date.UTC(y, mo - 1, d, h, mi);
  };
  try {
    const first = wall - (asUtc(wall) - wall);
    return wall - (asUtc(first) - first);
  } catch {
    return NaN;
  }
}
// The next full or half hour, at least 30 minutes ahead.
export function nextHalfHour(now = Date.now()) {
  const d = new Date(now + 30 * 60_000);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
  return d.getTime();
}
export function formatWhen(ms: number, minutes: number, zone: string, _tag: string) {
  const day = displayDateTime(ms, zone);
  const end = displayTime(ms + minutes * 60_000, zone);
  return `${day} – ${end}`;
}
// A whole-day meeting: its day in its own zone, the same for everyone.
export const formatWholeDay = (ms: number, zone: string, tag: string) => displayWeekdayDate(ms, tag, "short", zone);
// One moment, in the zone given or the viewer's.
export const formatMoment = (ms: number, _tag: string, zone?: string) => displayDateTime(ms, zone);
export const formatDay = (ms: number, tag: string) => displayWeekdayDate(ms, tag, "long");
export const formatTime = (ms: number, _tag: string) => displayTime(ms);
// What still keeps a meeting from being planned or saved, in words.
export function meetingProblemText(t: (de: string, en: string) => string, p: MeetingProblem) {
  return {
    title: t("Gib dem Meeting einen Titel.", "Give the meeting a title."),
    start: t("Wähle Tag und Uhrzeit.", "Choose the day and time."),
    duration: t("Ein Meeting dauert 5 Minuten bis 24 Stunden.", "A meeting lasts 5 minutes to 24 hours."),
    slots: t("Schlag mindestens zwei Zeiten vor.", "Propose at least two times."),
    until: t("Das Ende der Wiederholung liegt vor dem ersten Termin.", "The repeat ends before the first meeting."),
  }[p];
}
// The reminder's choices in words; those of a whole day (#1994) name the time
// of day, in the person's clock.
export function remindText(t: (de: string, en: string) => string, n: number, allDay = false) {
  if (!n) return t("Keine", "None");
  if (!allDay) return t(`${n} Minuten vorher`, `${n} minutes before`);
  const time = formatTime(new Date(2026, 0, 1, n === ALL_DAY_REMIND.morning ? 9 : 18).getTime(), LOCALE_TAG);
  return n === ALL_DAY_REMIND.morning ? t(`Am Morgen des Tages, ${time}`, `On the morning of the day, ${time}`) : t(`Am Abend davor, ${time}`, `The evening before, ${time}`);
}
