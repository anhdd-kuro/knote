"use client";
// Settings → Kalender & Issues → "Verbundene Kalender" (modules/calendar/ui/
// calendar-connections.tsx), the person's own calendars by iCal link
// (#1924, modules/home/ical-calendars.ts): name, the server it comes from, whether it
// answers, its colour, renaming and removing. The link itself never comes
// back from the server; a new one is a new calendar.
import { useState } from "react";
import { LinkBreak, Link as LinkIcon, PencilSimple } from "@phosphor-icons/react";
import { CalendarListRow, RowMenu } from "@/modules/calendar/ui/calendar-list";
import { CALENDAR_CHANGED_EVENT } from "./calendar-wizard-event";
import { confirmDanger, promptText } from "@/modules/ui/ui/confirm-dialog";
import { CALENDAR_LIST, ColorField } from "./device-calendars-settings";
import { useT } from "@/modules/i18n/ui/i18n";
import { showToast } from "@/modules/ui/ui/toast";
import { api, reportError } from "@/modules/ui/ui/ui";
import { errorMessage } from "@/modules/platform/error-message";
import type { IcalSubscriptionView } from "@/modules/calendar/calendar-sync-view";

export function IcalCalendarRows({ subscriptions, load, onError }: { subscriptions: IcalSubscriptionView[]; load: () => unknown; onError: (message: string) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  if (!subscriptions.length) return null;
  const several = new Set(subscriptions.map((s) => s.workspaceId)).size > 1;
  const act = async (body: { action: "icalCalendar.remove"; id: string } | ({ action: "icalCalendar.update"; id: string } & ({ name: string } | { color: string }))) => {
    setBusy(true);
    try {
      await api("/api/command", body);
      load();
      // The calendars on the screen take the change at once.
      window.dispatchEvent(new Event(CALENDAR_CHANGED_EVENT));
      return true;
    } catch (e) {
      onError(errorMessage(e) ?? t("Das hat nicht geklappt.", "That did not work."));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const rename = async (s: IcalSubscriptionView) => {
    const name = await promptText(t("Name des Kalenders:", "Name of the calendar:"), { value: s.name, confirm: t("Speichern", "Save"), maxLength: 80 });
    if (name && name !== s.name) await act({ action: "icalCalendar.update", id: s.id, name });
  };
  const remove = async (s: IcalSubscriptionView) => {
    const question = t(`„${s.name}“ entfernen? Die Termine verschwinden aus deinen Kalendern in K-Note. Im Kalender selbst ändert sich nichts.`, `Remove “${s.name}”? Its events disappear from your calendars in K-Note. Nothing changes in the calendar itself.`);
    if ((await confirmDanger(question, t("Entfernen", "Remove"))) && (await act({ action: "icalCalendar.remove", id: s.id }))) showToast({ text: t("Kalender entfernt.", "Calendar removed.") });
  };
  return (
    <ul className={CALENDAR_LIST} id="ical-calendars" aria-label={t("iCal-Kalender", "iCal calendars")}>
      {subscriptions.map((s) => (
        <CalendarListRow
          key={s.id}
          icon={<LinkIcon size={18} />}
          name={s.name}
          source={[s.host, several && s.workspace].filter(Boolean).join(" · ")}
          error={s.state === "failed"}
          status={s.state === "failed" ? t("Antwortet gerade nicht. K-Note versucht es weiter.", "Not answering right now. K-Note keeps trying.") : t("iCal-Link, nur lesen", "iCal link, read only")}
          menu={
            <>
              <ColorField label={t(`Farbe von ${s.name}`, `Colour of ${s.name}`)} value={s.color ?? "#868e96"} onChoose={(color) => act({ action: "icalCalendar.update", id: s.id, color })} />
              <RowMenu
                label={t(`Aktionen für ${s.name}`, `Actions for ${s.name}`)}
                disabled={busy}
                items={[
                  { icon: <PencilSimple size={16} />, label: t("Umbenennen", "Rename"), run: () => {
                    rename(s).catch(reportError);
                  } },
                  "separator",
                  { icon: <LinkBreak size={16} />, label: t("Entfernen", "Remove"), danger: true, run: () => {
                    remove(s).catch(reportError);
                  } },
                ]}
              />
            </>
          }
        />
      ))}
    </ul>
  );
}
