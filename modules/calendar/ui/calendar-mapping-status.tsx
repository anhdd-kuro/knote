"use client";
import { displayDateTime } from "@/modules/shared/display-date";
import { serverMessage } from "@/modules/i18n/server-message";
import { useT } from "@/modules/i18n/ui/i18n";
import { mappingState, unsyncedCount, type CalendarSyncMapping } from "../calendar-sync-view";

export const syncedAt = (ms: number | null) =>
  ms ? displayDateTime(ms) : "–";

// Where a sync stands (#964): paused while its database is in the trash or
// its view is gone, the error of the last run with the next try, or fine.
export function MappingStatus({ mapping: m }: { mapping: CalendarSyncMapping }) {
  // "next try" is shown only while it lies ahead: a read of the clock, which
  // the compiler would cache on `m.nextAt`.
  "use no memo";
  const t = useT();
  const state = mappingState(m);
  if (state === "paused")
    return (
      <span className="error mx-0 mt-1 mb-0 block wrap-anywhere px-2.5 py-2">
        {m.pageDeleted
          ? t("Pausiert: Die Datenbank liegt im Papierkorb.", "Paused: the database is in the trash.")
          : t("Pausiert: Die Ansicht gibt es nicht mehr oder sie hat kein Datum.", "Paused: the view is gone or has no date.")}
      </span>
    );
  // Records left out are said, never skipped silently (#965).
  if (m.syncing) return <SyncProgress syncing={m.syncing} />;
  const left = unsyncedCount(m);
  const unsynced = left > 0 && (
    <span className="muted block text-[0.8125rem]">
      {left === 1 ? t("1 Eintrag übersprungen", "1 record skipped") : t(`${left} Einträge übersprungen`, `${left} records skipped`)}:{" "}
      {[
        m.unsynced["no-start"] && t("Ende ohne Beginn", "an end without a start"),
        m.unsynced["invalid-date"] && t("ungültiges Datum", "an invalid date"),
      ]
        .filter(Boolean)
        .join(", ")}
    </span>
  );
  if (state === "error")
    return (
      <>
        <span className="error mx-0 mt-1 mb-0 block wrap-anywhere px-2.5 py-2">
          {serverMessage(m.lastError!)}
          {m.nextAt > Date.now() && ` · ${t("nächster Versuch", "next try")} ${syncedAt(m.nextAt)}`}
        </span>
        {unsynced}
      </>
    );
  return unsynced || null;
}

// How far a running sync is: "120 von 300" once the server counted.
export function SyncProgress({ syncing }: { syncing: CalendarSyncMapping["syncing"] }) {
  const t = useT();
  const { done, total } = syncing ?? {};
  const counted = done != null && !!total;
  return (
    <div className="mt-2.5 flex items-center gap-fixed-10 text-muted-foreground" role="status">
      <progress className="max-w-70 flex-1 accent-primary" max={1} value={counted ? done / total : undefined} aria-label={t("Synchronisieren …", "Syncing …")} />
      <span>{counted ? t(`Synchronisieren … ${done} von ${total}`, `Syncing … ${done} of ${total}`) : t("Synchronisieren …", "Syncing …")}</span>
    </div>
  );
}
