"use client";
// An event of an iCal calendar, read only (#1924): title, time, calendar,
// place and description. What the calendar's entry already has shows at
// once; place and description come with POST /api/home/calendars/event
// (modules/home/ical-calendars.ts). Text only: nothing of the calendar is rendered
// as HTML.
import { useCallback, useState, type CSSProperties } from "react";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useT } from "@/modules/i18n/ui/i18n";
import { LoadFailed } from "@/modules/ui/ui/load-state";
import { Modal, api } from "@/modules/ui/ui/ui";
import { displayTime, displayWeekdayDate } from "@/modules/shared/display-date";
import { browserZone } from "@/modules/shared/date-values";
import { linkedText, plainDescription } from "@/modules/calendar/external-event-text";
import { LOCALE_TAG } from "@/modules/i18n/locale-tag";

export type ExternalEventItem = { calendar: string; key: string; day: string; zone?: string; title: string; start: string; end: string; timed: boolean; name: string; swatch: string };
type Details = { location: string; description: string };

export function eventWhen(item: Pick<ExternalEventItem, "start" | "end" | "timed" | "zone">): string {
  // Date-only values keep their day. Timed entries follow the zone of the
  // calendar that opened them, which may differ from the device's zone.
  const zone = item.timed ? item.zone : "UTC";
  const start = new Date(item.start);
  const end = new Date(item.end);
  const first = displayWeekdayDate(start, LOCALE_TAG, "short", zone);
  const last = displayWeekdayDate(end, LOCALE_TAG, "short", zone);
  if (!item.timed) return first === last ? first : `${first} – ${last}`;
  const from = displayTime(start, zone);
  const to = displayTime(end, zone);
  if (first !== last) return `${first} ${from} – ${last} ${to}`;
  return from === to ? `${first} ${from}` : `${first} ${from} – ${to}`;
}
function Linked({ text }: { text: string }) {
  return (
    <>
      {linkedText(text).map((part, i) =>
        part.href ? (
          <a key={i} className="underline" href={part.href} target="_blank" rel="noopener noreferrer">
            {part.text}
          </a>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

export default function ExternalEvent({ workspaceId, item, onClose }: { workspaceId: string; item: ExternalEventItem | null; onClose: () => void }) {
  const t = useT();
  const [found, setFound] = useState<{ item: ExternalEventItem; details?: Details; error?: Error } | null>(null);
  const [tries, setTries] = useState(0);
  const read = useCallback(
    async (signal: AbortSignal) => {
      if (!item) return null;
      const details = await api<Details>("/api/home/calendars/event", { workspaceId, calendar: item.calendar, key: item.key, day: item.day, zone: item.zone ?? browserZone() }, {}, signal);
      return { item, details };
    },
    [item, workspaceId],
  );
  useAbortableTask(read, {
    reload: tries,
    onStart: () => setFound(null),
    onSuccess: (result) => {
      if (result) setFound(result);
    },
    onError: (error) => {
      if (item) setFound({ item, error });
    },
  });
  const now = item && found?.item === item ? found : null;
  const location = now?.details?.location ?? "";
  const description = plainDescription(now?.details?.description ?? "");
  return (
    <Modal open={!!item} onClose={onClose} title={item?.title ?? ""}>
      {item && (
        <>
          <dl className="external-event m-0 display-grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-base calendar-narrow:grid-cols-1 calendar-narrow:gap-0 [&>dt]:text-secondary-text [&>dd]:m-0 [&>dd]:min-w-0 [&>dd]:wrap-anywhere calendar-narrow:[&>dd]:mb-3">
            <dt>{t("Zeit", "Time")}</dt>
            <dd>{eventWhen(item)}</dd>
            <dt>{t("Kalender", "Calendar")}</dt>
            <dd>
              <span
                aria-hidden
                className="me-2 inline-block size-2.5 rounded-full [background:var(--swatch)] supports-[color:color-mix(in_srgb,red,blue)]:[background:color-mix(in_srgb,var(--swatch)_80%,var(--text))]"
                style={{ "--swatch": item.swatch } satisfies CSSProperties & { "--swatch": string }}
              />
              {item.name}
            </dd>
            {location && (
              <>
                <dt>{t("Ort", "Location")}</dt>
                <dd>
                  <Linked text={location} />
                </dd>
              </>
            )}
            {description && (
              <>
                <dt>{t("Beschreibung", "Description")}</dt>
                <dd className="max-h-[45vh] overflow-y-auto whitespace-pre-wrap">
                  <Linked text={description} />
                </dd>
              </>
            )}
          </dl>
          {now?.error !== undefined && <LoadFailed size="sm" error={now.error} onRetry={() => setTries((n) => n + 1)} />}
          <p className="mx-0 mt-4 mb-0 text-sm text-secondary-text" aria-busy={!now}>
            {t("Dieser Termin kommt aus einem iCal-Kalender. Ändern kannst du ihn dort.", "This event comes from an iCal calendar. Change it there.")}
          </p>
        </>
      )}
    </Modal>
  );
}
