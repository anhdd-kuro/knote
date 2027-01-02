"use client";
// What stays of the remote (present-remote.tsx) once it is left without
// ending the presentation: it tells the server that the presenter is still
// there, or the display would stop after two minutes, and leads back.
import { useDocumentListener, useWindowListener, useInterval } from "@/modules/ui/ui/browser-effects";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useCallback, useState } from "react";
import { Monitor } from "@phosphor-icons/react";
import { useT } from "@/modules/i18n/ui/i18n";
import { api, showNotice } from "@/modules/ui/ui/ui";
import { ALIVE_MS, isEnded } from "./present-alive";
import "@/modules/displays/ui/present-remote.css";

export function PresentBar({ id, onOpen, onEnded }: { id: string; onOpen: () => void; onEnded: () => void }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const alive = useCallback((signal: AbortSignal) => api(`/api/displays/present/${id}/alive`, {}, {}, signal), [id]);
  const again = () => setRound((n) => n + 1);
  useAbortableTask(alive, {
    reload: round,
    onSuccess: () => setFailed(false),
    onError(error) {
      if (!isEnded(error)) return setFailed(true);
      showNotice(t("Die Präsentation auf dem Bildschirm ist beendet. Vielleicht präsentiert dort jetzt jemand anderes.", "The presentation on the display has ended. Maybe somebody else presents there now."));
      onEnded();
    },
  });
  useInterval(again, ALIVE_MS);
  useDocumentListener("visibilitychange", () => { if (document.visibilityState === "visible") again(); });
  useWindowListener("online", again);
  return (
    <div className="present-bar" role="region" aria-label={t("Laufende Präsentation", "Running presentation")}>
      <Monitor size={16} aria-hidden="true" />
      <span role="status">{failed ? t("Keine Verbindung. Es wird weiter versucht …", "No connection. Still trying …") : t("Du präsentierst gerade.", "You are presenting.")}</span>
      <button type="button" className="button compact" onClick={onOpen}>
        {t("Weiter steuern", "Go on controlling")}
      </button>
    </div>
  );
}
